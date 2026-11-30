//! Toolchain discovery and verification.
//!
//! `scan` looks for the tools a compiler-release engineer cares about (GCC, Clang, LLVM tools,
//! MLIR, Rust, CMake, Ninja, Python, Docker, ...). `probe` accepts *any* executable the user
//! points at: it reports version, target and hash, and with `sanity` actually compiles and runs
//! a tiny program so "connected" means "works", not just "exists".

use crate::sandbox::run_capture;
use crate::util::sha256_file;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Sanity {
    pub ok: bool,
    pub detail: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ToolInfo {
    pub id: String,
    pub kind: String,
    pub found: bool,
    pub path: Option<String>,
    pub version: Option<String>,
    pub banner: Option<String>,
    pub target: Option<String>,
    pub sha256: Option<String>,
    pub sanity: Option<Sanity>,
}

struct Known {
    id: &'static str,
    kind: &'static str,
    exes: &'static [&'static str],
    version_args: &'static [&'static str],
}

const KNOWN: &[Known] = &[
    Known { id: "gcc", kind: "gcc", exes: &["gcc", "gcc-14", "gcc-13", "gcc-12"], version_args: &["--version"] },
    Known { id: "g++", kind: "gcc", exes: &["g++", "g++-14", "g++-13", "g++-12"], version_args: &["--version"] },
    Known { id: "clang", kind: "clang", exes: &["clang", "clang-20", "clang-19", "clang-18", "clang-17", "clang-16"], version_args: &["--version"] },
    Known { id: "clang++", kind: "clang", exes: &["clang++", "clang++-20", "clang++-19", "clang++-18", "clang++-17"], version_args: &["--version"] },
    Known { id: "cl", kind: "msvc", exes: &["cl"], version_args: &[] },
    Known { id: "llc", kind: "llvm", exes: &["llc", "llc-19", "llc-18"], version_args: &["--version"] },
    Known { id: "opt", kind: "llvm", exes: &["opt", "opt-19", "opt-18"], version_args: &["--version"] },
    Known { id: "lld", kind: "llvm", exes: &["ld.lld", "lld", "lld-link"], version_args: &["--version"] },
    Known { id: "llvm-config", kind: "llvm", exes: &["llvm-config", "llvm-config-19", "llvm-config-18"], version_args: &["--version"] },
    Known { id: "mlir-opt", kind: "mlir", exes: &["mlir-opt", "mlir-opt-20", "mlir-opt-19", "mlir-opt-18", "mlir-opt-17"], version_args: &["--version"] },
    Known { id: "mlir-translate", kind: "mlir", exes: &["mlir-translate", "mlir-translate-19", "mlir-translate-18"], version_args: &["--version"] },
    Known { id: "rustc", kind: "rust", exes: &["rustc"], version_args: &["--version"] },
    Known { id: "cargo", kind: "build", exes: &["cargo"], version_args: &["--version"] },
    Known { id: "cmake", kind: "build", exes: &["cmake"], version_args: &["--version"] },
    Known { id: "ninja", kind: "build", exes: &["ninja"], version_args: &["--version"] },
    Known { id: "make", kind: "build", exes: &["make", "gmake", "mingw32-make"], version_args: &["--version"] },
    Known { id: "ccache", kind: "build", exes: &["ccache"], version_args: &["--version"] },
    Known { id: "python", kind: "runtime", exes: &["python3", "python"], version_args: &["--version"] },
    Known { id: "git", kind: "vcs", exes: &["git"], version_args: &["--version"] },
    Known { id: "docker", kind: "container", exes: &["docker"], version_args: &["--version"] },
];

fn version_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(\d+\.\d+(?:\.\d+)?(?:[-+.\w]*)?)").unwrap())
}

pub fn classify(path: &Path) -> &'static str {
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
    if stem.starts_with("mlir") {
        "mlir"
    } else if stem.contains("clang") {
        "clang"
    } else if stem.starts_with("llc") || stem == "opt" || stem.contains("lld") || stem.starts_with("llvm") {
        "llvm"
    } else if stem.starts_with("gcc") || stem.starts_with("g++") || stem.starts_with("cc") || stem.starts_with("c++") || stem.contains("-gcc") || stem.contains("-g++") {
        "gcc"
    } else if stem.starts_with("rustc") {
        "rust"
    } else if stem == "cl" {
        "msvc"
    } else {
        "other"
    }
}

fn first_line(text: &str) -> Option<String> {
    text.lines().map(str::trim).find(|l| !l.is_empty()).map(|l| l.chars().take(200).collect())
}

