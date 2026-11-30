//! Failure triage: reads a build/test/install log and says what broke and why.
//!
//! This is a deterministic rule engine, not an LLM. That is deliberate: its output is
//! reproducible, unit-tested and auditable. The `Finding` shape is the contract an LLM-backed
//! agent would also have to satisfy, and its output would go through the same gates.

use regex::{Captures, Regex};
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Severity {
    Info,
    Low,
    Medium,
    High,
    Critical,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Finding {
    pub category: String,
    pub severity: Severity,
    /// A symptom of an earlier failure (for example "ctest reports 2 failures").
    pub cascade: bool,
    pub summary: String,
    pub evidence: Vec<String>,
    pub suggestion: String,
    pub suggested_test: Option<String>,
    /// 1-based line number of the first occurrence.
    pub line: usize,
    pub count: usize,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct TriageReport {
    pub headline: String,
    pub root_cause: Option<Finding>,
    pub findings: Vec<Finding>,
    pub lines_scanned: usize,
}

struct Rule {
    re: Regex,
    category: &'static str,
    severity: Severity,
    cascade: bool,
    summary: &'static str,
    suggestion: &'static str,
    test: Option<&'static str>,
}

fn rule(
    pattern: &str,
    category: &'static str,
    severity: Severity,
    cascade: bool,
    summary: &'static str,
    suggestion: &'static str,
    test: Option<&'static str>,
) -> Rule {
    Rule {
        re: Regex::new(pattern).unwrap_or_else(|e| panic!("bad triage regex {pattern}: {e}")),
        category,
        severity,
        cascade,
        summary,
        suggestion,
        test,
    }
}

fn rules() -> &'static Vec<Rule> {
    static RULES: OnceLock<Vec<Rule>> = OnceLock::new();
    RULES.get_or_init(|| {
        use Severity::*;
        vec![
            // ---- the RMake runner's own messages -------------------------------------------
            rule(r"RMAKE: required tool not found: (?P<tool>\S+)", "missing-tool", Critical, false,
                 "Required tool `{tool}` is not installed or not on PATH",
                 "Install `{tool}` on the build host (CI: add it to the setup step) or point the pipeline at another toolchain.", None),
            rule(r"RMAKE: tool not found on PATH: (?P<tool>\S+)", "missing-tool", Critical, false,
                 "Executable `{tool}` was not found on PATH",
                 "Install `{tool}` or fix the stage command; the sandbox only passes an allow-listed environment.", None),
            rule(r"RMAKE: timed out after (?P<secs>\d+)s", "timeout", High, false,
                 "Stage exceeded its {secs}s budget and its process tree was killed",
                 "Look for a hang (waiting on stdin, network, a deadlock) or raise `timeout_secs` if the workload legitimately grew.", None),
            rule(r"RMAKE: output limit", "output-flood", Medium, false,
                 "Process produced more output than the sandbox allows",
                 "A tool is looping or running in verbose mode. Reduce verbosity or fix the infinite output.", None),
            rule(r"RMAKE: cancelled", "cancelled", Info, false,
                 "Run was cancelled by the user", "Re-run the pipeline.", None),
            rule(r"REPRO DIFF id=(?P<id>\S+) file=(?P<file>\S+)", "non-reproducible", High, false,
                 "Output `{file}` differs between two identical builds ({id})",
                 "Look for embedded timestamps, absolute paths, hash-order iteration or locale/timezone dependence in whatever produced `{file}`.",
                 Some("Add a cross-process determinism test that builds `{file}` under different cwd, TZ and PYTHONHASHSEED.")),
            // ---- TCS stack ----------------------------------------------------------------
            rule(r"tcsc: error: (?P<file>[^:]+):(?P<line>\d+): (?P<msg>.*)", "tcs-compile-error", High, false,
                 "tcsc rejected `{file}` at line {line}: {msg}",
                 "Fix the model at that line. If the model is valid, this is a compiler regression: bisect changes under tcs/python/tcsc.",
                 Some("Add a negative test in tests/test_compiler.py asserting this diagnostic and line number.")),
            rule(r"GOLDEN MISMATCH model=(?P<model>\S+).*?reason=(?P<reason>.*)", "golden-mismatch", High, false,
                 "Golden output for `{model}` changed: {reason}",
                 "If the change is intended, review it and run `tcs golden update`, committing the new golden file. If not, the compiler or runtime regressed: bisect.",
                 Some("Pin the offending input vector as a dedicated case in the golden set.")),
            rule(r"SMOKE FAIL: (?P<msg>.*)", "package-smoke", High, false,
                 "Packaged toolchain failed its smoke test: {msg}",
                 "The archive is broken or incomplete. Check install() rules in CMakeLists.txt, launcher scripts and the VERSION file.", None),
            rule(r"tcsrt: error: (?P<msg>.*)", "runtime-error", High, false,
                 "Runtime rejected its input: {msg}",
                 "Either the image is corrupt (re-run the compile and compare image ids) or the runtime validation changed.", None),
            // ---- compilers & linkers ------------------------------------------------------
            rule(r"fatal error: (?P<header>\S+): No such file or directory", "missing-header", High, false,
                 "Header `{header}` cannot be found",
                 "Install the development package that provides it or add its directory with -I / target_include_directories.", None),
            rule(r"(?P<file>[^\s:]+):(?P<line>\d+):(?:\d+:)? (?:fatal )?error: (?P<msg>.*)", "compile-error", High, false,
                 "Compile error in {file}:{line}: {msg}",
                 "Fix the diagnostic at that location. If it appeared after a compiler or standard-library upgrade, compare against the previous toolchain version.", None),
            rule(r"error(?:\[E\d+\])?: could not compile", "rust-build-failed", Medium, true,
                 "cargo reports the crate failed to compile", "See the first `error[...]` above.", None),
            rule(r"error\[(?P<code>E\d+)\]: (?P<msg>.*)", "rust-compile-error", High, false,
                 "rustc {code}: {msg}", "Run `rustc --explain {code}` for details.", None),
            rule(r"undefined reference to [`'](?P<sym>[^']+)'?", "link-error", High, false,
                 "Unresolved symbol `{sym}` at link time",
                 "Link the library that defines `{sym}`, or check for an ABI/ordering mismatch between objects built with different compilers.", None),
            rule(r"unresolved external symbol (?P<sym>\S+)", "link-error", High, false,
                 "Unresolved symbol `{sym}` at link time", "Add the missing library or object file to the link line.", None),
            rule(r"cannot find -l(?P<lib>\S+)", "link-error", High, false,
                 "Linker cannot find library `{lib}`", "Install the library or add its path with -L.", None),
            rule(r"ld returned \d+ exit status|linker command failed", "link-failed", Medium, true,
                 "Link step failed", "See the first unresolved symbol or missing library above.", None),
            rule(r"warning: (?P<msg>.*)", "compiler-warning", Low, false,
                 "Compiler warning: {msg}", "Fix, or suppress deliberately; warnings-as-errors is a common release criterion.", None),
            // ---- CMake / build systems ----------------------------------------------------
            rule(r"CMake was unable to find a build program corresponding to \W*(?P<tool>[\w.+-]+)", "missing-tool", Critical, false,
                 "CMake cannot find build program `{tool}`", "Install `{tool}` or choose another generator.", None),
            rule(r"CMake Error at (?P<file>\S+):(?P<line>\d+)", "cmake-error", High, false,
                 "CMake configuration error at {file}:{line}", "Read the lines after this one; usually a missing package, tool or bad variable.", None),
            rule(r"Could NOT find (?P<pkg>\w+)|Could not find (?P<pkg2>\w+)", "missing-dependency", High, false,
                 "Dependency not found by CMake", "Install the package or set <Pkg>_DIR / CMAKE_PREFIX_PATH.", None),
            rule(r"^FAILED: |ninja: build stopped|make(?:\[\d+\])?: \*\*\*|Error \d+$", "build-step-failed", Medium, true,
                 "Build system reports a failed step", "See the first compiler or tool error above it.", None),
            // ---- tests ---------------------------------------------------------------------
            // ctest's own list of failures names *which* test failed; what it printed explains why.
            rule(r"^\s+\d+ - (?P<name>\S+) \((?P<how>Failed|Timeout|SEGFAULT|Not Run|Exception[^)]*)\)", "test-failure", High, true,
                 "Test `{name}` {how}",
                 "Re-run only that test with `ctest -R {name} --output-on-failure` and inspect its log.", None),
            rule(r"^(?:FAIL|ERROR): (?P<name>test\w+) \((?P<cls>[^)]+)\)", "test-failure", High, false,
                 "Unit test `{name}` failed ({cls})",
                 "Re-run that test file with `python <file> -v` and read the assertion output for `{name}`.", None),
            rule(r"\d+% tests passed, (?P<n>[1-9]\d*) tests failed", "ctest-summary", Medium, true,
                 "ctest reports {n} failing test(s)", "See the individual failing tests.", None),
            // ---- python / environment ------------------------------------------------------
            rule(r"ModuleNotFoundError: No module named '(?P<module>[^']+)'", "missing-dependency", Critical, false,
                 "Python module `{module}` is not installed",
                 "Install it in the build environment, or run with the right interpreter (PYTHONPATH / TCS_PYTHON).", None),
            rule(r"AssertionError: (?P<msg>.*)", "assertion-failed", Medium, true,
                 "Assertion failed: {msg}", "See the test that raised it.", None),
            // ---- infrastructure ------------------------------------------------------------
            rule(r"No space left on device|ENOSPC|not enough space on the disk", "disk-full", Critical, false,
                 "The build host ran out of disk space", "Free space or clean old build directories; check runner disk quotas.", None),
            rule(r"Permission denied|Access is denied|EACCES", "permission-denied", High, false,
                 "A file or directory could not be accessed", "Check file modes, antivirus locks on Windows, and that nothing else holds the file.", None),
            rule(r"Could not resolve host|Temporary failure in name resolution|Connection (?:timed out|refused)|failed to download|couldn't connect", "network", Medium, false,
                 "Network access failed", "The sandbox may block network by design; vendor the dependency or fix the mirror.", None),
            rule(r"[Oo]ut of memory|Cannot allocate memory|bad_alloc|^Killed$", "out-of-memory", High, false,
                 "Process ran out of memory", "Reduce parallelism (-j) or use a bigger runner.", None),
            rule(r"(?i)^\s*(?:fatal )?error[: ]\s*(?P<msg>.+)", "generic-error", Medium, false,
                 "Error: {msg}", "No specific rule matched; read the surrounding log lines.", None),
        ]
    })
}

fn ansi() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new("\x1b\\[[0-9;]*[A-Za-z]").unwrap())
}

