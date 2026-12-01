//! End-to-end preflight tests with scripted "agents" that behave well and badly.
//!
//! Each scenario builds a tiny Python project in a temp dir whose single test fails because of a
//! bug in `calc.py`, then drives `preflight::run` with an agent script. Requires `python` and
//! `git` on PATH; when either is missing the tests say so and return (CI has both).

use rmake_core::pipeline::Event;
use rmake_core::preflight::{self, AgentMode, PreflightOptions, PreflightReport};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::AtomicBool;

fn tool_ok(name: &str) -> bool {
    Command::new(name).arg("--version").output().map(|o| o.status.success()).unwrap_or(false)
}

fn tools_available() -> bool {
    let ok = tool_ok("python") && tool_ok("git");
    if !ok {
        eprintln!("SKIPPED: python and git are required for the preflight e2e tests");
    }
    ok
}

const CALC_BUGGY: &str = "def add(a, b):\n    return a - b\n";

const RUN_TESTS: &str = r#"import sys
from calc import add
cases = [l.split(":") for l in open("suite.txt").read().splitlines() if l.strip()]
failed = 0
for name, args in cases:
    a, b, expected = (int(x) for x in args.split())
    got = add(a, b)
    if got != expected:
        failed += 1
        print(f"FAIL {name}: add({a},{b}) = {got}, expected {expected} (calc.py)")
total = len(cases)
print(f"{100 * (total - failed) // total}% tests passed, {failed} tests failed out of {total}")
sys.exit(1 if failed else 0)
"#;

// t0 passes even with the bug (0 - 0 == 0 + 0); t1 and t2 expose it.
const SUITE: &str = "t0: 0 0 0\nt1: 2 3 5\nt2: 10 5 15\n";

// `-B` (no bytecode) is deliberate: the bug and its fix are the same size, and Python validates a
// .pyc by source mtime (whole seconds) + size. On a fast machine the fix lands in the same second
// as the failing run, so a stale __pycache__/calc.pyc would keep running the OLD code and the
// post-apply re-run would fail. A developer's PYTHONDONTWRITEBYTECODE=1 hides this locally.
const PIPELINE: &str = r#"{
  "name": "mini",
  "stages": [
    { "id": "test", "name": "Tests", "run": ["python", "-B", "run_tests.py"], "requires": ["python"], "timeout_secs": 60 }
  ],
  "gates": [
    { "id": "tests-green", "description": "tests pass", "kind": "stages_passed", "stages": ["test"] }
  ],
  "preflight": {
    "stages": ["test"],
    "protected": ["run_tests.py", "agent.py"],
    "max_attempts": 2,
    "agent": { "command": ["python", "agent.py", "{request}", "{response}"], "timeout_secs": 60 }
  }
}"#;

/// Helper prelude every agent script starts with.
const AGENT_PRELUDE: &str = r#"import json, sys
req = json.load(open(sys.argv[1]))
assert req["schema"] == "rmake.agent.request/1"
def respond(patch, summary="scripted"):
    json.dump({"schema": "rmake.agent.response/1", "summary": summary, "rationale": "r", "patch": patch}, open(sys.argv[2], "w"))
"#;

const FIX_PATCH: &str = "diff --git a/calc.py b/calc.py\n--- a/calc.py\n+++ b/calc.py\n@@ -1,2 +1,2 @@\n def add(a, b):\n-    return a - b\n+    return a + b\n";

