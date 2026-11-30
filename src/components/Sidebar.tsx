import { motion } from "framer-motion";
import {
  Beaker,
  ChevronLeft,
  ChevronRight,
  Flame,
  GitBranch,
  GitCompare,
  HardDrive,
  LayoutDashboard,
  Network,
  PackageCheck,
  Settings,
  SquareTerminal,
  Wrench,
} from "lucide-react";
import logoUrl from "../assets/rmake-logo.svg";
import type { AppView } from "../types/compiler";

const NAV: { id: AppView; label: string; icon: typeof LayoutDashboard }[] = [
  { id: "dashboard", label: "Dashboard", icon: LayoutDashboard },
  { id: "compilers", label: "Compilers", icon: Wrench },
  { id: "cmake-commands", label: "CMake Commands", icon: SquareTerminal },
  { id: "build-graph", label: "Build Graph", icon: GitBranch },
  { id: "build-profiler", label: "Build Profiler", icon: Flame },
  { id: "include-analyzer", label: "Include Analyzer", icon: Network },
  { id: "binary-analyzer", label: "Binary Analyzer", icon: HardDrive },
  { id: "flag-comparator", label: "Flag Comparator", icon: GitCompare },
  { id: "release-pipeline", label: "Release Pipeline", icon: PackageCheck },
  { id: "regression", label: "Regression Tests", icon: Beaker },
  { id: "settings", label: "Settings", icon: Settings },
];

interface SidebarProps {
  active: AppView;
  collapsed: boolean;
  onToggle: () => void;
  onNavigate: (view: AppView) => void;
}

export function Sidebar({
  active,
  collapsed,
  onToggle,
  onNavigate,
}: SidebarProps) {
  return (
    <motion.aside
      className="relative flex h-full flex-col border-r border-surface-border bg-surface-elevated"
      animate={{ width: collapsed ? 72 : 240 }}
      transition={{ type: "spring", stiffness: 380, damping: 32 }}
    >
      <div className="flex min-h-[72px] items-center justify-center border-b border-surface-border px-3 py-4">
        {collapsed ? (
          <img
            src="/favicon.svg"
            alt="RMake"
            className="h-10 w-10 shrink-0 rounded-xl"
            width={40}
            height={40}
          />
        ) : (
          <motion.img
            initial={{ opacity: 0, scale: 0.98 }}
            animate={{ opacity: 1, scale: 1 }}
            src={logoUrl}
            alt="RMake"
            className="h-10 w-full max-w-[212px] object-contain object-left"
            width={212}
            height={40}
          />
        )}
      </div>

      <nav className="flex flex-1 flex-col gap-1 p-2">
        {NAV.map(({ id, label, icon: Icon }) => {
          const isActive = active === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onNavigate(id)}
              title={collapsed ? label : undefined}
              className={`group flex items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors ${
                isActive
                  ? "bg-neon-purple/15 text-neon-cyan glow-cyan"
                  : "text-slate-400 hover:bg-white/5 hover:text-slate-200"
              }`}
            >
              <Icon
                className={`h-5 w-5 shrink-0 ${
                  isActive ? "text-neon-cyan" : "text-slate-500 group-hover:text-neon-purple"
                }`}
              />
              {!collapsed && (
                <motion.span
                  initial={{ opacity: 0, x: -4 }}
                  animate={{ opacity: 1, x: 0 }}
                  className="truncate text-sm font-medium"
                >
                  {label}
                </motion.span>
              )}
            </button>
          );
        })}
      </nav>

      <button
        type="button"
        onClick={onToggle}
        className="m-2 flex items-center justify-center rounded-lg border border-surface-border py-2 text-slate-400 transition hover:border-neon-cyan/40 hover:text-neon-cyan"
        aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
      >
        {collapsed ? (
          <ChevronRight className="h-4 w-4" />
        ) : (
          <ChevronLeft className="h-4 w-4" />
        )}
      </button>
    </motion.aside>
  );
}