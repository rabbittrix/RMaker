import { motion } from "framer-motion";
import {
  AlertTriangle,
  Clock,
  GitCompare,
  HardDrive,
  Minus,
  Play,
  Plus,
  TrendingDown,
  TrendingUp,
  X,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

type ConfigId = "A" | "B";

interface FlagConfig {
  id: ConfigId;
  label: string;
  compiler: string;
  flags: string[];
  buildTimeMs?: number;
  binarySizeBytes?: number;
  warnings?: number;
  errors?: number;
  ran?: boolean;
}

interface BuildMetrics {
  buildTimeMs: number;
  binarySizeBytes: number;
  warnings: number;
  errors: number;
}

interface PercentDiff {
  pct: number;
  better: boolean;
}

const SUSPICIOUS = new Set([
  "-fno-stack-protector",
  "-O0",
  "-fno-pie",
  "-DDEBUG",
]);
const SAFE = new Set([
  "-fstack-protector-all",
  "-D_FORTIFY_SOURCE=2",
  "-fPIE",
  "-O2",
  "-O3",
  "-Wall",
]);

const INITIAL: FlagConfig[] = [
  {
    id: "A",
    label: "Baseline (safe)",
    compiler: "clang++",
    flags: [
      "-std=c++17",
      "-O2",
      "-fstack-protector-all",
      "-D_FORTIFY_SOURCE=2",
      "-fPIE",
      "-Wall",
    ],
  },
  {
    id: "B",
    label: "Aggressive (perf)",
    compiler: "clang++",
    flags: [
      "-std=c++17",
      "-O3",
      "-fno-stack-protector",
      "-flto",
      "-march=native",
    ],
  },
];

const MOCK_RESULTS: Record<ConfigId, BuildMetrics> = {
  A: { buildTimeMs: 2156, binarySizeBytes: 8_450_000, warnings: 2, errors: 0 },
  B: { buildTimeMs: 3847, binarySizeBytes: 7_120_000, warnings: 5, errors: 0 },
};

const FLAG_CHIPS = [
  "-O0",
  "-O1",
  "-O2",
  "-O3",
  "-Os",
  "-Oz",
  "-fstack-protector-all",
  "-fno-stack-protector",
  "-D_FORTIFY_SOURCE=2",
  "-fPIE",
  "-fno-pie",
  "-flto",
  "-march=native",
  "-Wall",
  "-Werror",
  "-DDEBUG",
] as const;

function fmtBytes(b: number): string {
  return b >= 1_000_000
    ? `${(b / 1_000_000).toFixed(2)} MB`
    : `${(b / 1_000).toFixed(1)} KB`;
}

function fmtTime(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${ms}ms`;
}

function flagChipClass(flag: string): string {
  if (SUSPICIOUS.has(flag)) {
    return "border border-red-500/30 bg-red-500/15 text-red-400";
  }
  if (SAFE.has(flag)) {
    return "border border-green-500/30 bg-green-500/15 text-green-400";
  }
  return "border border-surface-border bg-[#07070c] text-slate-400";
}

export function FlagComparator() {
  const [configs, setConfigs] = useState<FlagConfig[]>(INITIAL);
  const [running, setRunning] = useState(false);
  const runTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (runTimerRef.current !== null) {
        window.clearTimeout(runTimerRef.current);
      }
    };
  }, []);

  const toggleFlag = (id: ConfigId, flag: string) => {
    setConfigs((prev) =>
      prev.map((c) => {
        if (c.id !== id) return c;
        const flags = c.flags.includes(flag)
          ? c.flags.filter((f) => f !== flag)
          : [...c.flags, flag];
        return {
          ...c,
          flags,
          ran: false,
          buildTimeMs: undefined,
          binarySizeBytes: undefined,
          warnings: undefined,
          errors: undefined,
        };
      }),
    );
  };

  const runComparison = () => {
    if (running) return;
    setRunning(true);
    setConfigs((prev) => prev.map((c) => ({ ...c, ran: false })));
    runTimerRef.current = window.setTimeout(() => {
      setConfigs((prev) =>
        prev.map((c) => ({
          ...c,
          ...MOCK_RESULTS[c.id],
          ran: true,
        })),
      );
      setRunning(false);
      runTimerRef.current = null;
    }, 1200);
  };

  const configA = configs.find((c) => c.id === "A");
  const configB = configs.find((c) => c.id === "B");

  const diff = (av: number | undefined, bv: number | undefined): PercentDiff | null => {
    if (
      !configA?.ran ||
      !configB?.ran ||
      av === undefined ||
      bv === undefined ||
      av === 0
    ) {
      return null;
    }
    const pct = ((bv - av) / av) * 100;
    return { pct, better: bv < av };
  };

  const timeDiff = diff(configA?.buildTimeMs, configB?.buildTimeMs);
  const sizeDiff = diff(configA?.binarySizeBytes, configB?.binarySizeBytes);

  const configBHasStackIssue = useMemo(
    () => configB?.flags.includes("-fno-stack-protector") ?? false,
    [configB?.flags],
  );

  if (!configA || !configB) {
    return null;
  }

  return (
    <div className="space-y-6">
      <motion.div layout className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="mb-2 flex items-center gap-3 text-3xl font-bold text-white">
            <GitCompare className="h-8 w-8 text-green-400" />
            Flag Comparator (A/B)
          </h1>
          <p className="text-slate-400">
            Run the same target with two flag sets and compare time, size, and
            warnings
          </p>
        </div>
        <button
          type="button"
          onClick={runComparison}
          disabled={running}
          className={`flex items-center gap-2 rounded-lg px-5 py-2.5 font-bold transition-all ${
            running
              ? "cursor-not-allowed border border-surface-border bg-[#07070c] text-slate-500"
              : "border border-green-500/50 bg-green-500/20 text-green-400 hover:bg-green-500/30"
          }`}
        >
          <Play className="h-4 w-4" />
          {running ? "Comparing…" : "Run Comparison"}
        </button>
      </motion.div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        {configs.map((c) => (
          <motion.div
            layout
            key={c.id}
            className={`rounded-lg border bg-[#0a0a0f] p-6 transition-all ${
              c.id === "A" ? "border-neon-cyan/40" : "border-neon-purple/40"
            }`}
          >
            <div className="mb-4 flex items-center gap-3">
              <div
                className={`flex h-9 w-9 items-center justify-center rounded-lg text-lg font-bold ${
                  c.id === "A"
                    ? "bg-neon-cyan/20 text-neon-cyan"
                    : "bg-neon-purple/20 text-neon-purple"
                }`}
              >
                {c.id}
              </div>
              <div>
                <div className="font-bold text-white">{c.label}</div>
                <div className="font-mono text-xs text-slate-500">
                  {c.compiler}
                </div>
              </div>
            </div>

            <motion.div layout className="mb-4 flex min-h-8 flex-wrap gap-1.5">
              {c.flags.map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => toggleFlag(c.id, f)}
                  title="Click to remove"
                  className={`flex cursor-pointer items-center gap-1 rounded px-2 py-1 font-mono text-xs ${flagChipClass(f)}`}
                >
                  {f}
                  <X className="h-3 w-3" />
                </button>
              ))}
            </motion.div>

            <div className="mb-4 flex flex-wrap gap-1">
              {FLAG_CHIPS.filter((f) => !c.flags.includes(f))
                .slice(0, 8)
                .map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => toggleFlag(c.id, f)}
                    className="rounded border border-surface-border bg-[#07070c] px-2 py-0.5 font-mono text-xs text-slate-500 transition-all hover:border-neon-cyan/40 hover:text-neon-cyan"
                  >
                    <Plus className="inline h-3 w-3" /> {f}
                  </button>
                ))}
            </div>

            {c.ran ? (
              <div className="grid grid-cols-3 gap-3 border-t border-surface-border pt-4">
                <Metric
                  icon={Clock}
                  value={fmtTime(c.buildTimeMs ?? 0)}
                  label="Build Time"
                />
                <Metric
                  icon={HardDrive}
                  value={fmtBytes(c.binarySizeBytes ?? 0)}
                  label="Binary Size"
                />
                <Metric
                  icon={AlertTriangle}
                  value={String(c.warnings ?? 0)}
                  label="Warnings"
                  warn={(c.warnings ?? 0) > 0}
                />
              </div>
            ) : (
              <p className="border-t border-surface-border pt-4 text-xs text-slate-600 italic">
                Press &ldquo;Run Comparison&rdquo; to execute in sandbox
              </p>
            )}
          </motion.div>
        ))}
      </div>

      {configA.ran && timeDiff && sizeDiff && (
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          className="rounded-lg border border-neon-cyan/30 bg-gradient-to-r from-green-500/5 via-cyan-500/5 to-purple-500/5 p-6"
        >
          <h3 className="mb-4 flex items-center gap-2 font-bold text-white">
            <Zap className="h-5 w-5 text-neon-cyan" />
            Verdict
          </h3>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <VerdictCard
              title="Build Time"
              diff={timeDiff}
              note="Config B is slower (expected with -O3 + LTO)"
            />
            <VerdictCard
              title="Binary Size"
              diff={sizeDiff}
              note="Config B is smaller (LTO + march=native win)"
            />
            <motion.div
              layout
              className={`rounded-lg border p-4 ${
                configBHasStackIssue
                  ? "border-red-500/30 bg-red-500/5"
                  : "border-green-500/30 bg-green-500/5"
              }`}
            >
              <div className="mb-2 text-xs text-slate-400">Security</div>
              {configBHasStackIssue ? (
                <>
                  <div className="flex items-center gap-2 text-sm font-medium text-red-400">
                    <AlertTriangle className="h-4 w-4" />
                    B disables stack protector
                  </div>
                  <p className="mt-2 text-xs text-slate-500">
                    Config B uses -fno-stack-protector. Not safe for production.
                  </p>
                </>
              ) : (
                <div className="flex items-center gap-2 text-sm font-medium text-green-400">
                  <AlertTriangle className="h-4 w-4" />
                  No critical security regressions flagged
                </div>
              )}
            </motion.div>
          </div>
        </motion.div>
      )}
    </div>
  );
}

function Metric({
  icon: Icon,
  value,
  label,
  warn = false,
}: {
  icon: LucideIcon;
  value: string;
  label: string;
  warn?: boolean;
}) {
  return (
    <motion.div layout className="text-center">
      <Icon
        className={`mx-auto mb-1 h-4 w-4 ${warn ? "text-amber-400" : "text-neon-cyan"}`}
      />
      <div className="font-mono text-sm font-bold text-white">{value}</div>
      <div className="text-[10px] text-slate-500 uppercase">{label}</div>
    </motion.div>
  );
}

function VerdictCard({
  title,
  diff,
  note,
}: {
  title: string;
  diff: PercentDiff;
  note: string;
}) {
  const up = diff.pct > 0;
  const negligible = Math.abs(diff.pct) < 1;
  const tone = negligible
    ? "text-slate-400"
    : diff.better
      ? "text-green-400"
      : "text-orange-400";

  let trendIcon: ReactNode = <Minus className="h-4 w-4" />;
  if (!negligible) {
    trendIcon = diff.better ? (
      <TrendingDown className="h-4 w-4" />
    ) : (
      <TrendingUp className="h-4 w-4" />
    );
  }

  return (
    <motion.div
      layout
      className="rounded-lg border border-surface-border bg-[#07070c] p-4"
    >
      <div className="mb-2 text-xs text-slate-400">{title}</div>
      <div className={`flex items-center gap-2 text-lg font-bold ${tone}`}>
        {trendIcon}
        {up ? "+" : ""}
        {diff.pct.toFixed(1)}%
      </div>
      <p className="mt-2 text-xs text-slate-500">{note}</p>
    </motion.div>
  );
}