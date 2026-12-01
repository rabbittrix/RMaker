//! Sandboxed build execution with DEMO/MOCK mode for presentations.

use chrono::Utc;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Instant;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;
use tokio::time::{timeout, Duration};

#[derive(Serialize, Deserialize, Clone)]
pub struct SandboxConfig {
    pub mock_mode: bool,
    pub compiler: String,
    pub target_project: String,
    pub timeout_secs: u64,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct BuildLogEvent {
    pub timestamp: String,
    pub level: String,
    pub message: String,
    pub source: String,
}

#[derive(Serialize, Clone)]
pub struct BuildResult {
    pub success: bool,
    pub duration_ms: u64,
    pub warnings: u32,
    pub errors: u32,
    pub binary_hash: Option<String>,
}

fn now() -> String {
    Utc::now().to_rfc3339()
}

/// Reads `MOCK_MODE` from the environment (`true` / `1` / `yes` forces mock; `false` disables).
pub fn mock_mode_from_env() -> Option<bool> {
    match std::env::var("MOCK_MODE")
        .ok()?
        .to_ascii_lowercase()
        .as_str()
    {
        "1" | "true" | "yes" | "on" => Some(true),
        "0" | "false" | "no" | "off" => Some(false),
        _ => None,
    }
}

pub fn effective_mock_mode(config: &SandboxConfig) -> bool {
    mock_mode_from_env().unwrap_or(config.mock_mode)
}

#[tauri::command]
pub fn is_mock_mode_enabled() -> bool {
    mock_mode_from_env().unwrap_or(false)
}

fn emit_log(app: &AppHandle, event: BuildLogEvent) -> Result<(), String> {
    app.emit("build_log", event)
        .map_err(|e| format!("failed to emit build_log: {e}"))
}

fn count_issue(level: &str, message: &str, warnings: &mut u32, errors: &mut u32) {
    let lower = message.to_ascii_lowercase();
    match level {
        "warning" => *warnings += 1,
        "error" => *errors += 1,
        _ => {
            if lower.contains("warning:") {
                *warnings += 1;
            }
            if lower.contains("error:") {
                *errors += 1;
            }
        }
    }
}

async fn stream_pipe(
    app: AppHandle,
    reader: impl tokio::io::AsyncRead + Unpin,
    source: &'static str,
    default_level: &'static str,
) -> (u32, u32) {
    let mut warnings = 0u32;
    let mut errors = 0u32;
    let mut lines = BufReader::new(reader).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        let level = if line.to_ascii_lowercase().contains("error:") {
            "error"
        } else if line.to_ascii_lowercase().contains("warning:") {
            "warning"
        } else {
            default_level
        };
        count_issue(level, &line, &mut warnings, &mut errors);
        let _ = emit_log(
            &app,
            BuildLogEvent {
                timestamp: now(),
                level: level.to_string(),
                message: line,
                source: source.to_string(),
            },
        );
    }
    (warnings, errors)
}

fn resolve_real_invocation(config: &SandboxConfig) -> Result<(String, Vec<String>, PathBuf), String> {
    let target = PathBuf::from(&config.target_project);
    if !target.exists() && config.target_project != "." {
        return Err(format!(
            "target project not found: {}",
            config.target_project
        ));
    }

    let (program, args, cwd) = match config.compiler.as_str() {
        "rustc" => {
            let cwd = if target.is_dir() {
                target
            } else {
                target
                    .parent()
                    .map(PathBuf::from)
                    .unwrap_or_else(|| PathBuf::from("."))
            };
            (
                "cargo".to_string(),
                vec!["build".to_string()],
                cwd,
            )
        }
        "gcc" => (
            config.compiler.clone(),
            vec!["--version".to_string()],
            if target.is_dir() {
                target
            } else {
                PathBuf::from(".")
            },
        ),
        "clang" => (
            config.compiler.clone(),
            vec!["--version".to_string()],
            if target.is_dir() {
                target
            } else {
                PathBuf::from(".")
            },
        ),
        other => (
            other.to_string(),
            vec!["--version".to_string()],
            PathBuf::from("."),
        ),
    };

    Ok((program, args, cwd))
}

#[tauri::command]
pub async fn execute_build(
    app: AppHandle,
    config: SandboxConfig,
) -> Result<BuildResult, String> {
    if effective_mock_mode(&config) {
        run_mock_build(&app, &config).await
    } else {
        run_real_build(&app, &config).await
    }
}

async fn run_mock_build(app: &AppHandle, config: &SandboxConfig) -> Result<BuildResult, String> {
    let started = Instant::now();
    let scenarios = get_mock_scenarios(&config.compiler);
    let mut warnings = 0u32;
    let mut errors = 0u32;

    for event in scenarios {
        count_issue(&event.level, &event.message, &mut warnings, &mut errors);
        emit_log(app, event)?;
        tokio::time::sleep(Duration::from_millis(300)).await;
    }

    let digest = Sha256::digest(
        format!("mock:{}:{}", config.compiler, config.target_project).as_bytes(),
    );
    let hash = format!("sha256:{}", hex::encode(digest));

    let result = BuildResult {
        success: true,
        duration_ms: started.elapsed().as_millis() as u64,
        warnings,
        errors,
        binary_hash: Some(hash),
    };

    let _ = app.emit("build_result", result.clone());
    Ok(result)
}

