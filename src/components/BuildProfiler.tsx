import { motion } from "framer-motion";
import {
  AlertTriangle,
  BarChart3,
  Clock,
  Download,
  FileCode,
  Filter,
  Flame,
  Snowflake,
  Zap,
} from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { saveJsonReport } from "../lib/saveJsonReport";

interface ProfiledFile {
  id: string;
  name: string;
  lang: string;
  compileTimeMs: number;
  size: number;
  warnings: number;
  suspiciousFlags: string[];
  layer: "header" | "source" | "binary";
}

const MOCK_PROFILED_FILES: ProfiledFile[] = [
  {
    id: "1",
    name: "main.cpp",
    lang: "CPP",
    compileTimeMs: 2847,
    size: 156000,
    warnings: 2,
    suspiciousFlags: ["-O0"],
    layer: "source",
  },
  {
    id: "2",
    name: "parser.cpp",
    lang: "CPP",
    compileTimeMs: 1923,
    size: 98000,
    warnings: 0,
    suspiciousFlags: [],
    layer: "source",
  },
  {
    id: "3",
    name: "network.cpp",
    lang: "CPP",
    compileTimeMs: 1654,
    size: 87000,
    warnings: 1,
    suspiciousFlags: [],
    layer: "source",
  },
  {
    id: "4",
    name: "crypto.cpp",
    lang: "CPP",
    compileTimeMs: 1432,
    size: 76000,
    warnings: 0,
    suspiciousFlags: [],
    layer: "source",
  },
  {
    id: "5",
    name: "database.cpp",
    lang: "CPP",
    compileTimeMs: 1287,
    size: 65000,
    warnings: 0,
    suspiciousFlags: [],
    layer: "source",
  },
  {
    id: "6",
    name: "auth.cpp",
    lang: "CPP",
    compileTimeMs: 1156,
    size: 54000,
    warnings: 0,
    suspiciousFlags: [],
    layer: "source",
  },
  {
    id: "7",
    name: "config.hpp",
    lang: "HPP",
    compileTimeMs: 892,
    size: 12000,
    warnings: 0,
    suspiciousFlags: [],
    layer: "header",
  },
  {
    id: "8",
    name: "types.hpp",
    lang: "HPP",
    compileTimeMs: 734,
    size: 8000,
    warnings: 0,
    suspiciousFlags: [],
    layer: "header",
  },
  {
    id: "9",
    name: "utils.hpp",
    lang: "HPP",
    compileTimeMs: 623,
    size: 6000,
    warnings: 0,
    suspiciousFlags: [],
    layer: "header",
  },
  {
    id: "10",
    name: "legacy.c",
    lang: "C",
    compileTimeMs: 412,
    size: 4000,
    warnings: 3,
    suspiciousFlags: ["-fno-stack-protector", "-O0"],
    layer: "source",
  },
];

type SortKey = "time" | "size" | "warnings";

