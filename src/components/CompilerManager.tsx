import { appInvoke } from "../lib/tauriBridge";
import { motion } from "framer-motion";
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Cpu,
  HelpCircle,
  RefreshCw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { CompilerInfo, SecurityStatus } from "../types/compiler";

const EXPECTED = ["gcc", "clang", "rustc"] as const;

function SecurityBadge({ status }: { status: SecurityStatus }) {
  const config = {
    verified: {
      label: "Verified",
      Icon: CheckCircle2,
      className: "border-emerald-500/50 text-emerald-400 bg-emerald-500/10",
    },
    unknown: {
      label: "Unknown",
      Icon: HelpCircle,
      className: "border-amber-500/50 text-amber-400 bg-amber-500/10",
    },
    tampered: {
      label: "Tampered",
      Icon: AlertTriangle,
      className: "border-red-500/50 text-red-400 bg-red-500/10",
    },
  }[status];

  const { label, Icon, className } = config;

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${className}`}
    >
      <Icon className="h-3.5 w-3.5" />
      {label}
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

function mergeExpectedToolchains(scan: CompilerInfo[]): CompilerInfo[] {
  const found = new Map(scan.map((c) => [c.id, c]));
  return EXPECTED.map((id) => {
    const hit = found.get(id);
    if (hit) return hit;
    return {
      id,
      name: id,
      path: "Not on PATH",
      version: "—",
      sha256: "—",
      security_status: "unknown" as SecurityStatus,
    };
  });
}

export function CompilerManager() {
  const [compilers, setCompilers] = useState<CompilerInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mockEnv, setMockEnv] = useState(false);
  const [lastScan, setLastScan] = useState<Date | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const scan = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await appInvoke<CompilerInfo[]>("detect_compilers");
      setCompilers(mergeExpectedToolchains(result));
      setLastScan(new Date());
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void appInvoke<boolean>("is_mock_mode_enabled")
      .then(setMockEnv)
      .catch(() => setMockEnv(false));
    void scan();
  }, [scan]);

  const summary = useMemo(() => {
    const onPath = compilers.filter((c) => c.path !== "Not on PATH");
    return {
      detected: onPath.length,
      verified: onPath.filter((c) => c.security_status === "verified").length,
      unknown: onPath.filter((c) => c.security_status === "unknown").length,
      tampered: onPath.filter((c) => c.security_status === "tampered").length,
    };
  }, [compilers]);

  const copyHash = async (id: string, hash: string) => {
    if (hash === "—") return;
    try {
      await navigator.clipboard.writeText(hash);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1500);
    } catch {
      /* ignore */
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      className="flex h-full flex-col gap-6"
    >
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-2xl font-semibold text-white">Compiler Manager</h2>
          <p className="mt-1 max-w-2xl text-sm text-slate-400">
            Discovers GCC, Clang, and Rustc on PATH, computes SHA-256 fingerprints, and
            compares against the trusted registry (extend in{" "}
            <code className="text-neon-cyan">commands.rs</code>).
          </p>
          {mockEnv && (
            <p className="mt-2 inline-flex items-center gap-2 rounded-full border border-neon-purple/40 bg-neon-purple/10 px-3 py-1 text-xs font-medium text-neon-purple">
              <Terminal className="h-3.5 w-3.5" />
              MOCK_MODE — showing demo toolchain inventory
            </p>
          )}
          {lastScan && (
            <p className="mt-2 text-xs text-slate-600">
              Last scan: {lastScan.toLocaleString()}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={() => void scan()}
          disabled={loading}
          className="inline-flex items-center gap-2 rounded-lg border border-neon-cyan/40 bg-neon-cyan/10 px-4 py-2 text-sm font-medium text-neon-cyan transition hover:bg-neon-cyan/20 disabled:opacity-50"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          Rescan PATH
        </button>
      </header>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <SummaryCard
          label="Detected on PATH"
          value={summary.detected}
          icon={Cpu}
          tone="cyan"
        />
        <SummaryCard
          label="Verified"
          value={summary.verified}
          icon={ShieldCheck}
          tone="green"
        />
        <SummaryCard
          label="Unknown trust"
          value={summary.unknown}
          icon={Shield}
          tone="amber"
        />
        <SummaryCard
          label="Tampered"
          value={summary.tampered}
          icon={ShieldAlert}
          tone="red"
        />
      </div>

      <section className="rounded-xl border border-surface-border bg-[#07070c]/80 p-4 text-sm text-slate-400">
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-neon-cyan">
          Security model (MVP)
        </h3>
        <ul className="list-inside list-disc space-y-1 text-xs">
          <li>
            <span className="text-emerald-400">Verified</span> — hash matches{" "}
            <code>KNOWN_SECURE_HASHES</code>
          </li>
          <li>
            <span className="text-amber-400">Unknown</span> — no registry entry (typical for
            dev machines)
          </li>
          <li>
            <span className="text-red-400">Tampered</span> — hash mismatch vs known good
          </li>
        </ul>
      </section>

      {error && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-300">
          {error}
        </div>
      )}

      <ul className="grid gap-4 lg:grid-cols-3">
        {compilers.map((c, i) => {
          const missing = c.path === "Not on PATH";
          return (
            <motion.li
              key={c.id}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: i * 0.05 }}
              className={`rounded-xl border bg-surface-elevated p-5 ${
                missing
                  ? "border-dashed border-slate-700 opacity-80"
                  : "border-surface-border glow-purple"
              }`}
            >
              <div className="mb-4 flex items-start justify-between gap-2">
                <div>
                  <h3 className="font-semibold uppercase tracking-wide text-neon-purple">
                    {c.name}
                  </h3>
                  <p className="mt-1 text-xs text-slate-400">{c.version}</p>
                </div>
                {!missing && <SecurityBadge status={c.security_status} />}
                {missing && (
                  <span className="rounded-full border border-slate-600 px-2 py-0.5 text-xs text-slate-500">
                    Missing
                  </span>
                )}
              </div>

              <dl className="space-y-3 text-xs">
                <div>
                  <dt className="text-slate-500">Executable path</dt>
                  <dd className="font-mono text-slate-300 break-all">{c.path}</dd>
                </div>
                <div>
                  <dt className="flex items-center justify-between text-slate-500">
                    <span className="flex items-center gap-1">
                      <Shield className="h-3 w-3" /> SHA-256
                    </span>
                    {!missing && (
                      <button
                        type="button"
                        onClick={() => void copyHash(c.id, c.sha256)}
                        className="inline-flex items-center gap-1 text-neon-cyan hover:underline"
                      >
                        <Copy className="h-3 w-3" />
                        {copiedId === c.id ? "Copied" : "Copy"}
                      </button>
                    )}
                  </dt>
                  <dd className="mt-1 max-h-16 overflow-auto rounded border border-surface-border bg-black/30 p-2 font-mono text-[10px] leading-relaxed text-slate-400 break-all">
                    {c.sha256}
                  </dd>
                </div>
              </dl>
            </motion.li>
          );
        })}
      </ul>
    </motion.div>
  );
}