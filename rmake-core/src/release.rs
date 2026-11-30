//! Release bundle assembly and release-notes drafting.
//!
//! A bundle is only produced for a run whose verdict is READY. Everything in the notes is
//! derived from recorded evidence (git history, gate results, hashes), never invented.

use crate::pipeline::Report;
use crate::sandbox::run_capture;
use crate::util::{fwd, sha256_file};
use serde::Serialize;
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Clone, Debug, Serialize)]
pub struct Commit {
    pub hash: String,
    pub subject: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct NotesInput {
    pub since: Option<String>,
    pub commits: Vec<Commit>,
}

pub fn collect_commits(project: &Path) -> NotesInput {
    let git = |args: &[&str]| {
        let mut argv = vec!["git".to_string()];
        argv.extend(args.iter().map(|s| s.to_string()));
        let (o, t) = run_capture(&argv, project, 20);
        if o.success() { Some(t) } else { None }
    };
    let since = git(&["describe", "--tags", "--abbrev=0"]).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let range = since.as_ref().map(|t| format!("{t}..HEAD"));
    let mut args = vec!["log", "-n", "300", "--pretty=format:%h%x09%s"];
    if let Some(r) = &range {
        args.push(r);
    }
    args.extend(["--", "."]);
    let commits = git(&args)
        .unwrap_or_default()
        .lines()
        .filter_map(|l| l.split_once('\t'))
        .map(|(h, s)| Commit { hash: h.trim().to_string(), subject: s.trim().to_string() })
        .collect();
    NotesInput { since, commits }
}

fn group_of(subject: &str) -> &'static str {
    let kind = subject
        .split(|c| c == ':' || c == '(' || c == '!')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    match kind.as_str() {
        "feat" | "feature" => "Features",
        "fix" | "bugfix" => "Fixes",
        "perf" => "Performance",
        "refactor" => "Refactoring",
        "docs" => "Documentation",
        "test" | "tests" => "Tests",
        "build" | "ci" => "Build & CI",
        "chore" => "Maintenance",
        _ => "Other changes",
    }
}

pub fn render_notes(report: &Report, notes: &NotesInput) -> String {
    let mut s = String::new();
    s.push_str(&format!("# {} {}\n\n", report.pipeline, report.version));
    s.push_str(&format!(
        "- Status: **{}**\n- Built: {} on {}\n- Commit: {}{}\n- Pipeline run: `{}`\n\n",
        report.verdict,
        report.started_utc,
        report.host,
        report.git_commit.clone().unwrap_or_else(|| "n/a (not a git checkout)".into()),
        if report.git_dirty == Some(true) { " (working tree had uncommitted changes)" } else { "" },
        report.run_id
    ));

    s.push_str("## Changes\n\n");
    if notes.commits.is_empty() {
        s.push_str("_No commits found for this project directory._\n\n");
    } else {
        if let Some(t) = &notes.since {
            s.push_str(&format!("Since `{t}`:\n\n"));
        }
        let mut groups: BTreeMap<&str, Vec<&Commit>> = BTreeMap::new();
        for c in &notes.commits {
            groups.entry(group_of(&c.subject)).or_default().push(c);
        }
        let order = ["Features", "Fixes", "Performance", "Refactoring", "Tests", "Build & CI", "Documentation", "Maintenance", "Other changes"];
        for g in order {
            if let Some(list) = groups.get(g) {
                s.push_str(&format!("### {g}\n\n"));
                for c in list {
                    s.push_str(&format!("- {} (`{}`)\n", c.subject, c.hash));
                }
                s.push('\n');
            }
        }
    }

    s.push_str("## Qualification\n\n| Gate | Result | Evidence |\n|---|---|---|\n");
    for g in &report.gates {
        s.push_str(&format!("| {} | {} | {} |\n", g.id, if g.passed { "PASS" } else { "FAIL" }, g.detail));
    }
    s.push_str("\n| Stage | Result | Time |\n|---|---|---|\n");
    for st in &report.stages {
        s.push_str(&format!("| {} | {:?} | {:.1}s |\n", st.name, st.status, st.duration_ms as f64 / 1000.0));
    }

    if !report.reproducibility.is_empty() {
        s.push_str("\n## Reproducibility\n\nEach output was built twice with a different working directory, TZ, locale and PYTHONHASHSEED.\n\n");
        for r in &report.reproducibility {
            s.push_str(&format!("- {}: **{}** ({} files compared byte-for-byte)\n", r.name, r.status, r.files));
        }
    }

    s.push_str("\n## Toolchain used\n\n| Tool | Version | SHA-256 |\n|---|---|---|\n");
    for t in &report.toolchain {
        s.push_str(&format!(
            "| {} | {} | `{}` |\n",
            t.id,
            t.version.clone().unwrap_or_else(|| if t.found { "?".into() } else { "NOT FOUND".into() }),
            t.sha256.as_deref().map(|h| &h[..12.min(h.len())]).unwrap_or("-")
        ));
    }

    s.push_str("\n## Artifacts\n\n| File | Size | SHA-256 |\n|---|---|---|\n");
    for a in &report.artifacts {
        s.push_str(&format!("| {} | {} B | `{}` |\n", a.name, a.size, a.sha256));
    }
    s.push_str("\nVerify with `sha256sum -c SHA256SUMS`.\n");
    s
}

