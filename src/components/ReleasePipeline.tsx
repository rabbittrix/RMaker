import { motion } from "framer-motion";
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Circle,
  Clock,
  Download,
  FolderOpen,
  Loader2,
  MinusCircle,
  Package,
  Play,
  ShieldCheck,
  Square,
  Stethoscope,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { saveJsonReport } from "../lib/saveJsonReport";
import { appInvoke, appListen, isTauriRuntime, pickFile } from "../lib/tauriBridge";
import type {
  Brief,
  Finding,
  GateResult,
  PipelineEvent,
  PipelinePlan,
  PipelineReport,
  Severity,
  StageStatus,
  TriageReport,
} from "../types/release";

interface RowState {
  status: StageStatus;
  duration_ms?: number;
}

interface LogLine {
  stage: string;
  stream: "stdout" | "stderr";
  line: string;
}

const MAX_LOG_LINES = 4000;

const SEVERITY_STYLE: Record<Severity, string> = {
  critical: "border-red-500/60 bg-red-500/10 text-red-300",
  high: "border-red-500/40 bg-red-500/5 text-red-300",
  medium: "border-amber-500/40 bg-amber-500/5 text-amber-300",
  low: "border-slate-600 bg-slate-500/5 text-slate-400",
  info: "border-slate-600 bg-slate-500/5 text-slate-400",
};

const SAMPLE_LOG = `GOLDEN MISMATCH model=tiny_mlp reason=output input=[-50, 24, -116, 74] expected=[2]/18 actual=[1]/18
golden: checked 4 models, 24 cases, 1 mismatches
50% tests passed, 1 tests failed out of 2
The following tests FAILED:
\t  7 - golden_tiny_mlp (Failed)`;

function StatusIcon({ status }: { status: StageStatus }) {
  switch (status) {
    case "running":
      return <Loader2 className="h-4 w-4 animate-spin text-neon-cyan" />;
    case "passed":
      return <CheckCircle2 className="h-4 w-4 text-emerald-400" />;
    case "failed":
      return <XCircle className="h-4 w-4 text-red-400" />;
    case "timed_out":
      return <Clock className="h-4 w-4 text-red-400" />;
    case "cancelled":
      return <Ban className="h-4 w-4 text-amber-400" />;
    case "skipped":
      return <MinusCircle className="h-4 w-4 text-slate-600" />;
    default:
      return <Circle className="h-4 w-4 text-slate-700" />;
  }
}

