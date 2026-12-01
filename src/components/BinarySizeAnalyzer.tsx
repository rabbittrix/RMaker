import { motion } from "framer-motion";
import {
  AlertTriangle,
  ChevronRight,
  Cpu,
  Database,
  Download,
  FileCode,
  HardDrive,
  Layers,
  Package,
  Search,
  TrendingDown,
} from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { APP_VERSION_LABEL } from "../lib/appVersion";
import { saveJsonReport } from "../lib/saveJsonReport";

interface BinarySection {
  name: string;
  size: number;
  color: string;
  description: string;
}

interface ObjectFile {
  name: string;
  size: number;
  path: string;
}

interface Symbol {
  name: string;
  size: number;
  type: "function" | "variable" | "vtable";
  file: string;
}

type ViewMode = "sections" | "files" | "symbols";

const MOCK_SECTIONS: BinarySection[] = [
  {
    name: ".text",
    size: 8_450_000,
    color: "bg-cyan-600",
    description: "Executable code",
  },
  {
    name: ".rodata",
    size: 3_120_000,
    color: "bg-purple-500",
    description: "Read-only data",
  },
  {
    name: ".data",
    size: 1_050_000,
    color: "bg-blue-500",
    description: "Initialized data",
  },
  {
    name: ".bss",
    size: 2_280_000,
    color: "bg-pink-500",
    description: "Uninitialized data",
  },
  {
    name: ".debug_info",
    size: 4_500_000,
    color: "bg-slate-500",
    description: "Debug symbols",
  },
];

const MOCK_OBJECT_FILES: ObjectFile[] = [
  { name: "libboost_regex.a", size: 2_100_000, path: "/usr/local/lib" },
  { name: "libcrypto.a", size: 1_850_000, path: "/usr/local/openssl/lib" },
  { name: "main.o", size: 156_000, path: "build/src" },
  { name: "parser.o", size: 98_000, path: "build/src" },
  { name: "network.o", size: 87_000, path: "build/src" },
  { name: "database.o", size: 65_000, path: "build/src" },
  { name: "auth.o", size: 54_000, path: "build/src" },
  { name: "utils.o", size: 12_000, path: "build/src" },
];

const MOCK_SYMBOLS: Symbol[] = [
  {
    name: "boost::regex::match",
    size: 450_000,
    type: "function",
    file: "libboost_regex.a",
  },
  {
    name: "boost::regex::compile",
    size: 380_000,
    type: "function",
    file: "libboost_regex.a",
  },
  { name: "RSA_sign", size: 210_000, type: "function", file: "libcrypto.a" },
  {
    name: "EVP_CIPHER_CTX_new",
    size: 185_000,
    type: "function",
    file: "libcrypto.a",
  },
  {
    name: "std::__1::string::append",
    size: 120_000,
    type: "function",
    file: "libc++.a",
  },
  {
    name: "vtable for Parser",
    size: 98_000,
    type: "vtable",
    file: "parser.o",
  },
  {
    name: "global_config_map",
    size: 87_000,
    type: "variable",
    file: "config.o",
  },
  { name: "main", size: 45_000, type: "function", file: "main.o" },
];

const VIEW_TABS: { id: ViewMode; label: string; icon: typeof Layers }[] = [
  { id: "sections", label: "Sections", icon: Layers },
  { id: "files", label: "Object Files", icon: FileCode },
  { id: "symbols", label: "Symbols", icon: Cpu },
];