/// Create `<dist>/release-<version>/` containing artifacts, SHA256SUMS, manifest.json,
/// RELEASE_NOTES.md and the run report. Refuses unless the verdict is READY.
pub fn assemble(report: &Report, project: &Path, dist: &Path) -> Result<PathBuf, String> {
    if report.verdict != "READY" {
        return Err(format!("release blocked: verdict is {}", report.verdict));
    }
    let dir = dist.join(format!("release-{}", report.version));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).map_err(|e| format!("cannot create {}: {e}", dir.display()))?;

    let mut sums = String::new();
    for a in &report.artifacts {
        let src = Path::new(&a.path);
        let dst = dir.join(&a.name);
        fs::copy(src, &dst).map_err(|e| format!("cannot copy {}: {e}", src.display()))?;
        let again = sha256_file(&dst).map_err(|e| e.to_string())?;
        if again != a.sha256 {
            return Err(format!("artifact {} changed while copying", a.name));
        }
        sums.push_str(&format!("{}  {}\n", a.sha256, a.name));
    }
    fs::write(dir.join("SHA256SUMS"), sums).map_err(|e| e.to_string())?;

    let manifest = serde_json::json!({
        "name": report.pipeline,
        "version": report.version,
        "commit": report.git_commit,
        "built_utc": report.started_utc,
        "host": report.host,
        "run_id": report.run_id,
        "artifacts": report.artifacts.iter().map(|a| serde_json::json!({"name": a.name, "size": a.size, "sha256": a.sha256})).collect::<Vec<_>>(),
        "gates": report.gates,
        "reproducibility": report.reproducibility.iter().map(|r| serde_json::json!({"id": r.id, "status": r.status, "files": r.files})).collect::<Vec<_>>(),
        "toolchain": report.toolchain.iter().map(|t| serde_json::json!({"id": t.id, "version": t.version, "sha256": t.sha256})).collect::<Vec<_>>(),
    });
    fs::write(dir.join("manifest.json"), serde_json::to_string_pretty(&manifest).unwrap()).map_err(|e| e.to_string())?;
    fs::write(dir.join("RELEASE_NOTES.md"), render_notes(report, &collect_commits(project))).map_err(|e| e.to_string())?;
    fs::write(dir.join("report.json"), serde_json::to_string_pretty(report).unwrap()).map_err(|e| e.to_string())?;
    let _ = fwd(&dir);
    Ok(dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn conventional_commit_grouping() {
        assert_eq!(group_of("feat(tcsc): add relu fusion"), "Features");
        assert_eq!(group_of("fix: saturate on add"), "Fixes");
        assert_eq!(group_of("ci!: drop py3.8"), "Build & CI");
        assert_eq!(group_of("random message"), "Other changes");
    }
}
