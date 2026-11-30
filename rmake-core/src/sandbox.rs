//! Controlled process execution.
//!
//! Two modes:
//! * `process` - child runs on the host with a scrubbed environment (allow-list), a wall-clock
//!   timeout, an output cap, cooperative cancellation and whole-process-tree termination.
//!   This is hygiene, not isolation: it does not stop a build from touching the filesystem.
//! * `docker`  - the same limits, but the command runs in a container with `--network none`
//!   and only the project directory mounted. This is the isolation boundary.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::thread;
use std::time::{Duration, Instant};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Stream {
    Stdout,
    Stderr,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct SandboxPolicy {
    /// `"process"` or `"docker"`.
    pub mode: String,
    /// Container image for docker mode.
    pub image: Option<String>,
    pub timeout_secs: u64,
    pub max_output_bytes: usize,
    /// Host environment variables that are passed through. Everything else is dropped.
    pub env_allow: Vec<String>,
}

impl Default for SandboxPolicy {
    fn default() -> Self {
        let env_allow = [
            "PATH", "PATHEXT", "SystemRoot", "SYSTEMROOT", "WINDIR", "ComSpec", "TEMP", "TMP", "TMPDIR",
            "HOME", "USER", "USERNAME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "ProgramData",
            "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "CARGO_HOME", "RUSTUP_HOME",
            "VSINSTALLDIR", "VCINSTALLDIR", "INCLUDE", "LIB", "LIBPATH",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        Self {
            mode: "process".into(),
            image: None,
            timeout_secs: 900,
            max_output_bytes: 16 * 1024 * 1024,
            env_allow,
        }
    }
}

#[derive(Clone, Debug)]
pub struct CommandSpec {
    pub argv: Vec<String>,
    pub cwd: PathBuf,
    pub env: BTreeMap<String, String>,
    pub timeout_secs: Option<u64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunStatus {
    Exited,
    TimedOut,
    Cancelled,
    OutputLimit,
    SpawnFailed,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Outcome {
    pub status: RunStatus,
    pub exit_code: Option<i32>,
    pub duration_ms: u64,
    pub error: Option<String>,
}

impl Outcome {
    pub fn success(&self) -> bool {
        self.status == RunStatus::Exited && self.exit_code == Some(0)
    }
}

fn pump<R: Read + Send + 'static>(reader: R, stream: Stream, tx: mpsc::Sender<(Stream, String)>) -> thread::JoinHandle<()> {
    thread::spawn(move || {
        let mut br = BufReader::new(reader);
        let mut buf = Vec::new();
        loop {
            buf.clear();
            match (&mut br).take(64 * 1024).read_until(b'\n', &mut buf) {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    let line = String::from_utf8_lossy(&buf).trim_end_matches(['\n', '\r']).to_string();
                    if tx.send((stream, line)).is_err() {
                        break;
                    }
                }
            }
        }
    })
}

fn kill_tree(child: &mut Child, docker_name: Option<&str>) {
    let pid = child.id();
    if let Some(name) = docker_name {
        let _ = Command::new("docker")
            .args(["rm", "-f", name])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .creation_flags(0x0800_0000)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    #[cfg(unix)]
    {
        let _ = Command::new("kill")
            .args(["-KILL", "--", &format!("-{pid}")])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    let _ = child.kill();
}

fn failed(error: String, start: Instant) -> Outcome {
    Outcome {
        status: RunStatus::SpawnFailed,
        exit_code: None,
        duration_ms: start.elapsed().as_millis() as u64,
        error: Some(error),
    }
}

/// Run one command, streaming each output line to `on_line`.
pub fn run(
    spec: &CommandSpec,
    policy: &SandboxPolicy,
    project_root: &Path,
    cancel: &AtomicBool,
    on_line: &mut dyn FnMut(Stream, &str),
) -> Outcome {
    let start = Instant::now();
    if spec.argv.is_empty() {
        return failed("empty command".into(), start);
    }
    let docker = policy.mode == "docker";
    let container = format!(
        "rmake-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    );

    let mut cmd: Command;
    if docker {
        cmd = Command::new("docker");
        cmd.args(["run", "--rm", "--network", "none", "--name", &container, "-v"])
            .arg(format!("{}:/work", crate::util::fwd(project_root)))
            .args(["-w", "/work"]);
        for (k, v) in &spec.env {
            cmd.arg("-e").arg(format!("{k}={v}"));
        }
        cmd.arg(policy.image.clone().unwrap_or_else(|| "ubuntu:24.04".into()));
        cmd.args(&spec.argv);
    } else {
        let program = &spec.argv[0];
        let resolved = if program.contains('/') || program.contains('\\') {
            PathBuf::from(program)
        } else {
            match which::which(program) {
                Ok(p) => p,
                Err(_) => return failed(format!("tool not found on PATH: {program}"), start),
            }
        };
        cmd = Command::new(resolved);
        cmd.args(&spec.argv[1..]).current_dir(&spec.cwd).env_clear();
        for key in &policy.env_allow {
            if let Ok(v) = std::env::var(key) {
                cmd.env(key, v);
            }
        }
        for (k, v) in &spec.env {
            cmd.env(k, v);
        }
    }
    cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => return failed(format!("cannot start {}: {e}", spec.argv[0]), start),
    };

    let (tx, rx) = mpsc::channel();
    if let Some(o) = child.stdout.take() {
        pump(o, Stream::Stdout, tx.clone());
    }
    if let Some(e) = child.stderr.take() {
        pump(e, Stream::Stderr, tx.clone());
    }
    drop(tx);

    let timeout = spec.timeout_secs.unwrap_or(policy.timeout_secs);
    let deadline = start + Duration::from_secs(timeout);
    let docker_name = if docker { Some(container.as_str()) } else { None };
    let mut bytes = 0usize;
    let mut reason: Option<RunStatus> = None;
    let mut killed_at: Option<Instant> = None;

    loop {
        match rx.recv_timeout(Duration::from_millis(40)) {
            Ok((stream, line)) => {
                bytes += line.len() + 1;
                if reason.is_none() {
                    if bytes > policy.max_output_bytes {
                        reason = Some(RunStatus::OutputLimit);
                    } else {
                        on_line(stream, &line);
                    }
                }
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }
        if reason.is_none() {
            if cancel.load(Ordering::SeqCst) {
                reason = Some(RunStatus::Cancelled);
            } else if Instant::now() >= deadline {
                reason = Some(RunStatus::TimedOut);
            }
        }
        if reason.is_some() && killed_at.is_none() {
            kill_tree(&mut child, docker_name);
            killed_at = Some(Instant::now());
        }
        if killed_at.map(|k| k.elapsed() > Duration::from_millis(1500)).unwrap_or(false) {
            break;
        }
    }

    // Output pipes are closed; the process may still be alive (or a grandchild may hold the pipes).
    let exit = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st.code(),
            Ok(None) => {
                if reason.is_none() {
                    if cancel.load(Ordering::SeqCst) {
                        reason = Some(RunStatus::Cancelled);
                    } else if Instant::now() >= deadline {
                        reason = Some(RunStatus::TimedOut);
                    }
                    if reason.is_some() {
                        kill_tree(&mut child, docker_name);
                    }
                }
                thread::sleep(Duration::from_millis(30));
            }
            Err(_) => break None,
        }
    };

    match reason {
        Some(RunStatus::TimedOut) => on_line(Stream::Stderr, &format!("RMAKE: timed out after {timeout}s; process tree killed")),
        Some(RunStatus::Cancelled) => on_line(Stream::Stderr, "RMAKE: cancelled by user; process tree killed"),
        Some(RunStatus::OutputLimit) => on_line(
            Stream::Stderr,
            &format!("RMAKE: output limit of {} bytes exceeded; process killed", policy.max_output_bytes),
        ),
        _ => {}
    }

    Outcome {
        status: reason.unwrap_or(RunStatus::Exited),
        exit_code: exit,
        duration_ms: start.elapsed().as_millis() as u64,
        error: None,
    }
}

/// Convenience for short probes: run, capture stdout+stderr, small caps.
pub fn run_capture(argv: &[String], cwd: &Path, timeout_secs: u64) -> (Outcome, String) {
    let policy = SandboxPolicy {
        timeout_secs,
        max_output_bytes: 256 * 1024,
        ..SandboxPolicy::default()
    };
    let spec = CommandSpec {
        argv: argv.to_vec(),
        cwd: cwd.to_path_buf(),
        env: BTreeMap::new(),
        timeout_secs: Some(timeout_secs),
    };
    let cancel = AtomicBool::new(false);
    let mut text = String::new();
    let outcome = run(&spec, &policy, cwd, &cancel, &mut |_, l| {
        text.push_str(l);
        text.push('\n');
    });
    if let Some(e) = &outcome.error {
        text.push_str(e);
    }
    (outcome, text)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn py() -> Option<String> {
        which::which("python").or_else(|_| which::which("python3")).ok().map(|p| p.to_string_lossy().into_owned())
    }

    fn exec(args: &[&str], policy: &SandboxPolicy, cancel: &AtomicBool) -> (Outcome, Vec<String>) {
        let spec = CommandSpec {
            argv: args.iter().map(|s| s.to_string()).collect(),
            cwd: std::env::current_dir().unwrap(),
            env: BTreeMap::new(),
            timeout_secs: None,
        };
        let mut lines = Vec::new();
        let o = run(&spec, policy, &spec.cwd.clone(), cancel, &mut |_, l| lines.push(l.to_string()));
        (o, lines)
    }

    #[test]
    fn captures_output_and_exit_code() {
        let Some(py) = py() else { return };
        let (o, lines) = exec(&[&py, "-c", "import sys; print('hi'); print('err', file=sys.stderr); sys.exit(3)"], &SandboxPolicy::default(), &AtomicBool::new(false));
        assert_eq!(o.exit_code, Some(3));
        assert!(lines.contains(&"hi".to_string()) && lines.contains(&"err".to_string()));
    }

    #[test]
    fn environment_is_scrubbed() {
        let Some(py) = py() else { return };
        std::env::set_var("RMAKE_SECRET_TOKEN", "leak");
        let (_, lines) = exec(&[&py, "-c", "import os; print(os.environ.get('RMAKE_SECRET_TOKEN','absent'))"], &SandboxPolicy::default(), &AtomicBool::new(false));
        assert_eq!(lines, vec!["absent".to_string()]);
    }

    #[test]
    fn timeout_kills_the_process() {
        let Some(py) = py() else { return };
        let policy = SandboxPolicy { timeout_secs: 1, ..SandboxPolicy::default() };
        let t = Instant::now();
        let (o, lines) = exec(&[&py, "-c", "import time; time.sleep(30)"], &policy, &AtomicBool::new(false));
        assert_eq!(o.status, RunStatus::TimedOut);
        assert!(t.elapsed() < Duration::from_secs(10));
        assert!(lines.iter().any(|l| l.contains("timed out after 1s")));
    }

    #[test]
    fn timeout_kills_grandchildren_that_hold_the_pipes() {
        let Some(py) = py() else { return };
        let policy = SandboxPolicy { timeout_secs: 1, ..SandboxPolicy::default() };
        let code = "import subprocess, sys, time\n\
                    subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])\n\
                    time.sleep(60)";
        let t = Instant::now();
        let (o, _) = exec(&[&py, "-c", code], &policy, &AtomicBool::new(false));
        assert_eq!(o.status, RunStatus::TimedOut);
        assert!(t.elapsed() < Duration::from_secs(8), "took {:?}", t.elapsed());
    }

    #[test]
    fn output_cap_is_enforced() {
        let Some(py) = py() else { return };
        let policy = SandboxPolicy { max_output_bytes: 2048, timeout_secs: 20, ..SandboxPolicy::default() };
        let (o, _) = exec(&[&py, "-c", "import sys\nwhile True: sys.stdout.write('x'*100+'\\n'); sys.stdout.flush()"], &policy, &AtomicBool::new(false));
        assert_eq!(o.status, RunStatus::OutputLimit);
    }

    #[test]
    fn cancel_flag_stops_the_process() {
        let Some(py) = py() else { return };
        let cancel = std::sync::Arc::new(AtomicBool::new(false));
        let c2 = cancel.clone();
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(400));
            c2.store(true, Ordering::SeqCst);
        });
        let (o, _) = exec(&[&py, "-c", "import time; time.sleep(30)"], &SandboxPolicy::default(), &cancel);
        assert_eq!(o.status, RunStatus::Cancelled);
    }

    #[test]
    fn missing_tool_is_reported() {
        let (o, _) = exec(&["definitely-not-a-real-tool-xyz"], &SandboxPolicy::default(), &AtomicBool::new(false));
        assert_eq!(o.status, RunStatus::SpawnFailed);
        assert!(o.error.unwrap().contains("not found"));
    }
}
