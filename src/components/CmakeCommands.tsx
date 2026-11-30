import { motion } from "framer-motion";
import {
  AlertTriangle,
  Check,
  Copy,
  FolderOpen,
  Loader2,
  Play,
  Search,
  Star,
  Stethoscope,
  Terminal,
} from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import {
  CATEGORIES,
  CMAKE_COMMANDS,
  openPlaceholders,
  resolve,
  type CategoryId,
  type CmakeCommand,
} from "../data/cmakeCommands";
import { appInvoke, isTauriRuntime, pickFile } from "../lib/tauriBridge";
import type { TriageReport } from "../types/release";

interface ToolRun {
  argv: string[];
  status: "exited" | "timed_out" | "output_limit" | "spawn_failed" | "cancelled";
  exit_code: number | null;
  duration_ms: number;
  output: string;
}

const STORE = "rmake.cmake.settings";

interface Settings {
  project: string;
  src: string;
  build: string;
  generator: string;
  config: string;
  jobs: string;
}

const DEFAULTS: Settings = {
  project: "",
  src: ".",
  build: "build",
  generator: "Ninja",
  config: "Release",
  jobs: "8",
};

function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(STORE);
    return raw ? { ...DEFAULTS, ...(JSON.parse(raw) as Partial<Settings>) } : DEFAULTS;
  } catch {
    return DEFAULTS;
  }
}

/** Render a command with `<placeholders>` highlighted. */
function Code({ text }: { text: string }) {
  const parts = text.split(/(<[^<>\s]+>)/g);
  return (
    <code className="block break-all font-mono text-[12px] leading-relaxed text-slate-200">
      {parts.map((p, i) =>
        /^<[^<>\s]+>$/.test(p) ? (
          <span key={i} className="rounded bg-amber-500/15 px-1 text-amber-300">
            {p}
          </span>
        ) : (
          <Fragment key={i}>{p}</Fragment>
        ),
      )}
    </code>
  );
}