fn describe(id: &str, kind: &str, path: &Path, version_args: &[&str]) -> ToolInfo {
    let mut argv = vec![path.to_string_lossy().into_owned()];
    argv.extend(version_args.iter().map(|s| s.to_string()));
    let (outcome, text) = run_capture(&argv, &std::env::temp_dir(), 15);
    let ran = outcome.status == crate::sandbox::RunStatus::Exited;
    // `cl` and a few others exit non-zero when printing their banner; the banner is what we need.
    let version = if ran { version_re().captures(&text).map(|c| c[1].to_string()) } else { None };
    let target = if matches!(kind, "gcc" | "clang") && ran {
        let (o, t) = run_capture(&[path.to_string_lossy().into_owned(), "-dumpmachine".into()], &std::env::temp_dir(), 10);
        if o.success() { first_line(&t) } else { None }
    } else {
        None
    };
    ToolInfo {
        id: id.into(),
        kind: kind.into(),
        found: true,
        path: Some(path.to_string_lossy().into_owned()),
        version,
        banner: if ran { first_line(&text) } else { first_line(&text).map(|l| format!("(failed to run) {l}")) },
        target,
        sha256: sha256_file(path).ok(),
        sanity: None,
    }
}

fn not_found(id: &str, kind: &str) -> ToolInfo {
    ToolInfo { id: id.into(), kind: kind.into(), found: false, path: None, version: None, banner: None, target: None, sha256: None, sanity: None }
}

/// Describe the first candidate executable that actually runs. Merely being on PATH is not
/// enough: on Windows `python3` is usually the Microsoft Store stub (it prints "Python was not
/// found" and exits), while the real interpreter is `python`. If none of the candidates reports
/// a version, the first one found is returned so the caller can still say what it saw.
fn describe_best(k: &Known) -> Option<ToolInfo> {
    let mut first: Option<ToolInfo> = None;
    for e in k.exes {
        let Ok(p) = which::which(e) else { continue };
        let info = describe(k.id, k.kind, &p, k.version_args);
        // `cl` has no version flag and prints its banner on stderr with a non-zero exit.
        if info.version.is_some() || k.version_args.is_empty() {
            return Some(info);
        }
        first.get_or_insert(info);
    }
    first
}

/// Discover every known tool (in parallel). Order follows the `KNOWN` table.
pub fn scan(sanity: bool) -> Vec<ToolInfo> {
    std::thread::scope(|scope| {
        let handles: Vec<_> = KNOWN
            .iter()
            .map(|k| {
                scope.spawn(move || match describe_best(k) {
                    Some(mut info) => {
                        if sanity {
                            if let Some(p) = info.path.clone() {
                                info.sanity = sanity_check(Path::new(&p), &info.kind, k.id.ends_with("++"));
                            }
                        }
                        info
                    }
                    None => not_found(k.id, k.kind),
                })
            })
            .collect();
        handles.into_iter().map(|h| h.join().expect("probe thread panicked")).collect()
    })
}

/// Resolve a single tool by id (`gcc`, `mlir-opt`, ...) or file path, for pipeline pre-flight.
pub fn probe_named(name: &str) -> ToolInfo {
    if let Some(k) = KNOWN.iter().find(|k| k.id == name || k.exes.contains(&name)) {
        return match describe_best(k) {
            Some(mut info) => {
                info.id = name.to_string();
                info
            }
            None => not_found(name, k.kind),
        };
    }
    match which::which(name) {
        Ok(p) => describe(name, classify(&p), &p, &["--version"]),
        Err(_) => not_found(name, "other"),
    }
}

/// Probe any executable the user supplies.
pub fn probe(path: &Path, sanity: bool) -> ToolInfo {
    if !path.is_file() {
        return not_found(&path.to_string_lossy(), "other");
    }
    let kind = classify(path);
    let id = path.file_stem().and_then(|s| s.to_str()).unwrap_or("tool").to_string();
    let args: &[&str] = if kind == "msvc" { &[] } else { &["--version"] };
    let mut info = describe(&id, kind, path, args);
    if sanity {
        let cpp = id.ends_with("++") || id.contains("cpp");
        info.sanity = sanity_check(path, kind, cpp);
    }
    info
}