fn expand(tpl: &str, re: &Regex, caps: &Captures) -> String {
    let mut out = tpl.to_string();
    for name in re.capture_names().flatten() {
        let key = format!("{{{name}}}");
        if out.contains(&key) {
            let val = caps.name(name).map(|m| m.as_str()).unwrap_or("?");
            out = out.replace(&key, val);
        }
    }
    out
}

pub fn triage(log: &str) -> TriageReport {
    let lines: Vec<String> = log.lines().map(|l| ansi().replace_all(l, "").to_string()).collect();
    let mut findings: Vec<Finding> = Vec::new();

    for (i, line) in lines.iter().enumerate() {
        // Python traceback: the useful line is the exception at the end of the block.
        if line.starts_with("Traceback (most recent call last)") {
            let exc = lines[i + 1..]
                .iter()
                .find(|l| !l.is_empty() && !l.starts_with(' ') && !l.starts_with('\t'))
                .cloned()
                .unwrap_or_else(|| "unknown exception".into());
            push(&mut findings, Finding {
                category: "python-exception".into(),
                severity: Severity::High,
                cascade: true,
                summary: format!("Python raised: {exc}"),
                evidence: vec![line.clone(), exc],
                suggestion: "Read the traceback bottom-up; the last frame in project code is the usual culprit.".into(),
                suggested_test: None,
                line: i + 1,
                count: 1,
            });
            continue;
        }
        for r in rules() {
            if let Some(caps) = r.re.captures(line) {
                push(&mut findings, Finding {
                    category: r.category.into(),
                    severity: r.severity,
                    cascade: r.cascade,
                    summary: expand(r.summary, &r.re, &caps),
                    evidence: vec![line.trim().to_string()],
                    suggestion: expand(r.suggestion, &r.re, &caps),
                    suggested_test: r.test.map(|t| expand(t, &r.re, &caps)),
                    line: i + 1,
                    count: 1,
                });
                break;
            }
        }
    }

    // Root cause: highest-severity non-cascade finding, earliest wins ties. Warnings never are.
    let root = findings
        .iter()
        .filter(|f| !f.cascade && f.severity >= Severity::Medium && f.category != "cancelled")
        .max_by(|a, b| a.severity.cmp(&b.severity).then(b.line.cmp(&a.line)))
        .or_else(|| findings.iter().filter(|f| f.cascade).min_by_key(|f| f.line))
        .cloned();

    let headline = match &root {
        Some(f) => format!("{} (line {}) - {}", f.category, f.line, f.summary),
        None if findings.is_empty() => "no known failure signature found".to_string(),
        None => "only warnings found".to_string(),
    };
    TriageReport { headline, root_cause: root, findings, lines_scanned: lines.len() }
}

