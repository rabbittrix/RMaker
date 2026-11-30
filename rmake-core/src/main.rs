//! `rmake-ci`: the same engine as the desktop app, headless, for CI.
//!
//! Exit codes: 0 ready/ok, 1 not ready, 2 usage or configuration error.

use rmake_core::pipeline::{self, Event, RunOptions, StageStatus};
use rmake_core::sandbox::Stream;
use rmake_core::{release, toolchain, triage};
use std::collections::BTreeMap;
use std::io::Read;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;

const USAGE: &str = "\
rmake-ci - release & validation pipeline runner

USAGE:
  rmake-ci run     [--project DIR] [--pipeline FILE] [--only a,b] [--no-clean] [--release]
                   [--env K=V]... [--json] [--quiet]
  rmake-ci triage  <logfile|->            classify a failure log
  rmake-ci probe   <path> [--sanity]      inspect any compiler/tool (--sanity compiles a test program)
  rmake-ci scan    [--sanity]             list known toolchains on this machine
  rmake-ci notes   [--project DIR]        draft release notes input from git history

EXIT: 0 ready, 1 not ready, 2 usage/config error";

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let code = match args.first().map(String::as_str) {
        Some("run") => cmd_run(&args[1..]),
        Some("triage") => cmd_triage(&args[1..]),
        Some("probe") => cmd_probe(&args[1..]),
        Some("scan") => cmd_scan(&args[1..]),
        Some("notes") => cmd_notes(&args[1..]),
        Some("--version") => {
            println!("rmake-ci {}", env!("CARGO_PKG_VERSION"));
            0
        }
        _ => {
            eprintln!("{USAGE}");
            2
        }
    };
    std::process::exit(code);
}

fn value_of(args: &[String], flag: &str) -> Option<String> {
    args.iter().position(|a| a == flag).and_then(|i| args.get(i + 1)).cloned()
}

fn cmd_run(args: &[String]) -> i32 {
    let json = args.iter().any(|a| a == "--json");
    let quiet = args.iter().any(|a| a == "--quiet");
    let mut extra_env = BTreeMap::new();
    for (i, a) in args.iter().enumerate() {
        if a == "--env" {
            match args.get(i + 1).and_then(|kv| kv.split_once('=')) {
                Some((k, v)) => {
                    extra_env.insert(k.to_string(), v.to_string());
                }
                None => {
                    eprintln!("--env needs K=V");
                    return 2;
                }
            }
        }
    }
    let opts = RunOptions {
        project: PathBuf::from(value_of(args, "--project").unwrap_or_else(|| ".".into())),
        pipeline_file: value_of(args, "--pipeline").map(PathBuf::from),
        only: value_of(args, "--only").map(|s| s.split(',').map(str::to_string).collect()).unwrap_or_default(),
        extra_env,
        clean: !args.iter().any(|a| a == "--no-clean"),
    };
    let cancel = AtomicBool::new(false);
    let mut emit = |ev: Event| {
        if json {
            return;
        }
        match ev {
            Event::RunStarted { run_id, pipeline, version, stages, repro } => {
                println!("== {pipeline} {version} ({run_id}): {} stages, {} reproducibility checks", stages.len(), repro.len());
            }
            Event::StageStarted { id } => println!("-- stage {id}"),
            Event::Log { line, stream, .. } => {
                if !quiet {
                    if stream == Stream::Stderr {
                        eprintln!("   {line}");
                    } else {
                        println!("   {line}");
                    }
                }
            }
            Event::StageFinished { result } => {
                println!("   => {} {:?} ({:.1}s)", result.id, result.status, result.duration_ms as f64 / 1000.0)
            }
            Event::ReproFinished { result } => {
                println!("   => repro:{} {} ({} files)", result.id, result.status, result.files)
            }
            Event::GateEvaluated { result } => {
                println!("   gate {:<28} {} - {}", result.id, if result.passed { "PASS" } else { "FAIL" }, result.detail)
            }
            Event::RunFinished { .. } => {}
        }
    };
    let report = match pipeline::run_pipeline(&opts, &cancel, &mut emit) {
        Ok(r) => r,
        Err(e) => {
            eprintln!("rmake-ci: {e}");
            return 2;
        }
    };

    if json {
        println!("{}", serde_json::to_string_pretty(&report).unwrap_or_default());
    } else {
        println!("\nVERDICT: {}", report.verdict);
        for t in &report.triage {
            println!("\nTRIAGE [{}]: {}", t.stage, t.report.headline);
            if let Some(rc) = &t.report.root_cause {
                println!("  root cause : {}", rc.summary);
                println!("  next step  : {}", rc.suggestion);
                if let Some(test) = &rc.suggested_test {
                    println!("  new test   : {test}");
                }
            }
        }
        println!("\nreport: {}/report.json", report.run_dir);
    }

    if args.iter().any(|a| a == "--release") {
        let project = PathBuf::from(&report.project);
        match release::assemble(&report, &project, &project.join(".rmake").join("dist")) {
            Ok(dir) => println!("release bundle: {}", dir.display()),
            Err(e) => {
                eprintln!("{e}");
                return 1;
            }
        }
    }
    let failed = report.stages.iter().any(|s| matches!(s.status, StageStatus::Failed | StageStatus::TimedOut | StageStatus::Cancelled));
    if report.verdict == "READY" || (report.verdict == "PARTIAL" && !failed) { 0 } else { 1 }
}

