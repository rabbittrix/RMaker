import { appInvoke, isTauriRuntime, pickFile } from "../lib/tauriBridge";
import { motion } from "framer-motion";
import {
  CheckCircle2,
  Copy,
  Cpu,
  FlaskConical,
  HelpCircle,
  Plus,
  RefreshCw,
  Shield,
  Terminal,
  Trash2,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { ToolInfo } from "../types/release";

const CUSTOM_KEY = "rmake.customCompilers";

const KIND_LABEL: Record<string, string> = {
  gcc: "GCC",
  clang: "Clang",
  llvm: "LLVM",
  mlir: "MLIR",
  msvc: "MSVC",
  rust: "Rust",
  build: "Build",
  runtime: "Runtime",
  vcs: "VCS",
  container: "Container",
  other: "Custom",
};

/** Tools whose absence matters for an AI-compiler toolchain: always shown, even if missing. */
const CORE = new Set(["gcc", "clang", "mlir-opt", "rustc", "cmake", "ninja", "python"]);

function loadCustom(): string[] {
  try {
    const raw = localStorage.getItem(CUSTOM_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function SanityBadge({ tool }: { tool: ToolInfo }) {
  if (!tool.sanity) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-600 px-2.5 py-0.5 text-xs text-slate-400">
        <HelpCircle className="h-3.5 w-3.5" /> Not verified
      </span>
    );
  }
  return tool.sanity.ok ? (
    <span
      title={tool.sanity.detail}
      className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/50 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-400"
    >
      <CheckCircle2 className="h-3.5 w-3.5" /> Works
    </span>
  ) : (
    <span
      title={tool.sanity.detail}
      className="inline-flex items-center gap-1.5 rounded-full border border-red-500/50 bg-red-500/10 px-2.5 py-0.5 text-xs font-medium text-red-400"
    >
      <XCircle className="h-3.5 w-3.5" /> Broken
    </span>
  );
}

function SummaryCard({
  label,
  value,
  icon: Icon,
  tone,
}: {
  label: string;
  value: number;
  icon: typeof Cpu;
  tone: "cyan" | "green" | "amber" | "red";
}) {
  const styles = {
    cyan: "border-neon-cyan/30 text-neon-cyan bg-neon-cyan/5",
    green: "border-emerald-500/30 text-emerald-400 bg-emerald-500/5",
    amber: "border-amber-500/30 text-amber-400 bg-amber-500/5",
    red: "border-red-500/30 text-red-400 bg-red-500/5",
  };
  return (
    <div className={`rounded-lg border p-4 ${styles[tone]}`}>
      <Icon className="mb-2 h-5 w-5" />
      <p className="text-2xl font-bold tabular-nums text-white">{value}</p>
      <p className="text-xs text-slate-500">{label}</p>
    </div>
  );
}

export function CompilerManager() {
  const [tools, setTools] = useState<ToolInfo[]>([]);
  const [custom, setCustom] = useState<ToolInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [verifying, setVerifying] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastScan, setLastScan] = useState<Date | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [usedFor, setUsedFor] = useState<string | null>(null);
  const demo = !isTauriRuntime();

  const probe = useCallback(async (path: string, sanity: boolean): Promise<ToolInfo | null> => {
    try {
      return await appInvoke<ToolInfo>("probe_toolchain", { path, sanity });
    } catch (e) {
      setError(String(e));
      return null;
    }
  }, []);

  const scan = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setTools(await appInvoke<ToolInfo[]>("scan_toolchains", { sanity: false }));
      const paths = loadCustom();
      const probed = await Promise.all(paths.map((p) => probe(p, false)));
      setCustom(probed.filter((t): t is ToolInfo => t !== null));
      setLastScan(new Date());
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, [probe]);

  useEffect(() => {
    void scan();
  }, [scan]);

  const verify = async (t: ToolInfo) => {
    if (!t.path) return;
    setVerifying(t.id);
    const updated = await probe(t.path, true);
    setVerifying(null);
    if (!updated) return;
    const swap = (list: ToolInfo[]) => list.map((x) => (x.path === t.path ? updated : x));
    setTools(swap);
    setCustom(swap);
  };

  const addCompiler = async () => {
    const picked = await pickFile({ title: "Select a compiler or tool executable" });
    if (!picked) return;
    const info = await probe(picked, true);
    if (!info) return;
    if (!info.found) {
      setError(`Not an executable file: ${picked}`);
      return;
    }
    const paths = Array.from(new Set([...loadCustom(), picked]));
    localStorage.setItem(CUSTOM_KEY, JSON.stringify(paths));
    setCustom((c) => [...c.filter((x) => x.path !== info.path), info]);
  };

  const removeCustom = (t: ToolInfo) => {
    if (!t.path) return;
    localStorage.setItem(CUSTOM_KEY, JSON.stringify(loadCustom().filter((p) => p !== t.path)));
    setCustom((c) => c.filter((x) => x.path !== t.path));
  };

  const selectForPipeline = (t: ToolInfo) => {
    if (!t.path) return;
    const cxx = t.id.endsWith("++") || t.id.includes("cpp");
    localStorage.setItem(cxx ? "rmake.pipeline.cxx" : "rmake.pipeline.cc", t.path);
    setUsedFor(`${t.id} → ${cxx ? "CXX" : "CC"}`);
    window.setTimeout(() => setUsedFor(null), 3000);
  };

  const copyHash = async (id: string, hash: string | null) => {
    if (!hash) return;
    try {
      await navigator.clipboard.writeText(hash);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1500);
    } catch {
      /* clipboard unavailable */
    }
  };

  const visible = useMemo(
    () => [...tools.filter((t) => t.found || CORE.has(t.id)), ...custom],
    [tools, custom],
  );

  const summary = useMemo(() => {
    const found = visible.filter((t) => t.found);
    return {
      detected: found.length,
      works: found.filter((t) => t.sanity?.ok).length,
      unverified: found.filter((t) => !t.sanity).length,
      broken: found.filter((t) => t.sanity && !t.sanity.ok).length,
    };
  }, [visible]);

  const isCustom = (t: ToolInfo) => custom.some((c) => c.path === t.path);
  const compilerLike = (t: ToolInfo) => ["gcc", "clang", "rust", "mlir"].includes(t.kind);

  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="flex h-full flex-col gap-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-2xl font-semibold text-white">Compiler Manager</h2>
          <p className="mt-1 max-w-2xl text-sm text-slate-400">
            Discovers GCC, Clang, LLVM tools, MLIR, Rust and build tools, fingerprints them with SHA-256, and can{" "}
            <span className="text-neon-cyan">actually compile and run a test program</span> to prove a toolchain works.
            Add any compiler by path.
          </p>
          {demo && (
            <p className="mt-2 inline-flex items-center gap-2 rounded-full border border-neon-purple/40 bg-neon-purple/10 px-3 py-1 text-xs font-medium text-neon-purple">
              <Terminal className="h-3.5 w-3.5" />
              Browser preview — demo toolchain inventory
            </p>
          )}
          {lastScan && <p className="mt-2 text-xs text-slate-600">Last scan: {lastScan.toLocaleString()}</p>}
          {usedFor && <p className="mt-2 text-xs text-emerald-400">Pipeline override saved: {usedFor}</p>}
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => void addCompiler()}
            disabled={demo}
            title={demo ? "Available in the desktop app" : "Probe any compiler executable"}
            className="inline-flex items-center gap-2 rounded-lg border border-neon-purple/40 bg-neon-purple/10 px-4 py-2 text-sm font-medium text-neon-purple transition hover:bg-neon-purple/20 disabled:opacity-40"
          >
            <Plus className="h-4 w-4" /> Add compiler…
          </button>
          <button
            type="button"
            onClick={() => void scan()}
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-lg border border-neon-cyan/40 bg-neon-cyan/10 px-4 py-2 text-sm font-medium text-neon-cyan transition hover:bg-neon-cyan/20 disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            Rescan PATH
          </button>
        </div>
      </header>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <SummaryCard label="Detected" value={summary.detected} icon={Cpu} tone="cyan" />
        <SummaryCard label="Verified working" value={summary.works} icon={CheckCircle2} tone="green" />
        <SummaryCard label="Not yet verified" value={summary.unverified} icon={HelpCircle} tone="amber" />
        <SummaryCard label="Broken" value={summary.broken} icon={XCircle} tone="red" />
      </div>

      <section className="rounded-xl border border-surface-border bg-field/80 p-4 text-xs text-slate-400">
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-neon-cyan">What &ldquo;verified&rdquo; means</h3>
        <p>
          <FlaskConical className="mr-1 inline h-3.5 w-3.5 text-emerald-400" />
          For GCC, Clang and rustc, <em>Verify</em> compiles a tiny program inside the sandbox runner and checks its
          output. For <code>mlir-opt</code> it parses and re-prints a test module. The hash identifies the exact binary;
          it is not a trust claim, because there is no signed registry of known-good hashes yet.
        </p>
      </section>

      {error && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-300">{error}</div>
      )}

      <ul className="grid gap-4 lg:grid-cols-3">
        {visible.map((t, i) => (
          <motion.li
            key={`${t.id}-${t.path ?? "missing"}`}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: Math.min(i, 12) * 0.03 }}
            className={`rounded-xl border bg-surface-elevated p-5 ${
              t.found ? "border-surface-border glow-purple" : "border-dashed border-slate-700 opacity-80"
            }`}
          >
            <div className="mb-4 flex items-start justify-between gap-2">
              <div>
                <h3 className="font-semibold uppercase tracking-wide text-neon-purple">{t.id}</h3>
                <p className="mt-1 text-xs text-slate-400">
                  {KIND_LABEL[t.kind] ?? t.kind}
                  {t.version ? ` · ${t.version}` : ""}
                  {t.target ? ` · ${t.target}` : ""}
                </p>
              </div>
              {t.found ? (
                <SanityBadge tool={t} />
              ) : (
                <span className="rounded-full border border-slate-600 px-2 py-0.5 text-xs text-slate-500">Missing</span>
              )}
            </div>

            {t.found ? (
              <dl className="space-y-3 text-xs">
                <div>
                  <dt className="text-slate-500">Executable path</dt>
                  <dd className="break-all font-mono text-slate-300">{t.path}</dd>
                </div>
                {t.banner && (
                  <div>
                    <dt className="text-slate-500">Banner</dt>
                    <dd className="font-mono text-slate-400">{t.banner}</dd>
                  </div>
                )}
                {t.sanity && !t.sanity.ok && <div className="text-red-300">{t.sanity.detail}</div>}
                <div>
                  <dt className="flex items-center justify-between text-slate-500">
                    <span className="flex items-center gap-1">
                      <Shield className="h-3 w-3" /> SHA-256
                    </span>
                    {t.sha256 && (
                      <button
                        type="button"
                        onClick={() => void copyHash(t.id + (t.path ?? ""), t.sha256)}
                        className="inline-flex items-center gap-1 text-neon-cyan hover:underline"
                      >
                        <Copy className="h-3 w-3" />
                        {copiedId === t.id + (t.path ?? "") ? "Copied" : "Copy"}
                      </button>
                    )}
                  </dt>
                  <dd className="mt-1 max-h-16 overflow-auto break-all rounded border border-surface-border bg-black/30 p-2 font-mono text-[10px] leading-relaxed text-slate-400">
                    {t.sha256 ?? "—"}
                  </dd>
                </div>
                <div className="flex flex-wrap gap-2 pt-1">
                  {compilerLike(t) && (
                    <button
                      type="button"
                      onClick={() => void verify(t)}
                      disabled={verifying === t.id || demo}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 px-2.5 py-1 text-emerald-300 hover:bg-emerald-500/10 disabled:opacity-40"
                    >
                      <FlaskConical className={`h-3.5 w-3.5 ${verifying === t.id ? "animate-pulse" : ""}`} />
                      {verifying === t.id ? "Verifying…" : "Verify"}
                    </button>
                  )}
                  {(t.kind === "gcc" || t.kind === "clang") && (
                    <button
                      type="button"
                      onClick={() => selectForPipeline(t)}
                      className="rounded-lg border border-neon-cyan/40 px-2.5 py-1 text-neon-cyan hover:bg-neon-cyan/10"
                    >
                      Use for pipeline
                    </button>
                  )}
                  {isCustom(t) && (
                    <button
                      type="button"
                      onClick={() => removeCustom(t)}
                      className="inline-flex items-center gap-1 rounded-lg border border-red-500/40 px-2.5 py-1 text-red-300 hover:bg-red-500/10"
                    >
                      <Trash2 className="h-3.5 w-3.5" /> Remove
                    </button>
                  )}
                </div>
              </dl>
            ) : (
              <p className="text-xs text-slate-500">
                Not found on PATH. Install it, or use <em>Add compiler…</em> to point at a specific binary.
              </p>
            )}
          </motion.li>
        ))}
      </ul>
    </motion.div>
  );
}
