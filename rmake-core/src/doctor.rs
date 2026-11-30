//! `rmake-ci doctor`: find out, before anything runs, whether this machine has what a project's
//! pipeline needs, and say exactly what is missing and how to get it.
//!
//! What a project needs is read from the pipeline itself: every stage's and reproducibility
//! check's `requires` list, plus the program each stage actually runs (`run[0]`). Separately it
//! reports the compiler toolchain it finds (GCC, Clang/LLVM, MLIR) because that is what a
//! compiler-release pipeline cares about.
//!
//! It never installs anything. It prints a command for the operator to run if they choose to.

use crate::pipeline::{self, PipelineConfig};
use crate::toolchain::{self, ToolInfo};
use regex::Regex;
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

#[derive(Clone, Debug, Serialize)]
pub struct DoctorTool {
    pub id: String,
    pub kind: String,
    pub found: bool,
    /// Found, and it actually answers `--version` (not a broken install or a Store stub).
    pub usable: bool,
    pub path: Option<String>,
    pub version: Option<String>,
    pub min_version: Option<String>,
    /// `None` when there is no minimum or the version could not be read.
    pub version_ok: Option<bool>,
    /// Stages (or `repro:<id>`) that need this tool.
    pub needed_by: Vec<String>,
    pub required: bool,
    /// What to run to fix it on this OS. Never executed by rmake.
    pub install: Option<String>,
    pub note: Option<String>,
}

