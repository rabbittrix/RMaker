import { Lock } from "lucide-react";
import type { DashboardCompilerInfo } from "../../types/dashboard";

function statusBadge(status: DashboardCompilerInfo["status"]) {
  if (status === "verified") {
    return "bg-emerald-500/20 text-emerald-400";
  }
  if (status === "missing") {
    return "bg-red-500/20 text-red-400";
  }
  return "bg-amber-500/20 text-amber-400";
}

export function SecurityFingerprintPanel({
  compilers,
}: {
  compilers: DashboardCompilerInfo[];
}) {
  return (
    <div className="rounded-lg border border-neon-purple/25 bg-[#0a0a0f] p-4">
      <h3 className="mb-4 flex items-center gap-2 font-bold text-neon-purple">
        <Lock className="h-5 w-5" />
        Security Fingerprint
      </h3>
      <div className="space-y-3">
        {compilers.map((compiler) => (
          <div key={compiler.name} className="text-xs">
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="text-slate-400">{compiler.name}</span>
              <span
                className={`rounded px-2 py-0.5 text-xs capitalize ${statusBadge(compiler.status)}`}
              >
                {compiler.status}
              </span>
            </div>
            <div className="break-all font-mono text-slate-600">{compiler.hash}</div>
          </div>
        ))}
      </div>
    </div>
  );
}