function Badge({ children, tone }: { children: React.ReactNode; tone: "cyan" | "amber" | "red" | "slate" }) {
  const styles = {
    cyan: "border-neon-cyan/40 text-neon-cyan",
    amber: "border-amber-500/40 text-amber-300",
    red: "border-red-500/40 text-red-300",
    slate: "border-slate-600 text-slate-400",
  };
  return <span className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${styles[tone]}`}>{children}</span>;
}

export function CmakeCommands() {
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<CategoryId | "all">("all");
  const [popularOnly, setPopularOnly] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

  const [command, setCommand] = useState("");
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<ToolRun | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [triage, setTriage] = useState<TriageReport | null>(null);

  const runnerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const desktop = isTauriRuntime();

  useEffect(() => {
    localStorage.setItem(STORE, JSON.stringify(settings));
  }, [settings]);

  useEffect(() => {
    if (settings.project) return;
    void appInvoke<string | null>("default_pipeline_project").then((p) => {
      if (p) setSettings((s) => (s.project ? s : { ...s, project: p }));
    });
  }, [settings.project]);

  const vars = useMemo(
    () => ({
      src: settings.src || ".",
      build: settings.build || "build",
      generator: settings.generator.includes(" ") ? `"${settings.generator}"` : settings.generator || "Ninja",
      config: settings.config || "Release",
      jobs: settings.jobs || "8",
    }),
    [settings],
  );

  const q = query.trim().toLowerCase();
  const matches = (c: CmakeCommand) =>
    (category === "all" || c.category === category) &&
    (!popularOnly || c.popular) &&
    (!q ||
      c.title.toLowerCase().includes(q) ||
      c.cmd.toLowerCase().includes(q) ||
      c.what.toLowerCase().includes(q) ||
      (c.when ?? "").toLowerCase().includes(q));

  const visible = CMAKE_COMMANDS.filter(matches);

  const counts = useMemo(() => {
    const base = CMAKE_COMMANDS.filter(
      (c) =>
        (!popularOnly || c.popular) &&
        (!q || c.title.toLowerCase().includes(q) || c.cmd.toLowerCase().includes(q) || c.what.toLowerCase().includes(q)),
    );
    const m: Record<string, number> = { all: base.length };
    for (const c of base) m[c.category] = (m[c.category] ?? 0) + 1;
    return m;
  }, [popularOnly, q]);

  const copy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(id);
      window.setTimeout(() => setCopied(null), 1400);
    } catch {
      /* clipboard unavailable */
    }
  };

  const execute = async (cmd: string) => {
    setRunError(null);
    setResult(null);
    setTriage(null);
    setRunning(true);
    try {
      const r = await appInvoke<ToolRun>("run_cmake_command", { command: cmd, cwd: settings.project });
      setResult(r);
      if (r.status !== "exited" || r.exit_code !== 0) {
        try {
          setTriage(await appInvoke<TriageReport>("triage_log", { text: r.output }));
        } catch {
          /* triage is best-effort */
        }
      }
    } catch (e) {
      setRunError(String(e));
    } finally {
      setRunning(false);
    }
  };

  const sendToRunner = (c: CmakeCommand, runNow: boolean) => {
    const cmd = resolve(c.cmd, vars);
    setCommand(cmd);
    runnerRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    if (openPlaceholders(cmd).length > 0) {
      setRunError(null);
      setResult(null);
      setTriage(null);
      window.setTimeout(() => inputRef.current?.focus(), 250);
      return;
    }
    if (!runNow) return;
    if (c.danger && !window.confirm(`This command deletes files:\n\n${cmd}\n\nRun it in ${settings.project || "the working directory"}?`)) {
      return;
    }
    void execute(cmd);
  };

  const browse = async () => {
    const picked = await pickFile({
      title: "Select a file inside the project directory (its folder is used)",
    });
    if (!picked) return;
    const norm = picked.replace(/\\/g, "/");
    setSettings((s) => ({ ...s, project: norm.slice(0, norm.lastIndexOf("/")) }));
  };

  const set = (key: keyof Settings) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setSettings((s) => ({ ...s, [key]: e.target.value }));

  const field = (label: string, key: keyof Settings, width = "w-32", hint?: string) => (
    <label className={`flex ${width} flex-col gap-1 text-xs text-slate-500`} title={hint}>
      {label}
      <input
        value={settings[key]}
        onChange={set(key)}
        spellCheck={false}
        className="rounded-lg border border-surface-border bg-black/30 px-3 py-2 font-mono text-sm text-slate-200 outline-none focus:border-neon-cyan/50"
      />
    </label>
  );

  const ok = result?.status === "exited" && result.exit_code === 0;
  const grouped = category === "all" && !q && !popularOnly;
  const sections = grouped
    ? CATEGORIES.map((cat) => ({ cat, items: visible.filter((c) => c.category === cat.id) })).filter((s) => s.items.length)
    : [{ cat: null, items: visible }];

  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="flex flex-col gap-6">
      <header>
        <h2 className="text-2xl font-semibold text-white">CMake Commands</h2>
        <p className="mt-1 max-w-3xl text-sm text-slate-400">
          Every command you normally type to drive CMake, CTest and CPack — each with what it does and when to use it.
          Values from the settings below fill the templates; <span className="text-amber-300">&lt;highlighted&gt;</span>{" "}
          parts are yours to replace. <em>Run</em> executes in the desktop app through RMake&apos;s sandbox runner.
        </p>
        {!desktop && (
          <p className="mt-2 inline-flex items-center gap-2 rounded-full border border-neon-purple/40 bg-neon-purple/10 px-3 py-1 text-xs font-medium text-neon-purple">
            <AlertTriangle className="h-3.5 w-3.5" />
            Browser preview — you can browse and copy; running needs the desktop app.
          </p>
        )}
      </header>

      <section className="rounded-xl border border-surface-border bg-surface-elevated p-4">
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex min-w-[260px] flex-1 flex-col gap-1 text-xs text-slate-500">
            Working directory (project)
            <input
              value={settings.project}
              onChange={set("project")}
              spellCheck={false}
              placeholder="folder that contains CMakeLists.txt"
              className="rounded-lg border border-surface-border bg-black/30 px-3 py-2 font-mono text-sm text-slate-200 outline-none focus:border-neon-cyan/50"
            />
          </label>
          <button
            type="button"
            onClick={() => void browse()}
            disabled={!desktop}
            className="inline-flex items-center gap-2 rounded-lg border border-surface-border px-3 py-2 text-sm text-slate-300 hover:border-neon-cyan/40 hover:text-neon-cyan disabled:opacity-40"
          >
            <FolderOpen className="h-4 w-4" /> Browse…
          </button>
          {field("{src}", "src", "w-24", "Source directory, relative to the working directory")}
          {field("{build}", "build", "w-28", "Build directory, relative to the working directory")}
          {field("{generator}", "generator", "w-32")}
          {field("{config}", "config", "w-24")}
          {field("{jobs}", "jobs", "w-20")}
        </div>
      </section>

      <section ref={runnerRef} className="scroll-mt-4 rounded-xl border border-neon-cyan/30 bg-console p-4">
        <h3 className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-neon-cyan">
          <Terminal className="h-4 w-4" /> Runner
        </h3>
        <div className="flex gap-2">
          <input
            ref={inputRef}
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && command.trim() && !running) void execute(command);
            }}
            spellCheck={false}
            placeholder="cmake --version   (only cmake, ctest and cpack can run here)"
            className="min-w-0 flex-1 rounded-lg border border-surface-border bg-black/40 px-3 py-2 font-mono text-sm text-slate-200 outline-none focus:border-neon-cyan/50"
          />
          <button
            type="button"
            disabled={!desktop || running || !command.trim()}
            title={desktop ? "Run in the working directory" : "Available in the desktop app"}
            onClick={() => void execute(command)}
            className="inline-flex items-center gap-2 rounded-lg border border-neon-cyan/40 bg-neon-cyan/10 px-4 py-2 text-sm font-medium text-neon-cyan hover:bg-neon-cyan/20 disabled:opacity-40"
          >
            {running ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
            Run
          </button>
        </div>
        <p className="mt-2 text-[11px] text-slate-600">
          No shell is involved: quotes work, but <code>;</code> <code>&amp;&amp;</code> and <code>|</code> are passed to
          CMake as plain arguments. Environment is scrubbed and runs time out after 10 minutes. Use forward slashes in paths.
        </p>

        {runError && (
          <p className="mt-3 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">{runError}</p>
        )}
        {result && (
          <div className="mt-3">
            <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
              <span
                className={`rounded-full border px-2.5 py-0.5 font-medium ${
                  ok ? "border-emerald-500/50 bg-emerald-500/10 text-emerald-300" : "border-red-500/50 bg-red-500/10 text-red-300"
                }`}
              >
                {ok ? "exit 0" : result.status === "exited" ? `exit ${result.exit_code}` : result.status.replace("_", " ")}
              </span>
              <span className="text-slate-500">{(result.duration_ms / 1000).toFixed(2)} s</span>
              <code className="truncate text-slate-500">{result.argv.join(" ")}</code>
            </div>
            <pre className="max-h-80 overflow-auto rounded border border-surface-border bg-black/50 p-3 font-mono text-[11px] leading-relaxed text-slate-300">
              {result.output || "(no output)"}
            </pre>
            {triage && triage.root_cause && (
              <div className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-xs">
                <p className="flex items-center gap-2 font-semibold text-amber-300">
                  <Stethoscope className="h-4 w-4" /> Triage: {triage.root_cause.category}
                </p>
                <p className="mt-1 text-slate-200">{triage.root_cause.summary}</p>
                <p className="mt-1 text-slate-400">
                  <span className="text-neon-cyan">Next step: </span>
                  {triage.root_cause.suggestion}
                </p>
              </div>
            )}
          </div>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-[240px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search commands, flags or explanations…  e.g. parallel, ccache, rerun"
              className="w-full rounded-lg border border-surface-border bg-surface-elevated py-2 pl-9 pr-3 text-sm text-slate-200 outline-none focus:border-neon-cyan/50"
            />
          </div>
          <button
            type="button"
            onClick={() => setPopularOnly((p) => !p)}
            className={`inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-sm transition ${
              popularOnly
                ? "border-amber-400/60 bg-amber-400/10 text-amber-300"
                : "border-surface-border text-slate-400 hover:text-slate-200"
            }`}
          >
            <Star className={`h-4 w-4 ${popularOnly ? "fill-amber-300" : ""}`} /> Most used
          </button>
        </div>

        <div className="flex flex-wrap gap-2">
          {[{ id: "all" as const, label: "All" }, ...CATEGORIES].map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => setCategory(c.id)}
              className={`rounded-full border px-3 py-1 text-xs transition ${
                category === c.id
                  ? "border-neon-cyan/60 bg-neon-cyan/10 text-neon-cyan"
                  : "border-surface-border text-slate-400 hover:text-slate-200"
              }`}
            >
              {c.label} <span className="text-slate-600">{counts[c.id] ?? 0}</span>
            </button>
          ))}
        </div>
      </section>

      {visible.length === 0 && (
        <p className="rounded-lg border border-dashed border-slate-700 p-6 text-center text-sm text-slate-500">
          No command matches. Try a shorter search or clear the filters.
        </p>
      )}

      {sections.map(({ cat, items }) => (
        <section key={cat?.id ?? "results"} className="flex flex-col gap-3">
          {cat && (
            <div>
              <h3 className="text-sm font-semibold uppercase tracking-wider text-neon-purple">{cat.label}</h3>
              <p className="text-xs text-slate-500">{cat.blurb}</p>
            </div>
          )}
          {!cat && category !== "all" && (
            <p className="text-xs text-slate-500">{CATEGORIES.find((c) => c.id === category)?.blurb}</p>
          )}
          <ul className="grid gap-3 xl:grid-cols-2">
            {items.map((c) => {
              const cmd = resolve(c.cmd, vars);
              const open = openPlaceholders(cmd);
              return (
                <li key={c.id} className="flex flex-col rounded-xl border border-surface-border bg-surface-elevated p-4">
                  <div className="mb-2 flex flex-wrap items-center gap-2">
                    <h4 className="font-medium text-white">{c.title}</h4>
                    {c.popular && (
                      <Badge tone="amber">
                        <Star className="mr-0.5 inline h-2.5 w-2.5 fill-amber-300" />
                        most used
                      </Badge>
                    )}
                    {c.since && <Badge tone="slate">CMake {c.since}+</Badge>}
                    {c.writes && !c.danger && <Badge tone="cyan">writes files</Badge>}
                    {c.danger && <Badge tone="red">deletes files</Badge>}
                  </div>
                  <div className="rounded-lg border border-surface-border bg-black/40 p-3">
                    <Code text={cmd} />
                  </div>
                  <p className="mt-3 text-sm text-slate-300">{c.what}</p>
                  {c.when && (
                    <p className="mt-2 text-xs text-slate-500">
                      <span className="text-neon-cyan">When: </span>
                      {c.when}
                    </p>
                  )}
                  <div className="mt-auto flex flex-wrap items-center gap-2 pt-3">
                    <button
                      type="button"
                      onClick={() => void copy(c.id, cmd)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-surface-border px-2.5 py-1 text-xs text-slate-300 hover:border-neon-cyan/40 hover:text-neon-cyan"
                    >
                      {copied === c.id ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                      {copied === c.id ? "Copied" : "Copy"}
                    </button>
                    <button
                      type="button"
                      onClick={() => sendToRunner(c, false)}
                      className="rounded-lg border border-surface-border px-2.5 py-1 text-xs text-slate-300 hover:border-neon-purple/40 hover:text-neon-purple"
                    >
                      Edit in runner
                    </button>
                    <button
                      type="button"
                      disabled={!desktop || running}
                      title={
                        !desktop
                          ? "Available in the desktop app"
                          : open.length
                            ? `Fill in ${open.join(", ")} in the runner first`
                            : "Run in the working directory"
                      }
                      onClick={() => sendToRunner(c, true)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-neon-cyan/40 bg-neon-cyan/10 px-2.5 py-1 text-xs font-medium text-neon-cyan hover:bg-neon-cyan/20 disabled:opacity-40"
                    >
                      <Play className="h-3.5 w-3.5" /> {open.length ? "Fill & run" : "Run"}
                    </button>
                    {open.length > 0 && <span className="text-[11px] text-amber-300/80">needs {open.join(" ")}</span>}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </motion.div>
  );
}
