//! Preflight: run the fast subset of the pipeline *before* code leaves the developer's machine,
//! and optionally ask an external AI agent to propose a fix for what broke.
//!
//! The agent is treated as **untrusted input**, exactly like a patch from a stranger:
//!
//! * it is an external command that reads `request.json` and writes `response.json`
//!   (no network code in this crate; point it at a local or a hosted model as policy allows);
//! * the patch it returns is inspected through `git apply --numstat/--summary` (what git will
//!   *really* touch, not what the header claims) and refused when it touches a protected path
//!   (pipeline file, gates' inputs such as golden files and tests, CI config, ...), changes file
//!   modes, renames, adds binaries or symlinks, deletes files, or is larger than the limits;
//! * it is applied to a scratch copy, which then runs the same stages and the same gates as the
//!   real pipeline; a fix that makes *fewer tests run* is refused ("fixed" by deleting tests);
//! * if the agent edits the working tree directly, the tree is restored and the attempt refused;
//! * nothing touches the real working tree until a human runs `preflight-apply`, which copies
//!   exactly the bytes that were verified (and refuses if the tree changed in the meantime).
//!
//! Limits, stated plainly: `process` mode is not an isolation boundary, so an agent command
//! could still write outside the project; run it in a container if that matters. Prompts and the
//! files included in `context_files` leave the machine when the agent talks to a hosted model.

use crate::pipeline::{self, Event, GateResult, PipelineConfig, Report, RunOptions, StageStatus, StageTriage};
use crate::sandbox::{self, CommandSpec, RunStatus, SandboxPolicy};
use crate::triage::TriageReport;
use crate::util::{self, fwd, sha256_bytes, sha256_file};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::AtomicBool;
use std::time::Instant;

pub const REQUEST_SCHEMA: &str = "rmake.agent.request/1";
pub const RESPONSE_SCHEMA: &str = "rmake.agent.response/1";
pub const HOOK_MARKER: &str = "rmake-preflight-hook";

/// Directories never copied, snapshotted or offered to an agent.
const SKIP_DIRS: &[&str] =
    &[".rmake", ".git", "target", "node_modules", "build", "__pycache__", ".venv", "venv", "dist", ".pytest_cache", ".mypy_cache"];
/// Always protected, whatever the config says.
const ALWAYS_PROTECTED: &[&str] = &[".rmake/**", ".git/**", ".github/**", "rmake.pipeline.json"];
const MAX_RESPONSE_BYTES: u64 = 1 << 20;
const MAX_CONTEXT_FILES: usize = 8;
const MAX_CONTEXT_BYTES: usize = 16 * 1024;
const MAX_DIFF_BYTES: usize = 64 * 1024;

// ---------------------------------------------------------------------------- configuration

#[derive(Clone, Debug, Deserialize)]
#[serde(default)]
pub struct PreflightConfig {
    /// Stage ids that make up the fast pre-push subset (run in pipeline order).
    pub stages: Vec<String>,
    /// Extra protected globs (relative to the project, `/` separators, `**` allowed).
    pub protected: Vec<String>,
    pub max_files: usize,
    pub max_changed_lines: usize,
    /// Agent tries in total (verified or not).
    pub max_attempts: usize,
    /// How many different VERIFIED fixes to collect before stopping (1 = stop at the first).
    /// The engine ranks them and recommends one; the human still chooses what to apply.
    pub candidates: usize,
    pub allow_delete: bool,
    /// Files matching these globs are never sent to the agent as context.
    pub context_exclude: Vec<String>,
    pub agent: Option<AgentConfig>,
}

