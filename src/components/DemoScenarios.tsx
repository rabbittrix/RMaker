import { appInvoke } from "../lib/tauriBridge";
import { motion } from "framer-motion";
import { Cpu, Play, Sparkles } from "lucide-react";
import { useState } from "react";
import type { BuildResult, SandboxConfig } from "../types/compiler";

const SCENARIOS: { id: string; compiler: string; label: string; blurb: string }[] = [
  {
    id: "gcc",
    compiler: "gcc",
    label: "GCC embedded",
    blurb: "C toolchain with implicit-declaration warning",
  },
  {
    id: "clang",
    compiler: "clang",
    label: "Clang OPT",
    blurb: "AST parse + O2 passes (MOCK)",
  },
  {
    id: "rustc",
    compiler: "rustc",
    label: "Cargo / Rust",
    blurb: "Crate graph + unused import warning",
  },
];

interface DemoScenariosProps {
  mockEnv?: boolean;
  onRun?: (compiler: string) => void | Promise<void>;
  onStarted?: () => void;
  onFinished?: (result: BuildResult) => void;
}

export function DemoScenarios({
  mockEnv = false,
  onRun,
  onStarted,
  onFinished,
}: DemoScenariosProps) {
  const [running, setRunning] = useState<string | null>(null);

  const runScenario = async (compiler: string, id: string) => {
    setRunning(id);
    onStarted?.();
    try {
      if (onRun) {
        await onRun(compiler);
      } else {
        const config: SandboxConfig = {
          mock_mode: mockEnv,
          compiler,
          target_project: "src-tauri",
          timeout_secs: 120,
        };
        const result = await appInvoke<BuildResult>("execute_build", { config });
        onFinished?.(result);
      }
    } finally {
      setRunning(null);
    }
  };

  return (
    <div className="h-full min-h-[280px] rounded-xl border border-surface-border bg-surface-elevated p-4">
      <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-white">
        <Sparkles className="h-4 w-4 text-neon-purple" />
        Demo scenarios
      </h3>
      <p className="mb-3 text-xs text-slate-500">
        One-click sandbox runs for presentations. Works best with{" "}
        <code className="text-neon-cyan">MOCK_MODE=true</code>.
      </p>
      <div className="flex flex-col gap-2">
        {SCENARIOS.map((s) => (
          <motion.button
            key={s.id}
            type="button"
            disabled={running !== null}
            whileHover={{ scale: 1.01 }}
            whileTap={{ scale: 0.99 }}
            onClick={() => void runScenario(s.compiler, s.id)}
            className="flex items-center gap-3 rounded-lg border border-neon-cyan/25 bg-[#0a0e17] px-3 py-2.5 text-left transition hover:border-neon-cyan/50 disabled:opacity-50"
          >
            <Cpu className="h-4 w-4 shrink-0 text-neon-cyan" />
            <p className="min-w-0 flex-1">
              <span className="block text-sm font-medium text-white">{s.label}</span>
              <span className="block truncate text-[11px] text-slate-500">{s.blurb}</span>
            </p>
            <span className="inline-flex items-center gap-1 text-[10px] text-neon-purple">
              {running === s.id ? (
                "Running…"
              ) : (
                <>
                  <Play className="h-3 w-3" />
                  Run
                </>
              )}
            </span>
          </motion.button>
        ))}
      </div>
    </div>
  );
}