async fn run_real_build(app: &AppHandle, config: &SandboxConfig) -> Result<BuildResult, String> {
    let started = Instant::now();
    let (program, args, cwd) = resolve_real_invocation(config)?;
    let timeout_dur = Duration::from_secs(config.timeout_secs.max(1));

    let mut cmd = Command::new(&program);
    cmd.args(&args).current_dir(&cwd);
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("failed to spawn {program}: {e}"))?;

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    let app_stdout = app.clone();
    let app_stderr = app.clone();

    let stdout_task = async move {
        if let Some(out) = stdout {
            stream_pipe(app_stdout, out, "compiler", "info").await
        } else {
            (0, 0)
        }
    };

    let stderr_task = async move {
        if let Some(err) = stderr {
            stream_pipe(app_stderr, err, "compiler", "warning").await
        } else {
            (0, 0)
        }
    };

    match timeout(
        timeout_dur,
        async { tokio::join!(stdout_task, stderr_task, child.wait()) },
    )
    .await
    {
        Ok(((w1, e1), (w2, e2), status)) => {
            let status = status.map_err(|e| format!("process wait failed: {e}"))?;
            let success = status.success();
            let duration_ms = started.elapsed().as_millis() as u64;
            let warnings = w1 + w2;
            let errors = if success { e1 + e2 } else { (e1 + e2).max(1) };
            let result = BuildResult {
                success,
                duration_ms,
                warnings,
                errors,
                binary_hash: None,
            };
            let _ = app.emit("build_result", result.clone());
            Ok(result)
        }
        Err(_) => Err(format!(
            "build timed out after {} seconds",
            config.timeout_secs
        )),
    }
}

fn get_mock_scenarios(compiler: &str) -> Vec<BuildLogEvent> {
    match compiler {
        "gcc" => vec![
            BuildLogEvent {
                timestamp: now(),
                level: "info".into(),
                message: "gcc (GCC) 13.2.0 - Starting compilation...".into(),
                source: "compiler".into(),
            },
            BuildLogEvent {
                timestamp: now(),
                level: "info".into(),
                message: "Compiling src/main.c -> obj/main.o".into(),
                source: "compiler".into(),
            },
            BuildLogEvent {
                timestamp: now(),
                level: "warning".into(),
                message: "src/utils.c:42:5: warning: implicit declaration of function 'foo'".into(),
                source: "compiler".into(),
            },
            BuildLogEvent {
                timestamp: now(),
                level: "info".into(),
                message: "Linking obj/main.o obj/utils.o -> bin/app".into(),
                source: "linker".into(),
            },
            BuildLogEvent {
                timestamp: now(),
                level: "success".into(),
                message: "Build completed successfully in 2.847s".into(),
                source: "sandbox".into(),
            },
        ],
        "clang" => vec![
            BuildLogEvent {
                timestamp: now(),
                level: "info".into(),
                message: "clang version 17.0.1 - Target: x86_64-pc-windows-msvc".into(),
                source: "compiler".into(),
            },
            BuildLogEvent {
                timestamp: now(),
                level: "info".into(),
                message: "Parsing AST for src/main.cpp...".into(),
                source: "compiler".into(),
            },
            BuildLogEvent {
                timestamp: now(),
                level: "warning".into(),
                message: "src/parser.cpp:128:10: warning: unused variable 'temp' [-Wunused-variable]".into(),
                source: "compiler".into(),
            },
            BuildLogEvent {
                timestamp: now(),
                level: "info".into(),
                message: "Running optimization passes (O2)...".into(),
                source: "compiler".into(),
            },
            BuildLogEvent {
                timestamp: now(),
                level: "success".into(),
                message: "Build completed successfully in 1.923s".into(),
                source: "sandbox".into(),
            },
        ],
        "rustc" => vec![
            BuildLogEvent {
                timestamp: now(),
                level: "info".into(),
                message: format!("rustc 1.75.0 - Compiling rmake v{}", env!("CARGO_PKG_VERSION")),
                source: "compiler".into(),
            },
            BuildLogEvent {
                timestamp: now(),
                level: "info".into(),
                message: "Compiling serde v1.0.193".into(),
                source: "compiler".into(),
            },
            BuildLogEvent {
                timestamp: now(),
                level: "info".into(),
                message: "Compiling tokio v1.35.1".into(),
                source: "compiler".into(),
            },
            BuildLogEvent {
                timestamp: now(),
                level: "warning".into(),
                message: "warning: unused import: `std::io::Read` --> src/main.rs:5:5".into(),
                source: "compiler".into(),
            },
            BuildLogEvent {
                timestamp: now(),
                level: "success".into(),
                message: "Finished dev [unoptimized + debuginfo] target(s) in 3.142s".into(),
                source: "compiler".into(),
            },
        ],
        _ => vec![BuildLogEvent {
            timestamp: now(),
            level: "error".into(),
            message: format!("unsupported mock compiler: {compiler}"),
            source: "sandbox".into(),
        }],
    }
}
