import { appInvoke, appListen } from "../lib/tauriBridge";
import { motion } from "framer-motion";
import { Play, Terminal, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  BuildLogEvent,
  BuildResult,
  SandboxConfig,
} from "../types/compiler";

interface LogLine extends BuildLogEvent {
  id: number;
}

const LEVEL_CLASS: Record<string, string> = {
  info: "text-slate-300",
  warning: "text-amber-300/90",
  error: "text-red-400",
  success: "text-emerald-400",
};

interface LogViewerProps {
  /** When set, display these lines from the parent (e.g. Dashboard listener). */
  logs?: BuildLogEvent[];
}

export function LogViewer({ logs: externalLogs }: LogViewerProps) {
  const [lines, setLines] = useState<LogLine[]>([]);
  const [running, setRunning] = useState(false);
  const [lastResult, setLastResult] = useState<BuildResult | null>(null);
  const [mockEnv, setMockEnv] = useState(false);
  const [compiler, setCompiler] = useState("rustc");
  const idRef = useRef(0);
  const tailRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void appInvoke<boolean>("is_mock_mode_enabled").then(setMockEnv).catch(() => {
      setMockEnv(false);
    });
  }, []);

  useEffect(() => {
    let unlistenResult: (() => void) | undefined;
    let unlistenLog: (() => void) | undefined;

    void appListen<BuildResult>("build_result", (event) => {
      setLastResult(event.payload);
      setRunning(false);
    }).then((fn) => {
      unlistenResult = fn;
    });

    if (!externalLogs) {
      void appListen<BuildLogEvent>("build_log", (event) => {
        idRef.current += 1;
        setLines((prev) =>
          [...prev, { ...event.payload, id: idRef.current }].slice(-50),
        );
      }).then((fn) => {
        unlistenLog = fn;
      });
    }

    return () => {
      unlistenLog?.();
      unlistenResult?.();
    };
  }, [externalLogs]);

  const runSandboxBuild = useCallback(async () => {
    setRunning(true);
    setLastResult(null);
    setLines([]);

    const config: SandboxConfig = {
      mock_mode: mockEnv,
      compiler,
      target_project: "src-tauri",
      timeout_secs: 120,
    };

    try {
      const result = await appInvoke<BuildResult>("execute_build", { config });
      setLastResult(result);
      setRunning(false);
    } catch (e) {
      setRunning(false);
      idRef.current += 1;
      setLines((prev) => [
        ...prev,
        {
          id: idRef.current,
          timestamp: new Date().toISOString(),
          level: "error",
          message: String(e),
          source: "sandbox",
        },
      ]);
    }
  }, [compiler, mockEnv]);

  const displayLines: LogLine[] = externalLogs
    ? externalLogs.map((log, index) => ({ ...log, id: index }))
    : lines;

  useEffect(() => {
    tailRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [displayLines]);

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      className="flex h-full min-h-[280px] flex-col rounded-xl border border-surface-border bg-black/40"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-surface-border px-4 py-2">
        <motion.span
          className="flex items-center gap-2 text-sm font-medium text-neon-cyan"
          animate={running ? { opacity: [1, 0.5, 1] } : { opacity: 1 }}
          transition={{ repeat: running ? Infinity : 0, duration: 1.2 }}
        >
          <Terminal className="h-4 w-4" />
          Live build output
          {mockEnv && (
            <span className="rounded-full border border-neon-purple/50 bg-neon-purple/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-neon-purple">
              MOCK_MODE
            </span>
          )}
        </motion.span>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={compiler}
            onChange={(e) => setCompiler(e.target.value)}
            disabled={running}
            className="rounded-md border border-surface-border bg-surface-elevated px-2 py-1 text-xs text-slate-300"
          >
            <option value="rustc">rustc</option>
            <option value="gcc">gcc</option>
            <option value="clang">clang</option>
          </select>
          <button
            type="button"
            onClick={() => setLines([])}
            className="rounded-md p-1.5 text-slate-400 hover:bg-white/5 hover:text-white"
            title="Clear log"
          >
            <Trash2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            disabled={running}
            onClick={() => void runSandboxBuild()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-neon-purple/50 bg-neon-purple/15 px-3 py-1.5 text-xs font-medium text-neon-purple disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" />
            {mockEnv ? "Run demo build" : "Run sandbox build"}
          </button>
        </div>
      </div>

      <pre className="flex-1 overflow-auto p-4 font-mono text-xs leading-relaxed">
        {displayLines.length === 0 && (
          <span className="text-slate-600">
            Streamed sandbox logs appear here… Set{" "}
            <code className="text-neon-cyan">MOCK_MODE=true</code> for presentation
            demos without local compilers.
          </span>
        )}
        {displayLines.map((line) => (
          <div
            key={line.id}
            className={LEVEL_CLASS[line.level] ?? "text-slate-300"}
          >
            <span className="select-none text-slate-600">
              [{line.source}/{line.level}]
            </span>{" "}
            {line.message}
          </div>
        ))}
        <div ref={tailRef} />
      </pre>

      {lastResult && (
        <div
          className={`border-t border-surface-border px-4 py-2 text-xs ${
            lastResult.success ? "text-emerald-400" : "text-red-400"
          }`}
        >
          {lastResult.success ? "Success" : "Failed"} in {lastResult.duration_ms}
          ms — {lastResult.warnings} warning(s), {lastResult.errors} error(s)
          {lastResult.binary_hash && (
            <span className="mt-1 block font-mono text-[10px] text-slate-500">
              {lastResult.binary_hash}
            </span>
          )}
        </div>
      )}
    </motion.div>
  );
}