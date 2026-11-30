import { lazy, Suspense, useEffect, useState } from "react";
import { BinarySizeAnalyzer } from "./components/BinarySizeAnalyzer";
import { BuildProfiler } from "./components/BuildProfiler";
import { CmakeCommands } from "./components/CmakeCommands";
import { CompilerManager } from "./components/CompilerManager";
import { Dashboard } from "./components/Dashboard";
import { FlagComparator } from "./components/FlagComparator";
import { IncludeAnalyzer } from "./components/IncludeAnalyzer";
import { ReleasePipeline } from "./components/ReleasePipeline";
import { Sidebar } from "./components/Sidebar";
import { SplashScreen } from "./components/SplashScreen";
import { applyThemePreference, loadSettings } from "./lib/settingsStore";
import type { AppView } from "./types/compiler";

const Settings = lazy(() =>
  import("./components/Settings").then((m) => ({ default: m.Settings })),
);

const SPLASH_MS = 2200;

const BuildGraph = lazy(() =>
  import("./components/BuildGraph").then((m) => ({ default: m.BuildGraph })),
);

const RegressionTests = lazy(() =>
  import("./components/RegressionTests").then((m) => ({
    default: m.RegressionTests,
  })),
);

const VIEW_TITLES: Record<AppView, string> = {
  dashboard: "dashboard",
  compilers: "compilers",
  "cmake-commands": "cmake commands",
  "build-graph": "build graph",
  "build-profiler": "build profiler",
  "include-analyzer": "include analyzer",
  "binary-analyzer": "binary analyzer",
  "flag-comparator": "flag comparator",
  "release-pipeline": "release & validation",
  regression: "regression",
  settings: "settings",
};

function ViewFallback() {
  return (
    <div className="flex h-48 items-center justify-center text-sm text-slate-500">
      Loading…
    </div>
  );
}

export default function App() {
  const [view, setView] = useState<AppView>("dashboard");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [splashVisible, setSplashVisible] = useState(true);

  useEffect(() => {
    applyThemePreference(loadSettings().theme);
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => setSplashVisible(false), SPLASH_MS);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <div className="relative flex h-screen min-h-0 w-full overflow-hidden bg-surface text-slate-200">
      <Sidebar
        active={view}
        collapsed={sidebarCollapsed}
        onToggle={() => setSidebarCollapsed((c) => !c)}
        onNavigate={setView}
      />
      <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <header className="shrink-0 border-b border-surface-border px-6 py-4">
          <h1 className="text-sm font-medium uppercase tracking-widest text-slate-500">
            {VIEW_TITLES[view]}
          </h1>
        </header>
        <div
          key={view}
          className="min-h-0 flex-1 overflow-auto p-6"
        >
          {view === "dashboard" && <Dashboard onNavigate={setView} />}
          {view === "compilers" && <CompilerManager />}
          {view === "cmake-commands" && <CmakeCommands />}
          {view === "build-graph" && (
            <Suspense fallback={<ViewFallback />}>
              <BuildGraph />
            </Suspense>
          )}
          {view === "build-profiler" && <BuildProfiler />}
          {view === "include-analyzer" && <IncludeAnalyzer />}
          {view === "binary-analyzer" && <BinarySizeAnalyzer />}
          {view === "flag-comparator" && <FlagComparator />}
          {view === "release-pipeline" && <ReleasePipeline />}
          {view === "regression" && (
            <Suspense fallback={<ViewFallback />}>
              <RegressionTests />
            </Suspense>
          )}
          {view === "settings" && (
            <Suspense fallback={<ViewFallback />}>
              <Settings />
            </Suspense>
          )}
        </div>
      </main>
      {splashVisible && (
        <SplashScreen onDismiss={() => setSplashVisible(false)} />
      )}
    </div>
  );
}