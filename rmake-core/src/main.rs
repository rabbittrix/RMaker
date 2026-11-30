//! `rmake-ci`: the same engine as the desktop app, headless, for CI.
//!
//! Exit codes: 0 ready/ok, 1 not ready, 2 usage or configuration error, 3 (preflight) failed
//! but a verified fix is ready for a human to review.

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
  rmake-ci preflight [--project DIR] [--pipeline FILE] [--agent|--no-agent] [--clean] [--json] [--quiet]
                                          fast pre-push subset; with an agent, propose + verify a fix
  rmake-ci preflight-apply [--project DIR] [--id ID] [--option N]
                                          apply a verified fix (the human approval step);
                                          N picks one of the ranked options, 1 = recommended
  rmake-ci install-hook [--project DIR] [--force]
                                          git pre-push hook that runs `preflight`
  rmake-ci doctor  [--project DIR] [--pipeline FILE] [--json]
                                          detect the tools this machine has and the project needs
                                          (cmake, python, GCC, LLVM/MLIR...); prints how to fix gaps

EXIT: 0 ready/ok, 1 not ready, 2 usage/config error,
      3 (preflight only) failed, but a VERIFIED fix is ready for you to review";

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let code = match args.first().map(String::as_str) {
        Some("run") => cmd_run(&args[1..]),
        Some("triage") => cmd_triage(&args[1..]),
        Some("probe") => cmd_probe(&args[1..]),
        Some("scan") => cmd_scan(&args[1..]),
        Some("notes") => cmd_notes(&args[1..]),
        Some("preflight") => cmd_preflight(&args[1..]),
        Some("preflight-apply") => cmd_preflight_apply(&args[1..]),
        Some("install-hook") => cmd_install_hook(&args[1..]),
        Some("doctor") => cmd_doctor(&args[1..]),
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

fn cmd_preflight(args: &[String]) -> i32 {
    use rmake_core::preflight::{self, AgentMode};
    let json = args.iter().any(|a| a == "--json");
    let quiet = args.iter().any(|a| a == "--quiet");
    if args.iter().any(|a| a == "--agent") && args.iter().any(|a| a == "--no-agent") {
        eprintln!("--agent and --no-agent are mutually exclusive");
        return 2;
    }
    let agent = if args.iter().any(|a| a == "--agent") {
        AgentMode::On
    } else if args.iter().any(|a| a == "--no-agent") {
        AgentMode::Off
    } else {
        AgentMode::Auto
    };
    let opts = preflight::PreflightOptions {
        project: PathBuf::from(value_of(args, "--project").unwrap_or_else(|| ".".into())),
        pipeline_file: value_of(args, "--pipeline").map(PathBuf::from),
        agent,
        clean: args.iter().any(|a| a == "--clean"),
    };
    let cancel = AtomicBool::new(false);
    let mut emit = |ev: Event| {
        if json {
            return;
        }
        match ev {
            Event::StageStarted { id } => println!("-- preflight stage {id}"),
            Event::Log { line, stream, .. } if !quiet => {
                if stream == Stream::Stderr {
                    eprintln!("   {line}");
                } else {
                    println!("   {line}");
                }
            }
            Event::StageFinished { result } => {
                println!("   => {} {:?} ({:.1}s)", result.id, result.status, result.duration_ms as f64 / 1000.0)
            }
            _ => {}
        }
    };
    let mut note = |msg: &str| {
        if !json {
            println!("[agent] {msg}");
        }
    };
    let report = match preflight::run(&opts, &cancel, &mut emit, &mut note) {
        Ok(r) => r,
        Err(e) => {
            eprintln!("rmake-ci: {e}");
            return 2;
        }
    };
    if json {
        println!("{}", serde_json::to_string_pretty(&report).unwrap_or_default());
    } else {
        match report.status.as_str() {
            "passed" => println!("\nPREFLIGHT: passed"),
            "proposal_ready" => {
                let n = report.proposals.len().max(1);
                if n == 1 {
                    println!("\nPREFLIGHT: failed, but a VERIFIED fix is ready");
                } else {
                    println!("\nPREFLIGHT: failed, but {n} VERIFIED fixes are ready (best first)");
                }
                if let Some(t) = report.triage.first() {
                    if let Some(rc) = &t.report.root_cause {
                        println!("  problem : {}", rc.summary);
                    }
                }
                let list: Vec<_> = if report.proposals.is_empty() { report.proposal.iter().collect() } else { report.proposals.iter().collect() };
                for p in list {
                    println!("\n  option {}{}", p.option.max(1), if p.recommended || n == 1 { "  <- RECOMMENDED" } else { "" });
                    println!("    summary : {}", p.summary);
                    if !p.rationale.is_empty() {
                        println!("    why     : {}", p.rationale);
                    }
                    for f in &p.files {
                        println!("    {:<7} {}", f.kind, f.path);
                    }
                    println!("    ranking : {}", p.why);
                    println!("    patch   : {}", p.patch_file);
                }
                println!("\n  Nothing has been changed in your project. Review the patch, then either:");
                println!("    apply the recommended fix : rmake-ci preflight-apply --project {}", report.project);
                if n > 1 {
                    println!("    apply another option      : rmake-ci preflight-apply --project {} --option N", report.project);
                }
                println!("    or do nothing, and nothing is touched.");
            }
            _ => {
                println!("\nPREFLIGHT: failed ({})", report.failed_stage.clone().unwrap_or_default());
                for t in &report.triage {
                    println!("TRIAGE [{}]: {}", t.stage, t.report.headline);
                    if let Some(rc) = &t.report.root_cause {
                        println!("  root cause : {}", rc.summary);
                        println!("  next step  : {}", rc.suggestion);
                    }
                }
                for a in &report.attempts {
                    println!("agent attempt {}: refused - {}", a.attempt, a.rejected.clone().unwrap_or_default());
                }
                if report.attempts.is_empty() {
                    println!("(no agent was run; use --agent to ask for a verified fix)");
                }
            }
        }
        println!("report: {}/preflight-report.json", report.dir);
    }
    match report.status.as_str() {
        "passed" => 0,
        "proposal_ready" => 3,
        _ => 1,
    }
}

fn cmd_preflight_apply(args: &[String]) -> i32 {
    let project = PathBuf::from(value_of(args, "--project").unwrap_or_else(|| ".".into()));
    let option = match value_of(args, "--option") {
        None => None,
        Some(s) => match s.parse::<usize>() {
            Ok(n) if n >= 1 => Some(n),
            _ => {
                eprintln!("--option needs a number of 1 or more");
                return 2;
            }
        },
    };
    match rmake_core::preflight::apply_option(&project, value_of(args, "--id").as_deref(), option) {
        Ok(files) => {
            for f in &files {
                println!("applied {f}");
            }
            println!("now re-run:  rmake-ci preflight --project {}", project.display());
            0
        }
        Err(e) => {
            eprintln!("rmake-ci: {e}");
            1
        }
    }
}

fn cmd_doctor(args: &[String]) -> i32 {
    // With --project the pipeline's needs are checked; without it, only the toolchain is listed.
    let project = value_of(args, "--project").map(PathBuf::from);
    let pipeline = value_of(args, "--pipeline").map(PathBuf::from);
    let report = match rmake_core::doctor::run(project.as_deref(), pipeline.as_deref()) {
        Ok(r) => r,
        Err(e) => {
            eprintln!("rmake-ci: {e}");
            return 2;
        }
    };
    if args.iter().any(|a| a == "--json") {
        println!("{}", serde_json::to_string_pretty(&report).unwrap_or_default());
        return if report.ready { 0 } else { 1 };
    }
    println!("RMake doctor: {} {}", report.os, report.arch);
    if let Some(name) = &report.pipeline {
        println!("project: {name} ({})", report.project.clone().unwrap_or_default());
    }
    let line = |t: &rmake_core::doctor::DoctorTool| {
        let state = if !t.found {
            if t.required { "MISSING" } else { "-" }
        } else if !t.usable || t.version_ok == Some(false) || t.note.as_deref().map_or(false, |n| n.starts_with("BLOCKING")) {
            "PROBLEM"
        } else {
            "ok"
        };
        let ver = t.version.clone().unwrap_or_else(|| "-".into());
        let min = t.min_version.as_ref().map(|m| format!(" (needs >= {m})")).unwrap_or_default();
        let by = if t.needed_by.is_empty() { String::new() } else { format!("  needed by: {}", t.needed_by.join(", ")) };
        println!("  [{state:<7}] {:<15} {:<12}{min}{by}", t.id, ver);
        if let Some(n) = &t.note {
            if t.found || t.required {
                println!("             {}", n.trim_start_matches("BLOCKING: "));
            }
        }
        if let Some(i) = &t.install {
            println!("             to fix: {i}");
        }
    };
    if report.project.is_some() {
        println!("\nREQUIRED by this project");
        for t in &report.required {
            line(t);
        }
    }
    println!("\nCOMPILER TOOLCHAIN on this machine (GCC, Clang/LLVM, MLIR)");
    let is_compiler = |t: &&rmake_core::doctor::DoctorTool| matches!(t.kind.as_str(), "gcc" | "clang" | "msvc" | "llvm" | "mlir");
    for t in report.toolchain.iter().filter(is_compiler).filter(|t| t.found) {
        line(t);
    }
    let absent: Vec<&str> =
        report.toolchain.iter().filter(is_compiler).filter(|t| !t.found && (t.kind != "msvc" || cfg!(windows))).map(|t| t.id.as_str()).collect();
    if !absent.is_empty() {
        println!("  not found (optional): {}", absent.join(", "));
        for t in report.toolchain.iter().filter(|t| !t.found && matches!(t.id.as_str(), "mlir-opt" | "clang" | "gcc")) {
            if let Some(i) = &t.install {
                println!("    {} -> {i}", t.id);
            }
        }
    }
    let mlir = report.toolchain.iter().any(|t| t.found && t.kind == "mlir");
    println!("  MLIR tools present: {}", if mlir { "yes" } else { "no (the MLIR stage will be skipped)" });
    println!();
    if report.ready {
        println!("DOCTOR: ready");
        0
    } else {
        println!("DOCTOR: NOT READY - {} problem(s):", report.problems.len());
        for p in &report.problems {
            println!("  - {p}");
        }
        println!("Nothing was installed. Run the 'to fix' commands above if you agree, then re-run doctor.");
        1
    }
}

fn cmd_install_hook(args: &[String]) -> i32 {
    let project = PathBuf::from(value_of(args, "--project").unwrap_or_else(|| ".".into()));
    match rmake_core::preflight::install_hook(&project, args.iter().any(|a| a == "--force")) {
        Ok(p) => {
            println!("installed {}", p.display());
            0
        }
        Err(e) => {
            eprintln!("rmake-ci: {e}");
            1
        }
    }
}

fn cmd_notes(args: &[String]) -> i32 {
    let project = PathBuf::from(value_of(args, "--project").unwrap_or_else(|| ".".into()));
    let n = release::collect_commits(&project);
    println!("{}", serde_json::to_string_pretty(&n).unwrap_or_default());
    0
}
