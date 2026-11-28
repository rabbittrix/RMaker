import { appInvoke, appListen } from "../lib/tauriBridge";
import { AnimatePresence, motion } from "framer-motion";
import {
  Activity,
  Bug,
  CheckCircle,
  Clock,
  Code,
  Eye,
  FileText,
  GitBranch,
  HardDrive,
  Minus,
  Network,
  Package,
  Pause,
  Play,
  RefreshCw,
  Shield,
  Terminal,
  Timer,
  Trash2,
  TrendingUp,
  XCircle,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { BuildLogEvent } from "../types/compiler";

interface TestCase {
  id: string;
  name: string;
  suite: string;
  status: "pass" | "fail" | "skip" | "running" | "pending";
  duration: number;
  output?: string;
  compiler: string;
  lastRun: string;
}

interface TestSuite {
  id: string;
  name: string;
  type: "cmake" | "cargo" | "custom";
  testCount: number;
  passCount: number;
  failCount: number;
  skipCount: number;
  avgDuration: number;
  enabled: boolean;
}

type FilesystemPolicy = "readonly" | "readwrite" | "isolated";

interface SandboxPolicy {
  network: boolean;
  filesystem: FilesystemPolicy;
  timeout: number;
  memoryLimit: string;
  cpuLimit: number;
}

interface HistoryPoint {
  date: string;
  pass: number;
  fail: number;
  skip: number;
}

const MOCK_SUITES: TestSuite[] = [
  {
    id: "suite-1",
    name: "Core CMake Tests",
    type: "cmake",
    testCount: 24,
    passCount: 22,
    failCount: 1,
    skipCount: 1,
    avgDuration: 1847,
    enabled: true,
  },
  {
    id: "suite-2",
    name: "Cargo Integration Tests",
    type: "cargo",
    testCount: 18,
    passCount: 18,
    failCount: 0,
    skipCount: 0,
    avgDuration: 2156,
    enabled: true,
  },
  {
    id: "suite-3",
    name: "Security Regression Suite",
    type: "custom",
    testCount: 12,
    passCount: 10,
    failCount: 2,
    skipCount: 0,
    avgDuration: 3421,
    enabled: true,
  },
  {
    id: "suite-4",
    name: "Legacy C Compatibility",
    type: "cmake",
    testCount: 8,
    passCount: 7,
    failCount: 0,
    skipCount: 1,
    avgDuration: 892,
    enabled: false,
  },
];

const MOCK_TESTS: TestCase[] = [
  {
    id: "t1",
    name: "test_stack_protector",
    suite: "Core CMake Tests",
    status: "pass",
    duration: 234,
    compiler: "gcc",
    lastRun: "2026-11-28 14:32",
  },
  {
    id: "t2",
    name: "test_fortify_source",
    suite: "Core CMake Tests",
    status: "pass",
    duration: 189,
    compiler: "clang",
    lastRun: "2026-11-28 14:32",
  },
  {
    id: "t3",
    name: "test_pie_binary",
    suite: "Core CMake Tests",
    status: "pass",
    duration: 412,
    compiler: "gcc",
    lastRun: "2026-11-28 14:31",
  },
  {
    id: "t4",
    name: "test_no_stack_protector_regression",
    suite: "Core CMake Tests",
    status: "fail",
    duration: 567,
    compiler: "gcc",
    lastRun: "2026-11-28 14:30",
    output:
      "Expected stack protector but -fno-stack-protector found in flags",
  },
  {
    id: "t5",
    name: "test_optimization_O2",
    suite: "Core CMake Tests",
    status: "pass",
    duration: 298,
    compiler: "clang",
    lastRun: "2026-11-28 14:30",
  },
  {
    id: "t6",
    name: "test_debug_mode_disabled",
    suite: "Core CMake Tests",
    status: "skip",
    duration: 0,
    compiler: "gcc",
    lastRun: "2026-11-28 14:29",
  },
  {
    id: "t7",
    name: "test_cargo_build_release",
    suite: "Cargo Integration Tests",
    status: "pass",
    duration: 2847,
    compiler: "rustc",
    lastRun: "2026-11-28 14:28",
  },
  {
    id: "t8",
    name: "test_cargo_test_unit",
    suite: "Cargo Integration Tests",
    status: "pass",
    duration: 1234,
    compiler: "rustc",
    lastRun: "2026-11-28 14:27",
  },
  {
    id: "t9",
    name: "test_cargo_clippy",
    suite: "Cargo Integration Tests",
    status: "pass",
    duration: 892,
    compiler: "rustc",
    lastRun: "2026-11-28 14:26",
  },
  {
    id: "t10",
    name: "test_sha256_fingerprint",
    suite: "Security Regression Suite",
    status: "pass",
    duration: 456,
    compiler: "gcc",
    lastRun: "2026-11-28 14:25",
  },
  {
    id: "t11",
    name: "test_supply_chain_validation",
    suite: "Security Regression Suite",
    status: "fail",
    duration: 789,
    compiler: "clang",
    lastRun: "2026-11-28 14:24",
    output:
      "Binary hash mismatch: expected sha256:a3f5c8... got sha256:b7e2f1...",
  },
  {
    id: "t12",
    name: "test_sandbox_isolation",
    suite: "Security Regression Suite",
    status: "pass",
    duration: 1123,
    compiler: "rustc",
    lastRun: "2026-11-28 14:23",
  },
];

const MOCK_HISTORY: HistoryPoint[] = [
  { date: "Nov 22", pass: 58, fail: 2, skip: 2 },
  { date: "Nov 23", pass: 60, fail: 1, skip: 1 },
  { date: "Nov 24", pass: 59, fail: 2, skip: 1 },
  { date: "Nov 25", pass: 61, fail: 0, skip: 1 },
  { date: "Nov 26", pass: 57, fail: 3, skip: 2 },
  { date: "Nov 27", pass: 60, fail: 1, skip: 1 },
  { date: "Nov 28", pass: 57, fail: 3, skip: 2 },
];

const MOCK_LOG_SEQUENCE = [
  "[14:32:15] Starting regression test suite...",
  "[14:32:15] Initializing sandbox with policy: isolated filesystem, no network",
  "[14:32:16] Loading compiler: rustc 1.97.1 (8bab26f4f 2026-07-14)",
  "[14:32:16] Verifying compiler fingerprint: sha256:88d8258d...",
  "[14:32:17] ✓ Compiler verified against baseline",
  "[14:32:18] Running Core CMake Tests (24 tests)...",
  "[14:32:19]   ✓ test_stack_protector (234ms)",
  "[14:32:19]   ✓ test_fortify_source (189ms)",
  "[14:32:20]   ✓ test_pie_binary (412ms)",
  "[14:32:21]   ✗ test_no_stack_protector_regression (567ms) - FAILED",
  "[14:32:21]     Expected stack protector but -fno-stack-protector found in flags",
  "[14:32:22]   ✓ test_optimization_O2 (298ms)",
  "[14:32:22]   ⊘ test_debug_mode_disabled (skipped)",
  "[14:32:23] Running Cargo Integration Tests (18 tests)...",
  "[14:32:25]   ✓ test_cargo_build_release (2847ms)",
  "[14:32:26]   ✓ test_cargo_test_unit (1234ms)",
  "[14:32:27]   ✓ test_cargo_clippy (892ms)",
  "[14:32:28] Running Security Regression Suite (12 tests)...",
  "[14:32:29]   ✓ test_sha256_fingerprint (456ms)",
  "[14:32:30]   ✗ test_supply_chain_validation (789ms) - FAILED",
  "[14:32:30]     Binary hash mismatch: expected sha256:a3f5c8... got sha256:b7e2f1...",
  "[14:32:31]   ✓ test_sandbox_isolation (1123ms)",
  "[14:32:32] ============================================",
  "[14:32:32] Regression test run completed",
  "[14:32:32] Total: 62 | Pass: 57 | Fail: 3 | Skip: 2",
  "[14:32:32] Duration: 17.234s",
  "[14:32:32] ============================================",
];

function formatBuildLog(event: BuildLogEvent): string {
  const time = event.timestamp?.split("T")[1]?.slice(0, 8) ?? event.timestamp;
  return `[${time}] ${event.message}`;
}

function logLineClass(line: string): string {
  if (line.includes("✓")) return "text-green-400";
  if (line.includes("✗") || line.includes("FAILED")) return "text-red-400";
  if (line.includes("⊘")) return "text-slate-400";
  if (line.includes("===")) return "font-bold text-neon-purple";
  return "text-slate-300";
}

function StatusIcon({ status }: { status: TestCase["status"] }) {
  switch (status) {
    case "pass":
      return <CheckCircle className="h-4 w-4 text-green-400" />;
    case "fail":
      return <XCircle className="h-4 w-4 text-red-400" />;
    case "skip":
      return <Minus className="h-4 w-4 text-slate-400" />;
    case "running":
      return <RefreshCw className="h-4 w-4 animate-spin text-cyan-400" />;
    default:
      return <Clock className="h-4 w-4 text-slate-500" />;
  }
}

function statusColor(status: TestCase["status"]): string {
  switch (status) {
    case "pass":
      return "text-green-400";
    case "fail":
      return "text-red-400";
    case "skip":
      return "text-slate-400";
    case "running":
      return "text-cyan-400";
    default:
      return "text-slate-500";
  }
}

function SuiteTypeIcon({ type }: { type: TestSuite["type"] }) {
  if (type === "cmake") {
    return <Code className="h-5 w-5" />;
  }
  if (type === "cargo") {
    return <Package className="h-5 w-5" />;
  }
  return <Shield className="h-5 w-5" />;
}

export function RegressionTests() {
  const [suites, setSuites] = useState<TestSuite[]>(MOCK_SUITES);
  const [tests] = useState<TestCase[]>(MOCK_TESTS);
  const [history] = useState<HistoryPoint[]>(MOCK_HISTORY);
  const [logs, setLogs] = useState<string[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  const [mockMode, setMockMode] = useState(false);
  const [selectedCompiler, setSelectedCompiler] = useState("rustc");
  const [filterStatus, setFilterStatus] = useState<string>("all");
  const [filterSuite, setFilterSuite] = useState<string>("all");
  const [expandedTests, setExpandedTests] = useState<Set<string>>(new Set());
  const [sandboxPolicy, setSandboxPolicy] = useState<SandboxPolicy>({
    network: false,
    filesystem: "isolated",
    timeout: 30,
    memoryLimit: "512MB",
    cpuLimit: 2,
  });
  const [showSandboxPanel, setShowSandboxPanel] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);
  const runAbortRef = useRef(false);

  const scrollLogs = useCallback(() => {
    if (logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight;
    }
  }, []);

  useEffect(() => {
    void appInvoke<boolean>("is_mock_mode_enabled")
      .then(setMockMode)
      .catch(() => setMockMode(false));
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void appListen<BuildLogEvent>("build_log", (event) => {
      const line = formatBuildLog(event.payload);
      setLogs((prev) => [...prev.slice(-400), line]);
      scrollLogs();
    }).then((fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [scrollLogs]);

  const runAllTests = async () => {
    runAbortRef.current = false;
    setIsRunning(true);
    setLogs([]);
    void appInvoke("execute_build", {
      config: {
        mock_mode: mockMode,
        compiler: selectedCompiler,
        target_project: "regression-smoke",
        timeout_secs: sandboxPolicy.timeout,
      },
    }).catch(() => {
      /* optional live sandbox stream */
    });

    for (const log of MOCK_LOG_SEQUENCE) {
      if (runAbortRef.current) break;
      await new Promise((resolve) => window.setTimeout(resolve, 400));
      setLogs((prev) => [...prev, log]);
      scrollLogs();
    }

    setIsRunning(false);
  };

  const clearLogs = () => setLogs([]);

  const toggleTestOutput = (id: string) => {
    setExpandedTests((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const filteredTests = useMemo(
    () =>
      tests.filter((t) => {
        if (filterStatus !== "all" && t.status !== filterStatus) return false;
        if (filterSuite !== "all" && t.suite !== filterSuite) return false;
        return true;
      }),
    [tests, filterStatus, filterSuite],
  );

  const totalTests = tests.length;
  const passCount = tests.filter((t) => t.status === "pass").length;
  const failCount = tests.filter((t) => t.status === "fail").length;
  const skipCount = tests.filter((t) => t.status === "skip").length;
  const passRate = ((passCount / totalTests) * 100).toFixed(1);
  const avgDurationMs =
    tests.reduce((acc, t) => acc + t.duration, 0) /
    Math.max(1, tests.filter((t) => t.duration > 0).length);

  const maxHistoryValue = Math.max(
    ...history.map((h) => h.pass + h.fail + h.skip),
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="mb-2 flex items-center gap-3 text-3xl font-bold text-white">
            <GitBranch className="h-8 w-8 text-neon-purple" />
            Regression Tests
          </h1>
          <p className="text-slate-400">
            Automated test suites with sandboxed execution and security
            validation
          </p>
          {mockMode && (
            <p className="mt-1 text-xs text-amber-400/90">
              MOCK_MODE — presentation sandbox; live toolchain optional
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <select
            value={selectedCompiler}
            onChange={(e) => setSelectedCompiler(e.target.value)}
            className="rounded-lg border border-surface-border bg-[#07070c] px-3 py-2 text-sm text-white"
          >
            <option value="rustc">rustc</option>
            <option value="gcc">gcc</option>
            <option value="clang">clang</option>
          </select>
          <button
            type="button"
            onClick={() => setShowSandboxPanel((v) => !v)}
            className={`flex items-center gap-2 rounded-lg border px-4 py-2 transition-all ${
              showSandboxPanel
                ? "border-neon-purple/50 bg-neon-purple/20 text-neon-purple"
                : "border-surface-border bg-[#07070c] text-slate-400 hover:border-slate-600"
            }`}
          >
            <Shield className="h-4 w-4" />
            Sandbox Policy
          </button>
          <button
            type="button"
            onClick={clearLogs}
            className="rounded-lg border border-surface-border bg-[#07070c] px-3 py-2 text-slate-400 transition-all hover:border-slate-600"
            aria-label="Clear logs"
          >
            <Trash2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => void runAllTests()}
            disabled={isRunning}
            className={`flex items-center gap-2 rounded-lg border px-4 py-2 font-medium transition-all ${
              isRunning
                ? "border-red-500/50 bg-red-500/20 text-red-400"
                : "border-neon-purple/50 bg-neon-purple/20 text-neon-purple hover:bg-neon-purple/30"
            }`}
          >
            {isRunning ? (
              <>
                <Pause className="h-4 w-4" />
                Running…
              </>
            ) : (
              <>
                <Play className="h-4 w-4" />
                Run All Tests
              </>
            )}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
        <KpiCard
          icon={<Activity className="h-5 w-5 text-neon-cyan" />}
          label="Total Tests"
          value={String(totalTests)}
          border="border-cyan-900/30"
        />
        <KpiCard
          icon={<CheckCircle className="h-5 w-5 text-green-400" />}
          label="Passing"
          value={String(passCount)}
          valueClass="text-green-400"
          foot={`${passRate}% pass rate`}
          border="border-green-900/30"
        />
        <KpiCard
          icon={<XCircle className="h-5 w-5 text-red-400" />}
          label="Failing"
          value={String(failCount)}
          valueClass="text-red-400"
          foot={
            failCount > 0 ? (
              <span className="flex items-center gap-1 text-red-400">
                <TrendingUp className="h-3 w-3" />
                Needs attention
              </span>
            ) : (
              <span className="text-green-400">All clear</span>
            )
          }
          border="border-red-900/30"
        />
        <KpiCard
          icon={<Minus className="h-5 w-5 text-slate-400" />}
          label="Skipped"
          value={String(skipCount)}
          valueClass="text-slate-400"
          border="border-slate-700/30"
        />
        <KpiCard
          icon={<Clock className="h-5 w-5 text-neon-purple" />}
          label="Avg Duration"
          value={`${(avgDurationMs / 1000).toFixed(1)}s`}
          foot="per test"
          border="border-purple-900/30"
        />
      </div>

      <div className="rounded-lg border border-cyan-900/30 bg-[#0a0a0f] p-6">
        <h3 className="mb-4 flex items-center gap-2 font-bold text-white">
          <TrendingUp className="h-5 w-5 text-neon-cyan" />
          Regression History (Last 7 Days)
        </h3>
        <div className="flex h-40 items-end gap-2">
          {history.map((point, i) => {
            const total = point.pass + point.fail + point.skip;
            const passHeight = (point.pass / maxHistoryValue) * 100;
            const failHeight = (point.fail / maxHistoryValue) * 100;
            const skipHeight = (point.skip / maxHistoryValue) * 100;
            return (
              <div key={i} className="flex flex-1 flex-col items-center gap-1">
                <div
                  className="flex w-full flex-col-reverse gap-0.5"
                  style={{ height: "120px" }}
                >
                  <div
                    className="rounded-t bg-green-500/60 transition-all hover:bg-green-500"
                    style={{ height: `${passHeight}%` }}
                    title={`Pass: ${point.pass}`}
                  />
                  <div
                    className="bg-red-500/60 transition-all hover:bg-red-500"
                    style={{ height: `${failHeight}%` }}
                    title={`Fail: ${point.fail}`}
                  />
                  <div
                    className="rounded-b bg-slate-500/60 transition-all hover:bg-slate-500"
                    style={{ height: `${skipHeight}%` }}
                    title={`Skip: ${point.skip}`}
                  />
                </div>
                <div className="text-xs text-slate-500">{point.date}</div>
                <div className="text-xs text-slate-600">{total}</div>
              </div>
            );
          })}
        </div>
        <div className="mt-4 flex items-center justify-center gap-4">
          <LegendDot color="bg-green-500/60" label="Pass" />
          <LegendDot color="bg-red-500/60" label="Fail" />
          <LegendDot color="bg-slate-500/60" label="Skip" />
        </div>
      </div>

      <div className="rounded-lg border border-cyan-900/30 bg-[#0a0a0f] p-6">
        <h3 className="mb-4 flex items-center gap-2 font-bold text-white">
          <FileText className="h-5 w-5 text-neon-cyan" />
          Test Suites
        </h3>
        <div className="space-y-3">
          {suites.map((suite) => {
            const suitePassRate = (
              (suite.passCount / suite.testCount) *
              100
            ).toFixed(0);
            return (
              <motion.div
                layout
                key={suite.id}
                className={`rounded-lg border bg-[#07070c] p-4 transition-all ${
                  suite.enabled
                    ? "border-cyan-900/30 hover:border-cyan-500/50"
                    : "border-surface-border opacity-50"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div
                      className={`flex h-10 w-10 items-center justify-center rounded-lg ${
                        suite.type === "cmake"
                          ? "bg-blue-500/20 text-blue-400"
                          : suite.type === "cargo"
                            ? "bg-orange-500/20 text-orange-400"
                            : "bg-neon-purple/20 text-neon-purple"
                      }`}
                    >
                      <SuiteTypeIcon type={suite.type} />
                    </div>
                    <div>
                      <div className="font-medium text-white">{suite.name}</div>
                      <div className="text-xs uppercase text-slate-500">
                        {suite.type}
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-4">
                    <div className="text-right text-sm text-slate-400">
                      <span className="text-green-400">{suite.passCount}</span> /{" "}
                      <span className="text-red-400">{suite.failCount}</span> /{" "}
                      <span className="text-slate-400">{suite.skipCount}</span>
                      <div className="text-xs text-slate-500">
                        {suite.avgDuration}ms avg
                      </div>
                    </div>
                    <div className="w-32">
                      <div className="flex h-2 overflow-hidden rounded-full bg-slate-800">
                        <div
                          className="bg-green-500"
                          style={{ width: `${suitePassRate}%` }}
                        />
                        <div
                          className="bg-red-500"
                          style={{
                            width: `${(suite.failCount / suite.testCount) * 100}%`,
                          }}
                        />
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setSuites((prev) =>
                          prev.map((s) =>
                            s.id === suite.id
                              ? { ...s, enabled: !s.enabled }
                              : s,
                          ),
                        )
                      }
                      className={`rounded border px-3 py-1 text-xs font-medium transition-all ${
                        suite.enabled
                          ? "border-green-500/30 bg-green-500/20 text-green-400"
                          : "border-surface-border bg-slate-800 text-slate-400"
                      }`}
                    >
                      {suite.enabled ? "Enabled" : "Disabled"}
                    </button>
                  </div>
                </div>
              </motion.div>
            );
          })}
        </div>
      </div>

      <div className="rounded-lg border border-cyan-900/30 bg-[#0a0a0f] p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 font-bold text-white">
            <Bug className="h-5 w-5 text-neon-cyan" />
            Test Cases
          </h3>
          <div className="flex items-center gap-2">
            <select
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value)}
              className="rounded border border-surface-border bg-[#07070c] px-2 py-1 text-xs text-slate-400"
            >
              <option value="all">All Status</option>
              <option value="pass">Pass</option>
              <option value="fail">Fail</option>
              <option value="skip">Skip</option>
            </select>
            <select
              value={filterSuite}
              onChange={(e) => setFilterSuite(e.target.value)}
              className="rounded border border-surface-border bg-[#07070c] px-2 py-1 text-xs text-slate-400"
            >
              <option value="all">All Suites</option>
              {suites.map((s) => (
                <option key={s.id} value={s.name}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="max-h-96 space-y-2 overflow-y-auto">
          {filteredTests.map((test) => {
            const showOutput =
              test.output &&
              (expandedTests.has(test.id) || test.status === "fail");
            return (
              <motion.div
                layout
                key={test.id}
                className="rounded-lg border border-surface-border bg-[#07070c] p-3 transition-all hover:border-slate-600"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <StatusIcon status={test.status} />
                    <div className="min-w-0 flex-1">
                      <div
                        className={`truncate font-mono text-sm ${statusColor(test.status)}`}
                      >
                        {test.name}
                      </div>
                      <div className="text-xs text-slate-500">
                        {test.suite} • {test.compiler} • {test.lastRun}
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-4">
                    <span className="font-mono text-xs text-slate-500">
                      {test.duration > 0 ? `${test.duration}ms` : "—"}
                    </span>
                    {test.output && (
                      <button
                        type="button"
                        onClick={() => toggleTestOutput(test.id)}
                        className="text-slate-500 hover:text-neon-cyan"
                        aria-label="Toggle failure output"
                      >
                        <Eye className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>
                {showOutput && test.output && (
                  <div className="mt-2 rounded border border-red-500/20 bg-red-500/5 p-2 font-mono text-xs text-red-400">
                    {test.output}
                  </div>
                )}
              </motion.div>
            );
          })}
        </div>
      </div>

      <AnimatePresence>
        {showSandboxPanel && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            className="overflow-hidden rounded-lg border border-neon-purple/30 bg-[#0a0a0f] p-6"
          >
            <h3 className="mb-4 flex items-center gap-2 font-bold text-white">
              <Shield className="h-5 w-5 text-neon-purple" />
              Sandbox Policy Configuration
            </h3>
            <motion.p layout className="mb-4 text-xs text-slate-500">
              Memory cap {sandboxPolicy.memoryLimit} — applied when backend
              runner is wired
            </motion.p>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <PolicyRow
                icon={Network}
                label="Network Access"
                control={
                  <input
                    type="checkbox"
                    checked={sandboxPolicy.network}
                    onChange={(e) =>
                      setSandboxPolicy((p) => ({
                        ...p,
                        network: e.target.checked,
                      }))
                    }
                    className="accent-neon-purple"
                  />
                }
              />
              <PolicyRow
                icon={HardDrive}
                label="Filesystem"
                control={
                  <select
                    value={sandboxPolicy.filesystem}
                    onChange={(e) =>
                      setSandboxPolicy((p) => ({
                        ...p,
                        filesystem: e.target.value as FilesystemPolicy,
                      }))
                    }
                    className="rounded border border-surface-border bg-[#0a0a0f] px-2 py-1 text-xs text-slate-300"
                  >
                    <option value="isolated">Isolated</option>
                    <option value="readonly">Read Only</option>
                    <option value="readwrite">Read/Write</option>
                  </select>
                }
              />
              <PolicyRow
                icon={Timer}
                label="Timeout"
                control={
                  <motion.div layout className="flex items-center gap-2">
                    <input
                      type="number"
                      min={5}
                      value={sandboxPolicy.timeout}
                      onChange={(e) =>
                        setSandboxPolicy((p) => ({
                          ...p,
                          timeout: Number.parseInt(e.target.value, 10) || 30,
                        }))
                      }
                      className="w-16 rounded border border-surface-border bg-[#0a0a0f] px-2 py-1 text-xs text-slate-300"
                    />
                    <span className="text-xs text-slate-500">seconds</span>
                  </motion.div>
                }
              />
              <PolicyRow
                icon={Activity}
                label="CPU Limit"
                control={
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      min={1}
                      max={32}
                      value={sandboxPolicy.cpuLimit}
                      onChange={(e) =>
                        setSandboxPolicy((p) => ({
                          ...p,
                          cpuLimit: Number.parseInt(e.target.value, 10) || 1,
                        }))
                      }
                      className="w-16 rounded border border-surface-border bg-[#0a0a0f] px-2 py-1 text-xs text-slate-300"
                    />
                    <span className="text-xs text-slate-500">cores</span>
                  </div>
                }
              />
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="rounded-lg border border-cyan-900/30 bg-[#0a0a0f] p-6">
        <div className="mb-4 flex items-center justify-between">
          <h3 className="flex items-center gap-2 font-bold text-neon-cyan">
            <Terminal className="h-5 w-5" />
            Live Build Output
          </h3>
          {isRunning && (
            <div className="flex items-center gap-2 text-xs text-cyan-400">
              <span className="h-2 w-2 animate-pulse rounded-full bg-cyan-400" />
              Running…
            </div>
          )}
        </div>
        <div
          ref={logRef}
          className="h-64 overflow-y-auto rounded-lg border border-surface-border bg-[#07070c] p-4 font-mono text-xs"
        >
          {logs.length === 0 ? (
            <p className="text-slate-600">
              Streamed sandbox logs appear here…{" "}
              {mockMode ? (
                <span className="text-amber-400/90">MOCK_MODE active</span>
              ) : (
                <>
                  Set <span className="text-neon-cyan">MOCK_MODE=true</span> for
                  demos without local compilers.
                </>
              )}
            </p>
          ) : (
            logs.map((log, i) => (
              <div key={i} className={`mb-1 ${logLineClass(log)}`}>
                {log}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

function LegendDot({ color, label }: { color: string; label: string }) {
  return (
    <motion.div layout className="flex items-center gap-2 text-xs">
      <motion.div layout className={`h-3 w-3 rounded ${color}`} />
      <span className="text-slate-400">{label}</span>
    </motion.div>
  );
}

function PolicyRow({
  icon: Icon,
  label,
  control,
}: {
  icon: typeof Network;
  label: string;
  control: ReactNode;
}) {
  return (
    <motion.label
      layout
      className="flex items-center justify-between rounded-lg border border-surface-border bg-[#07070c] p-3"
    >
      <motion.span layout className="flex items-center gap-2 text-sm text-slate-300">
        <Icon className="h-4 w-4 text-slate-400" />
        {label}
      </motion.span>
      {control}
    </motion.label>
  );
}

function KpiCard({
  icon,
  label,
  value,
  valueClass = "text-white",
  foot,
  border,
}: {
  icon: ReactNode;
  label: string;
  value: string;
  valueClass?: string;
  foot?: ReactNode;
  border: string;
}) {
  return (
    <motion.div
      layout
      className={`rounded-lg border bg-[#0a0a0f] p-4 ${border}`}
    >
      <p className="mb-2 flex items-center gap-2 text-sm text-slate-400">
        {icon}
        {label}
      </p>
      <div className={`text-2xl font-bold tabular-nums ${valueClass}`}>
        {value}
      </div>
      {foot && <div className="mt-1 text-xs text-slate-500">{foot}</div>}
    </motion.div>
  );
}