function formatTime(ms: number): string {
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`;
  return `${ms}ms`;
}

function formatSize(bytes: number): string {
  if (bytes >= 1000) return `${(bytes / 1000).toFixed(1)}KB`;
  return `${bytes}B`;
}

function heatGradient(time: number, maxTime: number): string {
  const ratio = time / maxTime;
  if (ratio > 0.8) return "from-red-500 to-red-700";
  if (ratio > 0.6) return "from-orange-500 to-orange-700";
  if (ratio > 0.4) return "from-amber-500 to-amber-700";
  if (ratio > 0.2) return "from-cyan-500 to-cyan-700";
  return "from-blue-500 to-blue-700";
}

export function BuildProfiler() {
  const [files] = useState<ProfiledFile[]>(MOCK_PROFILED_FILES);
  const [sortBy, setSortBy] = useState<SortKey>("time");
  const [filterLang, setFilterLang] = useState<string>("ALL");
  const [exporting, setExporting] = useState(false);

  const totalCompileTime = files.reduce((sum, f) => sum + f.compileTimeMs, 0);
  const maxTime = Math.max(...files.map((f) => f.compileTimeMs));
  const totalTimeSaved = Math.round(totalCompileTime * 0.35);

  const sortedFiles = useMemo(
    () =>
      [...files]
        .filter((f) => filterLang === "ALL" || f.lang === filterLang)
        .sort((a, b) => {
          if (sortBy === "time") return b.compileTimeMs - a.compileTimeMs;
          if (sortBy === "size") return b.size - a.size;
          return b.warnings - a.warnings;
        }),
    [files, filterLang, sortBy],
  );

  const exportReport = () => {
    void (async () => {
      setExporting(true);
      try {
        await saveJsonReport(
          "rmake-build-profile.json",
          {
            generatedAt: new Date().toISOString(),
            totalCompileTimeMs: totalCompileTime,
            estimatedCacheSavingsMs: totalTimeSaved,
            files: sortedFiles,
          },
          { dialogTitle: "Export build profile" },
        );
      } finally {
        setExporting(false);
      }
    })();
  };

  return (
    <div className="space-y-6">
      <motion.div layout className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="mb-2 flex items-center gap-3 text-3xl font-bold text-white">
            <Flame className="h-8 w-8 text-orange-400" />
            Build Profiler
          </h1>
          <p className="text-slate-400">
            Visual timeline of compilation time per translation unit
          </p>
        </div>
        <button
          type="button"
          disabled={exporting}
          onClick={exportReport}
          className="flex items-center gap-2 rounded-lg border border-neon-cyan/30 bg-neon-cyan/10 px-4 py-2 text-neon-cyan transition-colors hover:bg-neon-cyan/20 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Download className="h-4 w-4" />
          {exporting ? "Saving…" : "Export Report"}
        </button>
      </motion.div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          icon={<Clock className="h-5 w-5 text-orange-400" />}
          label="Total Build Time"
          value={formatTime(totalCompileTime)}
          border="border-orange-900/30"
        />
        <StatCard
          icon={<Snowflake className="h-5 w-5 text-green-400" />}
          label="Cache Savings"
          value={`-${formatTime(totalTimeSaved)}`}
          valueClass="text-green-400"
          foot="35% faster with cache"
          border="border-green-900/30"
        />
        <StatCard
          icon={<AlertTriangle className="h-5 w-5 text-red-400" />}
          label="Slow Files"
          value={String(
            files.filter((f) => f.compileTimeMs > maxTime * 0.7).length,
          )}
          foot="> 70% of max"
          border="border-red-900/30"
        />
        <StatCard
          icon={<Zap className="h-5 w-5 text-neon-purple" />}
          label="Parallelization"
          value="4.2x"
          foot="with -j4"
          border="border-purple-900/30"
        />
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Filter className="h-4 w-4 text-slate-500" />
        {["ALL", "CPP", "C", "HPP"].map((lang) => (
          <button
            key={lang}
            type="button"
            onClick={() => setFilterLang(lang)}
            className={`rounded-lg border px-3 py-1.5 text-sm font-medium transition-all ${
              filterLang === lang
                ? "border-orange-500/50 bg-orange-500/20 text-orange-400"
                : "border-surface-border bg-[#07070c] text-slate-400 hover:border-slate-600"
            }`}
          >
            {lang}
          </button>
        ))}
        <div className="mx-2 h-6 w-px bg-surface-border" />
        <span className="text-sm text-slate-400">Sort by:</span>
        {(["time", "size", "warnings"] as const).map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => setSortBy(s)}
            className={`rounded-lg border px-3 py-1.5 text-sm font-medium capitalize transition-all ${
              sortBy === s
                ? "border-neon-cyan/50 bg-neon-cyan/20 text-neon-cyan"
                : "border-surface-border bg-[#07070c] text-slate-400 hover:border-slate-600"
            }`}
          >
            {s}
          </button>
        ))}
      </div>

      <div className="rounded-lg border border-cyan-900/30 bg-[#0a0a0f] p-6">
        <h3 className="mb-4 flex items-center gap-2 font-bold text-white">
          <BarChart3 className="h-5 w-5 text-neon-cyan" />
          Compilation Time per File
        </h3>
        <motion.div layout className="space-y-3">
          {sortedFiles.map((file, i) => {
            const widthPercent = (file.compileTimeMs / maxTime) * 100;
            return (
              <motion.div
                key={file.id}
                initial={{ opacity: 0, x: -12 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ delay: i * 0.04 }}
                className="group"
              >
                <motion.div layout className="mb-1 flex items-center gap-3">
                  <FileCode className="h-4 w-4 shrink-0 text-slate-500" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="truncate font-mono text-sm text-white">
                        {file.name}
                      </span>
                      <div className="flex shrink-0 items-center gap-3">
                        {file.warnings > 0 && (
                          <span className="flex items-center gap-1 text-xs text-amber-400">
                            <AlertTriangle className="h-3 w-3" />
                            {file.warnings}
                          </span>
                        )}
                        <span className="font-mono text-sm font-bold text-neon-cyan">
                          {formatTime(file.compileTimeMs)}
                        </span>
                        <span className="w-16 text-right text-xs text-slate-500">
                          {formatSize(file.size)}
                        </span>
                      </div>
                    </div>
                  </div>
                </motion.div>
                <motion.div
                  layout
                  className="h-2 overflow-hidden rounded-full border border-surface-border bg-[#07070c]"
                >
                  <motion.div
                    initial={{ width: 0 }}
                    animate={{ width: `${widthPercent}%` }}
                    transition={{ duration: 0.6, delay: i * 0.04 }}
                    className={`h-full rounded-full bg-gradient-to-r ${heatGradient(file.compileTimeMs, maxTime)} group-hover:opacity-90`}
                  />
                </motion.div>
              </motion.div>
            );
          })}
        </motion.div>
      </div>

      <div className="rounded-lg border border-purple-900/30 bg-[#0a0a0f] p-6">
        <h3 className="mb-4 flex items-center gap-2 font-bold text-white">
          <Zap className="h-5 w-5 text-neon-purple" />
          Parallel Build Timeline (4 cores)
        </h3>
        <div className="space-y-2">
          {[0, 1, 2, 3].map((core) => (
            <div key={core} className="flex items-center gap-3">
              <div className="w-16 font-mono text-xs text-slate-500">
                Core {core}
              </div>
              <div className="relative h-8 flex-1 overflow-hidden rounded border border-surface-border bg-[#07070c]">
                {sortedFiles.slice(core * 2, core * 2 + 3).map((file, i) => {
                  const width = (file.compileTimeMs / totalCompileTime) * 100 * 4;
                  const left = i * 25 + core * 5;
                  return (
                    <motion.div
                      layout
                      key={file.id}
                      className={`absolute top-1 h-6 cursor-pointer rounded bg-gradient-to-r opacity-85 hover:opacity-100 ${heatGradient(file.compileTimeMs, maxTime)}`}
                      style={{
                        left: `${Math.min(left, 95 - width)}%`,
                        width: `${Math.max(width, 8)}%`,
                      }}
                      title={`${file.name}: ${formatTime(file.compileTimeMs)}`}
                    />
                  );
                })}
              </div>
            </div>
          ))}
        </div>
        <p className="mt-3 text-xs text-slate-500">
          Sequential: {formatTime(totalCompileTime)} → Parallel (4 cores):{" "}
          {formatTime(Math.round(totalCompileTime / 4))}
        </p>
      </div>
    </div>
  );
}

function StatCard({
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
  foot?: string;
  border: string;
}) {
  return (
    <motion.div
      layout
      className={`rounded-lg border bg-[#0a0a0f] p-4 ${border}`}
    >
      <div className="mb-2 flex items-center gap-2 text-sm text-slate-400">
        {icon}
        {label}
      </div>
      <motion.div layout className={`text-2xl font-bold tabular-nums ${valueClass}`}>
        {value}
      </motion.div>
      {foot && <div className="mt-1 text-xs text-slate-500">{foot}</div>}
    </motion.div>
  );
}