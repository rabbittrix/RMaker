import { motion } from "framer-motion";
import type { ReactNode } from "react";

export function StatCard({
  icon,
  label,
  value,
  color,
}: {
  icon: ReactNode;
  label: string;
  value: string;
  color: "cyan" | "green" | "yellow" | "purple";
}) {
  const colorClasses = {
    cyan: "text-neon-cyan border-neon-cyan/30 bg-neon-cyan/5",
    green: "text-emerald-400 border-emerald-500/30 bg-emerald-500/5",
    yellow: "text-amber-400 border-amber-500/30 bg-amber-500/5",
    purple: "text-neon-purple border-neon-purple/30 bg-neon-purple/5",
  } as const;

  const iconColor = colorClasses[color].split(" ")[0];

  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      className={`rounded-lg border p-4 ${colorClasses[color]}`}
    >
      <div className="mb-2 flex items-center justify-between">
        <span className={iconColor}>{icon}</span>
      </div>
      <div className="mb-1 text-2xl font-bold tabular-nums text-white">{value}</div>
      <div className="text-xs text-slate-500">{label}</div>
    </motion.div>
  );
}