fn push(findings: &mut Vec<Finding>, f: Finding) {
    if let Some(existing) = findings.iter_mut().find(|e| e.category == f.category && e.summary == f.summary) {
        existing.count += 1;
        return;
    }
    findings.push(f);
}

/// Markdown rendering for reports and release notes.
pub fn to_markdown(t: &TriageReport) -> String {
    let mut s = format!("**Triage:** {}\n\n", t.headline);
    for f in &t.findings {
        let tag = if f.cascade { " _(symptom)_" } else { "" };
        s.push_str(&format!(
            "- **{:?}** `{}`{} line {} x{} - {}\n  - evidence: `{}`\n  - next step: {}\n",
            f.severity, f.category, tag, f.line, f.count, f.summary,
            f.evidence.first().cloned().unwrap_or_default(), f.suggestion
        ));
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn golden_mismatch_is_root_cause_over_ctest_noise() {
        let log = "\
Test project /x/build
GOLDEN MISMATCH model=tiny_mlp case=2 reason=output differs: expected [1,2,3] got [1,2,4]
golden: checked 4 models, 24 cases, 1 mismatches
50% tests passed, 1 tests failed out of 2
The following tests FAILED:
\t  4 - golden_tiny_mlp (Failed)
";
        let t = triage(log);
        let root = t.root_cause.unwrap();
        assert_eq!(root.category, "golden-mismatch");
        assert!(root.summary.contains("tiny_mlp"));
        assert!(t.findings.iter().any(|f| f.category == "ctest-summary" && f.cascade));
        assert!(t.findings.iter().any(|f| f.category == "test-failure"));
    }

    #[test]
    fn exception_in_test_output_beats_ctests_failed_list() {
        let log = "4/4 Test #7: golden_x ...***Failed\n\
                   Traceback (most recent call last):\n  File \"a.py\", line 1\nValueError: boom\n\
                   The following tests FAILED:\n\t  7 - golden_x (Failed)\n";
        let t = triage(log);
        let root = t.root_cause.unwrap();
        assert_eq!(root.category, "python-exception");
        assert!(root.summary.contains("boom"));
    }

    #[test]
    fn missing_tool_outranks_everything() {
        let t = triage("RMAKE: required tool not found: ninja\nerror: whatever\n");
        assert_eq!(t.root_cause.unwrap().category, "missing-tool");
    }

    #[test]
    fn gcc_diagnostics_and_link_errors() {
        let log = "src/a.c:12:5: error: unknown type name 'foo'\n\
                   main.o: in function `main': undefined reference to `bar'\n\
                   collect2: error: ld returned 1 exit status\n";
        let t = triage(log);
        let cats: Vec<_> = t.findings.iter().map(|f| f.category.as_str()).collect();
        assert!(cats.contains(&"compile-error") && cats.contains(&"link-error") && cats.contains(&"link-failed"));
        assert_eq!(t.root_cause.unwrap().category, "compile-error"); // earliest of equal severity
    }

    #[test]
    fn missing_header_beats_generic_compile_error() {
        let t = triage("a.c:1:10: fatal error: mlir/IR/Builders.h: No such file or directory\n");
        assert_eq!(t.findings[0].category, "missing-header");
    }

    #[test]
    fn python_traceback_and_missing_module() {
        let log = "Traceback (most recent call last):\n  File \"x.py\", line 1, in <module>\n    import foo\nModuleNotFoundError: No module named 'foo'\n";
        let t = triage(log);
        assert_eq!(t.root_cause.unwrap().category, "missing-dependency");
    }

    #[test]
    fn tcs_error_carries_location_and_test_idea() {
        let t = triage("tcsc: error: models/x.tcsm:7: undefined name 'zz'\n");
        let f = t.root_cause.unwrap();
        assert_eq!(f.category, "tcs-compile-error");
        assert!(f.summary.contains("line 7") && f.suggested_test.is_some());
    }

    #[test]
    fn repeated_findings_are_collapsed() {
        let t = triage("warning: unused x\nwarning: unused x\nwarning: unused x\n");
        assert_eq!(t.findings.len(), 1);
        assert_eq!(t.findings[0].count, 3);
        assert!(t.root_cause.is_none());
        assert_eq!(t.headline, "only warnings found");
    }

    #[test]
    fn timeout_and_ansi_stripped() {
        let t = triage("\x1b[31mRMAKE: timed out after 900s; process tree killed\x1b[0m\n");
        assert_eq!(t.root_cause.unwrap().category, "timeout");
    }

    #[test]
    fn clean_log_has_no_findings() {
        let t = triage("all good\n100% tests passed, 0 tests failed out of 9\n");
        assert!(t.findings.is_empty());
        assert_eq!(t.headline, "no known failure signature found");
    }
}
