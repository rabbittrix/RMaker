import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle,
  Check,
  Download,
  FileCode,
  Filter,
  GitBranch,
  Info,
  Network,
  Trash2,
  Wrench,
  XCircle,
} from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { saveJsonReport } from "../lib/saveJsonReport";

interface IncludeNode {
  id: string;
  name: string;
  type: "header" | "source";
  includedBy: string[];
  includes: string[];
  size: number;
  isCircular: boolean;
  isHeavy: boolean;
  isUnused: boolean;
}

const MOCK_INCLUDE_NODES: IncludeNode[] = [
  {
    id: "1",
    name: "config.hpp",
    type: "header",
    includedBy: ["main.cpp", "parser.cpp", "network.cpp", "auth.cpp"],
    includes: ["types.hpp"],
    size: 12000,
    isCircular: false,
    isHeavy: true,
    isUnused: false,
  },
  {
    id: "2",
    name: "types.hpp",
    type: "header",
    includedBy: ["config.hpp", "utils.hpp", "parser.cpp"],
    includes: [],
    size: 8000,
    isCircular: false,
    isHeavy: false,
    isUnused: false,
  },
  {
    id: "3",
    name: "utils.hpp",
    type: "header",
    includedBy: ["main.cpp", "parser.cpp"],
    includes: ["types.hpp", "config.hpp"],
    size: 6000,
    isCircular: false,
    isHeavy: false,
    isUnused: false,
  },
  {
    id: "4",
    name: "network.hpp",
    type: "header",
    includedBy: ["network.cpp"],
    includes: ["types.hpp", "config.hpp", "utils.hpp"],
    size: 15000,
    isCircular: false,
    isHeavy: true,
    isUnused: false,
  },
  {
    id: "5",
    name: "legacy.h",
    type: "header",
    includedBy: ["legacy.c"],
    includes: ["legacy.h"],
    size: 2000,
    isCircular: true,
    isHeavy: false,
    isUnused: false,
  },
  {
    id: "6",
    name: "unused.hpp",
    type: "header",
    includedBy: [],
    includes: ["types.hpp"],
    size: 4000,
    isCircular: false,
    isHeavy: false,
    isUnused: true,
  },
  {
    id: "7",
    name: "main.cpp",
    type: "source",
    includedBy: [],
    includes: ["config.hpp", "utils.hpp", "network.hpp"],
    size: 156000,
    isCircular: false,
    isHeavy: false,
    isUnused: false,
  },
  {
    id: "8",
    name: "parser.cpp",
    type: "source",
    includedBy: [],
    includes: ["config.hpp", "types.hpp", "utils.hpp"],
    size: 98000,
    isCircular: false,
    isHeavy: false,
    isUnused: false,
  },
];

type IssueFilter = "all" | "circular" | "heavy" | "unused";

function nodeCardClasses(node: IncludeNode): string {
  if (node.isCircular) return "bg-red-500/5 border-red-500/30";
  if (node.isHeavy) return "bg-orange-500/5 border-orange-500/30";
  if (node.isUnused) return "bg-slate-500/5 border-slate-500/30";
  return "bg-[#07070c] border-surface-border hover:border-slate-600";
}

