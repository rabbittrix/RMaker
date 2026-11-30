//! Run a single `cmake` / `ctest` / `cpack` command line on behalf of the UI.
//!
//! The UI offers a command reference and a runner. The runner is deliberately narrow: only these
//! three programs, resolved from PATH (no paths, no shells, no pipes), executed through the same
//! sandbox runner as pipelines (scrubbed environment, timeout, output cap).

use crate::sandbox::{self, CommandSpec, RunStatus, SandboxPolicy, Stream};
use serde::Serialize;
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::atomic::AtomicBool;

pub const ALLOWED_PROGRAMS: [&str; 3] = ["cmake", "ctest", "cpack"];

#[derive(Clone, Debug, Serialize)]
pub struct ToolRun {
    pub argv: Vec<String>,
    /// `exited` | `timed_out` | `output_limit` | `spawn_failed` | `cancelled`
    pub status: String,
    pub exit_code: Option<i32>,
    pub duration_ms: u64,
    pub output: String,
}

/// Split with shell-style quoting and check the program. Never executes anything.
pub fn parse_command(command: &str) -> Result<Vec<String>, String> {
    let argv = shell_words::split(command).map_err(|e| format!("cannot parse command: {e}"))?;
    let Some(program) = argv.first() else {
        return Err("empty command".into());
    };
    if program.contains('/') || program.contains('\\') || program.contains(':') {
        return Err("use the bare program name (cmake, ctest or cpack), not a path".into());
    }
    if !ALLOWED_PROGRAMS.contains(&program.to_ascii_lowercase().as_str()) {
        return Err(format!(
            "only {} can be run from here (got '{program}')",
            ALLOWED_PROGRAMS.join(", ")
        ));
    }
    // Unresolved template placeholders such as <target> would be passed to CMake literally.
    if let Some(bad) = argv.iter().find(|a| a.contains('<') && a.contains('>')) {
        return Err(format!("fill in the placeholder first: {bad}"));
    }
    Ok(argv)
}

pub fn run(command: &str, cwd: &Path, timeout_secs: u64) -> Result<ToolRun, String> {
    let argv = parse_command(command)?;
    if !cwd.is_dir() {
        return Err(format!("working directory does not exist: {}", cwd.display()));
    }
    let policy = SandboxPolicy { timeout_secs, max_output_bytes: 2 * 1024 * 1024, ..SandboxPolicy::default() };
    let spec = CommandSpec { argv: argv.clone(), cwd: cwd.to_path_buf(), env: BTreeMap::new(), timeout_secs: Some(timeout_secs) };
    let cancel = AtomicBool::new(false);
    let mut output = String::new();
    // stdout and stderr are interleaved in arrival order, like a terminal would show them.
    let outcome = sandbox::run(&spec, &policy, cwd, &cancel, &mut |_stream: Stream, line| {
        output.push_str(line);
        output.push('\n');
    });
    if let Some(e) = &outcome.error {
        output.push_str(&format!("RMAKE: {e}\n"));
    }
    let status = match outcome.status {
        RunStatus::Exited => "exited",
        RunStatus::TimedOut => "timed_out",
        RunStatus::Cancelled => "cancelled",
        RunStatus::OutputLimit => "output_limit",
        RunStatus::SpawnFailed => "spawn_failed",
    };
    Ok(ToolRun { argv, status: status.into(), exit_code: outcome.exit_code, duration_ms: outcome.duration_ms, output })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_the_three_programs_and_quotes() {
        assert_eq!(parse_command("cmake --version").unwrap(), vec!["cmake", "--version"]);
        assert_eq!(
            parse_command(r#"cmake -S . -B build "-DCMAKE_CXX_FLAGS=-O2 -Wall""#).unwrap().last().unwrap(),
            "-DCMAKE_CXX_FLAGS=-O2 -Wall"
        );
        assert!(parse_command("ctest -N").is_ok());
        assert!(parse_command("CPACK --version").is_ok());
    }

    #[test]
    fn rejects_everything_else() {
        for bad in ["rm -rf /", "python -c 1", "./cmake", "C:/x/cmake.exe --version", "/usr/bin/cmake", "", "   ", "cmakeX"] {
            assert!(parse_command(bad).is_err(), "{bad:?} must be rejected");
        }
    }

    #[test]
    fn shell_metacharacters_are_just_arguments() {
        // No shell is involved, so these never chain a second command.
        let argv = parse_command("cmake --version ; rm -rf x && echo hi | cat").unwrap();
        assert_eq!(argv[0], "cmake");
        assert!(argv.contains(&";".to_string()));
    }

    #[test]
    fn unresolved_placeholders_are_refused() {
        let e = parse_command("cmake --build build --target <target>").unwrap_err();
        assert!(e.contains("placeholder"), "{e}");
        // A lone '<' or '>' (for example in a regex) is not a placeholder.
        assert!(parse_command("ctest -R a<b").is_ok());
    }

    #[test]
    fn unbalanced_quotes_are_an_error() {
        assert!(parse_command("cmake \"unterminated").is_err());
    }

    #[test]
    fn runs_cmake_version_when_installed() {
        if which::which("cmake").is_err() {
            return;
        }
        let r = run("cmake --version", &std::env::current_dir().unwrap(), 30).unwrap();
        assert_eq!(r.status, "exited");
        assert_eq!(r.exit_code, Some(0));
        assert!(r.output.starts_with("cmake version"), "{}", r.output);
    }

    #[test]
    fn nonzero_exit_is_reported_not_hidden() {
        if which::which("cmake").is_err() {
            return;
        }
        let r = run("cmake --definitely-not-a-flag", &std::env::current_dir().unwrap(), 30).unwrap();
        assert_ne!(r.exit_code, Some(0));
    }

    #[test]
    fn missing_working_directory_is_an_error() {
        assert!(run("cmake --version", Path::new("/no/such/dir/rmake"), 5).is_err());
    }
}