/// Compile and run a tiny program with the tool. `None` = not applicable to this kind of tool.
pub fn sanity_check(path: &Path, kind: &str, cpp: bool) -> Option<Sanity> {
    let (ext, source, extra): (&str, &str, Vec<String>) = match kind {
        "gcc" | "clang" if cpp => ("cpp", "#include <cstdio>\nint main(){std::puts(\"rmake-ok\");return 0;}\n", vec![]),
        "gcc" | "clang" => ("c", "#include <stdio.h>\nint main(void){puts(\"rmake-ok\");return 0;}\n", vec![]),
        "rust" => ("rs", "fn main(){println!(\"rmake-ok\");}\n", vec![]),
        "mlir" => {
            // mlir-opt cannot compile; check that it parses a trivial module instead.
            let dir = scratch_dir()?;
            let file = dir.join("t.mlir");
            std::fs::write(&file, "module {\n  func.func @f() {\n    return\n  }\n}\n").ok()?;
            let (o, t) = run_capture(
                &[path.to_string_lossy().into_owned(), "--allow-unregistered-dialect".into(), file.to_string_lossy().into_owned()],
                &dir,
                30,
            );
            let _ = std::fs::remove_dir_all(&dir);
            return Some(Sanity {
                ok: o.success() && t.contains("func"),
                detail: if o.success() { "parsed and printed a test module".into() } else { first_line(&t).unwrap_or_else(|| "failed".into()) },
            });
        }
        _ => return None,
    };
    let dir = scratch_dir()?;
    let src = dir.join(format!("hello.{ext}"));
    std::fs::write(&src, source).ok()?;
    let exe = dir.join(if cfg!(windows) { "hello.exe" } else { "hello" });
    let mut argv = vec![path.to_string_lossy().into_owned(), src.to_string_lossy().into_owned(), "-o".into(), exe.to_string_lossy().into_owned()];
    argv.extend(extra);
    let (co, ct) = run_capture(&argv, &dir, 60);
    let result = if !co.success() {
        Sanity { ok: false, detail: format!("compile failed: {}", first_line(&ct).unwrap_or_default()) }
    } else {
        let (ro, rt) = run_capture(&[exe.to_string_lossy().into_owned()], &dir, 10);
        if ro.success() && rt.trim() == "rmake-ok" {
            Sanity { ok: true, detail: "compiled and ran a test program".into() }
        } else {
            Sanity { ok: false, detail: format!("built but output was wrong: {:?}", rt.trim()) }
        }
    };
    let _ = std::fs::remove_dir_all(&dir);
    Some(result)
}

fn scratch_dir() -> Option<PathBuf> {
    let dir = std::env::temp_dir().join(format!(
        "rmake-probe-{}-{}",
        std::process::id(),
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0)
    ));
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir)
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_working_interpreter_beats_an_earlier_candidate_that_does_not_run() {
        // `python3` first, `python` second. Whatever this machine has, if any candidate runs,
        // the result must report a version (a Store stub must never win over a real python).
        let info = super::probe_named("python");
        if info.found {
            let any_runs = ["python3", "python"].iter().any(|e| {
                which::which(e)
                    .ok()
                    .map(|p| super::describe("python", "runtime", &p, &["--version"]).version.is_some())
                    .unwrap_or(false)
            });
            assert_eq!(info.version.is_some(), any_runs, "{info:?}");
        }
    }

    use super::*;

    #[test]
    fn classification() {
        assert_eq!(classify(Path::new("/usr/bin/clang-18")), "clang");
        assert_eq!(classify(Path::new("x86_64-linux-gnu-gcc-13")), "gcc");
        assert_eq!(classify(Path::new("mlir-opt")), "mlir");
        assert_eq!(classify(Path::new("C:/x/cl.exe")), "msvc");
        assert_eq!(classify(Path::new("whatever.exe")), "other");
    }

    #[test]
    fn version_regex_handles_common_banners() {
        let r = version_re();
        assert_eq!(&r.captures("cmake version 4.0.3").unwrap()[1], "4.0.3");
        assert_eq!(&r.captures("Python 3.12.10").unwrap()[1], "3.12.10");
        assert_eq!(&r.captures("1.12.1").unwrap()[1], "1.12.1");
        assert_eq!(&r.captures("  LLVM version 19.1.0").unwrap()[1], "19.1.0");
    }

    #[test]
    fn missing_tool_reports_not_found() {
        let t = probe_named("definitely-not-a-real-tool-xyz");
        assert!(!t.found);
    }

    #[test]
    fn cargo_is_found_with_version() {
        let t = probe_named("cargo");
        assert!(t.found && t.version.is_some() && t.sha256.is_some());
    }

    #[test]
    fn rustc_passes_the_sanity_compile() {
        let t = probe_named("rustc");
        let p = PathBuf::from(t.path.expect("rustc on PATH"));
        let s = sanity_check(&p, "rust", false).unwrap();
        assert!(s.ok, "{}", s.detail);
    }
}