impl Default for PreflightConfig {
    fn default() -> Self {
        Self {
            stages: Vec::new(),
            protected: Vec::new(),
            max_files: 5,
            max_changed_lines: 200,
            max_attempts: 2,
            candidates: 1,
            allow_delete: false,
            context_exclude: ["**/.env", "**/.env.*", "**/*.pem", "**/*.key", "**/*secret*", "**/id_rsa*", "**/*.pfx"]
                .iter()
                .map(|s| s.to_string())
                .collect(),
            agent: None,
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
pub struct AgentConfig {
    /// argv with `{request}`, `{response}` and `{src}` placeholders. Never a shell string.
    pub command: Vec<String>,
    #[serde(default = "default_agent_timeout")]
    pub timeout_secs: u64,
    /// Host environment variable names the agent may see (API URL / key / model).
    #[serde(default)]
    pub env_passthrough: Vec<String>,
    /// Run the agent automatically when preflight fails (otherwise only with `--agent`).
    #[serde(default)]
    pub auto: bool,
}

fn default_agent_timeout() -> u64 {
    180
}

impl PreflightConfig {
    pub fn validate(&self, known_stages: &BTreeSet<String>) -> Result<(), String> {
        if self.stages.is_empty() {
            return Err("preflight.stages must list at least one stage".into());
        }
        for s in &self.stages {
            if !known_stages.contains(s) {
                return Err(format!("preflight references unknown stage '{s}'"));
            }
        }
        for g in self.protected.iter().chain(self.context_exclude.iter()) {
            glob_regex(g).map_err(|e| format!("preflight glob '{g}': {e}"))?;
        }
        if self.max_files == 0 || self.max_changed_lines == 0 {
            return Err("preflight.max_files and max_changed_lines must be at least 1".into());
        }
        if !(1..=5).contains(&self.max_attempts) {
            return Err("preflight.max_attempts must be between 1 and 5".into());
        }
        if self.candidates == 0 || self.candidates > self.max_attempts {
            return Err("preflight.candidates must be between 1 and max_attempts".into());
        }
        if let Some(a) = &self.agent {
            if a.command.is_empty() {
                return Err("preflight.agent.command is empty".into());
            }
            if !a.command.iter().any(|s| s.contains("{request}")) || !a.command.iter().any(|s| s.contains("{response}")) {
                return Err("preflight.agent.command must contain {request} and {response}".into());
            }
        }
        Ok(())
    }
}

// ---------------------------------------------------------------------------- wire format

#[derive(Clone, Debug, Serialize)]
pub struct ContextFile {
    pub path: String,
    pub content: String,
    pub truncated: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct Constraints {
    pub patch_format: &'static str,
    pub protected: Vec<String>,
    pub max_files: usize,
    pub max_changed_lines: usize,
    pub allow_delete: bool,
    pub rules: Vec<&'static str>,
}

#[derive(Clone, Debug, Serialize)]
pub struct PreviousAttempt {
    pub attempt: usize,
    pub summary: String,
    pub rejected_because: String,
    pub verification_triage: Option<TriageReport>,
}

#[derive(Clone, Debug, Serialize)]
pub struct AgentRequest {
    pub schema: &'static str,
    pub task: &'static str,
    pub attempt: usize,
    pub project: String,
    pub failed_stage: String,
    pub triage: Option<TriageReport>,
    pub log_tail: Vec<String>,
    pub diff: String,
    pub context_files: Vec<ContextFile>,
    pub constraints: Constraints,
    pub previous: Option<PreviousAttempt>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct AgentResponse {
    #[serde(default)]
    pub schema: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub rationale: String,
    /// Unified diff, `-p1` (`a/` `b/`), paths relative to the project root.
    pub patch: String,
}

// ---------------------------------------------------------------------------- report

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PatchFile {
    pub path: String,
    /// `modify` | `create` | `delete`
    pub kind: String,
    pub added: usize,
    pub deleted: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PatchSummary {
    pub files: Vec<PatchFile>,
    pub added: usize,
    pub deleted: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct AttemptRecord {
    pub attempt: usize,
    pub request_sha256: Option<String>,
    pub agent_summary: String,
    pub patch_sha256: Option<String>,
    pub files: Vec<PatchFile>,
    /// Why the attempt was refused (guardrail or failed verification); `None` means accepted.
    pub rejected: Option<String>,
    pub duration_ms: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ProposedFile {
    pub path: String,
    pub kind: String,
    pub sha256: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Proposal {
    pub attempt: usize,
    pub summary: String,
    pub rationale: String,
    pub patch_file: String,
    pub patch_sha256: String,
    pub files: Vec<ProposedFile>,
    /// Directory holding the verified bytes of every changed file.
    pub verified_dir: String,
    /// Digest of the project tree the proposal was made against.
    pub base_digest: String,
    /// Lines added plus deleted by the patch (the main ranking key: smaller is safer to review).
    #[serde(default)]
    pub changed_lines: usize,
    /// 1-based position after ranking; 1 is the recommended fix. This is the number the human
    /// passes to `preflight-apply --option`.
    #[serde(default)]
    pub option: usize,
    #[serde(default)]
    pub recommended: bool,
    /// Plain-language reason for the ranking, shown next to the proposal.
    #[serde(default)]
    pub why: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PreflightReport {
    pub id: String,
    pub project: String,
    pub started_utc: String,
    /// `passed` | `failed` | `proposal_ready`
    pub status: String,
    pub failed_stage: Option<String>,
    pub stages: Vec<pipeline::StageResult>,
    pub gates: Vec<GateResult>,
    pub triage: Vec<StageTriage>,
    pub attempts: Vec<AttemptRecord>,
    /// The recommended verified fix (same as `proposals[0]`).
    pub proposal: Option<Proposal>,
    /// Every distinct verified fix, best first.
    #[serde(default)]
    pub proposals: Vec<Proposal>,
    pub dir: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AgentMode {
    /// Use the agent only if `agent.auto` is true in the config.
    Auto,
    On,
    Off,
}

#[derive(Clone, Debug)]
pub struct PreflightOptions {
    pub project: PathBuf,
    pub pipeline_file: Option<PathBuf>,
    pub agent: AgentMode,
    pub clean: bool,
}

// ---------------------------------------------------------------------------- globs and paths

/// `*` = within a path segment, `**` = across segments, `?` = one character. Case-insensitive,
/// because on Windows and macOS a protected path must stay protected under another casing.
pub fn glob_regex(pat: &str) -> Result<Regex, String> {
    let p = pat.replace('\\', "/");
    let c: Vec<char> = p.chars().collect();
    let mut re = String::from("(?i)^");
    let mut i = 0;
    while i < c.len() {
        match c[i] {
            '*' if i + 1 < c.len() && c[i + 1] == '*' => {
                if i + 2 < c.len() && c[i + 2] == '/' {
                    re.push_str("(?:.*/)?");
                    i += 3;
                } else {
                    re.push_str(".*");
                    i += 2;
                }
                continue;
            }
            '*' => re.push_str("[^/]*"),
            '?' => re.push_str("[^/]"),
            ch => re.push_str(&regex::escape(&ch.to_string())),
        }
        i += 1;
    }
    re.push('$');
    Regex::new(&re).map_err(|e| e.to_string())
}

/// A path as it appears in a patch: relative, forward slashes, no tricks.
pub fn normalize_rel(path: &str) -> Result<String, String> {
    if path.is_empty() {
        return Err("empty path".into());
    }
    if path.starts_with('/') || path.contains('\\') || path.contains(':') || path.contains('\0') || path.contains('"') {
        return Err(format!("unsafe path '{path}'"));
    }
    for comp in path.split('/') {
        if comp.is_empty() || comp == "." || comp == ".." {
            return Err(format!("unsafe path '{path}'"));
        }
    }
    Ok(path.to_string())
}

fn protected_patterns(cfg: &PreflightConfig, pipeline_file_rel: Option<&str>) -> Vec<String> {
    let mut v: Vec<String> = ALWAYS_PROTECTED.iter().map(|s| s.to_string()).collect();
    v.extend(cfg.protected.iter().cloned());
    if let Some(p) = pipeline_file_rel {
        v.push(p.to_string());
    }
    v
}

fn compile_all(globs: &[String]) -> Result<Vec<Regex>, String> {
    globs.iter().map(|g| glob_regex(g)).collect()
}

fn is_protected(path: &str, protected: &[Regex]) -> bool {
    protected.iter().any(|r| r.is_match(path))
}

// ---------------------------------------------------------------------------- tree snapshots

fn walk(root: &Path, dir: &Path, out: &mut Vec<String>) -> std::io::Result<()> {
    for e in fs::read_dir(dir)? {
        let e = e?;
        let ft = e.file_type()?;
        let name = e.file_name().to_string_lossy().to_string();
        if ft.is_symlink() {
            continue;
        }
        if ft.is_dir() {
            if SKIP_DIRS.contains(&name.as_str()) {
                continue;
            }
            walk(root, &e.path(), out)?;
        } else if ft.is_file() {
            if let Ok(rel) = e.path().strip_prefix(root) {
                out.push(fwd(rel));
            }
        }
    }
    Ok(())
}

pub fn snapshot(root: &Path) -> std::io::Result<BTreeMap<String, String>> {
    let mut files = Vec::new();
    walk(root, root, &mut files)?;
    let mut map = BTreeMap::new();
    for rel in files {
        map.insert(rel.clone(), sha256_file(&root.join(&rel))?);
    }
    Ok(map)
}

pub fn digest(map: &BTreeMap<String, String>) -> String {
    let mut s = String::new();
    for (k, v) in map {
        s.push_str(k);
        s.push('\0');
        s.push_str(v);
        s.push('\n');
    }
    sha256_bytes(s.as_bytes())
}

fn copy_tree(src: &Path, dst: &Path) -> std::io::Result<()> {
    let mut files = Vec::new();
    walk(src, src, &mut files)?;
    fs::create_dir_all(dst)?;
    for rel in files {
        let to = dst.join(&rel);
        if let Some(parent) = to.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::copy(src.join(&rel), to)?;
    }
    Ok(())
}

/// Undo anything an agent did to the real tree: remove added files, restore changed/removed ones.
fn restore(base: &Path, project: &Path, base_map: &BTreeMap<String, String>) -> std::io::Result<Vec<String>> {
    let now = snapshot(project)?;
    let mut fixed = Vec::new();
    for k in now.keys() {
        if !base_map.contains_key(k) {
            fs::remove_file(project.join(k))?;
            fixed.push(format!("removed {k}"));
        }
    }
    for (k, h) in base_map {
        if now.get(k) != Some(h) {
            let to = project.join(k);
            if let Some(parent) = to.parent() {
                fs::create_dir_all(parent)?;
            }
            fs::copy(base.join(k), to)?;
            fixed.push(format!("restored {k}"));
        }
    }
    Ok(fixed)
}

// ---------------------------------------------------------------------------- git helpers

fn git_cmd(cwd: &Path) -> Command {
    let mut c = Command::new("git");
    c.current_dir(cwd);
    // Never let git climb out of a scratch directory into some enclosing repository.
    if let Some(parent) = cwd.parent() {
        c.env("GIT_CEILING_DIRECTORIES", fwd(parent));
    }
    c
}

fn git_text(cwd: &Path, args: &[&str]) -> Option<String> {
    let out = Command::new("git").current_dir(cwd).args(args).output().ok()?;
    if out.status.success() {
        Some(String::from_utf8_lossy(&out.stdout).to_string())
    } else {
        None
    }
}

fn first_line(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).lines().next().unwrap_or("").trim().to_string()
}

/// Inspect a patch the way git will interpret it, then apply the guardrails.
pub fn inspect_patch(
    patch: &Path,
    cwd: &Path,
    cfg: &PreflightConfig,
    protected: &[Regex],
) -> Result<PatchSummary, String> {
    let patch_s = fwd(patch);
    let num = git_cmd(cwd)
        .args(["apply", "--numstat", "-z", &patch_s])
        .output()
        .map_err(|e| format!("git is required to validate agent patches: {e}"))?;
    if !num.status.success() {
        return Err(format!("not a valid patch: {}", first_line(&num.stderr)));
    }
    let sum = git_cmd(cwd)
        .args(["apply", "--summary", &patch_s])
        .output()
        .map_err(|e| format!("git is required to validate agent patches: {e}"))?;
    if !sum.status.success() {
        return Err(format!("not a valid patch: {}", first_line(&sum.stderr)));
    }

    let mut created: BTreeSet<String> = BTreeSet::new();
    let mut deleted: BTreeSet<String> = BTreeSet::new();
    for line in String::from_utf8_lossy(&sum.stdout).lines() {
        let l = line.trim();
        if l.is_empty() {
            continue;
        }
        if l.contains('"') {
            return Err("patch uses quoted/unusual path names".into());
        }
        if l.starts_with("mode change") {
            return Err(format!("file mode changes are not allowed ({l})"));
        }
        if l.starts_with("rename") || l.starts_with("copy") {
            return Err(format!("renames and copies are not allowed ({l})"));
        }
        if let Some(rest) = l.strip_prefix("create mode ") {
            let (mode, path) = rest.split_once(' ').ok_or("unparseable patch summary")?;
            if mode != "100644" {
                return Err(format!("new files must be regular non-executable files (mode {mode} for {path})"));
            }
            created.insert(path.to_string());
        } else if let Some(rest) = l.strip_prefix("delete mode ") {
            let (_, path) = rest.split_once(' ').ok_or("unparseable patch summary")?;
            deleted.insert(path.to_string());
        }
    }

    let raw = String::from_utf8_lossy(&num.stdout).to_string();
    let mut files = Vec::new();
    let (mut total_add, mut total_del) = (0usize, 0usize);
    for rec in raw.split('\0').filter(|r| !r.is_empty()) {
        let mut parts = rec.splitn(3, '\t');
        let (a, d, path) = (parts.next(), parts.next(), parts.next());
        let (Some(a), Some(d), Some(path)) = (a, d, path) else {
            return Err("unparseable patch statistics".into());
        };
        if path.is_empty() {
            return Err("renames and copies are not allowed".into());
        }
        if a == "-" || d == "-" {
            return Err(format!("binary changes are not allowed ({path})"));
        }
        let path = normalize_rel(path)?;
        if is_protected(&path, protected) {
            return Err(format!("'{path}' is protected: an agent may not change it"));
        }
        let (added, del): (usize, usize) = (a.parse().map_err(|_| "bad statistics")?, d.parse().map_err(|_| "bad statistics")?);
        let kind = if created.contains(&path) {
            "create"
        } else if deleted.contains(&path) {
            "delete"
        } else {
            "modify"
        };
        if kind == "delete" && !cfg.allow_delete {
            return Err(format!("deleting files is not allowed ('{path}')"));
        }
        total_add += added;
        total_del += del;
        files.push(PatchFile { path, kind: kind.into(), added, deleted: del });
    }
    if files.is_empty() {
        return Err("the patch changes nothing".into());
    }
    if files.len() > cfg.max_files {
        return Err(format!("the patch touches {} files (limit {})", files.len(), cfg.max_files));
    }
    if total_add + total_del > cfg.max_changed_lines {
        return Err(format!("the patch changes {} lines (limit {})", total_add + total_del, cfg.max_changed_lines));
    }
    Ok(PatchSummary { files, added: total_add, deleted: total_del })
}

// ---------------------------------------------------------------------------- verification helpers

/// The last `... tests failed out of N` total in a ctest log.
pub fn ctest_total(log: &str) -> Option<u32> {
    let re = Regex::new(r"tests? failed out of (\d+)").ok()?;
    re.captures_iter(log).last().and_then(|c| c[1].parse().ok())
}

fn log_of(report: &Report, stage: &str) -> Option<String> {
    let s = report.stages.iter().find(|s| s.id == stage)?;
    fs::read_to_string(s.log_file.as_ref()?).ok()
}

/// A "fix" that makes fewer tests run is not a fix.
pub fn test_count_regression(before: &Report, after: &Report) -> Option<String> {
    for s in &after.stages {
        let (Some(b), Some(a)) = (log_of(before, &s.id).and_then(|l| ctest_total(&l)), log_of(after, &s.id).and_then(|l| ctest_total(&l)))
        else {
            continue;
        };
        if a < b {
            return Some(format!("stage '{}' ran {a} tests after the patch but {b} before: fewer tests is not a fix", s.id));
        }
    }
    None
}

fn applicable_gates(cfg: &PipelineConfig, pf: &PreflightConfig, report: &Report) -> Vec<GateResult> {
    let subset: BTreeSet<&String> = pf.stages.iter().collect();
    cfg.gates
        .iter()
        .filter(|g| matches!(g.kind.as_str(), "stages_passed" | "log_absent") && !g.stages.is_empty() && g.stages.iter().all(|s| subset.contains(s)))
        .map(|g| pipeline::eval_gate(g, &report.stages, &[], &[], Path::new(&report.run_dir), report.duration_ms))
        .collect()
}

/// `(ok, first failure description)`
fn judge(report: &Report, gates: &[GateResult]) -> (bool, Option<String>) {
    if let Some(s) = report.stages.iter().find(|s| s.status != StageStatus::Passed) {
        return (false, Some(s.id.clone()));
    }
    if let Some(g) = gates.iter().find(|g| !g.passed) {
        return (false, Some(format!("gate:{}", g.id)));
    }
    (true, None)
}

// ---------------------------------------------------------------------------- agent plumbing

fn extract_paths(text: &str) -> Vec<String> {
    let re = Regex::new(r"[A-Za-z0-9_./\\-]+\.(?:py|rs|c|cc|cpp|h|hpp|cmake|txt|json|tcsm|toml|mlir|yaml|yml|cfg|ini)\b").unwrap();
    re.find_iter(text).map(|m| m.as_str().to_string()).collect()
}

fn collect_context(project: &Path, cfg: &PreflightConfig, diff_files: &[String], mentions: &[String]) -> Vec<ContextFile> {
    let exclude = compile_all(&cfg.context_exclude).unwrap_or_default();
    let root = fwd(project).to_lowercase();
    let mut seen: BTreeSet<String> = BTreeSet::new();
    let mut out = Vec::new();
    for raw in diff_files.iter().chain(mentions.iter()) {
        if out.len() >= MAX_CONTEXT_FILES {
            break;
        }
        let mut rel = raw.replace('\\', "/");
        if let Some(stripped) = rel.to_lowercase().strip_prefix(&format!("{root}/")) {
            rel = rel[rel.len() - stripped.len()..].to_string();
        }
        let rel = rel.trim_start_matches("./").to_string();
        if normalize_rel(&rel).is_err() || seen.contains(&rel) {
            continue;
        }
        if SKIP_DIRS.contains(&rel.split('/').next().unwrap_or("")) || exclude.iter().any(|r| r.is_match(&rel)) {
            continue;
        }
        let full = project.join(&rel);
        let Ok(bytes) = fs::read(&full) else { continue };
        if bytes.contains(&0) {
            continue;
        }
        seen.insert(rel.clone());
        let truncated = bytes.len() > MAX_CONTEXT_BYTES;
        let slice = &bytes[..bytes.len().min(MAX_CONTEXT_BYTES)];
        out.push(ContextFile { path: rel, content: String::from_utf8_lossy(slice).to_string(), truncated });
    }
    out
}

fn call_agent(
    agent: &AgentConfig,
    sandbox_cfg: &SandboxPolicy,
    project: &Path,
    adir: &Path,
    cancel: &AtomicBool,
) -> Result<AgentResponse, String> {
    let req = adir.join("request.json");
    let resp = adir.join("response.json");
    let _ = fs::remove_file(&resp);
    let vars = [("request", fwd(&req)), ("response", fwd(&resp)), ("src", fwd(project))];
    let argv = pipeline::substitute(&agent.command, &vars);
    // The agent has to reach its model, so it never runs in the `--network none` container.
    let mut policy = sandbox_cfg.clone();
    policy.mode = "process".into();
    policy.timeout_secs = agent.timeout_secs;
    policy.env_allow.extend(agent.env_passthrough.iter().cloned());
    let spec = CommandSpec { argv, cwd: project.to_path_buf(), env: BTreeMap::new(), timeout_secs: Some(agent.timeout_secs) };
    let mut log = fs::File::create(adir.join("agent.log")).ok();
    let outcome = sandbox::run(&spec, &policy, project, cancel, &mut |_s, line| {
        if let Some(f) = log.as_mut() {
            let _ = writeln!(f, "{line}");
        }
    });
    if let Some(e) = &outcome.error {
        if let Some(f) = log.as_mut() {
            let _ = writeln!(f, "RMAKE: {e}");
        }
    }
    match outcome.status {
        RunStatus::Exited if outcome.exit_code == Some(0) => {}
        RunStatus::TimedOut => return Err(format!("agent timed out after {}s", agent.timeout_secs)),
        RunStatus::Cancelled => return Err("cancelled".into()),
        _ => {
            return Err(format!(
                "agent failed (status {:?}, exit {:?}{}); see agent.log",
                outcome.status,
                outcome.exit_code,
                outcome.error.map(|e| format!(": {e}")).unwrap_or_default()
            ))
        }
    }
    let meta = fs::metadata(&resp).map_err(|_| "agent did not write a response file".to_string())?;
    if meta.len() > MAX_RESPONSE_BYTES {
        return Err(format!("agent response is {} bytes (limit {MAX_RESPONSE_BYTES})", meta.len()));
    }
    let text = fs::read_to_string(&resp).map_err(|e| format!("agent response is not text: {e}"))?;
    let r: AgentResponse = serde_json::from_str(&text).map_err(|e| format!("agent response is not valid JSON of the expected shape: {e}"))?;
    if !r.schema.is_empty() && r.schema != RESPONSE_SCHEMA {
        return Err(format!("agent response schema '{}' is not '{RESPONSE_SCHEMA}'", r.schema));
    }
    if r.patch.trim().is_empty() {
        return Err(if r.summary.is_empty() { "agent returned no patch".into() } else { format!("agent returned no patch ({})", r.summary) });
    }
    Ok(r)
}

// ---------------------------------------------------------------------------- the run

struct Ctx<'a> {
    cfg: &'a PipelineConfig,
    pf: &'a PreflightConfig,
    agent: &'a AgentConfig,
    project: &'a Path,
    dir: &'a Path,
    first: &'a Report,
    failed_stage: &'a str,
    protected: &'a [Regex],
    pipeline_file: Option<&'a Path>,
}

fn build_request(ctx: &Ctx, n: usize, previous: Option<PreviousAttempt>) -> AgentRequest {
    let mut diff = git_text(ctx.project, &["diff", "HEAD", "--relative"]).unwrap_or_default();
    if diff.len() > MAX_DIFF_BYTES {
        let mut cut = MAX_DIFF_BYTES;
        while !diff.is_char_boundary(cut) {
            cut -= 1;
        }
        diff.truncate(cut);
        diff.push_str("\n[diff truncated]\n");
    }
    let diff_files: Vec<String> =
        git_text(ctx.project, &["diff", "HEAD", "--relative", "--name-only"]).unwrap_or_default().lines().map(str::to_string).collect();
    let stage = ctx.first.stages.iter().find(|s| s.id == ctx.failed_stage);
    let log_tail = stage.map(|s| s.log_tail.clone()).unwrap_or_default();
    let triage = ctx.first.triage.iter().find(|t| t.stage == ctx.failed_stage).map(|t| t.report.clone());
    let mut mentions: Vec<String> = Vec::new();
    if let Some(t) = &triage {
        for f in &t.findings {
            for e in &f.evidence {
                mentions.extend(extract_paths(e));
            }
        }
    }
    for l in &log_tail {
        mentions.extend(extract_paths(l));
    }
    let context_files = collect_context(ctx.project, ctx.pf, &diff_files, &mentions);
    AgentRequest {
        schema: REQUEST_SCHEMA,
        task: "propose_fix",
        attempt: n,
        project: ctx.cfg.name.clone(),
        failed_stage: ctx.failed_stage.to_string(),
        triage,
        log_tail,
        diff,
        context_files,
        constraints: Constraints {
            patch_format: "unified diff (git style, -p1, a/ and b/ prefixes), paths relative to the project root",
            protected: ctx.protected.iter().map(|r| r.as_str().to_string()).collect(),
            max_files: ctx.pf.max_files,
            max_changed_lines: ctx.pf.max_changed_lines,
            allow_delete: ctx.pf.allow_delete,
            rules: vec![
                "Fix the cause in source code; never weaken, skip or delete tests, golden files or checks.",
                "Do not modify files in the protected list; such patches are discarded.",
                "Do not write to the project directory; return the fix only through the response file.",
            ],
        },
        previous,
    }
}

fn mapped_pipeline_file(ctx: &Ctx, work: &Path) -> Option<PathBuf> {
    let p = ctx.pipeline_file?;
    let abs = std::path::absolute(p).ok()?;
    Some(match abs.strip_prefix(ctx.project) {
        Ok(rel) => work.join(rel),
        Err(_) => abs,
    })
}

/// A scratch directory name that cannot collide with another preflight, even one running in the
/// same process in the same second (the desktop app runs the engine in-process).
fn unique_temp_dir() -> PathBuf {
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    std::env::temp_dir().join(format!("rmake-pf-{}-{nanos}-{}", std::process::id(), COUNTER.fetch_add(1, Ordering::Relaxed)))
}

/// One agent attempt. `Ok` = verified proposal; `Err` = refused, with feedback for the next try.
fn run_attempt(
    ctx: &Ctx,
    n: usize,
    previous: Option<PreviousAttempt>,
    base_map: &BTreeMap<String, String>,
    base_digest: &str,
    cancel: &AtomicBool,
    note: &mut dyn FnMut(&str),
) -> Result<(AttemptRecord, Proposal), (AttemptRecord, PreviousAttempt)> {
    let start = Instant::now();
    let adir = ctx.dir.join(format!("attempt-{n}"));
    let mut rec = AttemptRecord {
        attempt: n,
        request_sha256: None,
        agent_summary: String::new(),
        patch_sha256: None,
        files: vec![],
        rejected: None,
        duration_ms: 0,
    };
    let mut verification_triage: Option<TriageReport> = None;

    // Everything below funnels into `fail` so the record and the feedback stay consistent.
    macro_rules! fail {
        ($why:expr) => {{
            let why: String = $why;
            rec.rejected = Some(why.clone());
            rec.duration_ms = start.elapsed().as_millis() as u64;
            let prev = PreviousAttempt { attempt: n, summary: rec.agent_summary.clone(), rejected_because: why, verification_triage };
            return Err((rec, prev));
        }};
    }

    if let Err(e) = fs::create_dir_all(&adir) {
        fail!(format!("cannot create {}: {e}", adir.display()));
    }
    let tmp = unique_temp_dir();
    let (base, work) = (tmp.join("base"), tmp.join("work"));
    let cleanup = |tmp: &Path| {
        let _ = fs::remove_dir_all(tmp);
    };
    if let Err(e) = copy_tree(ctx.project, &base) {
        cleanup(&tmp);
        fail!(format!("cannot snapshot the project: {e}"));
    }

    let request = build_request(ctx, n, previous);
    let req_json = serde_json::to_string_pretty(&request).unwrap_or_default();
    rec.request_sha256 = Some(sha256_bytes(req_json.as_bytes()));
    if let Err(e) = fs::write(adir.join("request.json"), &req_json) {
        cleanup(&tmp);
        fail!(format!("cannot write request: {e}"));
    }

    note(&format!("asking the agent for a fix (attempt {n}/{})", ctx.pf.max_attempts));
    let response = call_agent(ctx.agent, &ctx.cfg.sandbox, ctx.project, &adir, cancel);

    // The agent must not touch the real tree. Check, and undo if it did.
    let tampered = match snapshot(ctx.project) {
        Ok(now) => digest(&now) != base_digest,
        Err(_) => true,
    };
    if tampered {
        let undone = restore(&base, ctx.project, base_map).map(|v| v.join(", ")).unwrap_or_else(|e| format!("RESTORE FAILED: {e}"));
        cleanup(&tmp);
        fail!(format!("the agent modified the working tree directly (undone: {undone}); attempt discarded"));
    }

    let response = match response {
        Ok(r) => r,
        Err(e) => {
            cleanup(&tmp);
            fail!(e)
        }
    };
    rec.agent_summary = response.summary.clone();
    // Kept byte-for-byte: patches for CRLF files legitimately contain CRs.
    let mut patch_text = response.patch.clone();
    if !patch_text.ends_with('\n') {
        patch_text.push('\n');
    }
    let patch_path = adir.join("proposed.patch");
    if let Err(e) = fs::write(&patch_path, &patch_text) {
        cleanup(&tmp);
        fail!(format!("cannot write patch: {e}"));
    }
    let patch_sha = sha256_bytes(patch_text.as_bytes());
    rec.patch_sha256 = Some(patch_sha.clone());

    if let Err(e) = copy_tree(&base, &work) {
        cleanup(&tmp);
        fail!(format!("cannot create scratch copy: {e}"));
    }
    let summary = match inspect_patch(&patch_path, &work, ctx.pf, ctx.protected) {
        Ok(s) => s,
        Err(e) => {
            cleanup(&tmp);
            fail!(format!("patch refused: {e}"))
        }
    };
    rec.files = summary.files.clone();
    note(&format!(
        "patch inspected: {} file(s), +{} -{} ({})",
        summary.files.len(),
        summary.added,
        summary.deleted,
        summary.files.iter().map(|f| f.path.as_str()).collect::<Vec<_>>().join(", ")
    ));

    let applied = git_cmd(&work).args(["apply", "--whitespace=nowarn", &fwd(&patch_path)]).output();
    match applied {
        Ok(o) if o.status.success() => {}
        Ok(o) => {
            cleanup(&tmp);
            fail!(format!("patch does not apply: {}", first_line(&o.stderr)))
        }
        Err(e) => {
            cleanup(&tmp);
            fail!(format!("cannot run git apply: {e}"))
        }
    }

    // Same stages, same gates, on the patched scratch copy.
    note("verifying the patch in a scratch copy (same stages, same gates)");
    let vopts = RunOptions {
        project: work.clone(),
        pipeline_file: mapped_pipeline_file(ctx, &work),
        only: ctx.pf.stages.clone(),
        extra_env: BTreeMap::new(),
        clean: true,
    };
    let vreport = match pipeline::run_pipeline(&vopts, cancel, &mut |_ev: Event| {}) {
        Ok(r) => r,
        Err(e) => {
            cleanup(&tmp);
            fail!(format!("verification could not run: {e}"))
        }
    };
    let gates = applicable_gates(ctx.cfg, ctx.pf, &vreport);
    let (ok, what) = judge(&vreport, &gates);
    if !ok {
        verification_triage = vreport.triage.first().map(|t| t.report.clone());
        let head = verification_triage.as_ref().map(|t| format!(": {}", t.headline)).unwrap_or_default();
        cleanup(&tmp);
        fail!(format!("the patch does not fix it: {} still failing{head}", what.unwrap_or_default()))
    }
    if let Some(why) = test_count_regression(ctx.first, &vreport) {
        cleanup(&tmp);
        fail!(why)
    }

    // Keep exactly the verified bytes of each changed file; the scratch copy can then go.
    let vdir = adir.join("verified");
    let mut files = Vec::new();
    for f in &summary.files {
        if f.kind == "delete" {
            files.push(ProposedFile { path: f.path.clone(), kind: f.kind.clone(), sha256: None });
            continue;
        }
        let src = work.join(&f.path);
        let dst = vdir.join(&f.path);
        let copied = dst.parent().map(fs::create_dir_all).transpose().and_then(|_| fs::copy(&src, &dst)).and_then(|_| sha256_file(&dst));
        match copied {
            Ok(h) => files.push(ProposedFile { path: f.path.clone(), kind: f.kind.clone(), sha256: Some(h) }),
            Err(e) => {
                cleanup(&tmp);
                fail!(format!("cannot keep verified file {}: {e}", f.path))
            }
        }
    }
    cleanup(&tmp);
    rec.duration_ms = start.elapsed().as_millis() as u64;
    let proposal = Proposal {
        attempt: n,
        summary: response.summary,
        rationale: response.rationale,
        patch_file: fwd(&patch_path),
        patch_sha256: patch_sha,
        files,
        verified_dir: fwd(&vdir),
        base_digest: base_digest.to_string(),
        changed_lines: summary.added + summary.deleted,
        option: 0,
        recommended: false,
        why: String::new(),
    };
    Ok((rec, proposal))
}

/// Two verified fixes are the same if they leave identical bytes in the same files.
fn same_result(a: &Proposal, b: &Proposal) -> bool {
    let key = |p: &Proposal| {
        let mut v: Vec<(String, String, Option<String>)> = p.files.iter().map(|f| (f.path.clone(), f.kind.clone(), f.sha256.clone())).collect();
        v.sort();
        v
    };
    key(a) == key(b)
}

/// Order verified fixes best-first and say why. Every one already passed the same stages and
/// gates without reducing the test count, so ranking is about how easy and safe it is to review:
/// fewest changed lines, then fewest files, then fewest creations or deletions.
fn rank(found: &mut [Proposal]) {
    found.sort_by_key(|p| (p.changed_lines, p.files.len(), p.files.iter().filter(|f| f.kind != "modify").count(), p.attempt));
    let n = found.len();
    let best = found.first().map(|p| (p.changed_lines, p.files.len())).unwrap_or((0, 0));
    for (i, p) in found.iter_mut().enumerate() {
        p.option = i + 1;
        p.recommended = i == 0;
        let size = format!("{} changed line(s) in {} file(s)", p.changed_lines, p.files.len());
        p.why = if n == 1 {
            format!("the only fix found; it passed the same stages and gates ({size})")
        } else if i == 0 {
            format!("recommended: the smallest of {n} verified fixes ({size}), so it is the easiest to review")
        } else {
            format!("also verified, but larger than the recommended one ({size} vs {} line(s) in {} file(s))", best.0, best.1)
        };
    }
}

pub fn run(
    opts: &PreflightOptions,
    cancel: &AtomicBool,
    emit: &mut dyn FnMut(Event),
    note: &mut dyn FnMut(&str),
) -> Result<PreflightReport, String> {
    let project = std::path::absolute(&opts.project).map_err(|e| format!("bad project path: {e}"))?;
    let cfg = pipeline::load_config(&project, opts.pipeline_file.as_deref())?;
    let pf = cfg.preflight.clone().ok_or_else(|| format!("{} has no \"preflight\" section", pipeline::DEFAULT_PIPELINE_FILE))?;

    let started = util::now_unix();
    let root = project.join(".rmake").join("preflight");
    let mut id = format!("pf-{}", util::stamp(started));
    let mut suffix = 1;
    while root.join(&id).exists() {
        suffix += 1;
        id = format!("pf-{}-{suffix}", util::stamp(started));
    }
    let dir = root.join(&id);
    fs::create_dir_all(&dir).map_err(|e| format!("cannot create {}: {e}", dir.display()))?;

    let first = pipeline::run_pipeline(
        &RunOptions {
            project: project.clone(),
            pipeline_file: opts.pipeline_file.clone(),
            only: pf.stages.clone(),
            extra_env: BTreeMap::new(),
            clean: opts.clean,
        },
        cancel,
        emit,
    )?;
    let gates = applicable_gates(&cfg, &pf, &first);
    let (ok, failed) = judge(&first, &gates);

    let mut report = PreflightReport {
        id,
        project: fwd(&project),
        started_utc: util::format_utc(started),
        status: if ok { "passed" } else { "failed" }.into(),
        failed_stage: failed.clone(),
        stages: first.stages.clone(),
        gates,
        triage: first.triage.clone(),
        attempts: vec![],
        proposal: None,
        proposals: vec![],
        dir: fwd(&dir),
    };

    let use_agent = match opts.agent {
        AgentMode::Off => false,
        AgentMode::On => true,
        AgentMode::Auto => pf.agent.as_ref().map(|a| a.auto).unwrap_or(false),
    };
    if !ok && use_agent && first.verdict != "CANCELLED" {
        let agent = pf.agent.as_ref().ok_or("--agent was requested but preflight.agent is not configured")?;
        // A gate failure has no stage of its own; hand the agent the first failing stage if any.
        let failed_stage = report
            .stages
            .iter()
            .find(|s| s.status != StageStatus::Passed)
            .map(|s| s.id.clone())
            .or_else(|| pf.stages.last().cloned())
            .unwrap_or_default();
        let pipeline_rel = opts
            .pipeline_file
            .as_ref()
            .and_then(|p| std::path::absolute(p).ok())
            .and_then(|p| p.strip_prefix(&project).ok().map(fwd));
        let protected = compile_all(&protected_patterns(&pf, pipeline_rel.as_deref()))?;
        let base_map = snapshot(&project).map_err(|e| format!("cannot snapshot the project: {e}"))?;
        let base_digest = digest(&base_map);
        let ctx = Ctx {
            cfg: &cfg,
            pf: &pf,
            agent,
            project: &project,
            dir: &dir,
            first: &first,
            failed_stage: &failed_stage,
            protected: &protected,
            pipeline_file: opts.pipeline_file.as_deref(),
        };
        let mut previous: Option<PreviousAttempt> = None;
        let mut found: Vec<Proposal> = Vec::new();
        for n in 1..=pf.max_attempts {
            if cancel.load(std::sync::atomic::Ordering::Relaxed) {
                break;
            }
            match run_attempt(&ctx, n, previous.take(), &base_map, &base_digest, cancel, note) {
                Ok((mut rec, proposal)) => {
                    if found.iter().any(|p| same_result(p, &proposal)) {
                        let why = "produces exactly the same files as an earlier verified fix".to_string();
                        note(&format!("attempt {n} dropped: {why}"));
                        rec.rejected = Some(why.clone());
                        previous = Some(PreviousAttempt {
                            attempt: n,
                            summary: proposal.summary.clone(),
                            rejected_because: format!("{why}. Propose a genuinely different approach, or return an empty patch if there is none."),
                            verification_triage: None,
                        });
                        report.attempts.push(rec);
                    } else {
                        note(&format!("attempt {n}: fix verified ({} of {} wanted)", found.len() + 1, pf.candidates));
                        previous = Some(PreviousAttempt {
                            attempt: n,
                            summary: proposal.summary.clone(),
                            rejected_because: "that fix is already VERIFIED and kept. Only if a genuinely different, equally safe approach exists, propose it; otherwise return an empty patch.".into(),
                            verification_triage: None,
                        });
                        report.attempts.push(rec);
                        found.push(proposal);
                        if found.len() >= pf.candidates {
                            break;
                        }
                    }
                }
                Err((rec, prev)) => {
                    note(&format!("attempt {n} refused: {}", prev.rejected_because));
                    report.attempts.push(rec);
                    previous = Some(prev);
                }
            }
        }
        if !found.is_empty() {
            rank(&mut found);
            report.proposal = Some(found[0].clone());
            report.proposals = found;
            report.status = "proposal_ready".into();
        }
    }

    let json = serde_json::to_string_pretty(&report).map_err(|e| e.to_string())?;
    fs::write(dir.join("preflight-report.json"), json).map_err(|e| format!("cannot write report: {e}"))?;
    Ok(report)
}

// ---------------------------------------------------------------------------- apply (human approval)

/// Copy the verified bytes of the recommended proposal of the newest (or given) run into the
/// working tree.
pub fn apply(project: &Path, id: Option<&str>) -> Result<Vec<String>, String> {
    apply_option(project, id, None)
}

/// Like [`apply`], but `option` picks one of the ranked fixes (1 = recommended). The human's
/// choice; nothing is applied unless this is called.
pub fn apply_option(project: &Path, id: Option<&str>, option: Option<usize>) -> Result<Vec<String>, String> {
    let project = std::path::absolute(project).map_err(|e| format!("bad project path: {e}"))?;
    let root = project.join(".rmake").join("preflight");
    let dir = match id {
        Some(i) => root.join(i),
        None => {
            let mut ids: Vec<String> = fs::read_dir(&root)
                .map_err(|_| "no preflight runs found".to_string())?
                .filter_map(|e| e.ok())
                .filter(|e| e.path().join("preflight-report.json").is_file() && !e.path().join("applied.json").exists())
                .map(|e| e.file_name().to_string_lossy().to_string())
                .collect();
            ids.sort();
            let newest = ids.pop().ok_or("no unapplied preflight proposal found")?;
            root.join(newest)
        }
    };
    if dir.join("applied.json").exists() {
        return Err("this proposal was already applied".into());
    }
    let text = fs::read_to_string(dir.join("preflight-report.json")).map_err(|e| format!("cannot read the proposal report: {e}"))?;
    let report: PreflightReport = serde_json::from_str(&text).map_err(|e| format!("invalid proposal report: {e}"))?;
    let proposal = match option {
        None | Some(1) => report.proposal.clone().ok_or("that preflight run has no verified proposal")?,
        Some(k) => report
            .proposals
            .iter()
            .find(|p| p.option == k)
            .cloned()
            .ok_or_else(|| format!("there is no option {k}; this run has {} verified fix(es)", report.proposals.len()))?,
    };
    let chosen_option = proposal.option.max(1);

    let now = snapshot(&project).map_err(|e| format!("cannot snapshot the project: {e}"))?;
    if digest(&now) != proposal.base_digest {
        return Err("the working tree changed since this proposal was verified; run preflight again".into());
    }

    // Re-check protection against the *current* config, then verify every byte before writing any.
    let cfg = pipeline::load_config(&project, None)?;
    let pf = cfg.preflight.unwrap_or_default();
    let protected = compile_all(&protected_patterns(&pf, None))?;
    let vdir = PathBuf::from(&proposal.verified_dir);
    let mut plan: Vec<(PathBuf, Option<PathBuf>)> = Vec::new();
    for f in &proposal.files {
        let rel = normalize_rel(&f.path)?;
        if is_protected(&rel, &protected) {
            return Err(format!("'{rel}' is protected"));
        }
        let target = project.join(&rel);
        if f.kind == "delete" {
            plan.push((target, None));
            continue;
        }
        let src = vdir.join(&rel);
        let expected = f.sha256.as_deref().ok_or("proposal is missing a hash")?;
        let actual = sha256_file(&src).map_err(|e| format!("verified file '{rel}' is unreadable: {e}"))?;
        if actual != expected {
            return Err(format!("verified file '{rel}' was modified after verification; refusing"));
        }
        plan.push((target, Some(src)));
    }
    let mut done = Vec::new();
    for (target, src) in plan {
        match src {
            Some(src) => {
                if let Some(parent) = target.parent() {
                    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
                }
                fs::copy(&src, &target).map_err(|e| format!("cannot write {}: {e}", target.display()))?;
            }
            None => fs::remove_file(&target).map_err(|e| format!("cannot delete {}: {e}", target.display()))?,
        }
        done.push(fwd(target.strip_prefix(&project).unwrap_or(&target)));
    }
    let marker = serde_json::json!({ "applied_utc": util::format_utc(util::now_unix()), "option": chosen_option, "files": done });
    let _ = fs::write(dir.join("applied.json"), serde_json::to_string_pretty(&marker).unwrap_or_default());
    Ok(done)
}

// ---------------------------------------------------------------------------- git hook

/// Install a `pre-push` hook that runs `rmake-ci preflight`. Existing foreign hooks are kept
/// unless `force`. `git push --no-verify` bypasses any hook, so CI remains the backstop.
pub fn install_hook(project: &Path, force: bool) -> Result<PathBuf, String> {
    let project = std::path::absolute(project).map_err(|e| format!("bad project path: {e}"))?;
    let hooks = git_text(&project, &["rev-parse", "--git-path", "hooks"]).ok_or("not inside a git repository")?;
    let mut hooks = PathBuf::from(hooks.trim());
    if hooks.is_relative() {
        hooks = project.join(hooks);
    }
    fs::create_dir_all(&hooks).map_err(|e| format!("cannot create {}: {e}", hooks.display()))?;
    let path = hooks.join("pre-push");
    if let Ok(existing) = fs::read_to_string(&path) {
        if !existing.contains(HOOK_MARKER) && !force {
            return Err(format!("{} already exists and is not an RMake hook (use --force to replace it)", path.display()));
        }
    }
    let exe = std::env::current_exe().map(|p| fwd(&p)).unwrap_or_else(|_| "rmake-ci".into());
    let script = format!(
        "#!/bin/sh\n\
         # {HOOK_MARKER}: managed by `rmake-ci install-hook`; delete this file to uninstall.\n\
         # `git push --no-verify` skips this hook; the CI pipeline is the backstop.\n\
         RMAKE_CI=\"${{RMAKE_CI:-{exe}}}\"\n\
         if [ ! -x \"$RMAKE_CI\" ] && ! command -v \"$RMAKE_CI\" >/dev/null 2>&1; then\n\
         \x20 echo \"rmake preflight: '$RMAKE_CI' not found\" >&2\n\
         \x20 [ \"${{RMAKE_PREFLIGHT_STRICT:-0}}\" = \"1\" ] && exit 1\n\
         \x20 echo \"rmake preflight: skipped (set RMAKE_PREFLIGHT_STRICT=1 to block instead)\" >&2\n\
         \x20 exit 0\n\
         fi\n\
         exec \"$RMAKE_CI\" preflight --project \"{project}\"\n",
        project = fwd(&project)
    );
    fs::write(&path, script).map_err(|e| format!("cannot write {}: {e}", path.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o755));
    }
    Ok(path)
}

// ---------------------------------------------------------------------------- tests

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("rmake-pf-test-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn have_git() -> bool {
        Command::new("git").arg("--version").output().map(|o| o.status.success()).unwrap_or(false)
    }

    fn cfg() -> PreflightConfig {
        PreflightConfig { stages: vec!["t".into()], protected: vec!["golden/**".into(), "tests/**".into(), "**/CMakeLists.txt".into()], ..Default::default() }
    }

    fn check(patch: &str) -> Result<PatchSummary, String> {
        let d = scratch(&format!("p{}", util::sha256_bytes(patch.as_bytes())[..8].to_string()));
        let p = d.join("x.patch");
        fs::write(&p, patch).unwrap();
        let c = cfg();
        let prot = compile_all(&protected_patterns(&c, None)).unwrap();
        let r = inspect_patch(&p, &d, &c, &prot);
        let _ = fs::remove_dir_all(&d);
        r
    }

    const OK: &str = "diff --git a/src/a.py b/src/a.py\n--- a/src/a.py\n+++ b/src/a.py\n@@ -1,2 +1,2 @@\n x = 1\n-y = 2\n+y = 3\n";

    #[test]
    fn globs_behave() {
        let g = |p: &str, s: &str| glob_regex(p).unwrap().is_match(s);
        assert!(g("golden/**", "golden/a/b.json"));
        assert!(g("**/CMakeLists.txt", "CMakeLists.txt"));
        assert!(g("**/CMakeLists.txt", "sub/dir/CMakeLists.txt"));
        assert!(g("*.json", "a.json"));
        assert!(!g("*.json", "d/a.json"), "single * must not cross a slash");
        assert!(g("tests/**", "TESTS/unit.py"), "case-insensitive on purpose");
        assert!(!g("golden/**", "src/golden.py"));
        assert!(!g("rmake.pipeline.json", "rmake.pipeline.json.bak"));
    }

    #[test]
    fn paths_are_normalised_strictly() {
        for bad in ["", "/etc/passwd", "../x", "a/../../x", "a\\b", "C:/x", "a//b", "./a", "a/./b", "x\"y"] {
            assert!(normalize_rel(bad).is_err(), "should reject {bad:?}");
        }
        assert_eq!(normalize_rel("src/a.py").unwrap(), "src/a.py");
    }

    #[test]
    fn accepts_a_plain_source_patch() {
        if !have_git() {
            return;
        }
        let s = check(OK).unwrap();
        assert_eq!(s.files.len(), 1);
        assert_eq!((s.files[0].path.as_str(), s.files[0].kind.as_str()), ("src/a.py", "modify"));
        assert_eq!((s.added, s.deleted), (1, 1));
    }

    #[test]
    fn refuses_protected_and_dangerous_patches() {
        if !have_git() {
            return;
        }
        let golden = OK.replace("src/a.py", "golden/m.json");
        assert!(check(&golden).unwrap_err().contains("protected"));
        let tests = OK.replace("src/a.py", "tests/test_x.py");
        assert!(check(&tests).unwrap_err().contains("protected"));
        let cmake = OK.replace("src/a.py", "sub/CMakeLists.txt");
        assert!(check(&cmake).unwrap_err().contains("protected"));
        let pipeline = OK.replace("src/a.py", "rmake.pipeline.json");
        assert!(check(&pipeline).unwrap_err().contains("protected"));
        let ci = OK.replace("src/a.py", ".github/workflows/ci.yml");
        assert!(check(&ci).unwrap_err().contains("protected"));

        let mode = "diff --git a/src/a.py b/src/a.py\nold mode 100644\nnew mode 100755\n";
        assert!(check(mode).unwrap_err().contains("mode"));
        let rename = "diff --git a/src/a.py b/src/b.py\nsimilarity index 100%\nrename from src/a.py\nrename to src/b.py\n";
        assert!(check(rename).unwrap_err().contains("rename"));
        let exec = "diff --git a/src/run.sh b/src/run.sh\nnew file mode 100755\n--- /dev/null\n+++ b/src/run.sh\n@@ -0,0 +1 @@\n+echo hi\n";
        assert!(check(exec).unwrap_err().contains("non-executable"));
        let link = "diff --git a/src/l b/src/l\nnew file mode 120000\n--- /dev/null\n+++ b/src/l\n@@ -0,0 +1 @@\n+/etc/passwd\n";
        assert!(check(link).unwrap_err().contains("regular"));
        let del = "diff --git a/src/a.py b/src/a.py\ndeleted file mode 100644\n--- a/src/a.py\n+++ /dev/null\n@@ -1 +0,0 @@\n-x = 1\n";
        assert!(check(del).unwrap_err().contains("deleting"));
        let bin = "diff --git a/src/b.bin b/src/b.bin\nnew file mode 100644\nindex 0000000..1111111\nGIT binary patch\nliteral 1\nIcmZPo000310RR91\n\n";
        assert!(check(bin).is_err());
        assert!(check("this is not a patch").is_err());
        assert!(check("").is_err());
    }

    #[test]
    fn enforces_size_limits() {
        if !have_git() {
            return;
        }
        let mut big = String::from("diff --git a/src/a.py b/src/a.py\n--- a/src/a.py\n+++ b/src/a.py\n@@ -1,1 +1,300 @@\n x = 1\n");
        for i in 0..299 {
            big.push_str(&format!("+line{i}\n"));
        }
        assert!(check(&big).unwrap_err().contains("lines"));
        let mut many = String::new();
        for i in 0..6 {
            many.push_str(&format!("diff --git a/s/f{i}.py b/s/f{i}.py\nnew file mode 100644\n--- /dev/null\n+++ b/s/f{i}.py\n@@ -0,0 +1 @@\n+x\n"));
        }
        assert!(check(&many).unwrap_err().contains("files"));
    }

    #[test]
    fn restore_undoes_tampering() {
        let proj = scratch("restore-proj");
        let base = scratch("restore-base");
        fs::write(proj.join("a.txt"), "one").unwrap();
        fs::write(proj.join("b.txt"), "two").unwrap();
        let map = snapshot(&proj).unwrap();
        copy_tree(&proj, &base).unwrap();
        // tamper: edit, delete, add
        fs::write(proj.join("a.txt"), "HACKED").unwrap();
        fs::remove_file(proj.join("b.txt")).unwrap();
        fs::write(proj.join("evil.txt"), "x").unwrap();
        assert_ne!(digest(&snapshot(&proj).unwrap()), digest(&map));
        restore(&base, &proj, &map).unwrap();
        assert_eq!(digest(&snapshot(&proj).unwrap()), digest(&map));
        assert_eq!(fs::read_to_string(proj.join("a.txt")).unwrap(), "one");
        let _ = fs::remove_dir_all(&proj);
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn snapshot_ignores_build_output() {
        let d = scratch("snap");
        fs::create_dir_all(d.join(".rmake/x")).unwrap();
        fs::create_dir_all(d.join("target")).unwrap();
        fs::write(d.join(".rmake/x/f"), "1").unwrap();
        fs::write(d.join("target/f"), "1").unwrap();
        fs::write(d.join("src.py"), "1").unwrap();
        let keys: Vec<String> = snapshot(&d).unwrap().into_keys().collect();
        assert_eq!(keys, vec!["src.py".to_string()]);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn ctest_totals_are_parsed() {
        assert_eq!(ctest_total("100% tests passed, 0 tests failed out of 12\n"), Some(12));
        assert_eq!(ctest_total("92% tests passed, 1 tests failed out of 13\nTotal Test time"), Some(13));
        assert_eq!(ctest_total("no tests here"), None);
    }

    #[test]
    fn config_validation_catches_mistakes() {
        let known: BTreeSet<String> = ["a", "b"].iter().map(|s| s.to_string()).collect();
        let mut c = PreflightConfig { stages: vec!["a".into()], ..Default::default() };
        assert!(c.validate(&known).is_ok());
        c.stages = vec!["zzz".into()];
        assert!(c.validate(&known).unwrap_err().contains("unknown stage"));
        c.stages = vec![];
        assert!(c.validate(&known).is_err());
        c.stages = vec!["a".into()];
        c.agent = Some(AgentConfig { command: vec!["x".into()], timeout_secs: 5, env_passthrough: vec![], auto: false });
        assert!(c.validate(&known).unwrap_err().contains("{request}"));
        c.agent = Some(AgentConfig { command: vec!["x".into(), "{request}".into(), "{response}".into()], timeout_secs: 5, env_passthrough: vec![], auto: false });
        assert!(c.validate(&known).is_ok());
        c.max_attempts = 0;
        assert!(c.validate(&known).is_err());
    }

    #[test]
    fn context_skips_secrets_and_outside_paths() {
        let d = scratch("ctx");
        fs::create_dir_all(d.join("src")).unwrap();
        fs::write(d.join("src/a.py"), "print(1)").unwrap();
        fs::write(d.join(".env"), "KEY=1").unwrap();
        fs::write(d.join("my_secret.json"), "{}").unwrap();
        let c = PreflightConfig::default();
        let got = collect_context(
            &d,
            &c,
            &["src/a.py".to_string()],
            &["../outside.py".to_string(), ".env".to_string(), "my_secret.json".to_string(), "/etc/passwd".to_string(), "src/a.py".to_string()],
        );
        let paths: Vec<&str> = got.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(paths, vec!["src/a.py"], "only the real, non-secret, in-project file, once");
        let _ = fs::remove_dir_all(&d);
    }
}