impl DoctorTool {
    fn blocking(&self) -> bool {
        self.required && (!self.found || !self.usable || self.version_ok == Some(false) || self.note.as_deref().map_or(false, |n| n.starts_with("BLOCKING")))
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct DoctorReport {
    pub os: String,
    pub arch: String,
    pub project: Option<String>,
    pub pipeline: Option<String>,
    /// Tools this project's pipeline needs.
    pub required: Vec<DoctorTool>,
    /// Compilers and LLVM/MLIR tools present (or absent) on the machine, beyond the above.
    pub toolchain: Vec<DoctorTool>,
    pub problems: Vec<String>,
    pub ready: bool,
}

// ---------------------------------------------------------------------------- versions

fn parse_version(s: &str) -> Option<(u64, u64, u64)> {
    let re = Regex::new(r"^\D*(\d+)(?:\.(\d+))?(?:\.(\d+))?").ok()?;
    let c = re.captures(s)?;
    let n = |i: usize| c.get(i).and_then(|m| m.as_str().parse::<u64>().ok()).unwrap_or(0);
    Some((n(1), n(2), n(3)))
}

/// `Some(true)` when `found >= min`; `None` when either side cannot be parsed.
pub fn version_at_least(found: &str, min: &str) -> Option<bool> {
    Some(parse_version(found)? >= parse_version(min)?)
}

// ---------------------------------------------------------------------------- what is needed

#[derive(Default)]
struct Need {
    by: BTreeSet<String>,
    /// Exact program names the stages run (`python`, `ctest`): the sandbox executes these
    /// literally, so `python3` being present does not help a stage that runs `python`.
    literals: BTreeSet<String>,
}

fn canonical(program: &str) -> String {
    match program {
        "ctest" | "cpack" => "cmake".into(), // shipped inside the CMake install
        other => other.to_string(),
    }
}

fn is_bare_program(p: &str) -> bool {
    !p.is_empty() && !p.contains('{') && !p.contains('/') && !p.contains('\\')
}

fn collect_needs(cfg: &PipelineConfig) -> BTreeMap<String, Need> {
    let mut needs: BTreeMap<String, Need> = BTreeMap::new();
    let mut add = |id: &str, by: String, literal: Option<&str>| {
        let n = needs.entry(id.to_string()).or_default();
        n.by.insert(by);
        if let Some(l) = literal {
            n.literals.insert(l.to_string());
        }
    };
    for s in &cfg.stages {
        for r in &s.requires {
            add(&canonical(r), s.id.clone(), None);
        }
        if let Some(p) = s.run.first().filter(|p| is_bare_program(p)) {
            add(&canonical(p), s.id.clone(), Some(p));
        }
    }
    for r in &cfg.reproducibility {
        let by = format!("repro:{}", r.id);
        for t in &r.requires {
            add(&canonical(t), by.clone(), None);
        }
        if let Some(p) = r.command.first().filter(|p| is_bare_program(p)) {
            add(&canonical(p), by.clone(), Some(p));
        }
    }
    needs
}

// ---------------------------------------------------------------------------- install hints

fn linux_family() -> &'static str {
    let text = std::fs::read_to_string("/etc/os-release").unwrap_or_default().to_ascii_lowercase();
    if text.contains("debian") || text.contains("ubuntu") {
        "apt"
    } else if text.contains("fedora") || text.contains("rhel") || text.contains("centos") {
        "dnf"
    } else {
        "other"
    }
}

/// A command the operator can run. `None` when there is no honest one-liner to offer.
pub fn install_hint(id: &str) -> Option<String> {
    let rustup = "install Rust with rustup: https://rustup.rs";
    if cfg!(windows) {
        let s = match id {
            "cmake" => "winget install Kitware.CMake",
            "ninja" => "winget install Ninja-build.Ninja",
            "python" => "winget install Python.Python.3.12   (then turn off the Microsoft Store 'python' alias in Settings > Apps > Advanced app settings > App execution aliases)",
            "cargo" | "rustc" => "winget install Rustlang.Rustup",
            "git" => "winget install Git.Git",
            "clang" | "clang++" | "llc" | "opt" | "lld" | "llvm-config" => "winget install LLVM.LLVM",
            "gcc" | "g++" | "make" => "winget install BrechtSanders.WinLibs.POSIX.UCRT   (MinGW-w64 GCC), or install MSYS2 and run: pacman -S mingw-w64-ucrt-x86_64-gcc make",
            "cl" => "winget install Microsoft.VisualStudio.2022.BuildTools   (then use the Developer Command Prompt)",
            "mlir-opt" | "mlir-translate" => "there is no official Windows build: build LLVM with -DLLVM_ENABLE_PROJECTS=mlir, or use WSL and run: sudo apt install mlir-19-tools",
            "docker" => "winget install Docker.DockerDesktop",
            _ => return None,
        };
        return Some(s.to_string());
    }
    if cfg!(target_os = "linux") {
        let fam = linux_family();
        let pkg = |apt: &str, dnf: &str| -> String {
            match fam {
                "apt" => format!("sudo apt install {apt}"),
                "dnf" => format!("sudo dnf install {dnf}"),
                _ => format!("install with your package manager (Debian/Ubuntu package: {apt})"),
            }
        };
        let s = match id {
            "cmake" => pkg("cmake", "cmake"),
            "ninja" => pkg("ninja-build", "ninja-build"),
            "python" => pkg("python3 python-is-python3", "python3 python-unversioned-command"),
            "cargo" | "rustc" => rustup.to_string(),
            "git" => pkg("git", "git"),
            "gcc" => pkg("gcc", "gcc"),
            "g++" => pkg("g++", "gcc-c++"),
            "make" => pkg("make", "make"),
            "clang" | "clang++" => pkg("clang", "clang"),
            "llc" | "opt" | "llvm-config" => pkg("llvm", "llvm"),
            "lld" => pkg("lld", "lld"),
            "mlir-opt" | "mlir-translate" => match fam {
                "apt" => "sudo apt install mlir-19-tools   (the version in the name depends on your release; see https://apt.llvm.org)".to_string(),
                "dnf" => "sudo dnf install mlir".to_string(),
                _ => "install the MLIR tools from your distribution or build LLVM with -DLLVM_ENABLE_PROJECTS=mlir".to_string(),
            },
            "ccache" => pkg("ccache", "ccache"),
            "docker" => pkg("docker.io", "moby-engine"),
            _ => return None,
        };
        return Some(s);
    }
    None
}

// ---------------------------------------------------------------------------- checking

/// Text some Windows installs print instead of a version: the Store stub for `python`.
fn looks_like_a_stub(info: &ToolInfo) -> bool {
    let b = info.banner.as_deref().unwrap_or("").to_ascii_lowercase();
    b.starts_with("(failed to run)") || b.contains("microsoft store") || b.contains("was not found") || b.contains("not recognized")
}

fn check_required(id: &str, need: &Need, min: Option<&String>) -> (DoctorTool, Vec<String>) {
    let info = toolchain::probe_named(id);
    let usable = info.found && !(info.version.is_none() && looks_like_a_stub(&info));
    let version_ok = match (&info.version, min) {
        (Some(v), Some(m)) if usable => version_at_least(v, m),
        _ => None,
    };
    let by: Vec<String> = need.by.iter().cloned().collect();
    let mut problems = Vec::new();
    let mut note = None;

    if !info.found {
        problems.push(format!("'{id}' is not installed (needed by {})", by.join(", ")));
    } else if !usable {
        let msg = "found on PATH but it does not run (on Windows 'python' is often the Microsoft Store stub)";
        problems.push(format!("'{id}': {msg}"));
        note = Some(msg.to_string());
    } else if version_ok == Some(false) {
        let msg = format!("version {} is older than the required {}", info.version.clone().unwrap_or_default(), min.cloned().unwrap_or_default());
        problems.push(format!("'{id}': {msg}"));
        note = Some(msg);
    }
    // A stage that runs `python` literally fails on a machine that only has `python3`.
    if info.found && usable {
        for lit in &need.literals {
            if which::which(lit).is_err() {
                let msg = format!("BLOCKING: stages run `{lit}` literally, but only '{id}' under another name was found");
                problems.push(format!("`{lit}` is not on PATH although '{id}' is installed (needed by {})", by.join(", ")));
                note = Some(msg);
            }
        }
    }
    let bad = !info.found || !usable || version_ok == Some(false) || note.is_some();
    let tool = DoctorTool {
        id: id.to_string(),
        kind: info.kind.clone(),
        found: info.found,
        usable,
        path: info.path.clone(),
        version: info.version.clone(),
        min_version: min.cloned(),
        version_ok,
        needed_by: by,
        required: true,
        install: if bad { install_hint(id) } else { None },
        note,
    };
    (tool, problems)
}

fn optional_tool(info: &ToolInfo) -> DoctorTool {
    let note = if info.found {
        None
    } else {
        match info.id.as_str() {
            "mlir-opt" | "mlir-translate" => Some("optional: without it the MLIR stage is skipped, not failed".to_string()),
            "cl" if !cfg!(windows) => Some("Windows only".to_string()),
            _ => Some("optional".to_string()),
        }
    };
    DoctorTool {
        id: info.id.clone(),
        kind: info.kind.clone(),
        found: info.found,
        usable: info.found,
        path: info.path.clone(),
        version: info.version.clone(),
        min_version: None,
        version_ok: None,
        needed_by: vec![],
        required: false,
        install: if info.found { None } else { install_hint(&info.id) },
        note,
    }
}

/// Inspect this machine. With a `project`, also check what its pipeline needs.
pub fn run(project: Option<&Path>, pipeline_file: Option<&Path>) -> Result<DoctorReport, String> {
    let mut report = DoctorReport {
        os: std::env::consts::OS.into(),
        arch: std::env::consts::ARCH.into(),
        project: None,
        pipeline: None,
        required: vec![],
        toolchain: vec![],
        problems: vec![],
        ready: true,
    };
    let mut required_ids: BTreeSet<String> = BTreeSet::new();

    if let Some(p) = project {
        let abs = std::path::absolute(p).map_err(|e| format!("bad project path: {e}"))?;
        let cfg = pipeline::load_config(&abs, pipeline_file)?;
        report.project = Some(crate::util::fwd(&abs));
        report.pipeline = Some(cfg.name.clone());
        let needs = collect_needs(&cfg);
        // Probe in parallel; the order of the report stays alphabetical.
        let mins = &cfg.min_versions;
        let results: Vec<(DoctorTool, Vec<String>)> = std::thread::scope(|s| {
            let hs: Vec<_> = needs.iter().map(|(id, need)| s.spawn(move || check_required(id, need, mins.get(id)))).collect();
            hs.into_iter().map(|h| h.join().expect("doctor thread panicked")).collect()
        });
        for (tool, problems) in results {
            required_ids.insert(tool.id.clone());
            report.problems.extend(problems);
            report.required.push(tool);
        }
    }

    for info in toolchain::scan(false) {
        if !required_ids.contains(&info.id) {
            report.toolchain.push(optional_tool(&info));
        }
    }
    report.ready = !report.required.iter().any(|t| t.blocking());
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_compare_numerically_not_as_text() {
        assert_eq!(version_at_least("3.31.1", "3.20"), Some(true));
        assert_eq!(version_at_least("3.9.0", "3.20"), Some(false), "3.9 is older than 3.20");
        assert_eq!(version_at_least("3.20", "3.20.0"), Some(true));
        assert_eq!(version_at_least("1.12.1", "1.10"), Some(true));
        assert_eq!(version_at_least("v18.1.3-rc1", "17"), Some(true));
        assert_eq!(version_at_least("garbage", "1.0"), None);
    }

    fn cfg(json: &str) -> PipelineConfig {
        serde_json::from_str(json).expect("config")
    }

    #[test]
    fn needs_come_from_requires_and_the_program_each_stage_runs() {
        let c = cfg(r#"{
          "name": "t",
          "stages": [
            {"id": "cfg", "name": "c", "run": ["cmake", "-S", "{src}"], "requires": ["cmake", "ninja"]},
            {"id": "unit", "name": "u", "run": ["ctest", "--test-dir", "{build}"]},
            {"id": "smoke", "name": "s", "run": ["python", "x.py"], "requires": ["python"]},
            {"id": "tool", "name": "t", "run": ["{build}/bin/mytool"]}
          ],
          "reproducibility": [{"id": "img", "name": "i", "requires": ["python"], "command": ["python", "r.py"]}]
        }"#);
        let n = collect_needs(&c);
        let ids: Vec<&String> = n.keys().collect();
        assert_eq!(ids, vec!["cmake", "ninja", "python"], "ctest folds into cmake; a {{placeholder}} path is not a tool");
        assert!(n["cmake"].by.contains("unit"), "a stage with no `requires` still needs what it runs");
        assert!(n["cmake"].literals.contains("ctest"));
        assert!(n["python"].by.contains("repro:img"));
    }

    #[test]
    fn a_missing_tool_blocks_and_gets_an_install_hint() {
        let c = cfg(r#"{"name":"t","stages":[{"id":"a","name":"a","run":["definitely-not-a-real-tool-xyz"],"requires":["definitely-not-a-real-tool-xyz"]}]}"#);
        let n = collect_needs(&c);
        let (tool, problems) = check_required("definitely-not-a-real-tool-xyz", &n["definitely-not-a-real-tool-xyz"], None);
        assert!(!tool.found && tool.blocking());
        assert!(problems[0].contains("not installed"));
        assert!(tool.install.is_none(), "no invented hint for an unknown tool");
    }

    #[test]
    fn a_version_below_the_minimum_blocks() {
        // `rustc` or `cargo` is on every machine that builds this crate; require an absurd minimum.
        let c = cfg(r#"{"name":"t","stages":[{"id":"a","name":"a","run":["cargo","--version"],"requires":["cargo"]}]}"#);
        let n = collect_needs(&c);
        let min = "999.0".to_string();
        let (tool, problems) = check_required("cargo", &n["cargo"], Some(&min));
        assert_eq!(tool.version_ok, Some(false), "{tool:?}");
        assert!(tool.blocking());
        assert!(problems.iter().any(|p| p.contains("older than")), "{problems:?}");
        let ok = "0.1".to_string();
        let (tool, _) = check_required("cargo", &n["cargo"], Some(&ok));
        assert_eq!(tool.version_ok, Some(true));
        assert!(!tool.blocking());
    }

    #[test]
    fn optional_llvm_and_mlir_tools_never_block() {
        let info = toolchain::probe_named("mlir-opt");
        let t = optional_tool(&info);
        assert!(!t.required && !t.blocking());
    }
}
