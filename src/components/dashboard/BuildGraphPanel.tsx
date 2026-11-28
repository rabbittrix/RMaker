import { GitBranch } from "lucide-react";
import { lazy, Suspense } from "react";

const BuildGraph = lazy(() =>
  import("../BuildGraph").then((m) => ({ default: m.BuildGraph })),
);

interface BuildGraphPanelProps {
  onExpand?: () => void;
}

export function BuildGraphPanel({ onExpand }: BuildGraphPanelProps) {
  return (
    <div className="flex h-full min-h-[420px] flex-col rounded-lg border border-neon-cyan/20 bg-[#0a0a0f] p-4">
      <h3 className="mb-4 flex items-center gap-2 font-bold text-neon-cyan">
        <GitBranch className="h-5 w-5" />
        Build Dependency Graph
      </h3>
      <div className="min-h-0 flex-1">
        <Suspense
          fallback={
            <div className="flex h-64 items-center justify-center text-xs text-slate-500">
              Loading graph…
            </div>
          }
        >
          <BuildGraph embedded onExpand={onExpand} />
        </Suspense>
      </div>
    </div>
  );
}