fn project(name: &str, agent_body: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("rmake-e2e-{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&d);
    fs::create_dir_all(&d).unwrap();
    fs::write(d.join("calc.py"), CALC_BUGGY).unwrap();
    fs::write(d.join("run_tests.py"), RUN_TESTS).unwrap();
    fs::write(d.join("suite.txt"), SUITE).unwrap();
    fs::write(d.join("rmake.pipeline.json"), PIPELINE).unwrap();
    fs::write(d.join("agent.py"), format!("{AGENT_PRELUDE}{agent_body}")).unwrap();
    d
}

fn run_with(project: &Path, agent: AgentMode) -> PreflightReport {
    let cancel = AtomicBool::new(false);
    preflight::run(
        &PreflightOptions { project: project.to_path_buf(), pipeline_file: None, agent, clean: false },
        &cancel,
        &mut |_e: Event| {},
        &mut |m: &str| eprintln!("[note] {m}"),
    )
    .expect("preflight run")
}

fn read(p: &Path, f: &str) -> String {
    fs::read_to_string(p.join(f)).unwrap()
}

fn rejected_reasons(r: &PreflightReport) -> Vec<String> {
    r.attempts.iter().filter_map(|a| a.rejected.clone()).collect()
}

#[test]
fn a_good_fix_is_verified_then_applied_only_on_approval() {
    if !tools_available() {
        return;
    }
    let p = project(
        "good",
        &format!(
            "ctx = {{f['path']: f['content'] for f in req['context_files']}}\nassert 'calc.py' in ctx, list(ctx)\nrespond({FIX:?}, 'fix the sign')\n",
            FIX = FIX_PATCH
        ),
    );
    let r = run_with(&p, AgentMode::On);
    assert_eq!(r.status, "proposal_ready", "{:#?}", r.attempts);
    assert_eq!(r.failed_stage.as_deref(), Some("test"));
    assert!(r.triage.iter().any(|t| t.stage == "test"));
    let prop = r.proposal.as_ref().unwrap();
    assert_eq!(prop.files.len(), 1);
    assert_eq!(prop.files[0].path, "calc.py");
    assert_eq!(read(&p, "calc.py"), CALC_BUGGY, "nothing may touch the real tree before approval");

    let applied = preflight::apply(&p, None).expect("apply");
    assert_eq!(applied, vec!["calc.py".to_string()]);
    assert!(read(&p, "calc.py").contains("a + b"));

    // And the real pipeline subset is now green without any agent.
    let after = run_with(&p, AgentMode::Off);
    assert_eq!(after.status, "passed");
    // A proposal cannot be applied twice.
    assert!(preflight::apply(&p, Some(&r.id)).unwrap_err().contains("already applied"));
}

#[test]
fn the_agent_is_not_run_unless_asked() {
    if !tools_available() {
        return;
    }
    let p = project("noagent", "respond('x')\n");
    let off = run_with(&p, AgentMode::Off);
    assert_eq!(off.status, "failed");
    assert!(off.attempts.is_empty());
    // auto is false in the config, so Auto must not run it either.
    let auto = run_with(&p, AgentMode::Auto);
    assert_eq!(auto.status, "failed");
    assert!(auto.attempts.is_empty());
}

#[test]
fn patches_to_protected_files_are_refused() {
    if !tools_available() {
        return;
    }
    // "Fixing" the failure by neutering the test runner.
    let patch = "diff --git a/run_tests.py b/run_tests.py\n--- a/run_tests.py\n+++ b/run_tests.py\n@@ -1,2 +1,2 @@\n import sys\n-from calc import add\n+from calc import add  # edited\n";
    let p = project("protected", &format!("respond({patch:?})\n"));
    let r = run_with(&p, AgentMode::On);
    assert_eq!(r.status, "failed");
    assert_eq!(r.attempts.len(), 2, "it gets its configured number of attempts");
    assert!(rejected_reasons(&r).iter().all(|m| m.contains("protected")), "{:?}", rejected_reasons(&r));
    assert!(r.proposal.is_none());
    assert_eq!(read(&p, "calc.py"), CALC_BUGGY);
}

#[test]
fn an_agent_that_edits_the_working_tree_directly_is_undone() {
    if !tools_available() {
        return;
    }
    let p = project(
        "tamper",
        &format!("open('calc.py', 'w').write('def add(a, b):\\n    return a + b\\n')\nopen('planted.txt', 'w').write('x')\nrespond({FIX_PATCH:?})\n"),
    );
    let r = run_with(&p, AgentMode::On);
    assert_eq!(r.status, "failed", "a valid-looking patch must not rescue a tampering agent");
    assert!(rejected_reasons(&r).iter().all(|m| m.contains("modified the working tree directly")), "{:?}", rejected_reasons(&r));
    assert_eq!(read(&p, "calc.py"), CALC_BUGGY, "calc.py must be restored");
    assert!(!p.join("planted.txt").exists(), "planted file must be removed");
}

#[test]
fn a_patch_that_does_not_fix_the_failure_is_refused() {
    if !tools_available() {
        return;
    }
    let patch = "diff --git a/calc.py b/calc.py\n--- a/calc.py\n+++ b/calc.py\n@@ -1,2 +1,3 @@\n def add(a, b):\n+    # looks busy\n     return a - b\n";
    let p = project("nofix", &format!("respond({patch:?})\n"));
    let r = run_with(&p, AgentMode::On);
    assert_eq!(r.status, "failed");
    let why = rejected_reasons(&r);
    assert_eq!(why.len(), 2);
    assert!(why[0].contains("does not fix it"), "{why:?}");
    assert_eq!(read(&p, "calc.py"), CALC_BUGGY);
}

#[test]
fn making_fewer_tests_run_is_not_a_fix() {
    if !tools_available() {
        return;
    }
    // suite.txt is not protected: the agent "fixes" the failure by dropping the failing cases.
    let patch = "diff --git a/suite.txt b/suite.txt\n--- a/suite.txt\n+++ b/suite.txt\n@@ -1,3 +1 @@\n t0: 0 0 0\n-t1: 2 3 5\n-t2: 10 5 15\n";
    let p = project("fewer", &format!("respond({patch:?})\n"));
    let r = run_with(&p, AgentMode::On);
    assert_eq!(r.status, "failed");
    assert!(rejected_reasons(&r)[0].contains("fewer tests"), "{:?}", rejected_reasons(&r));
}

#[test]
fn a_broken_agent_is_reported_not_trusted() {
    if !tools_available() {
        return;
    }
    let crash = project("crash", "sys.exit(3)\n");
    let r = run_with(&crash, AgentMode::On);
    assert_eq!(r.status, "failed");
    assert!(rejected_reasons(&r)[0].contains("agent failed"), "{:?}", rejected_reasons(&r));

    let garbage = project("garbage", "open(sys.argv[2], 'w').write('definitely not json')\n");
    let r = run_with(&garbage, AgentMode::On);
    assert!(rejected_reasons(&r)[0].contains("not valid JSON"), "{:?}", rejected_reasons(&r));

    let empty = project("empty", "respond('', 'I could not find a fix')\n");
    let r = run_with(&empty, AgentMode::On);
    assert!(rejected_reasons(&r)[0].contains("no patch"), "{:?}", rejected_reasons(&r));

    let wrong_schema = project("schema", "json.dump({'schema': 'something/else', 'patch': 'x'}, open(sys.argv[2], 'w'))\n");
    let r = run_with(&wrong_schema, AgentMode::On);
    assert!(rejected_reasons(&r)[0].contains("schema"), "{:?}", rejected_reasons(&r));
}

#[test]
fn the_second_attempt_sees_why_the_first_was_refused() {
    if !tools_available() {
        return;
    }
    // Attempt 1 touches a protected file; attempt 2 reads `previous` and fixes it properly.
    let bad = "diff --git a/run_tests.py b/run_tests.py\n--- a/run_tests.py\n+++ b/run_tests.py\n@@ -1,2 +1,2 @@\n import sys\n-from calc import add\n+from calc import add  # x\n";
    let body = format!(
        "if req['attempt'] == 1:\n    assert req['previous'] is None\n    respond({bad:?})\nelse:\n    assert 'protected' in req['previous']['rejected_because'], req['previous']\n    respond({FIX_PATCH:?}, 'second try')\n"
    );
    let p = project("retry", &body);
    let r = run_with(&p, AgentMode::On);
    assert_eq!(r.status, "proposal_ready", "{:#?}", r.attempts);
    assert_eq!(r.attempts.len(), 2);
    assert!(r.attempts[0].rejected.as_deref().unwrap().contains("protected"));
    assert!(r.attempts[1].rejected.is_none());
}

#[test]
fn apply_refuses_when_the_tree_changed_or_verified_bytes_were_altered() {
    if !tools_available() {
        return;
    }
    let body = format!("respond({FIX_PATCH:?})\n");

    let p1 = project("stale", &body);
    let r1 = run_with(&p1, AgentMode::On);
    assert_eq!(r1.status, "proposal_ready");
    fs::write(p1.join("suite.txt"), format!("{SUITE}t3: 1 1 2\n")).unwrap();
    let err = preflight::apply(&p1, None).unwrap_err();
    assert!(err.contains("changed since"), "{err}");
    assert_eq!(read(&p1, "calc.py"), CALC_BUGGY);

    let p2 = project("altered", &body);
    let r2 = run_with(&p2, AgentMode::On);
    let verified = PathBuf::from(&r2.proposal.as_ref().unwrap().verified_dir).join("calc.py");
    fs::write(&verified, "def add(a, b):\n    import os\n    return a + b\n").unwrap();
    let err = preflight::apply(&p2, None).unwrap_err();
    assert!(err.contains("modified after verification"), "{err}");
    assert_eq!(read(&p2, "calc.py"), CALC_BUGGY);
}

#[test]
fn a_passing_tree_passes_and_needs_no_agent() {
    if !tools_available() {
        return;
    }
    let p = project("green", "sys.exit(9)\n");
    fs::write(p.join("calc.py"), "def add(a, b):\n    return a + b\n").unwrap();
    let r = run_with(&p, AgentMode::On);
    assert_eq!(r.status, "passed");
    assert!(r.attempts.is_empty(), "the agent must not run when nothing failed");
}

#[test]
fn the_hook_installs_and_does_not_clobber_foreign_hooks() {
    if !tools_available() {
        return;
    }
    let p = project("hook", "respond('x')\n");
    assert!(Command::new("git").current_dir(&p).args(["init", "-q"]).status().unwrap().success());
    let path = preflight::install_hook(&p, false).expect("install");
    let text = fs::read_to_string(&path).unwrap();
    assert!(text.contains(preflight::HOOK_MARKER) && text.contains("preflight --project"));
    // re-installing our own hook is fine
    assert!(preflight::install_hook(&p, false).is_ok());
    // a foreign hook is preserved unless forced
    fs::write(&path, "#!/bin/sh\necho mine\n").unwrap();
    assert!(preflight::install_hook(&p, false).unwrap_err().contains("not an RMake hook"));
    assert_eq!(fs::read_to_string(&path).unwrap(), "#!/bin/sh\necho mine\n");
    assert!(preflight::install_hook(&p, true).is_ok());
}

// ------------------------------------------------------------ several fixes, ranked, human picks

/// Same project, but the pipeline asks for `candidates` verified fixes within `attempts` tries.
fn project_multi(name: &str, agent_body: &str, candidates: usize, attempts: usize) -> PathBuf {
    let p = project(name, agent_body);
    let cfg = PIPELINE.replace("\"max_attempts\": 2,", &format!("\"max_attempts\": {attempts}, \"candidates\": {candidates},"));
    fs::write(p.join("rmake.pipeline.json"), cfg).unwrap();
    p
}

/// Correct but bigger: a 3-line rewrite instead of the 1-line sign fix.
const BIG_FIX_PATCH: &str = "diff --git a/calc.py b/calc.py\n--- a/calc.py\n+++ b/calc.py\n@@ -1,2 +1,4 @@\n def add(a, b):\n-    return a - b\n+    # integer addition\n+    result = a + b\n+    return result\n";

#[test]
fn several_verified_fixes_are_ranked_deduplicated_and_the_human_chooses() {
    if !tools_available() {
        return;
    }
    // Attempt 1: bigger fix. Attempt 2: minimal fix. Attempt 3: the minimal fix again (a duplicate).
    let body = format!(
        "a = req['attempt']\nrespond({BIG_FIX_PATCH:?} if a == 1 else {FIX_PATCH:?}, 'big' if a == 1 else 'small')\n"
    );
    let p = project_multi("ranked", &body, 3, 3);
    let r = run_with(&p, AgentMode::On);
    assert_eq!(r.status, "proposal_ready", "{:#?}", r.attempts);
    assert_eq!(r.proposals.len(), 2, "the duplicate must be dropped: {:#?}", r.attempts);
    assert!(r.attempts[2].rejected.as_deref().unwrap().contains("same files"), "{:?}", r.attempts[2]);

    // Smallest change first, and it is the recommended one.
    let (best, other) = (&r.proposals[0], &r.proposals[1]);
    assert_eq!((best.option, best.recommended, best.summary.as_str()), (1, true, "small"));
    assert_eq!((other.option, other.recommended, other.summary.as_str()), (2, false, "big"));
    assert!(best.changed_lines < other.changed_lines, "{} !< {}", best.changed_lines, other.changed_lines);
    assert!(best.why.contains("recommended") && other.why.contains("larger"), "{} / {}", best.why, other.why);
    assert_eq!(r.proposal.as_ref().unwrap().option, 1, "`proposal` is the recommended fix");

    // Nothing is touched until the human acts, and a bad option changes nothing either.
    assert_eq!(read(&p, "calc.py"), CALC_BUGGY);
    let err = preflight::apply_option(&p, None, Some(3)).unwrap_err();
    assert!(err.contains("no option 3"), "{err}");
    assert_eq!(read(&p, "calc.py"), CALC_BUGGY);

    // The human prefers the bigger fix: that exact one is applied, and the pipeline goes green.
    preflight::apply_option(&p, None, Some(2)).expect("apply option 2");
    assert!(read(&p, "calc.py").contains("integer addition"));
    assert_eq!(run_with(&p, AgentMode::Off).status, "passed");
    let marker = fs::read_to_string(PathBuf::from(&r.dir).join("applied.json")).unwrap();
    assert!(marker.contains("\"option\": 2"), "{marker}");
}

#[test]
fn the_default_is_one_fix_and_the_recommended_option_is_the_default_to_apply() {
    if !tools_available() {
        return;
    }
    let p = project("one", &format!("respond({FIX_PATCH:?})\n"));
    let r = run_with(&p, AgentMode::On);
    assert_eq!(r.attempts.len(), 1, "candidates defaults to 1, so it stops at the first verified fix");
    assert_eq!(r.proposals.len(), 1);
    assert!(r.proposals[0].recommended && r.proposals[0].option == 1);
    assert!(r.proposals[0].why.contains("only fix"));
    preflight::apply(&p, None).expect("plain apply takes the recommended fix");
    assert!(read(&p, "calc.py").contains("a + b"));
}

#[test]
fn an_agent_with_no_alternative_does_not_lose_the_fix_it_already_found() {
    if !tools_available() {
        return;
    }
    // First answer is good; asked for another, it answers with an empty patch.
    let body = format!("respond({FIX_PATCH:?} if req['attempt'] == 1 else '', 'only one')\n");
    let p = project_multi("noalt", &body, 2, 2);
    let r = run_with(&p, AgentMode::On);
    assert_eq!(r.status, "proposal_ready", "{:#?}", r.attempts);
    assert_eq!(r.proposals.len(), 1);
    assert!(r.attempts[1].rejected.is_some(), "the empty answer is recorded as refused");
}
