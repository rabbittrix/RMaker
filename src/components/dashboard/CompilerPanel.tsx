import { Cpu } from "lucide-react";
import type { DashboardCompilerInfo } from "../../types/dashboard";

function statusDot(status: DashboardCompilerInfo["status"]) {
  if (status === "verified") return "bg-emerald-400";
  if (status === "unverified") return "bg-amber-400";
  return "bg-red-400";
}

export function CompilerPanel({
  compilers,
}: {
  compilers: DashboardCompilerInfo[];
}) {
  return (
    <div className="rounded-lg border border-neon-cyan/20 bg-[#0a0a0f] p-4">
      <h3 className="mb-4 flex items-center gap-2 font-bold text-neon-cyan">
        <Cpu className="h-5 w-5" />
        Detected Compilers
      </h3>
      <div className="space-y-2">
        {compilers.map((compiler) => (
          <div
            key={compiler.name}
            className="flex items-center justify-between rounded border border-surface-border bg-[#07070c] p-2"
          >
            <div className="min-w-0">
              <div className="font-mono text-sm text-white">{compiler.name}</div>
              <div className="truncate text-xs text-slate-500">{compiler.version}</div>
            </div>
            <div
              className={`h-2 w-2 shrink-0 rounded-full ${statusDot(compiler.status)}`}
              title={compiler.status}
            />
          </div>
        ))}
      </div>
    </div>
  );
}