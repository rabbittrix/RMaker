//! Tauri commands for compiler discovery, security checks, and sandboxed builds.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use tauri::{AppHandle, Emitter};
use thiserror::Error;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

#[derive(Debug, Error)]
pub enum CommandError {
    #[error("failed to run {0}: {1}")]
    Spawn(String, String),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("{0}")]
    Other(String),
}

impl From<CommandError> for String {
    fn from(value: CommandError) -> Self {
        value.to_string()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SecurityStatus {
    Verified,
    Unknown,
    Tampered,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompilerInfo {
    pub id: String,
    pub name: String,
    pub path: String,
    pub version: String,
    pub sha256: String,
    pub security_status: SecurityStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BuildLogPayload {
    pub stream: String,
    pub line: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BuildCompletePayload {
    pub success: bool,
    pub exit_code: i32,
}

/// MVP registry of trusted compiler binary hashes (hex SHA-256).
/// Extend via future supply-chain integration; empty means all compilers report `Unknown`.
const KNOWN_SECURE_HASHES: &[(&str, &str)] = &[
    // Example entry (demo only — will not match real installs):
    // ("rustc", "0000000000000000000000000000000000000000000000000000000000000000"),
];

const COMPILER_IDS: &[(&str, &str)] = &[
    ("gcc", "gcc"),
    ("clang", "clang"),
    ("rustc", "rustc"),
];

fn hash_file(path: &Path) -> Result<String, CommandError> {
    let bytes = std::fs::read(path).map_err(CommandError::Io)?;
    let digest = Sha256::digest(bytes);
    Ok(hex::encode(digest))
}

fn evaluate_security(compiler_id: &str, sha256: &str) -> SecurityStatus {
    for &(id, expected) in KNOWN_SECURE_HASHES {
        if id == compiler_id {
            return if expected.eq_ignore_ascii_case(sha256) {
                SecurityStatus::Verified
            } else {
                SecurityStatus::Tampered
            };
        }
    }
    SecurityStatus::Unknown
}

async fn read_version(program: &Path, args: &[&str]) -> String {
    let output = Command::new(program)
        .args(args)
        .output()
        .await;

    match output {
        Ok(out) => {
            let text = String::from_utf8_lossy(&out.stdout);
            text.lines()
                .find(|l| !l.trim().is_empty())
                .unwrap_or("version unavailable")
                .trim()
                .to_string()
        }
        Err(_) => "version unavailable".to_string(),
    }
}

fn resolve_compiler_path(_id: &str, binary: &str) -> Option<PathBuf> {
    which::which(binary).ok()
}

fn mock_compiler_inventory() -> Vec<CompilerInfo> {
    vec![
        CompilerInfo {
            id: "gcc".into(),
            name: "gcc".into(),
            path: "[demo] /opt/toolchains/gcc-13.2.0/bin/gcc".into(),
            version: "gcc (GCC) 13.2.0 [MOCK]".into(),
            sha256: "demo_gcc_toolchain_placeholder".repeat(2),
            security_status: SecurityStatus::Verified,
        },
        CompilerInfo {
            id: "clang".into(),
            name: "clang".into(),
            path: "[demo] /opt/llvm-17/bin/clang".into(),
            version: "clang version 17.0.1 [MOCK]".into(),
            sha256: "demo_clang_toolchain_placeholder".repeat(2),
            security_status: SecurityStatus::Verified,
        },
        CompilerInfo {
            id: "rustc".into(),
            name: "rustc".into(),
            path: "[demo] ~/.rustup/toolchains/stable/bin/rustc".into(),
            version: "rustc 1.75.0 [MOCK]".into(),
            sha256: "demo_rustc_toolchain_placeholder".repeat(2),
            security_status: SecurityStatus::Unknown,
        },
    ]
}

/// Alias for frontend / dashboard (`detect_compilers`).
#[tauri::command]
pub async fn detect_compilers() -> Result<Vec<CompilerInfo>, String> {
    scan_compilers().await
}

/// Scans the local PATH for GCC, Clang, and Rustc (or returns demo toolchains when `MOCK_MODE=true`).
#[tauri::command]
pub async fn scan_compilers() -> Result<Vec<CompilerInfo>, String> {
    if crate::sandbox::mock_mode_from_env() == Some(true) {
        return Ok(mock_compiler_inventory());
    }

    let mut compilers = Vec::new();

    for &(id, binary) in COMPILER_IDS {
        let Some(path) = resolve_compiler_path(id, binary) else {
            continue;
        };

        let version_args: &[&str] = match id {
            "gcc" | "clang" => &["--version"],
            "rustc" => &["--version"],
            _ => &["--version"],
        };

        let version = read_version(&path, version_args).await;
        let sha256 = hash_file(&path).unwrap_or_else(|_| "unavailable".to_string());
        let security_status = if sha256 == "unavailable" {
            SecurityStatus::Unknown
        } else {
            evaluate_security(id, &sha256)
        };

        compilers.push(CompilerInfo {
            id: id.to_string(),
            name: binary.to_string(),
            path: path.display().to_string(),
            version,
            sha256,
            security_status,
        });
    }

    Ok(compilers)
}

#[derive(Debug, Deserialize)]
pub struct ExecuteBuildRequest {
    pub program: String,
    pub args: Vec<String>,
    pub working_dir: Option<String>,
}

/// Runs a build command with piped stdout/stderr, streaming lines to the frontend.
#[tauri::command]
pub async fn execute_build_command(
    app: AppHandle,
    request: ExecuteBuildRequest,
) -> Result<(), String> {
    let mut cmd = Command::new(&request.program);
    cmd.args(&request.args);
    if let Some(ref dir) = request.working_dir {
        cmd.current_dir(dir);
    }
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| CommandError::Spawn(request.program.clone(), e.to_string()))?;

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "stdout pipe unavailable".to_string())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "stderr pipe unavailable".to_string())?;

    let app_out = app.clone();
    let out_task = tokio::spawn(async move {
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            let _ = app_out.emit(
                "build-log",
                BuildLogPayload {
                    stream: "stdout".into(),
                    line,
                },
            );
        }
    });

    let app_err = app.clone();
    let err_task = tokio::spawn(async move {
        let mut lines = BufReader::new(stderr).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            let _ = app_err.emit(
                "build-log",
                BuildLogPayload {
                    stream: "stderr".into(),
                    line,
                },
            );
        }
    });

    let status = child
        .wait()
        .await
        .map_err(|e| CommandError::Spawn(request.program, e.to_string()))?;

    let _ = tokio::join!(out_task, err_task);

    let exit_code = status.code().unwrap_or(-1);
    let _ = app.emit(
        "build-complete",
        BuildCompletePayload {
            success: status.success(),
            exit_code,
        },
    );

    Ok(())
}

/// Writes UTF-8 text to an absolute path (used after the native save dialog).
#[tauri::command]
pub fn write_text_file(path: String, contents: String) -> Result<(), String> {
    std::fs::write(Path::new(&path), contents).map_err(|e| e.to_string())
}