fn cmd_triage(args: &[String]) -> i32 {
    let Some(src) = args.first() else {
        eprintln!("{USAGE}");
        return 2;
    };
    let mut text = String::new();
    let ok = if src == "-" {
        std::io::stdin().read_to_string(&mut text).is_ok()
    } else {
        match std::fs::read_to_string(src) {
            Ok(t) => {
                text = t;
                true
            }
            Err(e) => {
                eprintln!("cannot read {src}: {e}");
                false
            }
        }
    };
    if !ok {
        return 2;
    }
    let report = triage::triage(&text);
    if args.iter().any(|a| a == "--json") {
        println!("{}", serde_json::to_string_pretty(&report).unwrap_or_default());
    } else {
        print!("{}", triage::to_markdown(&report));
    }
    if report.root_cause.is_some() { 1 } else { 0 }
}

fn cmd_probe(args: &[String]) -> i32 {
    let Some(path) = args.iter().find(|a| !a.starts_with("--")) else {
        eprintln!("{USAGE}");
        return 2;
    };
    let info = toolchain::probe(std::path::Path::new(path), args.iter().any(|a| a == "--sanity"));
    println!("{}", serde_json::to_string_pretty(&info).unwrap_or_default());
    match (&info.found, &info.sanity) {
        (false, _) => 1,
        (true, Some(s)) if !s.ok => 1,
        _ => 0,
    }
}

fn cmd_scan(args: &[String]) -> i32 {
    let tools = toolchain::scan(args.iter().any(|a| a == "--sanity"));
    for t in &tools {
        println!(
            "{:<15} {:<9} {:<12} {}{}",
            t.id,
            t.kind,
            t.version.clone().unwrap_or_else(|| if t.found { "?".into() } else { "-".into() }),
            t.path.clone().unwrap_or_else(|| "not found".into()),
            t.sanity.as_ref().map(|s| format!("  [{}: {}]", if s.ok { "ok" } else { "FAIL" }, s.detail)).unwrap_or_default()
        );
    }
    0
}

fn cmd_notes(args: &[String]) -> i32 {
    let project = PathBuf::from(value_of(args, "--project").unwrap_or_else(|| ".".into()));
    let n = release::collect_commits(&project);
    println!("{}", serde_json::to_string_pretty(&n).unwrap_or_default());
    0
}
