//! Pipeline engine: stages -> reproducibility -> artifacts -> gates -> verdict.
//!
//! A pipeline is described by `rmake.pipeline.json` next to the project. Commands are argv
//! arrays (never shell strings) with `{src} {build} {dist} {version} {out}` placeholders.

use crate::sandbox::{self, CommandSpec, RunStatus, SandboxPolicy, Stream};
use crate::toolchain::{self, ToolInfo};
use crate::triage::{self, TriageReport};
use crate::util::{self, fwd, hash_tree, sha256_file};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

pub const DEFAULT_PIPELINE_FILE: &str = "rmake.pipeline.json";

// ---------------------------------------------------------------------------- configuration

#[derive(Clone, Debug, Deserialize)]
pub struct PipelineConfig {
    pub name: String,
    #[serde(default)]
    pub version_file: Option<String>,
    #[serde(default)]
    pub sandbox: SandboxPolicy,
    pub stages: Vec<StageConfig>,
    #[serde(default)]
    pub reproducibility: Vec<ReproConfig>,
    #[serde(default)]
    pub gates: Vec<GateConfig>,
    #[serde(default)]
    pub artifacts: Vec<String>,
    /// Minimum tool versions (`{"cmake": "3.20"}`), checked by `rmake-ci doctor`.
    #[serde(default)]
    pub min_versions: BTreeMap<String, String>,
    /// Fast pre-push subset + optional AI fix agent. See `preflight`.
    #[serde(default)]
    pub preflight: Option<crate::preflight::PreflightConfig>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct StageConfig {
    pub id: String,
    pub name: String,
    pub run: Vec<String>,
    #[serde(default)]
    pub requires: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    #[serde(default)]
    pub timeout_secs: Option<u64>,
    #[serde(default)]
    pub continue_on_failure: bool,
}

#[derive(Clone, Debug, Deserialize)]
pub struct ReproConfig {
    pub id: String,
    pub name: String,
    /// Must write all outputs under `{out}`.
    pub command: Vec<String>,
    #[serde(default)]
    pub requires: Vec<String>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct GateConfig {
    pub id: String,
    /// `stages_passed` | `log_absent` | `reproducible` | `artifacts_min` | `max_duration_secs`
    pub kind: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub stages: Vec<String>,
    #[serde(default)]
    pub ids: Vec<String>,
    #[serde(default)]
    pub pattern: Option<String>,
    #[serde(default)]
    pub value: Option<u64>,
}

// ---------------------------------------------------------------------------- results

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StageStatus {
    Passed,
    Failed,
    TimedOut,
    Cancelled,
    Skipped,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct StageResult {
    pub id: String,
    pub name: String,
    pub status: StageStatus,
    pub exit_code: Option<i32>,
    pub duration_ms: u64,
    pub command: Vec<String>,
    pub log_file: Option<String>,
    pub log_tail: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ReproResult {
    pub id: String,
    pub name: String,
    /// `identical` | `different` | `failed` | `skipped`
    pub status: String,
    pub files: usize,
    pub mismatches: Vec<String>,
    pub hashes: BTreeMap<String, String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct GateResult {
    pub id: String,
    pub description: String,
    pub passed: bool,
    pub detail: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ArtifactInfo {
    pub name: String,
    pub path: String,
    pub size: u64,
    pub sha256: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct StageTriage {
    pub stage: String,
    pub report: TriageReport,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Report {
    pub run_id: String,
    pub pipeline: String,
    pub project: String,
    pub version: String,
    pub git_commit: Option<String>,
    pub git_dirty: Option<bool>,
    pub host: String,
    pub started_utc: String,
    pub duration_ms: u64,
    /// `READY` | `NOT_READY` | `PARTIAL` | `CANCELLED`
    pub verdict: String,
    pub stages: Vec<StageResult>,
    pub reproducibility: Vec<ReproResult>,
    pub gates: Vec<GateResult>,
    pub artifacts: Vec<ArtifactInfo>,
    pub toolchain: Vec<ToolInfo>,
    pub triage: Vec<StageTriage>,
    pub run_dir: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct StageBrief {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Event {
    RunStarted { run_id: String, pipeline: String, version: String, stages: Vec<StageBrief>, repro: Vec<StageBrief> },
    StageStarted { id: String },
    Log { stage: String, stream: Stream, line: String },
    StageFinished { result: StageResult },
    ReproFinished { result: ReproResult },
    GateEvaluated { result: GateResult },
    RunFinished { report: Box<Report> },
}

#[derive(Clone, Debug, Default)]
pub struct RunOptions {
    pub project: PathBuf,
    pub pipeline_file: Option<PathBuf>,
    pub only: Vec<String>,
    pub extra_env: BTreeMap<String, String>,
    pub clean: bool,
}

pub fn load_config(project: &Path, file: Option<&Path>) -> Result<PipelineConfig, String> {
    let path = file.map(Path::to_path_buf).unwrap_or_else(|| project.join(DEFAULT_PIPELINE_FILE));
    let text = fs::read_to_string(&path).map_err(|e| format!("cannot read {}: {e}", path.display()))?;
    let cfg: PipelineConfig = serde_json::from_str(&text).map_err(|e| format!("invalid {}: {e}", path.display()))?;
    validate(&cfg)?;
    Ok(cfg)
}

fn validate(cfg: &PipelineConfig) -> Result<(), String> {
    let mut seen = BTreeSet::new();
    for s in &cfg.stages {
        if s.run.is_empty() {
            return Err(format!("stage '{}' has an empty command", s.id));
        }
        if !seen.insert(s.id.clone()) {
            return Err(format!("duplicate stage id '{}'", s.id));
        }
    }
    for r in &cfg.reproducibility {
        if r.command.is_empty() || !r.command.iter().any(|a| a.contains("{out}")) {
            return Err(format!("reproducibility check '{}' must use the {{out}} placeholder", r.id));
        }
    }
    for g in &cfg.gates {
        match g.kind.as_str() {
            "stages_passed" | "log_absent" => {
                for s in &g.stages {
                    if !seen.contains(s) {
                        return Err(format!("gate '{}' references unknown stage '{}'", g.id, s));
                    }
                }
                if g.kind == "log_absent" {
                    let p = g.pattern.as_deref().ok_or_else(|| format!("gate '{}' needs a pattern", g.id))?;
                    Regex::new(p).map_err(|e| format!("gate '{}': bad pattern: {e}", g.id))?;
                }
            }
            "reproducible" | "artifacts_min" | "max_duration_secs" => {}
            other => return Err(format!("gate '{}' has unknown kind '{}'", g.id, other)),
        }
    }
    if let Some(pf) = &cfg.preflight {
        pf.validate(&seen)?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------- helpers

struct Paths {
    work: PathBuf,
    build: PathBuf,
    dist: PathBuf,
}

pub(crate) fn substitute(args: &[String], vars: &[(&str, String)]) -> Vec<String> {
    args.iter()
        .map(|a| {
            let mut s = a.clone();
            for (k, v) in vars {
                s = s.replace(&format!("{{{k}}}"), v);
            }
            s
        })
        .collect()
}

fn git_output(project: &Path, args: &[&str]) -> Option<String> {
    let argv: Vec<String> = std::iter::once("git".to_string()).chain(args.iter().map(|s| s.to_string())).collect();
    let (o, text) = sandbox::run_capture(&argv, project, 20);
    if o.success() { Some(text.trim().to_string()) } else { None }
}

fn tail(lines: &[String], n: usize) -> Vec<String> {
    lines[lines.len().saturating_sub(n)..].to_vec()
}

fn run_stage_command(
    argv: Vec<String>,
    env: BTreeMap<String, String>,
    cwd: &Path,
    timeout: Option<u64>,
    policy: &SandboxPolicy,
    project: &Path,
    cancel: &AtomicBool,
    log_path: &Path,
    stage_id: &str,
    emit: &mut dyn FnMut(Event),
) -> (sandbox::Outcome, Vec<String>) {
    let spec = CommandSpec { argv: argv.clone(), cwd: cwd.to_path_buf(), env, timeout_secs: timeout };
    let mut log = fs::File::create(log_path).ok();
    let mut keep: Vec<String> = Vec::new();
    let header = format!("$ {}", argv.join(" "));
    if let Some(f) = log.as_mut() {
        let _ = writeln!(f, "{header}");
    }
    emit(Event::Log { stage: stage_id.into(), stream: Stream::Stdout, line: header });
    let outcome = sandbox::run(&spec, policy, project, cancel, &mut |stream, line| {
        if let Some(f) = log.as_mut() {
            let _ = writeln!(f, "{line}");
        }
        keep.push(line.to_string());
        if keep.len() > 400 {
            keep.drain(..200);
        }
        emit(Event::Log { stage: stage_id.into(), stream, line: line.to_string() });
    });
    if let Some(msg) = &outcome.error {
        let line = format!("RMAKE: {msg}");
        if let Some(f) = log.as_mut() {
            let _ = writeln!(f, "{line}");
        }
        keep.push(line.clone());
        emit(Event::Log { stage: stage_id.into(), stream: Stream::Stderr, line });
    }
    (outcome, keep)
}

fn missing_tools(requires: &[String]) -> Vec<String> {
    requires.iter().filter(|t| !toolchain::probe_named(t).found).cloned().collect()
}

// ---------------------------------------------------------------------------- the run

pub fn run_pipeline(
    opts: &RunOptions,
    cancel: &AtomicBool,
    emit: &mut dyn FnMut(Event),
) -> Result<Report, String> {
    let project = std::path::absolute(&opts.project).map_err(|e| format!("bad project path: {e}"))?;
    if !project.is_dir() {
        return Err(format!("project directory does not exist: {}", project.display()));
    }
    let cfg = load_config(&project, opts.pipeline_file.as_deref())?;
    let partial = !opts.only.is_empty();
    for id in &opts.only {
        if !cfg.stages.iter().any(|s| &s.id == id) {
            return Err(format!("unknown stage '{id}'"));
        }
    }

    let version = cfg
        .version_file
        .as_ref()
        .and_then(|f| fs::read_to_string(project.join(f)).ok())
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|| "0.0.0".into());

    let started = util::now_unix();
    let clock = std::time::Instant::now();
    let run_id = format!("run-{}", util::stamp(started));
    let work = project.join(".rmake");
    let paths = Paths { build: work.join("build"), dist: work.join("dist"), work: work.clone() };
    let run_dir = paths.work.join("runs").join(&run_id);
    if opts.clean {
        let _ = fs::remove_dir_all(&paths.build);
        let _ = fs::remove_dir_all(&paths.dist);
        let _ = fs::remove_dir_all(paths.work.join("repro"));
    }
    for d in [&paths.build, &paths.dist, &run_dir] {
        fs::create_dir_all(d).map_err(|e| format!("cannot create {}: {e}", d.display()))?;
    }

    let docker = cfg.sandbox.mode == "docker";
    let (v_src, v_build, v_dist) = if docker {
        ("/work".to_string(), "/work/.rmake/build".to_string(), "/work/.rmake/dist".to_string())
    } else {
        (fwd(&project), fwd(&paths.build), fwd(&paths.dist))
    };
    let vars: Vec<(&str, String)> = vec![("src", v_src), ("build", v_build), ("dist", v_dist), ("version", version.clone())];

    let git_commit = git_output(&project, &["rev-parse", "--short", "HEAD"]);
    let git_dirty = git_output(&project, &["status", "--porcelain", "--", "."]).map(|s| !s.is_empty());

    let selected: Vec<&StageConfig> = cfg.stages.iter().filter(|s| !partial || opts.only.contains(&s.id)).collect();
    emit(Event::RunStarted {
        run_id: run_id.clone(),
        pipeline: cfg.name.clone(),
        version: version.clone(),
        stages: selected.iter().map(|s| StageBrief { id: s.id.clone(), name: s.name.clone() }).collect(),
        repro: if partial { vec![] } else { cfg.reproducibility.iter().map(|r| StageBrief { id: format!("repro:{}", r.id), name: r.name.clone() }).collect() },
    });

    // Toolchain provenance: every tool the pipeline declares it needs, with version and hash.
    let mut tool_names: BTreeSet<String> = BTreeSet::new();
    for s in &selected {
        tool_names.extend(s.requires.iter().cloned());
    }
    if !partial {
        for r in &cfg.reproducibility {
            tool_names.extend(r.requires.iter().cloned());
        }
    }
    let toolchain: Vec<ToolInfo> = tool_names.iter().map(|n| toolchain::probe_named(n)).collect();

    // ---- stages
    let mut stages: Vec<StageResult> = Vec::new();
    let mut halted = false;
    let mut cancelled = false;
    for s in &selected {
        let argv = substitute(&s.run, &vars);
        let log_path = run_dir.join(format!("{}.log", s.id));
        let mut result = StageResult {
            id: s.id.clone(),
            name: s.name.clone(),
            status: StageStatus::Skipped,
            exit_code: None,
            duration_ms: 0,
            command: argv.clone(),
            log_file: None,
            log_tail: vec![],
        };
        if halted || cancelled {
            emit(Event::StageFinished { result: result.clone() });
            stages.push(result);
            continue;
        }
        emit(Event::StageStarted { id: s.id.clone() });
        let missing = missing_tools(&s.requires);
        if !missing.is_empty() {
            let lines: Vec<String> = missing.iter().map(|m| format!("RMAKE: required tool not found: {m}")).collect();
            let _ = fs::write(&log_path, lines.join("\n") + "\n");
            for l in &lines {
                emit(Event::Log { stage: s.id.clone(), stream: Stream::Stderr, line: l.clone() });
            }
            result.status = StageStatus::Failed;
            result.log_file = Some(fwd(&log_path));
            result.log_tail = lines;
            halted = !s.continue_on_failure;
            emit(Event::StageFinished { result: result.clone() });
            stages.push(result);
            continue;
        }
        let mut env = opts.extra_env.clone();
        env.extend(s.env.clone());
        let env = env
            .into_iter()
            .map(|(k, v)| (k, substitute(&[v], &vars).remove(0)))
            .collect();
        let (outcome, keep) =
            run_stage_command(argv, env, &project, s.timeout_secs, &cfg.sandbox, &project, cancel, &log_path, &s.id, emit);
        result.duration_ms = outcome.duration_ms;
        result.exit_code = outcome.exit_code;
        result.log_file = Some(fwd(&log_path));
        result.log_tail = tail(&keep, 60);
        result.status = match outcome.status {
            RunStatus::Exited if outcome.exit_code == Some(0) => StageStatus::Passed,
            RunStatus::TimedOut => StageStatus::TimedOut,
            RunStatus::Cancelled => {
                cancelled = true;
                StageStatus::Cancelled
            }
            _ => StageStatus::Failed,
        };
        if result.status != StageStatus::Passed && !s.continue_on_failure {
            halted = true;
        }
        emit(Event::StageFinished { result: result.clone() });
        stages.push(result);
    }

    // ---- reproducibility: build twice, perturb the environment, compare every byte
    let mut repro: Vec<ReproResult> = Vec::new();
    if !partial {
        for r in &cfg.reproducibility {
            let result = if halted || cancelled {
                ReproResult { id: r.id.clone(), name: r.name.clone(), status: "skipped".into(), files: 0, mismatches: vec![], hashes: BTreeMap::new() }
            } else {
                run_repro(r, &cfg, &project, &paths, &vars, &run_dir, cancel, emit)
            };
            emit(Event::ReproFinished { result: result.clone() });
            repro.push(result);
        }
    }

    // ---- artifacts
    let mut artifacts: Vec<ArtifactInfo> = Vec::new();
    if !halted && !cancelled {
        for pat in &cfg.artifacts {
            let pat = substitute(&[pat.clone()], &vars).remove(0);
            let pat = if docker { pat.replacen("/work", &fwd(&project), 1) } else { pat };
            for p in util::expand_glob(&pat) {
                if let (Ok(meta), Ok(hash)) = (fs::metadata(&p), sha256_file(&p)) {
                    artifacts.push(ArtifactInfo {
                        name: p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
                        path: fwd(&p),
                        size: meta.len(),
                        sha256: hash,
                    });
                }
            }
        }
    }

    // ---- gates
    let total_ms = clock.elapsed().as_millis() as u64;
    let mut gates: Vec<GateResult> = Vec::new();
    if !partial {
        for g in &cfg.gates {
            let result = eval_gate(g, &stages, &repro, &artifacts, &run_dir, total_ms);
            emit(Event::GateEvaluated { result: result.clone() });
            gates.push(result);
        }
    }

    // ---- triage every non-passing stage
    let mut triage_reports: Vec<StageTriage> = Vec::new();
    for s in stages.iter().filter(|s| matches!(s.status, StageStatus::Failed | StageStatus::TimedOut)) {
        if let Some(lf) = &s.log_file {
            if let Ok(text) = fs::read_to_string(lf) {
                triage_reports.push(StageTriage { stage: s.id.clone(), report: triage::triage(&text) });
            }
        }
    }
    for r in repro.iter().filter(|r| r.status == "different" || r.status == "failed") {
        let log = run_dir.join(format!("repro-{}.log", r.id));
        if let Ok(text) = fs::read_to_string(&log) {
            triage_reports.push(StageTriage { stage: format!("repro:{}", r.id), report: triage::triage(&text) });
        }
    }

    let any_stage_bad = stages.iter().any(|s| matches!(s.status, StageStatus::Failed | StageStatus::TimedOut | StageStatus::Cancelled));
    let verdict = if cancelled {
        "CANCELLED"
    } else if partial {
        if any_stage_bad { "NOT_READY" } else { "PARTIAL" }
    } else if any_stage_bad || gates.iter().any(|g| !g.passed) || repro.iter().any(|r| r.status != "identical") || stages.iter().any(|s| s.status == StageStatus::Skipped) {
        "NOT_READY"
    } else {
        "READY"
    };

    let report = Report {
        run_id,
        pipeline: cfg.name.clone(),
        project: fwd(&project),
        version,
        git_commit,
        git_dirty,
        host: format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH),
        started_utc: util::format_utc(started),
        duration_ms: total_ms,
        verdict: verdict.into(),
        stages,
        reproducibility: repro,
        gates,
        artifacts,
        toolchain,
        triage: triage_reports,
        run_dir: fwd(&run_dir),
    };
    let json = serde_json::to_string_pretty(&report).map_err(|e| e.to_string())?;
    fs::write(run_dir.join("report.json"), json).map_err(|e| format!("cannot write report: {e}"))?;
    emit(Event::RunFinished { report: Box::new(report.clone()) });
    Ok(report)
}

#[allow(clippy::too_many_arguments)]
fn run_repro(
    r: &ReproConfig,
    cfg: &PipelineConfig,
    project: &Path,
    paths: &Paths,
    vars: &[(&str, String)],
    run_dir: &Path,
    cancel: &AtomicBool,
    emit: &mut dyn FnMut(Event),
) -> ReproResult {
    let stage_id = format!("repro:{}", r.id);
    let log_path = run_dir.join(format!("repro-{}.log", r.id));
    let fail = |msg: String, emit: &mut dyn FnMut(Event)| {
        let _ = fs::write(&log_path, format!("{msg}\n"));
        emit(Event::Log { stage: stage_id.clone(), stream: Stream::Stderr, line: msg });
        ReproResult { id: r.id.clone(), name: r.name.clone(), status: "failed".into(), files: 0, mismatches: vec![], hashes: BTreeMap::new() }
    };
    let missing = missing_tools(&r.requires);
    if let Some(m) = missing.first() {
        return fail(format!("RMAKE: required tool not found: {m}"), emit);
    }
    emit(Event::StageStarted { id: stage_id.clone() });

    // Two builds that differ in working directory, time zone, hash seed and locale.
    let variants = [("a", "UTC", "1", "C"), ("b", "Asia/Tokyo", "4242", "C.UTF-8")];
    let mut trees: Vec<BTreeMap<String, String>> = Vec::new();
    let mut all_log = String::new();
    for (label, tz, seed, lc) in variants {
        let out = paths.work.join("repro").join(&r.id).join(label);
        let cwd = paths.work.join("repro").join(&r.id).join(format!("cwd-{label}"));
        let _ = fs::remove_dir_all(&out);
        if fs::create_dir_all(&out).is_err() || fs::create_dir_all(&cwd).is_err() {
            return fail(format!("RMAKE: cannot create {}", out.display()), emit);
        }
        let mut v: Vec<(&str, String)> = vars.to_vec();
        let out_s = if cfg.sandbox.mode == "docker" {
            format!("/work/.rmake/repro/{}/{}", r.id, label)
        } else {
            fwd(&out)
        };
        v.push(("out", out_s));
        let argv = substitute(&r.command, &v);
        let mut env = BTreeMap::new();
        env.insert("TZ".to_string(), tz.to_string());
        env.insert("PYTHONHASHSEED".to_string(), seed.to_string());
        env.insert("LC_ALL".to_string(), lc.to_string());
        let sub_log = run_dir.join(format!("repro-{}-{}.log", r.id, label));
        let run_cwd = if cfg.sandbox.mode == "docker" { project.to_path_buf() } else { cwd };
        let (outcome, keep) = run_stage_command(argv, env, &run_cwd, None, &cfg.sandbox, project, cancel, &sub_log, &stage_id, emit);
        all_log.push_str(&keep.join("\n"));
        all_log.push('\n');
        if !outcome.success() {
            let msg = format!("RMAKE: reproducibility build '{label}' failed (exit {:?})", outcome.exit_code);
            all_log.push_str(&msg);
            all_log.push('\n');
            let _ = fs::write(&log_path, &all_log);
            emit(Event::Log { stage: stage_id.clone(), stream: Stream::Stderr, line: msg });
            return ReproResult { id: r.id.clone(), name: r.name.clone(), status: "failed".into(), files: 0, mismatches: vec![], hashes: BTreeMap::new() };
        }
        match hash_tree(&out) {
            Ok(t) => trees.push(t),
            Err(e) => return fail(format!("RMAKE: cannot hash outputs: {e}"), emit),
        }
    }

    let (a, b) = (&trees[0], &trees[1]);
    let mut mismatches = Vec::new();
    for key in a.keys().chain(b.keys()).collect::<BTreeSet<_>>() {
        if a.get(key) != b.get(key) {
            let msg = format!("REPRO DIFF id={} file={}", r.id, key);
            all_log.push_str(&msg);
            all_log.push('\n');
            emit(Event::Log { stage: stage_id.clone(), stream: Stream::Stderr, line: msg });
            mismatches.push(key.clone());
        }
    }
    let _ = fs::write(&log_path, &all_log);
    ReproResult {
        id: r.id.clone(),
        name: r.name.clone(),
        status: if mismatches.is_empty() && !a.is_empty() { "identical" } else { "different" }.into(),
        files: a.len(),
        mismatches,
        hashes: a.clone(),
    }
}

pub(crate) fn eval_gate(
    g: &GateConfig,
    stages: &[StageResult],
    repro: &[ReproResult],
    artifacts: &[ArtifactInfo],
    run_dir: &Path,
    total_ms: u64,
) -> GateResult {
    let (passed, detail) = match g.kind.as_str() {
        "stages_passed" => {
            let bad: Vec<String> = g
                .stages
                .iter()
                .filter(|id| stages.iter().find(|s| &s.id == *id).map(|s| s.status != StageStatus::Passed).unwrap_or(true))
                .cloned()
                .collect();
            if bad.is_empty() { (true, format!("{} stage(s) passed", g.stages.len())) } else { (false, format!("not passed: {}", bad.join(", "))) }
        }
        "log_absent" => {
            let re = Regex::new(g.pattern.as_deref().unwrap_or("")).ok();
            let mut hits = Vec::new();
            let mut unreadable = Vec::new();
            for id in &g.stages {
                // Absence of a pattern only counts as evidence if the stage actually ran to the end.
                if stages.iter().find(|s| &s.id == id).map(|s| s.status != StageStatus::Passed).unwrap_or(true) {
                    unreadable.push(format!("{id} (stage did not pass)"));
                    continue;
                }
                match fs::read_to_string(run_dir.join(format!("{id}.log"))) {
                    Ok(text) => {
                        let n = text.lines().filter(|l| re.as_ref().map(|r| r.is_match(l)).unwrap_or(false)).count();
                        if n > 0 {
                            hits.push(format!("{id}: {n}"));
                        }
                    }
                    Err(_) => unreadable.push(id.clone()),
                }
            }
            if !unreadable.is_empty() {
                (false, format!("no usable evidence from: {}", unreadable.join(", ")))
            } else if hits.is_empty() {
                (true, "pattern absent from all logs".into())
            } else {
                (false, format!("pattern found ({})", hits.join(", ")))
            }
        }
        "reproducible" => {
            let relevant: Vec<&ReproResult> = repro.iter().filter(|r| g.ids.is_empty() || g.ids.contains(&r.id)).collect();
            let bad: Vec<String> = relevant.iter().filter(|r| r.status != "identical").map(|r| format!("{} ({})", r.id, r.status)).collect();
            if relevant.is_empty() {
                (false, "no reproducibility checks ran".into())
            } else if bad.is_empty() {
                (true, format!("{} check(s) byte-identical, {} file(s)", relevant.len(), relevant.iter().map(|r| r.files).sum::<usize>()))
            } else {
                (false, format!("not reproducible: {}", bad.join(", ")))
            }
        }
        "artifacts_min" => {
            let min = g.value.unwrap_or(1) as usize;
            (artifacts.len() >= min, format!("{} artifact(s), need at least {min}", artifacts.len()))
        }
        "max_duration_secs" => {
            let max = g.value.unwrap_or(u64::MAX);
            (total_ms / 1000 <= max, format!("{}s of {max}s budget", total_ms / 1000))
        }
        other => (false, format!("unknown gate kind {other}")),
    };
    GateResult { id: g.id.clone(), description: g.description.clone(), passed, detail }
}