export function IncludeAnalyzer() {
  const [nodes] = useState<IncludeNode[]>(MOCK_INCLUDE_NODES);
  const [filter, setFilter] = useState<IssueFilter>("all");
  const [exporting, setExporting] = useState(false);
  const [dismissedCircular, setDismissedCircular] = useState<Set<string>>(
    () => new Set(),
  );
  const [dismissedUnused, setDismissedUnused] = useState<Set<string>>(
    () => new Set(),
  );
  const [fixCopiedId, setFixCopiedId] = useState<string | null>(null);
  const [removeDoneId, setRemoveDoneId] = useState<string | null>(null);

  const openCircular = useMemo(
    () => nodes.filter((n) => n.isCircular && !dismissedCircular.has(n.id)),
    [nodes, dismissedCircular],
  );
  const openUnused = useMemo(
    () => nodes.filter((n) => n.isUnused && !dismissedUnused.has(n.id)),
    [nodes, dismissedUnused],
  );

  const circularCount = nodes.filter((n) => n.isCircular).length;
  const heavyCount = nodes.filter((n) => n.isHeavy).length;
  const unusedCount = nodes.filter((n) => n.isUnused).length;
  const totalIncludes = nodes.reduce((sum, n) => sum + n.includes.length, 0);

  const filteredNodes = useMemo(
    () =>
      nodes.filter((n) => {
        if (filter === "all") return true;
        if (filter === "circular") return n.isCircular;
        if (filter === "heavy") return n.isHeavy;
        if (filter === "unused") return n.isUnused;
        return true;
      }),
    [nodes, filter],
  );

  const exportReport = () => {
    void (async () => {
      setExporting(true);
      try {
        await saveJsonReport(
          "rmake-include-graph.json",
          {
            generatedAt: new Date().toISOString(),
            circularCount,
            heavyCount,
            unusedCount,
            totalIncludes,
            nodes,
          },
          { dialogTitle: "Export include graph" },
        );
      } finally {
        setExporting(false);
      }
    })();
  };

  const handleFixCircular = (node: IncludeNode) => {
    const suggestion = [
      `// RMake suggested fix for circular include in ${node.name}`,
      "#pragma once",
      `// Remove: #include "${node.includes.find((i) => i === node.name) ?? node.name}"`,
      "// Use forward declarations or move shared types to a neutral header.",
    ].join("\n");

    void navigator.clipboard.writeText(suggestion).then(
      () => {
        setFixCopiedId(node.id);
        window.setTimeout(() => {
          setDismissedCircular((prev) => new Set(prev).add(node.id));
          setFixCopiedId(null);
        }, 1400);
      },
      () => {
        setDismissedCircular((prev) => new Set(prev).add(node.id));
      },
    );
  };

  const handleRemoveUnused = (node: IncludeNode) => {
    setRemoveDoneId(node.id);
    window.setTimeout(() => {
      setDismissedUnused((prev) => new Set(prev).add(node.id));
      setRemoveDoneId(null);
    }, 450);
  };

  return (
    <div className="space-y-6">
      <motion.div layout className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="mb-2 flex items-center gap-3 text-3xl font-bold text-white">
            <Network className="h-8 w-8 text-neon-purple" />
            Include Graph Analyzer
          </h1>
          <p className="text-slate-400">
            Detect circular includes, heavy headers, and unused dependencies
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

      <motion.div layout className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard
          icon={<XCircle className="h-5 w-5 text-red-400" />}
          label="Circular Includes"
          value={circularCount}
          valueClass="text-red-400"
          foot="Must fix"
          border="border-red-900/30"
        />
        <MetricCard
          icon={<AlertTriangle className="h-5 w-5 text-orange-400" />}
          label="Heavy Headers"
          value={heavyCount}
          valueClass="text-orange-400"
          foot="> 10KB"
          border="border-orange-900/30"
        />
        <MetricCard
          icon={<Info className="h-5 w-5 text-slate-400" />}
          label="Unused Headers"
          value={unusedCount}
          valueClass="text-slate-400"
          foot="Safe to remove"
          border="border-slate-700/30"
        />
        <MetricCard
          icon={<GitBranch className="h-5 w-5 text-neon-cyan" />}
          label="Total Includes"
          value={totalIncludes}
          border="border-cyan-900/30"
        />
      </motion.div>

      <motion.div layout className="flex flex-wrap items-center gap-3">
        <Filter className="h-4 w-4 text-slate-500" />
        {(["all", "circular", "heavy", "unused"] as const).map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => setFilter(f)}
            className={`rounded-lg border px-3 py-1.5 text-sm font-medium capitalize transition-all ${
              filter === f
                ? "border-neon-purple/50 bg-neon-purple/20 text-neon-purple"
                : "border-surface-border bg-[#07070c] text-slate-400 hover:border-slate-600"
            }`}
          >
            {f === "all"
              ? "All Files"
              : f === "circular"
                ? "⚠ Circular"
                : f === "heavy"
                  ? "🔥 Heavy"
                  : "🗑 Unused"}
          </button>
        ))}
      </motion.div>

      {(openCircular.length > 0 || openUnused.length > 0) && (
        <div className="rounded-lg border border-red-900/30 bg-gradient-to-r from-red-500/5 to-orange-500/5 p-6">
          <h3 className="mb-4 flex items-center gap-2 font-bold text-white">
            <AlertTriangle className="h-5 w-5 text-red-400" />
            Critical Issues Found
          </h3>
          <div className="space-y-3">
            <AnimatePresence initial={false}>
              {openCircular.map((node) => (
                <motion.div
                  key={node.id}
                  layout
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: "auto" }}
                  exit={{ opacity: 0, height: 0, marginTop: 0 }}
                  transition={{ duration: 0.22 }}
                  className="flex items-center gap-4 overflow-hidden rounded-lg border border-red-500/35 bg-red-500/10 p-4"
                >
                  <XCircle className="h-5 w-5 shrink-0 text-red-400" />
                  <div className="min-w-0 flex-1">
                    <div className="font-mono text-sm text-white">
                      {node.name}
                    </div>
                    <div className="text-xs text-red-400/90">
                      Circular include: {node.name} →{" "}
                      {node.includes.join(" → ")} → {node.name}
                    </div>
                  </div>
                  <IssueActionButton
                    variant="fix"
                    label="Fix"
                    doneLabel="Copied"
                    done={fixCopiedId === node.id}
                    icon={<Wrench className="h-3.5 w-3.5" />}
                    doneIcon={<Check className="h-3.5 w-3.5" />}
                    onClick={() => handleFixCircular(node)}
                  />
                </motion.div>
              ))}
              {openUnused.map((node) => (
                <motion.div
                  key={node.id}
                  layout
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: "auto" }}
                  exit={{ opacity: 0, height: 0, marginTop: 0 }}
                  transition={{ duration: 0.22 }}
                  className="flex items-center gap-4 overflow-hidden rounded-lg border border-slate-500/35 bg-slate-500/10 p-4"
                >
                  <Info className="h-5 w-5 shrink-0 text-slate-400" />
                  <div className="min-w-0 flex-1">
                    <div className="font-mono text-sm text-white">
                      {node.name}
                    </div>
                    <div className="text-xs text-slate-400">
                      Not included by any file. Safe to remove.
                    </div>
                  </div>
                  <IssueActionButton
                    variant="remove"
                    label="Remove"
                    doneLabel="Removed"
                    done={removeDoneId === node.id}
                    icon={<Trash2 className="h-3.5 w-3.5" />}
                    doneIcon={<Check className="h-3.5 w-3.5" />}
                    onClick={() => handleRemoveUnused(node)}
                  />
                </motion.div>
              ))}
            </AnimatePresence>
          </div>
        </div>
      )}

      <div className="rounded-lg border border-cyan-900/30 bg-[#0a0a0f] p-6">
        <h3 className="mb-4 flex items-center gap-2 font-bold text-white">
          <FileCode className="h-5 w-5 text-neon-cyan" />
          Include Dependency Tree
        </h3>
        <motion.div layout className="space-y-2">
          {filteredNodes.map((node, i) => (
            <motion.div
              key={node.id}
              initial={{ opacity: 0, x: -12 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ delay: i * 0.04 }}
              className={`rounded-lg border p-4 transition-all ${nodeCardClasses(node)}`}
            >
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <motion.div layout className="flex flex-wrap items-center gap-3">
                  <FileCode
                    className={`h-4 w-4 ${
                      node.type === "header"
                        ? "text-neon-purple"
                        : "text-neon-cyan"
                    }`}
                  />
                  <span className="font-mono text-sm text-white">{node.name}</span>
                  <span
                    className={`rounded px-2 py-0.5 text-xs ${
                      node.type === "header"
                        ? "bg-neon-purple/20 text-neon-purple"
                        : "bg-neon-cyan/20 text-neon-cyan"
                    }`}
                  >
                    {node.type}
                  </span>
                  {node.isCircular && (
                    <span className="rounded bg-red-500/20 px-2 py-0.5 text-xs text-red-400">
                      CIRCULAR
                    </span>
                  )}
                  {node.isHeavy && (
                    <span className="rounded bg-orange-500/20 px-2 py-0.5 text-xs text-orange-400">
                      HEAVY
                    </span>
                  )}
                  {node.isUnused && (
                    <span className="rounded bg-slate-500/20 px-2 py-0.5 text-xs text-slate-400">
                      UNUSED
                    </span>
                  )}
                </motion.div>
                <motion.div layout className="flex items-center gap-4 text-xs text-slate-500">
                  <span>{node.includes.length} includes</span>
                  <span>{node.includedBy.length} included by</span>
                  <span>{(node.size / 1000).toFixed(1)}KB</span>
                </motion.div>
              </div>
              {(node.includes.length > 0 || node.includedBy.length > 0) && (
                <div className="mt-3 grid grid-cols-1 gap-4 border-t border-surface-border pt-3 md:grid-cols-2">
                  {node.includes.length > 0 && (
                    <div>
                      <div className="mb-1 text-xs text-slate-500">Includes:</div>
                      <div className="flex flex-wrap gap-1">
                        {node.includes.map((inc) => (
                          <span
                            key={inc}
                            className="rounded border border-neon-cyan/30 bg-neon-cyan/10 px-2 py-0.5 font-mono text-xs text-neon-cyan"
                          >
                            {inc}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                  {node.includedBy.length > 0 && (
                    <div>
                      <div className="mb-1 text-xs text-slate-500">
                        Included by:
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {node.includedBy.map((inc) => (
                          <span
                            key={inc}
                            className="rounded border border-neon-purple/30 bg-neon-purple/10 px-2 py-0.5 font-mono text-xs text-neon-purple"
                          >
                            {inc}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </motion.div>
          ))}
        </motion.div>
      </div>
    </div>
  );
}

function IssueActionButton({
  variant,
  label,
  doneLabel,
  done = false,
  icon,
  doneIcon,
  onClick,
}: {
  variant: "fix" | "remove";
  label: string;
  doneLabel?: string;
  done?: boolean;
  icon: ReactNode;
  doneIcon?: ReactNode;
  onClick: () => void;
}) {
  const isFix = variant === "fix";
  const base =
    "inline-flex min-w-[7.25rem] shrink-0 items-center justify-center gap-1.5 rounded-lg border px-4 py-2 text-xs font-semibold tracking-wide transition-all active:scale-[0.98] disabled:pointer-events-none";
  const tone = isFix
    ? done
      ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-300 shadow-[0_0_14px_rgba(52,211,153,0.2)]"
      : "border-red-400/45 bg-red-500/15 text-red-200 shadow-[0_0_12px_rgba(248,113,113,0.12)] hover:border-red-300/70 hover:bg-red-500/25 hover:text-white hover:shadow-[0_0_18px_rgba(248,113,113,0.28)]"
    : done
      ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-300 shadow-[0_0_14px_rgba(52,211,153,0.2)]"
      : "border-slate-400/40 bg-[#0a0a12] text-slate-200 shadow-[0_0_10px_rgba(148,163,184,0.08)] hover:border-neon-cyan/55 hover:bg-neon-cyan/10 hover:text-neon-cyan hover:shadow-[0_0_16px_rgba(34,211,238,0.22)]";

  return (
    <motion.button
      type="button"
      layout
      disabled={done}
      onClick={onClick}
      className={`${base} ${tone}`}
      whileTap={done ? undefined : { scale: 0.98 }}
    >
      {done ? (doneIcon ?? icon) : icon}
      <span>{done && doneLabel ? doneLabel : label}</span>
    </motion.button>
  );
}

function MetricCard({
  icon,
  label,
  value,
  valueClass = "text-white",
  foot,
  border,
}: {
  icon: ReactNode;
  label: string;
  value: number;
  valueClass?: string;
  foot?: string;
  border: string;
}) {
  return (
    <motion.div layout className={`rounded-lg border bg-[#0a0a0f] p-4 ${border}`}>
      <div className="mb-2 flex items-center gap-2 text-sm text-slate-400">
        {icon}
        {label}
      </div>
      <div className={`text-2xl font-bold tabular-nums ${valueClass}`}>
        {value}
      </div>
      {foot && <div className="mt-1 text-xs text-slate-500">{foot}</div>}
    </motion.div>
  );
}