function formatBytes(bytes: number): string {
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(2)} MB`;
  if (bytes >= 1_000) return `${(bytes / 1_000).toFixed(1)} KB`;
  return `${bytes} B`;
}

function formatPercent(size: number, total: number): string {
  if (total <= 0) return "0.0";
  return ((size / total) * 100).toFixed(1);
}

function symbolTypeBadge(type: Symbol["type"]): string {
  if (type === "function") {
    return "border border-neon-cyan/30 bg-neon-cyan/10 text-neon-cyan";
  }
  if (type === "variable") {
    return "border border-neon-purple/30 bg-neon-purple/10 text-neon-purple";
  }
  return "border border-pink-500/30 bg-pink-500/10 text-pink-400";
}

export function BinarySizeAnalyzer() {
  const [viewMode, setViewMode] = useState<ViewMode>("sections");
  const [searchQuery, setSearchQuery] = useState("");
  const [exporting, setExporting] = useState(false);

  const totalSize = useMemo(
    () => MOCK_SECTIONS.reduce((sum, s) => sum + s.size, 0),
    [],
  );
  const totalObjSize = useMemo(
    () => MOCK_OBJECT_FILES.reduce((sum, f) => sum + f.size, 0),
    [],
  );
  const largestSection = useMemo(
    () =>
      MOCK_SECTIONS.reduce((best, s) => (s.size > best.size ? s : best), MOCK_SECTIONS[0]),
    [],
  );
  const topSymbol = MOCK_SYMBOLS[0];
  const maxObjSize = MOCK_OBJECT_FILES[0]?.size ?? 1;
  const previousBuildSize = totalSize * 1.08;
  const bloat = totalSize - previousBuildSize;

  const filteredSymbols = useMemo(
    () =>
      MOCK_SYMBOLS.filter(
        (s) =>
          s.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
          s.file.toLowerCase().includes(searchQuery.toLowerCase()),
      ),
    [searchQuery],
  );

  const exportMapFile = () => {
    void (async () => {
      setExporting(true);
      try {
        await saveJsonReport(
          "rmake-binary-size-map.json",
          {
            generatedAt: new Date().toISOString(),
            binary: `rmake ${APP_VERSION_LABEL} (release)`,
            totalSizeBytes: totalSize,
            previousBuildSizeBytes: previousBuildSize,
            deltaBytes: bloat,
            sections: MOCK_SECTIONS,
            objectFiles: MOCK_OBJECT_FILES,
            symbols: MOCK_SYMBOLS,
          },
          { dialogTitle: "Export binary size map" },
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
            <HardDrive className="h-8 w-8 text-pink-400" />
            Binary Size Analyzer
          </h1>
          <p className="text-slate-400">
            Visualize binary bloat, section breakdown, and largest symbols
          </p>
        </div>
        <button
          type="button"
          disabled={exporting}
          onClick={exportMapFile}
          className="flex items-center gap-2 rounded-lg border border-neon-cyan/30 bg-neon-cyan/10 px-4 py-2 text-neon-cyan transition-colors hover:bg-neon-cyan/20 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Download className="h-4 w-4" />
          {exporting ? "Saving…" : "Export Map File"}
        </button>
      </motion.div>

      <motion.div layout className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          icon={<Package className="h-5 w-5 text-neon-cyan" />}
          label="Total Binary Size"
          value={formatBytes(totalSize)}
          foot={`rmake ${APP_VERSION_LABEL} (release)`}
          border="border-cyan-900/30"
        />
        <StatCard
          icon={<TrendingDown className="h-5 w-5 text-green-400" />}
          label="Size vs Last Build"
          value={`${bloat < 0 ? "-" : "+"}${formatBytes(Math.abs(bloat))}`}
          valueClass={bloat < 0 ? "text-green-400" : "text-orange-400"}
          foot={`${bloat < 0 ? "Shrunk" : "Grew"} by ${formatPercent(Math.abs(bloat), previousBuildSize)}%`}
          border="border-green-900/30"
        />
        <StatCard
          icon={<Layers className="h-5 w-5 text-neon-purple" />}
          label="Largest Section"
          value={largestSection.name}
          foot={`${formatPercent(largestSection.size, totalSize)}% of binary`}
          border="border-purple-900/30"
        />
        <StatCard
          icon={<AlertTriangle className="h-5 w-5 text-orange-400" />}
          label="Top Symbol"
          value={topSymbol.name}
          valueClass="truncate text-lg"
          foot={formatBytes(topSymbol.size)}
          border="border-orange-900/30"
        />
      </motion.div>

      <div className="flex w-fit flex-wrap items-center gap-2 rounded-lg border border-cyan-900/30 bg-panel p-1">
        {VIEW_TABS.map((tab) => {
          const Icon = tab.icon;
          const active = viewMode === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setViewMode(tab.id)}
              className={`flex items-center gap-2 rounded-md border px-4 py-2 text-sm font-medium transition-all ${
                active
                  ? "border-neon-cyan/50 bg-neon-cyan/20 text-neon-cyan"
                  : "border-transparent text-slate-400 hover:text-white"
              }`}
            >
              <Icon className="h-4 w-4" />
              {tab.label}
            </button>
          );
        })}
      </div>

      <div className="rounded-lg border border-cyan-900/30 bg-panel p-6">
        {viewMode === "sections" && (
          <div className="space-y-6">
            <h3 className="flex items-center gap-2 font-bold text-white">
              <Layers className="h-5 w-5 text-neon-cyan" />
              Binary Sections Breakdown
            </h3>

            <motion.div layout className="flex h-16 overflow-hidden rounded-lg border border-surface-border">
              {MOCK_SECTIONS.map((section) => (
                <motion.div
                  key={section.name}
                  initial={{ width: 0 }}
                  animate={{
                    width: `${formatPercent(section.size, totalSize)}%`,
                  }}
                  transition={{ duration: 0.9, ease: "easeOut" }}
                  className={`group relative flex h-full cursor-pointer items-center justify-center ${section.color} text-xs font-bold text-[#fff] transition-opacity hover:opacity-85`}
                  title={`${section.name}: ${formatBytes(section.size)}`}
                >
                  <span className="truncate px-1 drop-shadow-md">{section.name}</span>
                  <div className="absolute bottom-full z-10 mb-2 hidden whitespace-nowrap rounded border border-surface-border bg-field p-2 text-xs text-white group-hover:block">
                    <div className="font-bold">{section.name}</div>
                    <div>{formatBytes(section.size)}</div>
                    <div className="text-slate-400">{section.description}</div>
                  </div>
                </motion.div>
              ))}
            </motion.div>

            <div className="space-y-2">
              {MOCK_SECTIONS.map((section) => (
                <motion.div
                  layout
                  key={section.name}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-surface-border bg-field p-3"
                >
                  <div className="flex items-center gap-3">
                    <div className={`h-3 w-3 rounded-full ${section.color}`} />
                    <div>
                      <div className="font-mono text-sm text-white">
                        {section.name}
                      </div>
                      <div className="text-xs text-slate-500">
                        {section.description}
                      </div>
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="font-mono text-white">
                      {formatBytes(section.size)}
                    </div>
                    <div className="text-xs text-slate-500">
                      {formatPercent(section.size, totalSize)}%
                    </div>
                  </div>
                </motion.div>
              ))}
            </div>
          </div>
        )}

        {viewMode === "files" && (
          <div className="space-y-6">
            <h3 className="flex items-center gap-2 font-bold text-white">
              <FileCode className="h-5 w-5 text-neon-cyan" />
              Largest Object Files / Libraries
            </h3>
            <motion.div layout className="space-y-3">
              {MOCK_OBJECT_FILES.map((file, i) => {
                const widthPercent = (file.size / maxObjSize) * 100;
                return (
                  <motion.div
                    key={file.name}
                    initial={{ opacity: 0, x: -12 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{ delay: i * 0.04 }}
                    className="group"
                  >
                    <motion.div layout className="mb-1 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <Database className="h-4 w-4 shrink-0 text-slate-500" />
                        <span className="font-mono text-sm text-white">
                          {file.name}
                        </span>
                        <span className="truncate font-mono text-xs text-slate-600">
                          {file.path}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-3">
                        <span className="font-mono text-sm font-bold text-neon-cyan">
                          {formatBytes(file.size)}
                        </span>
                        <span className="w-12 text-right text-xs text-slate-500">
                          {formatPercent(file.size, totalObjSize)}%
                        </span>
                      </div>
                    </motion.div>
                    <div className="h-2 overflow-hidden rounded-full border border-surface-border bg-field">
                      <motion.div
                        initial={{ width: 0 }}
                        animate={{ width: `${widthPercent}%` }}
                        transition={{ duration: 0.7, delay: i * 0.04 }}
                        className="h-full rounded-full bg-gradient-to-r from-cyan-500 to-purple-500"
                      />
                    </div>
                  </motion.div>
                );
              })}
            </motion.div>
          </div>
        )}

        {viewMode === "symbols" && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <h3 className="flex items-center gap-2 font-bold text-white">
                <Cpu className="h-5 w-5 text-neon-cyan" />
                Largest Symbols (Functions & Variables)
              </h3>
              <motion.div layout className="relative">
                <Search className="absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-500" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search symbols..."
                  className="w-64 rounded-lg border border-surface-border bg-field py-1.5 pr-3 pl-9 text-sm text-white placeholder-slate-500 outline-none focus:border-neon-cyan/50"
                />
              </motion.div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left">
                <thead>
                  <tr className="border-b border-surface-border text-xs text-slate-500 uppercase">
                    <th className="pb-2">Symbol Name</th>
                    <th className="pb-2">Type</th>
                    <th className="pb-2">Source File</th>
                    <th className="pb-2 text-right">Size</th>
                    <th className="pb-2 text-right">%</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-surface-border/50">
                  {filteredSymbols.length === 0 ? (
                    <tr>
                      <td
                        colSpan={5}
                        className="py-8 text-center text-sm text-slate-500"
                      >
                        No symbols match &ldquo;{searchQuery}&rdquo;
                      </td>
                    </tr>
                  ) : (
                    filteredSymbols.map((symbol, i) => (
                      <motion.tr
                        key={`${symbol.name}-${symbol.file}`}
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        transition={{ delay: i * 0.03 }}
                        className="transition-colors hover:bg-field"
                      >
                        <td className="py-3">
                          <div className="flex items-center gap-2">
                            <ChevronRight className="h-3 w-3 text-slate-600" />
                            <span className="font-mono text-sm text-white">
                              {symbol.name}
                            </span>
                          </div>
                        </td>
                        <td className="py-3">
                          <span
                            className={`rounded px-2 py-0.5 font-mono text-xs ${symbolTypeBadge(symbol.type)}`}
                          >
                            {symbol.type}
                          </span>
                        </td>
                        <td className="py-3 font-mono text-xs text-slate-400">
                          {symbol.file}
                        </td>
                        <td className="py-3 text-right font-mono text-sm text-white">
                          {formatBytes(symbol.size)}
                        </td>
                        <td className="py-3 text-right text-xs text-slate-500">
                          {formatPercent(symbol.size, totalSize)}%
                        </td>
                      </motion.tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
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
    <motion.div layout className={`rounded-lg border bg-panel p-4 ${border}`}>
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