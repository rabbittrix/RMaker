import { appInvoke, appListen } from "../lib/tauriBridge";
import {
  AlertTriangle,
  CheckCircle,
  Cpu,
  Shield,
  Terminal,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
  applyBuildResult,
  DEMO_PRESENTATION_STATS,
  loadBuildStats,
  saveBuildStats,
  type BuildStats,
} from "../lib/buildStats";
import type { DashboardCompilerInfo } from "../types/dashboard";
import type {
  AppView,
  BuildLogEvent,
  BuildResult,
  CompilerInfo,
  SandboxConfig,
} from "../types/compiler";
import { BuildGraphPanel } from "./dashboard/BuildGraphPanel";
import { CompilerPanel } from "./dashboard/CompilerPanel";
import { SecurityFingerprintPanel } from "./dashboard/SecurityFingerprintPanel";
import { StatCard } from "./dashboard/StatCard";
import { DemoScenarios } from "./DemoScenarios";
import { LogViewer } from "./LogViewer";

export type { DashboardCompilerInfo } from "../types/dashboard";

interface DashboardProps {
  onNavigate: (view: AppView) => void;
}

const EXPECTED_TOOLCHAINS = ["gcc", "clang", "rustc"] as const;

function mapStatus(c: CompilerInfo): DashboardCompilerInfo["status"] {
  if (c.security_status === "verified") return "verified";
  if (c.security_status === "tampered") return "unverified";
  return "unverified";
}

function toDashboardCompiler(c: CompilerInfo): DashboardCompilerInfo {
  return {
    name: c.name,
    version: c.version,
    path: c.path,
    hash: c.sha256.length > 20 ? `${c.sha256.slice(0, 16)}…` : c.sha256,
    status: mapStatus(c),
  };
}

function buildCompilerRows(scan: CompilerInfo[]): DashboardCompilerInfo[] {
  const byName = new Map(scan.map((c) => [c.name, toDashboardCompiler(c)]));
  return EXPECTED_TOOLCHAINS.map((name) =>
    byName.get(name) ?? {
      name,
      version: "Not detected",
      path: "—",
      hash: "—",
      status: "missing",
    },
  );
}

const FALLBACK_COMPILERS: DashboardCompilerInfo[] = [
  {
    name: "gcc",
    version: "13.2.0",
    path: "/usr/bin/gcc",
    hash: "sha256:a3f5c8d9…",
    status: "verified",
  },
  {
    name: "clang",
    version: "17.0.1",
    path: "/usr/bin/clang",
    hash: "sha256:b7e2f1a4…",
    status: "verified",
  },
  {
    name: "rustc",
    version: "1.75.0-nightly",
    path: "/usr/bin/rustc",
    hash: "sha256:c9d4e6b2…",
    status: "unverified",
  },
];