function fmtMs(ms?: number): string {
  if (ms === undefined) return "";
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

function dirname(p: string): string {
  const norm = p.replace(/\\/g, "/");
  const i = norm.lastIndexOf("/");
  return i > 0 ? norm.slice(0, i) : norm;
}

function FindingCard({ f, root }: { f: Finding; root?: boolean }) {
  return (
    <div className={`rounded-lg border p-3 text-xs ${SEVERITY_STYLE[f.severity]}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold uppercase tracking-wide">{f.severity}</span>
        <code className="rounded bg-black/30 px-1.5 py-0.5">{f.category}</code>
        {root && (
          <span className="rounded-full border border-neon-cyan/50 px-2 py-0.5 text-neon-cyan">
            probable root cause
          </span>
        )}
        {f.cascade && <span className="text-slate-500">symptom</span>}
        <span className="ml-auto text-slate-500">
          line {f.line}
          {f.count > 1 ? ` · ×${f.count}` : ""}
        </span>
      </div>
      <p className="mt-2 text-sm text-slate-200">{f.summary}</p>
      {f.evidence[0] && (
        <pre className="mt-2 overflow-x-auto rounded bg-black/40 p-2 font-mono text-[11px] text-slate-400">
          {f.evidence[0]}
        </pre>
      )}
      <p className="mt-2 text-slate-300">
        <span className="text-neon-cyan">Next step: </span>
        {f.suggestion}
      </p>
      {f.suggested_test && (
        <p className="mt-1 text-slate-400">
          <span className="text-neon-purple">Suggested test: </span>
          {f.suggested_test}
        </p>
      )}
    </div>
  );
}

function TriageView({ stage, report }: { stage?: string; report: TriageReport }) {
  return (
    <div className="space-y-2">
      <p className="text-sm text-slate-300">
        {stage && <code className="mr-2 rounded bg-black/30 px-1.5 py-0.5 text-xs">{stage}</code>}
        {report.headline}
      </p>
      {report.findings.length === 0 && (
        <p className="text-xs text-slate-500">
          No known failure signature in {report.lines_scanned} lines.
        </p>
      )}
      {report.findings.map((f) => (
        <FindingCard
          key={`${f.category}-${f.line}`}
          f={f}
          root={report.root_cause?.line === f.line && report.root_cause?.category === f.category}
        />
      ))}
    </div>
  );
}

export function ReleasePipeline() {
  const [project, setProject] = useState("");
  const [pipelineFile, setPipelineFile] = useState<string | null>(null);
  const [plan, setPlan] = useState<PipelinePlan | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);

  const [rows, setRows] = useState<Record<string, RowState>>({});
  const [reproRows, setReproRows] = useState<Brief[]>([]);
  const [gates, setGates] = useState<GateResult[]>([]);
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [logFilter, setLogFilter] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [report, setReport] = useState<PipelineReport | null>(null);
  const [runError, setRunError] = useState<string | null>(null);

  const [bundleDir, setBundleDir] = useState<string | null>(null);
  const [bundleError, setBundleError] = useState<string | null>(null);
  const [cc, setCc] = useState(() => localStorage.getItem("rmake.pipeline.cc") ?? "");
  const [cxx, setCxx] = useState(() => localStorage.getItem("rmake.pipeline.cxx") ?? "");

  const [pasted, setPasted] = useState("");
  const [pastedTriage, setPastedTriage] = useState<TriageReport | null>(null);
  const [pastedError, setPastedError] = useState<string | null>(null);

  const logEnd = useRef<HTMLDivElement | null>(null);
  const demo = !isTauriRuntime();

  const loadPlan = useCallback(async (dir: string, file: string | null) => {
    if (!dir.trim()) return;
    try {
      const p = await appInvoke<PipelinePlan>("load_pipeline_plan", {
        project: dir,
        pipelineFile: file,
      });
      setPlan(p);
      setPlanError(null);
      const init: Record<string, RowState> = {};
      for (const s of p.stages) init[s.id] = { status: "pending" };
      for (const r of p.reproducibility) init[r.id] = { status: "pending" };
      setRows(init);
      setReproRows(p.reproducibility);
      setGates([]);
      setReport(null);
      setBundleDir(null);
    } catch (e) {
      setPlan(null);
      setPlanError(String(e));
    }
  }, []);

  useEffect(() => {
    void appInvoke<string | null>("default_pipeline_project").then((p) => {
      if (p) {
        setProject(p);
        void loadPlan(p, null);
      }
    });
  }, [loadPlan]);

  useEffect(() => {
    let off: (() => void) | undefined;
    let cancelled = false;
    void appListen<PipelineEvent>("pipeline-event", ({ payload: ev }) => {
      switch (ev.type) {
        case "run_started": {
          const init: Record<string, RowState> = {};
          for (const s of ev.stages) init[s.id] = { status: "pending" };
          for (const r of ev.repro) init[r.id] = { status: "pending" };
          setRows(init);
          setReproRows(ev.repro);
          break;
        }
        case "stage_started":
          setRows((r) => ({ ...r, [ev.id]: { status: "running" } }));
          break;
        case "log":
          setLogs((l) => {
            const next = [...l, { stage: ev.stage, stream: ev.stream, line: ev.line }];
            return next.length > MAX_LOG_LINES ? next.slice(next.length - MAX_LOG_LINES) : next;
          });
          break;
        case "stage_finished":
          setRows((r) => ({
            ...r,
            [ev.result.id]: { status: ev.result.status, duration_ms: ev.result.duration_ms },
          }));
          break;
        case "repro_finished":
          setRows((r) => ({
            ...r,
            [`repro:${ev.result.id}`]: {
              status:
                ev.result.status === "identical"
                  ? "passed"
                  : ev.result.status === "skipped"
                    ? "skipped"
                    : "failed",
            },
          }));
          break;
        case "gate_evaluated":
          setGates((g) => [...g.filter((x) => x.id !== ev.result.id), ev.result]);
          break;
        case "run_finished":
          setReport(ev.report);
          break;
      }
    }).then((fn) => {
      if (cancelled) fn();
      else off = fn;
    });
    return () => {
      cancelled = true;
      off?.();
    };
  }, []);

  useEffect(() => {
    logEnd.current?.scrollIntoView({ block: "end" });
  }, [logs.length, logFilter]);

  const run = async () => {
    if (!plan || running) return;
    localStorage.setItem("rmake.pipeline.cc", cc);
    localStorage.setItem("rmake.pipeline.cxx", cxx);
    const env: Record<string, string> = {};
    if (cc.trim()) env.CC = cc.trim();
    if (cxx.trim()) env.CXX = cxx.trim();
    setRunning(true);
    setRunError(null);
    setReport(null);
    setBundleDir(null);
    setBundleError(null);
    setGates([]);
    setLogs([]);
    setLogFilter(null);
    try {
      const final = await appInvoke<PipelineReport>("run_release_pipeline", {
        project: plan.project,
        pipelineFile,
        only: null,
        env,
      });
      setReport(final);
      // Make sure the final state is right even if an event was missed (or in browser demo mode).
      const next: Record<string, RowState> = {};
      for (const s of final.stages)
        next[s.id] = { status: s.status, duration_ms: s.duration_ms };
      for (const r of final.reproducibility)
        next[`repro:${r.id}`] = {
          status: r.status === "identical" ? "passed" : r.status === "skipped" ? "skipped" : "failed",
        };
      setRows((prev) => ({ ...prev, ...next }));
      setGates(final.gates);
    } catch (e) {
      setRunError(String(e));
    } finally {
      setRunning(false);
    }
  };

  const cancel = () => void appInvoke<boolean>("cancel_release_pipeline");

  const browse = async () => {
    const picked = await pickFile({
      title: "Select rmake.pipeline.json",
      filters: [{ name: "RMake pipeline", extensions: ["json"] }],
    });
    if (!picked) return;
    const dir = dirname(picked);
    const file = picked.replace(/\\/g, "/");
    setProject(dir);
    setPipelineFile(file);
    void loadPlan(dir, file);
  };

  const createBundle = async () => {
    if (!report) return;
    setBundleError(null);
    try {
      setBundleDir(await appInvoke<string>("create_release_bundle", { runDir: report.run_dir }));
    } catch (e) {
      setBundleError(String(e));
    }
  };

  const triagePasted = async () => {
    setPastedError(null);
    try {
      setPastedTriage(await appInvoke<TriageReport>("triage_log", { text: pasted }));
    } catch (e) {
      setPastedTriage(null);
      setPastedError(String(e));
    }
  };

  const visibleLogs = useMemo(
    () => (logFilter ? logs.filter((l) => l.stage === logFilter) : logs),
    [logs, logFilter],
  );

  const orderedRows: { id: string; name: string; repro?: boolean }[] = useMemo(
    () => [
      ...(plan?.stages ?? []).map((s) => ({ id: s.id, name: s.name })),
      ...reproRows.map((r) => ({ id: r.id, name: r.name, repro: true })),
    ],
    [plan, reproRows],
  );

  const gateRows = useMemo(
    () =>
      (plan?.gates ?? []).map((g) => ({
        brief: g,
        result: gates.find((r) => r.id === g.id),
      })),
    [plan, gates],
  );

  const verdictStyle =
    report?.verdict === "READY"
      ? "border-emerald-500/50 bg-emerald-500/10 text-emerald-300"
      : report?.verdict === "CANCELLED"
        ? "border-amber-500/50 bg-amber-500/10 text-amber-300"
        : "border-red-500/50 bg-red-500/10 text-red-300";

  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="flex flex-col gap-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-2xl font-semibold text-white">Release &amp; Validation</h2>
          <p className="mt-1 max-w-3xl text-sm text-slate-400">
            Runs a project&apos;s <code className="text-neon-cyan">rmake.pipeline.json</code> in a
            controlled sandbox: configure, build, test, golden outputs, packaging, byte-for-byte
            reproducibility, then qualification gates that decide whether the build is{" "}
            <span className="text-emerald-400">READY</span>. Failures are triaged automatically.
          </p>
          {demo && (
            <p className="mt-2 inline-flex items-center gap-2 rounded-full border border-neon-purple/40 bg-neon-purple/10 px-3 py-1 text-xs font-medium text-neon-purple">
              <AlertTriangle className="h-3.5 w-3.5" />
              Browser preview — demo data only. The desktop app runs the real engine.
            </p>
          )}
        </div>
      </header>

      <section className="rounded-xl border border-surface-border bg-surface-elevated p-4">
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex min-w-[260px] flex-1 flex-col gap-1 text-xs text-slate-500">
            Project directory
            <input
              value={project}
              onChange={(e) => {
                setProject(e.target.value);
                setPipelineFile(null);
              }}
              onBlur={() => void loadPlan(project, pipelineFile)}
              spellCheck={false}
              className="rounded-lg border border-surface-border bg-black/30 px-3 py-2 font-mono text-sm text-slate-200 outline-none focus:border-neon-cyan/50"
              placeholder="path to a folder containing rmake.pipeline.json"
            />
          </label>
          <button
            type="button"
            onClick={() => void browse()}
            className="inline-flex items-center gap-2 rounded-lg border border-surface-border px-3 py-2 text-sm text-slate-300 hover:border-neon-cyan/40 hover:text-neon-cyan"
          >
            <FolderOpen className="h-4 w-4" /> Browse…
          </button>
          <label className="flex w-44 flex-col gap-1 text-xs text-slate-500">
            CC override (optional)
            <input
              value={cc}
              onChange={(e) => setCc(e.target.value)}
              spellCheck={false}
              className="rounded-lg border border-surface-border bg-black/30 px-3 py-2 font-mono text-sm text-slate-200 outline-none focus:border-neon-cyan/50"
              placeholder="clang"
            />
          </label>
          <label className="flex w-44 flex-col gap-1 text-xs text-slate-500">
            CXX override (optional)
            <input
              value={cxx}
              onChange={(e) => setCxx(e.target.value)}
              spellCheck={false}
              className="rounded-lg border border-surface-border bg-black/30 px-3 py-2 font-mono text-sm text-slate-200 outline-none focus:border-neon-cyan/50"
              placeholder="clang++"
            />
          </label>
          {running ? (
            <button
              type="button"
              onClick={cancel}
              className="inline-flex items-center gap-2 rounded-lg border border-red-500/50 bg-red-500/10 px-4 py-2 text-sm font-medium text-red-300 hover:bg-red-500/20"
            >
              <Square className="h-4 w-4" /> Cancel
            </button>
          ) : (
            <button
              type="button"
              disabled={!plan}
              onClick={() => void run()}
              className="inline-flex items-center gap-2 rounded-lg border border-neon-cyan/40 bg-neon-cyan/10 px-4 py-2 text-sm font-medium text-neon-cyan transition hover:bg-neon-cyan/20 disabled:opacity-40"
            >
              <Play className="h-4 w-4" /> Run pipeline
            </button>
          )}
        </div>
        {planError && (
          <p className="mt-3 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            {planError}
          </p>
        )}
        {plan && (
          <p className="mt-3 text-xs text-slate-500">
            <span className="text-slate-300">{plan.name}</span> v{plan.version} · {plan.stages.length} stages ·{" "}
            {plan.reproducibility.length} reproducibility check(s) · {plan.gates.length} gates · sandbox:{" "}
            <span className={plan.sandbox_mode === "docker" ? "text-emerald-400" : "text-amber-400"}>
              {plan.sandbox_mode === "docker" ? "docker (network off)" : "process (scrubbed env, timeouts)"}
            </span>
          </p>
        )}
      </section>

      {runError && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-300">
          {runError}
        </div>
      )}

      {report && (
        <div className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-5 py-4 ${verdictStyle}`}>
          <div>
            <p className="text-xs uppercase tracking-widest opacity-70">Verdict</p>
            <p className="text-2xl font-bold">{report.verdict.replace("_", " ")}</p>
            <p className="mt-1 text-xs opacity-70">
              {report.pipeline} {report.version} · {report.host} · {(report.duration_ms / 1000).toFixed(1)} s
              {report.git_commit ? ` · ${report.git_commit}${report.git_dirty ? " (dirty)" : ""}` : ""}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void saveJsonReport(`rmake-${report.run_id}.json`, report)}
              className="inline-flex items-center gap-2 rounded-lg border border-white/20 px-3 py-2 text-sm text-slate-200 hover:bg-white/10"
            >
              <Download className="h-4 w-4" /> Export report
            </button>
            <button
              type="button"
              disabled={report.verdict !== "READY"}
              title={report.verdict === "READY" ? "Create the release bundle" : "Only READY builds can be released"}
              onClick={() => void createBundle()}
              className="inline-flex items-center gap-2 rounded-lg border border-emerald-500/50 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-300 hover:bg-emerald-500/20 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Package className="h-4 w-4" /> Create release bundle
            </button>
          </div>
        </div>
      )}
      {bundleDir && (
        <p className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 px-4 py-2 text-xs text-emerald-300">
          Release bundle written to <code className="break-all">{bundleDir}</code> (artifacts, SHA256SUMS,
          manifest.json, RELEASE_NOTES.md, report.json)
        </p>
      )}
      {bundleError && (
        <p className="rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-2 text-xs text-red-300">
          {bundleError}
        </p>
      )}

      <div className="grid gap-6 xl:grid-cols-2">
        <section className="rounded-xl border border-surface-border bg-surface-elevated p-4">
          <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-neon-cyan">Stages</h3>
          <ul className="space-y-1">
            {orderedRows.map((r) => {
              const st = rows[r.id] ?? { status: "pending" as StageStatus };
              const active = logFilter === r.id;
              return (
                <li key={r.id}>
                  <button
                    type="button"
                    onClick={() => setLogFilter(active ? null : r.id)}
                    className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm transition ${
                      active ? "bg-neon-purple/15" : "hover:bg-white/5"
                    }`}
                  >
                    <StatusIcon status={st.status} />
                    <span className={st.status === "pending" ? "text-slate-500" : "text-slate-200"}>{r.name}</span>
                    {r.repro && (
                      <span className="rounded border border-neon-purple/40 px-1.5 text-[10px] text-neon-purple">
                        repro
                      </span>
                    )}
                    <span className="ml-auto font-mono text-xs text-slate-500">{fmtMs(st.duration_ms)}</span>
                  </button>
                </li>
              );
            })}
            {orderedRows.length === 0 && <li className="text-xs text-slate-500">Load a project to see its stages.</li>}
          </ul>
        </section>

        <section className="rounded-xl border border-surface-border bg-surface-elevated p-4">
          <h3 className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-neon-cyan">
            <ShieldCheck className="h-4 w-4" /> Qualification gates
          </h3>
          <ul className="space-y-2">
            {gateRows.map(({ brief, result }) => (
              <li key={brief.id} className="rounded-lg border border-surface-border bg-black/20 px-3 py-2 text-xs">
                <div className="flex items-center gap-2">
                  {result ? (
                    result.passed ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                    ) : (
                      <XCircle className="h-4 w-4 text-red-400" />
                    )
                  ) : (
                    <Circle className="h-4 w-4 text-slate-700" />
                  )}
                  <span className="font-mono text-slate-200">{brief.id}</span>
                  <span className="ml-auto text-slate-500">{result ? (result.passed ? "PASS" : "FAIL") : "—"}</span>
                </div>
                <p className="mt-1 text-slate-500">{brief.description}</p>
                {result && <p className={`mt-1 ${result.passed ? "text-slate-400" : "text-red-300"}`}>{result.detail}</p>}
              </li>
            ))}
          </ul>
        </section>
      </div>

      <section className="rounded-xl border border-surface-border bg-console p-4">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-neon-cyan">
            Live log {logFilter ? `· ${logFilter}` : "· all stages"}
          </h3>
          {logFilter && (
            <button type="button" onClick={() => setLogFilter(null)} className="text-xs text-slate-500 hover:text-neon-cyan">
              show all
            </button>
          )}
        </div>
        <div className="h-64 overflow-auto rounded border border-surface-border bg-black/40 p-3 font-mono text-[11px] leading-relaxed">
          {visibleLogs.length === 0 ? (
            <span className="text-slate-600">Output appears here while the pipeline runs.</span>
          ) : (
            visibleLogs.map((l, i) => (
              <div key={i} className={l.stream === "stderr" ? "text-amber-300/90" : "text-slate-400"}>
                {!logFilter && <span className="mr-2 text-slate-600">[{l.stage}]</span>}
                {l.line}
              </div>
            ))
          )}
          <div ref={logEnd} />
        </div>
      </section>

      {report && report.triage.length > 0 && (
        <section className="rounded-xl border border-red-500/30 bg-red-500/5 p-4">
          <h3 className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-red-300">
            <Stethoscope className="h-4 w-4" /> Failure triage
          </h3>
          <div className="space-y-5">
            {report.triage.map((t) => (
              <TriageView key={t.stage} stage={t.stage} report={t.report} />
            ))}
          </div>
        </section>
      )}

      {report && (report.artifacts.length > 0 || report.toolchain.length > 0) && (
        <div className="grid gap-6 xl:grid-cols-2">
          <section className="rounded-xl border border-surface-border bg-surface-elevated p-4">
            <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-neon-cyan">Artifacts</h3>
            {report.artifacts.length === 0 ? (
              <p className="text-xs text-slate-500">No artifacts were produced.</p>
            ) : (
              <table className="w-full text-xs">
                <tbody>
                  {report.artifacts.map((a) => (
                    <tr key={a.name} className="border-t border-surface-border">
                      <td className="py-2 pr-2 text-slate-200">{a.name}</td>
                      <td className="py-2 pr-2 text-slate-500">{fmtBytes(a.size)}</td>
                      <td className="py-2 font-mono text-[10px] text-slate-500">{a.sha256.slice(0, 16)}…</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
          <section className="rounded-xl border border-surface-border bg-surface-elevated p-4">
            <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-neon-cyan">
              Toolchain used (provenance)
            </h3>
            <table className="w-full text-xs">
              <tbody>
                {report.toolchain.map((t) => (
                  <tr key={t.id} className="border-t border-surface-border">
                    <td className="py-2 pr-2 font-mono text-slate-200">{t.id}</td>
                    <td className={`py-2 pr-2 ${t.found ? "text-slate-400" : "text-red-300"}`}>
                      {t.found ? (t.version ?? "?") : "NOT FOUND"}
                    </td>
                    <td className="py-2 font-mono text-[10px] text-slate-500">
                      {t.sha256 ? `${t.sha256.slice(0, 12)}…` : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </div>
      )}

      <section className="rounded-xl border border-surface-border bg-surface-elevated p-4">
        <h3 className="mb-1 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-neon-cyan">
          <Stethoscope className="h-4 w-4" /> Triage any log
        </h3>
        <p className="mb-3 text-xs text-slate-500">
          Paste a CI, build or install log. A deterministic rule engine classifies it, separates symptoms from the
          probable root cause and suggests the next step and a regression test.
        </p>
        <textarea
          value={pasted}
          onChange={(e) => setPasted(e.target.value)}
          spellCheck={false}
          rows={6}
          className="w-full rounded-lg border border-surface-border bg-black/30 p-3 font-mono text-xs text-slate-300 outline-none focus:border-neon-cyan/50"
          placeholder="Paste a failing log here…"
        />
        <div className="mt-2 flex gap-2">
          <button
            type="button"
            disabled={!pasted.trim()}
            onClick={() => void triagePasted()}
            className="rounded-lg border border-neon-cyan/40 bg-neon-cyan/10 px-3 py-1.5 text-sm text-neon-cyan hover:bg-neon-cyan/20 disabled:opacity-40"
          >
            Analyze
          </button>
          <button
            type="button"
            onClick={() => setPasted(SAMPLE_LOG)}
            className="rounded-lg border border-surface-border px-3 py-1.5 text-sm text-slate-400 hover:text-slate-200"
          >
            Load sample
          </button>
        </div>
        {pastedError && <p className="mt-3 text-xs text-red-300">{pastedError}</p>}
        {pastedTriage && (
          <div className="mt-4">
            <TriageView report={pastedTriage} />
          </div>
        )}
      </section>
    </motion.div>
  );
}
