//! Tauri commands for the release & validation cockpit. All real work lives in `rmake-core`;
//! this file only adapts it to IPC (events for streaming, commands for request/response).

use rmake_core::pipeline::{self, Event, Report, RunOptions};
use rmake_core::toolchain::{self, ToolInfo};
use rmake_core::triage::{self, TriageReport};
use rmake_core::release as core_release;
use serde::Serialize;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};

#[derive(Default)]
pub struct PipelineState {
    cancel: Arc<AtomicBool>,
    running: Arc<AtomicBool>,
}

#[derive(Serialize)]
pub struct Brief {
    id: String,
    name: String,
}

#[derive(Serialize)]
pub struct GateBrief {
    id: String,
    description: String,
    kind: String,
}

#[derive(Serialize)]
pub struct PipelinePlan {
    project: String,
    pipeline_file: String,
    name: String,
    version: String,
    sandbox_mode: String,
    timeout_secs: u64,
    stages: Vec<Brief>,
    reproducibility: Vec<Brief>,
    gates: Vec<GateBrief>,
}

fn has_pipeline(dir: &Path) -> bool {
    dir.join(pipeline::DEFAULT_PIPELINE_FILE).is_file()
}

/// Look for the bundled sample project (`tcs/`) near the working directory and the executable.
#[tauri::command]
pub fn default_pipeline_project() -> Option<String> {
    let mut roots: Vec<PathBuf> = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        roots.extend(cwd.ancestors().take(4).map(Path::to_path_buf));
    }
    if let Ok(exe) = std::env::current_exe() {
        roots.extend(exe.ancestors().skip(1).take(6).map(Path::to_path_buf));
    }
    for root in roots {
        for candidate in [root.join("tcs"), root.clone()] {
            if has_pipeline(&candidate) {
                return Some(rmake_core::util::fwd(&candidate));
            }
        }
    }
    None
}

#[tauri::command]
pub fn load_pipeline_plan(project: String, pipeline_file: Option<String>) -> Result<PipelinePlan, String> {
    let project = PathBuf::from(project);
    let file = pipeline_file.map(PathBuf::from);
    let cfg = pipeline::load_config(&project, file.as_deref())?;
    let version = cfg
        .version_file
        .as_ref()
        .and_then(|f| std::fs::read_to_string(project.join(f)).ok())
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|| "0.0.0".into());
    Ok(PipelinePlan {
        pipeline_file: rmake_core::util::fwd(&file.unwrap_or_else(|| project.join(pipeline::DEFAULT_PIPELINE_FILE))),
        project: rmake_core::util::fwd(&project),
        name: cfg.name.clone(),
        version,
        sandbox_mode: cfg.sandbox.mode.clone(),
        timeout_secs: cfg.sandbox.timeout_secs,
        stages: cfg.stages.iter().map(|s| Brief { id: s.id.clone(), name: s.name.clone() }).collect(),
        reproducibility: cfg
            .reproducibility
            .iter()
            .map(|r| Brief { id: format!("repro:{}", r.id), name: r.name.clone() })
            .collect(),
        gates: cfg
            .gates
            .iter()
            .map(|g| GateBrief { id: g.id.clone(), description: g.description.clone(), kind: g.kind.clone() })
            .collect(),
    })
}

/// Run the pipeline on a worker thread, streaming `pipeline-event` to the UI.
#[tauri::command]
pub async fn run_release_pipeline(
    app: AppHandle,
    state: State<'_, PipelineState>,
    project: String,
    pipeline_file: Option<String>,
    only: Option<Vec<String>>,
    env: Option<BTreeMap<String, String>>,
) -> Result<Report, String> {
    if state.running.swap(true, Ordering::SeqCst) {
        return Err("a pipeline is already running".into());
    }
    state.cancel.store(false, Ordering::SeqCst);
    let cancel = state.cancel.clone();
    let running = state.running.clone();
    let opts = RunOptions {
        project: PathBuf::from(project),
        pipeline_file: pipeline_file.map(PathBuf::from),
        only: only.unwrap_or_default(),
        extra_env: env.unwrap_or_default(),
        clean: true,
    };
    let result = tauri::async_runtime::spawn_blocking(move || {
        let mut emit = |ev: Event| {
            let _ = app.emit("pipeline-event", &ev);
        };
        pipeline::run_pipeline(&opts, &cancel, &mut emit)
    })
    .await
    .map_err(|e| format!("pipeline thread failed: {e}"));
    running.store(false, Ordering::SeqCst);
    result?
}

#[tauri::command]
pub fn cancel_release_pipeline(state: State<'_, PipelineState>) -> bool {
    if state.running.load(Ordering::SeqCst) {
        state.cancel.store(true, Ordering::SeqCst);
        true
    } else {
        false
    }
}

/// Assemble the release bundle for a finished run. Refused unless that run's verdict is READY.
#[tauri::command]
pub fn create_release_bundle(run_dir: String) -> Result<String, String> {
    let text = std::fs::read_to_string(Path::new(&run_dir).join("report.json"))
        .map_err(|e| format!("cannot read report.json in {run_dir}: {e}"))?;
    let report: Report = serde_json::from_str(&text).map_err(|e| format!("invalid report.json: {e}"))?;
    let project = PathBuf::from(&report.project);
    let dir = core_release::assemble(&report, &project, &project.join(".rmake").join("dist"))?;
    Ok(rmake_core::util::fwd(&dir))
}

/// Run one `cmake` / `ctest` / `cpack` command line in `cwd` (validated and sandboxed in core).
#[tauri::command]
pub async fn run_cmake_command(
    command: String,
    cwd: Option<String>,
) -> Result<rmake_core::cmake_tools::ToolRun, String> {
    let dir = match cwd.filter(|c| !c.trim().is_empty()) {
        Some(c) => PathBuf::from(c),
        None => std::env::current_dir().map_err(|e| e.to_string())?,
    };
    tauri::async_runtime::spawn_blocking(move || rmake_core::cmake_tools::run(&command, &dir, 600))
        .await
        .map_err(|e| format!("command thread failed: {e}"))?
}

#[tauri::command]
pub fn triage_log(text: String) -> TriageReport {
    triage::triage(&text)
}

#[tauri::command]
pub fn read_text_file(path: String, max_bytes: Option<u64>) -> Result<String, String> {
    use std::io::Read;
    let limit = max_bytes.unwrap_or(2 * 1024 * 1024);
    let file = std::fs::File::open(&path).map_err(|e| format!("cannot open {path}: {e}"))?;
    let mut buf = Vec::new();
    file.take(limit).read_to_end(&mut buf).map_err(|e| e.to_string())?;
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

#[tauri::command]
pub async fn scan_toolchains(sanity: Option<bool>) -> Result<Vec<ToolInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || toolchain::scan(sanity.unwrap_or(false)))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn probe_toolchain(path: String, sanity: Option<bool>) -> Result<ToolInfo, String> {
    tauri::async_runtime::spawn_blocking(move || toolchain::probe(Path::new(&path), sanity.unwrap_or(true)))
        .await
        .map_err(|e| e.to_string())
}