export function Dashboard({ onNavigate }: DashboardProps) {
  const [compilers, setCompilers] = useState<DashboardCompilerInfo[]>([]);
  const [stats, setStats] = useState<BuildStats>(() => loadBuildStats());
  const [logs, setLogs] = useState<BuildLogEvent[]>([]);
  const [mockEnv, setMockEnv] = useState(false);
  const [loading, setLoading] = useState(true);
  const [buildBusy, setBuildBusy] = useState(false);

  const loadCompilers = useCallback(async () => {
    try {
      const result = await appInvoke<CompilerInfo[]>("detect_compilers");
      setCompilers(buildCompilerRows(result));
    } catch {
      setCompilers(FALLBACK_COMPILERS);
    }
  }, []);

  const runDemoBuild = useCallback(async (compiler: string) => {
    setBuildBusy(true);
    const config: SandboxConfig = {
      mock_mode: true,
      compiler,
      target_project: "example",
      timeout_secs: 30,
    };
    try {
      const result = await appInvoke<BuildResult>("execute_build", { config });
      setStats((prev) => {
        const next = applyBuildResult(prev, result);
        saveBuildStats(next);
        return next;
      });
    } finally {
      setBuildBusy(false);
    }
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const mock = await appInvoke<boolean>("is_mock_mode_enabled");
      setMockEnv(mock);
      await loadCompilers();

      setStats((prev) => {
        if (mock && prev.totalBuilds === 0) {
          const demo = { ...DEMO_PRESENTATION_STATS };
          saveBuildStats(demo);
          return demo;
        }
        return prev;
      });
    } finally {
      setLoading(false);
    }
  }, [loadCompilers]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    let unlistenLog: (() => void) | undefined;
    let unlistenResult: (() => void) | undefined;

    void appListen<BuildLogEvent>("build_log", (event) => {
      setLogs((prev) => [...prev.slice(-50), event.payload]);
    }).then((fn) => {
      unlistenLog = fn;
    });

    void appListen<BuildResult>("build_result", (event) => {
      setStats((prev) => {
        const next = applyBuildResult(prev, event.payload);
        saveBuildStats(next);
        return next;
      });
    }).then((fn) => {
      unlistenResult = fn;
    });

    return () => {
      unlistenLog?.();
      unlistenResult?.();
    };
  }, []);

  const detectedCount = compilers.filter((c) => c.status !== "missing").length;
  const verifiedCount = compilers.filter((c) => c.status === "verified").length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="mb-2 text-3xl font-bold text-white">
            Welcome to <span className="text-neon-cyan text-glow-cyan">RMake</span>
          </h1>
          <p className="max-w-2xl text-slate-400">
            Local-first toolchain validation, visual build graphs, and sandboxed
            regression runs — without treating CMake as your IDE.
          </p>
          <p className="mt-2 text-xs text-slate-500">
            {loading ? "Syncing compilers…" : "Telemetry online"}
            {mockEnv && (
              <span className="ml-2 text-neon-purple">· MOCK_MODE active</span>
            )}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={buildBusy}
            onClick={() => void runDemoBuild("rustc")}
            className="inline-flex items-center rounded-lg border border-neon-cyan/30 bg-neon-cyan/10 px-4 py-2 text-sm text-neon-cyan transition hover:bg-neon-cyan/20 disabled:opacity-50"
          >
            <Terminal className="mr-2 inline h-4 w-4" />
            Run Probe
          </button>
          <button
            type="button"
            disabled={buildBusy}
            onClick={() => void runDemoBuild("clang")}
            className="inline-flex items-center rounded-lg border border-neon-purple/30 bg-neon-purple/10 px-4 py-2 text-sm text-neon-purple transition hover:bg-neon-purple/20 disabled:opacity-50"
          >
            <Zap className="mr-2 inline h-4 w-4" />
            Quick Build
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          icon={<Cpu className="h-6 w-6" />}
          label="Compilers Detected"
          value={detectedCount.toString()}
          color="cyan"
        />
        <StatCard
          icon={<CheckCircle className="h-6 w-6" />}
          label="Successful Builds"
          value={`${stats.successfulBuilds}/${stats.totalBuilds}`}
          color="green"
        />
        <StatCard
          icon={<AlertTriangle className="h-6 w-6" />}
          label="Warnings"
          value={stats.warnings.toString()}
          color="yellow"
        />
        <StatCard
          icon={<Shield className="h-6 w-6" />}
          label="Verified Binaries"
          value={verifiedCount.toString()}
          color="purple"
        />
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-1">
          <CompilerPanel compilers={compilers} />
          <SecurityFingerprintPanel compilers={compilers} />
        </div>

        <div className="lg:col-span-2">
          <BuildGraphPanel onExpand={() => onNavigate("build-graph")} />
        </div>
      </div>

      <div id="dashboard-log-viewer" className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <LogViewer logs={logs} />
        <DemoScenarios onRun={runDemoBuild} mockEnv={mockEnv} />
      </div>
    </div>
  );
}