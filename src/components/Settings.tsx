import { saveJsonReport } from "../lib/saveJsonReport";
import { appInvoke, pickFile } from "../lib/tauriBridge";
import { AnimatePresence, motion } from "framer-motion";
import type { LucideIcon } from "lucide-react";
import {
  Activity,
  AlertTriangle,
  Bell,
  Check,
  Command,
  Copy,
  Cpu,
  Database,
  Download,
  Eye,
  EyeOff,
  FileText,
  Folder,
  GitBranch,
  Globe,
  Hash,
  Info,
  Key,
  Layers,
  Lock,
  Mail,
  MessageSquare,
  Monitor,
  Moon,
  Palette,
  RotateCcw,
  Save,
  Search,
  Settings as SettingsIcon,
  Shield,
  Sun,
  MessageCircle,
  Terminal,
  Upload,
  Users,
  Zap,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  applyThemePreference,
  DEFAULT_SETTINGS,
  loadSettings,
  saveSettings,
  type RMakeSettings,
  type SettingsTheme,
} from "../lib/settingsStore";
import type { CompilerInfo } from "../types/compiler";

type Section =
  | "general"
  | "compilers"
  | "security"
  | "build"
  | "notifications"
  | "about";

type UpdateSetting = <K extends keyof RMakeSettings>(
  key: K,
  value: RMakeSettings[K],
) => void;

const SECTIONS: {
  id: Section;
  label: string;
  icon: LucideIcon;
  description: string;
  keywords: string[];
}[] = [
  {
    id: "general",
    label: "General",
    icon: SettingsIcon,
    description: "Theme, language, and app behavior",
    keywords: ["theme", "language", "mock", "demo", "update"],
  },
  {
    id: "compilers",
    label: "Compilers",
    icon: Cpu,
    description: "Toolchains and default compiler",
    keywords: ["gcc", "clang", "rustc", "path", "toolchain"],
  },
  {
    id: "security",
    label: "Security & Sandbox",
    icon: Shield,
    description: "Fingerprinting and isolation policies",
    keywords: ["sandbox", "network", "filesystem", "fingerprint", "sha"],
  },
  {
    id: "build",
    label: "Build & Regression",
    icon: GitBranch,
    description: "Parallel jobs, cache, and test policies",
    keywords: ["cache", "parallel", "regression", "jobs"],
  },
  {
    id: "notifications",
    label: "Notifications",
    icon: Bell,
    description: "Teams, Slack, and email alerts",
    keywords: ["teams", "slack", "email", "webhook"],
  },
  {
    id: "about",
    label: "About & Credits",
    icon: Info,
    description: "Version, license, and author",
    keywords: ["license", "author", "roberto", "version"],
  },
];

export function Settings() {
  const [activeSection, setActiveSection] = useState<Section>("general");
  const [settings, setSettings] = useState<RMakeSettings>(() => loadSettings());
  const [saved, setSaved] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [runtimeMock, setRuntimeMock] = useState<boolean | null>(null);
  const [toolchains, setToolchains] = useState<CompilerInfo[]>([]);
  const searchRef = useRef<HTMLInputElement>(null);

  const updateSetting: UpdateSetting = useCallback((key, value) => {
    setSettings((prev) => ({ ...prev, [key]: value }));
    setSaved(false);
    if (key === "theme") {
      applyThemePreference(value as SettingsTheme);
    }
  }, []);

  useEffect(() => {
    applyThemePreference(settings.theme);
  }, [settings.theme]);

  useEffect(() => {
    void appInvoke<boolean>("is_mock_mode_enabled")
      .then((mock) => {
        setRuntimeMock(mock);
        setSettings((prev) => ({ ...prev, mockMode: mock }));
      })
      .catch(() => setRuntimeMock(false));

    void appInvoke<CompilerInfo[]>("detect_compilers")
      .then(setToolchains)
      .catch(() => setToolchains([]));
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const visibleSections = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return SECTIONS;
    return SECTIONS.filter(
      (s) =>
        s.label.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        s.keywords.some((k) => k.includes(q)),
    );
  }, [searchQuery]);

  useEffect(() => {
    if (
      visibleSections.length > 0 &&
      !visibleSections.some((s) => s.id === activeSection)
    ) {
      setActiveSection(visibleSections[0].id);
    }
  }, [visibleSections, activeSection]);

  const handleSave = () => {
    saveSettings(settings);
    setSaved(true);
    window.setTimeout(() => setSaved(false), 2000);
  };

  const handleReset = () => {
    setSettings({ ...DEFAULT_SETTINGS, mockMode: runtimeMock ?? DEFAULT_SETTINGS.mockMode });
    setSaved(false);
    applyThemePreference(DEFAULT_SETTINGS.theme);
  };

  const handleExport = () => {
    void saveJsonReport("rmake-settings.json", settings, {
      dialogTitle: "Export settings",
    });
  };

  const handleImport = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,application/json";
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) return;
      void file.text().then((text) => {
        try {
          const imported = JSON.parse(text) as Partial<RMakeSettings>;
          setSettings({ ...DEFAULT_SETTINGS, ...imported });
          setSaved(false);
        } catch (err) {
          console.error("Invalid settings file", err);
        }
      });
    };
    input.click();
  };

  const mockActive = runtimeMock ?? settings.mockMode;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="mb-2 flex items-center gap-3 text-3xl font-bold text-white">
            <SettingsIcon className="h-8 w-8 text-neon-cyan" />
            Settings
          </h1>
          <p className="text-slate-400">
            Configure RMake toolchains, security policies, and notifications
          </p>
        </div>
        <motion.div layout className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={handleImport}
            className="flex items-center gap-2 rounded-lg border border-surface-border bg-[#07070c] px-4 py-2 text-sm text-slate-400 transition-all hover:border-slate-600"
          >
            <Upload className="h-4 w-4" />
            Import
          </button>
          <button
            type="button"
            onClick={handleExport}
            className="flex items-center gap-2 rounded-lg border border-surface-border bg-[#07070c] px-4 py-2 text-sm text-slate-400 transition-all hover:border-slate-600"
          >
            <Download className="h-4 w-4" />
            Export
          </button>
          <button
            type="button"
            onClick={handleReset}
            className="flex items-center gap-2 rounded-lg border border-surface-border bg-[#07070c] px-4 py-2 text-sm text-slate-400 transition-all hover:border-slate-600"
          >
            <RotateCcw className="h-4 w-4" />
            Reset
          </button>
          <button
            type="button"
            onClick={handleSave}
            className={`flex items-center gap-2 rounded-lg border px-4 py-2 font-medium transition-all ${
              saved
                ? "border-green-500/50 bg-green-500/20 text-green-400"
                : "border-neon-cyan/50 bg-neon-cyan/20 text-neon-cyan hover:bg-neon-cyan/30"
            }`}
          >
            {saved ? <Check className="h-4 w-4" /> : <Save className="h-4 w-4" />}
            {saved ? "Saved!" : "Save Changes"}
          </button>
        </motion.div>
      </div>

      <div className="relative">
        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
        <input
          ref={searchRef}
          type="search"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search settings… (Ctrl+K)"
          className="w-full rounded-lg border border-cyan-900/30 bg-[#0a0a0f] py-3 pl-10 pr-20 text-white placeholder-slate-500 transition-all focus:border-neon-cyan/50 focus:outline-none"
        />
        <kbd className="absolute right-3 top-1/2 -translate-y-1/2 rounded border border-surface-border bg-[#07070c] px-2 py-0.5 font-mono text-xs text-slate-500">
          ⌘K
        </kbd>
      </div>

      <motion.div layout className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="lg:col-span-3">
          <motion.div
            layout
            className="sticky top-6 rounded-lg border border-cyan-900/30 bg-[#0a0a0f] p-2"
          >
            {visibleSections.map((section) => {
              const Icon = section.icon;
              const isActive = activeSection === section.id;
              return (
                <button
                  key={section.id}
                  type="button"
                  onClick={() => setActiveSection(section.id)}
                  className={`mb-1 flex w-full items-center gap-3 rounded-lg border px-3 py-3 text-left transition-all ${
                    isActive
                      ? "border-neon-cyan/30 bg-neon-cyan/10"
                      : "border-transparent hover:border-surface-border hover:bg-[#07070c]"
                  }`}
                >
                  <Icon
                    className={`h-4 w-4 shrink-0 ${
                      isActive ? "text-neon-cyan" : "text-slate-500"
                    }`}
                  />
                  <motion.div layout className="min-w-0 flex-1">
                    <motion.div
                      layout
                      className={`truncate text-sm font-medium ${
                        isActive ? "text-white" : "text-slate-400"
                      }`}
                    >
                      {section.label}
                    </motion.div>
                    <div className="truncate text-xs text-slate-600">
                      {section.description}
                    </div>
                  </motion.div>
                </button>
              );
            })}

            <div className="mt-4 border-t border-surface-border px-3 pt-4">
              <div className="flex items-center gap-2 text-xs">
                <span
                  className={`h-2 w-2 rounded-full ${
                    mockActive
                      ? "animate-pulse bg-amber-400"
                      : "bg-emerald-400"
                  }`}
                />
                <span className="text-slate-400">
                  {mockActive ? "Demo Mode Active" : "Production Mode"}
                </span>
              </div>
            </div>
          </motion.div>
        </div>

        <div className="lg:col-span-9">
          <AnimatePresence mode="wait">
            <motion.div
              key={activeSection}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              transition={{ duration: 0.2 }}
            >
              {activeSection === "general" && (
                <GeneralSection
                  settings={settings}
                  updateSetting={updateSetting}
                  runtimeMock={runtimeMock}
                />
              )}
              {activeSection === "compilers" && (
                <CompilersSection
                  settings={settings}
                  updateSetting={updateSetting}
                  toolchains={toolchains}
                />
              )}
              {activeSection === "security" && (
                <SecuritySection settings={settings} updateSetting={updateSetting} />
              )}
              {activeSection === "build" && (
                <BuildSection settings={settings} updateSetting={updateSetting} />
              )}
              {activeSection === "notifications" && (
                <NotificationsSection
                  settings={settings}
                  updateSetting={updateSetting}
                />
              )}
              {activeSection === "about" && <AboutSection />}
            </motion.div>
          </AnimatePresence>
        </div>
      </motion.div>
    </div>
  );
}

function GeneralSection({
  settings,
  updateSetting,
  runtimeMock,
}: {
  settings: RMakeSettings;
  updateSetting: UpdateSetting;
  runtimeMock: boolean | null;
}) {
  return (
    <div className="space-y-6">
      <SectionHeader
        icon={Palette}
        title="General Settings"
        description="Appearance, language, and application behavior"
      />

      <SettingsCard title="Appearance" icon={Moon}>
        <SettingRow
          label="Theme"
          description="Choose your preferred color scheme"
        >
          <div className="flex flex-wrap gap-2">
            {(
              [
                { value: "dark", label: "Dark", icon: Moon },
                { value: "light", label: "Light", icon: Sun },
                { value: "system", label: "System", icon: Monitor },
              ] as const
            ).map((opt) => {
              const Icon = opt.icon;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => updateSetting("theme", opt.value)}
                  className={`flex items-center gap-2 rounded-lg border px-4 py-2 text-sm transition-all ${
                    settings.theme === opt.value
                      ? "border-neon-cyan/50 bg-neon-cyan/10 text-neon-cyan"
                      : "border-surface-border bg-[#07070c] text-slate-400 hover:border-slate-600"
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  {opt.label}
                </button>
              );
            })}
          </div>
        </SettingRow>
      </SettingsCard>

      <SettingsCard title="Localization" icon={Globe}>
        <SettingRow label="Language" description="Interface language">
          <select
            value={settings.language}
            onChange={(e) => updateSetting("language", e.target.value)}
            className="rounded-lg border border-surface-border bg-[#07070c] px-3 py-2 text-sm text-white"
          >
            <option value="en-US">English (US)</option>
            <option value="pt-BR">Português (BR)</option>
            <option value="es-ES">Español</option>
            <option value="de-DE">Deutsch</option>
          </select>
        </SettingRow>
      </SettingsCard>

      <SettingsCard title="Application" icon={Zap}>
        <ToggleRow
          label="Auto-update"
          description="Automatically check for RMake updates on startup"
          value={settings.autoUpdate}
          onChange={(v) => updateSetting("autoUpdate", v)}
        />
        <ToggleRow
          label="Demo / Mock Mode"
          description={
            runtimeMock !== null
              ? "Controlled by MOCK_MODE env at launch (preference saved for UI demos)"
              : "Use simulated compiler output for presentations"
          }
          value={settings.mockMode}
          onChange={(v) => updateSetting("mockMode", v)}
          warning={settings.mockMode}
        />
      </SettingsCard>
    </div>
  );
}

function CompilersSection({
  settings,
  updateSetting,
  toolchains,
}: {
  settings: RMakeSettings;
  updateSetting: UpdateSetting;
  toolchains: CompilerInfo[];
}) {
  const browseCompiler = async (name: string) => {
    const selected = await pickFile({
      title: `Select ${name} binary`,
    });
    if (selected) {
      updateSetting("compilerPaths", {
        ...settings.compilerPaths,
        [name]: selected,
      });
    }
  };

  const displayToolchains =
    toolchains.length > 0
      ? toolchains
      : [
          {
            id: "rustc",
            name: "rustc",
            version: "—",
            path: settings.compilerPaths.rustc,
            sha256: "",
            security_status: "unknown" as const,
          },
          {
            id: "gcc",
            name: "gcc",
            version: "—",
            path: settings.compilerPaths.gcc,
            sha256: "",
            security_status: "unknown" as const,
          },
          {
            id: "clang",
            name: "clang",
            version: "—",
            path: settings.compilerPaths.clang,
            sha256: "",
            security_status: "unknown" as const,
          },
        ];

  return (
    <div className="space-y-6">
      <SectionHeader
        icon={Cpu}
        title="Compilers & Toolchains"
        description="Configure detected compilers and default toolchain"
      />

      <SettingsCard title="Default Compiler" icon={Command}>
        <SettingRow
          label="Default compiler"
          description="Used when no compiler is specified"
        >
          <select
            value={settings.defaultCompiler}
            onChange={(e) => updateSetting("defaultCompiler", e.target.value)}
            className="rounded-lg border border-surface-border bg-[#07070c] px-3 py-2 text-sm text-white"
          >
            <option value="rustc">Rustc (Rust)</option>
            <option value="gcc">GCC (GNU)</option>
            <option value="clang">Clang (LLVM)</option>
          </select>
        </SettingRow>
      </SettingsCard>

      <SettingsCard title="Compiler Paths" icon={Folder}>
        {Object.entries(settings.compilerPaths).map(([name, path]) => (
          <SettingRow
            key={name}
            label={name.toUpperCase()}
            description={`Path to ${name} binary`}
          >
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={path}
                onChange={(e) =>
                  updateSetting("compilerPaths", {
                    ...settings.compilerPaths,
                    [name]: e.target.value,
                  })
                }
                className="w-full max-w-md rounded-lg border border-surface-border bg-[#07070c] px-3 py-2 font-mono text-sm text-white focus:border-neon-cyan/50 focus:outline-none sm:w-96"
              />
              <button
                type="button"
                onClick={() => void browseCompiler(name)}
                className="rounded-lg border border-surface-border bg-[#07070c] px-3 py-2 text-xs text-slate-400 hover:border-slate-600"
              >
                Browse
              </button>
            </div>
          </SettingRow>
        ))}
      </SettingsCard>

      <SettingsCard title="Detected Toolchains" icon={Layers}>
        <div className="space-y-2">
          {displayToolchains.map((tc) => (
            <motion.div
              layout
              key={tc.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-surface-border bg-[#07070c] p-3"
            >
              <div className="flex items-center gap-3">
                <Terminal className="h-4 w-4 text-neon-cyan" />
                <div>
                  <motion.div layout className="font-mono text-sm text-white">
                    {tc.name.toUpperCase()}
                  </motion.div>
                  <div className="text-xs text-slate-500">{tc.version}</div>
                </div>
              </div>
              <div className="flex min-w-0 flex-wrap items-center gap-3">
                <code className="max-w-xs truncate font-mono text-xs text-slate-500">
                  {tc.path}
                </code>
                <span
                  className={`rounded px-2 py-0.5 text-xs ${
                    tc.security_status === "verified"
                      ? "bg-emerald-500/20 text-emerald-400"
                      : tc.security_status === "tampered"
                        ? "bg-red-500/20 text-red-400"
                        : "bg-amber-500/20 text-amber-400"
                  }`}
                >
                  {tc.security_status}
                </span>
              </div>
            </motion.div>
          ))}
        </div>
      </SettingsCard>
    </div>
  );
}

function SecuritySection({
  settings,
  updateSetting,
}: {
  settings: RMakeSettings;
  updateSetting: UpdateSetting;
}) {
  return (
    <div className="space-y-6">
      <SectionHeader
        icon={Shield}
        title="Security & Sandbox"
        description="Compiler fingerprinting and execution isolation policies"
      />

      <SettingsCard title="Sandbox Isolation" icon={Lock}>
        <ToggleRow
          label="Network Access"
          description="Allow sandboxed builds to access the network (disabled by default)"
          value={settings.sandboxNetwork}
          onChange={(v) => updateSetting("sandboxNetwork", v)}
        />
        <SettingRow
          label="Filesystem Access"
          description="Level of filesystem access for sandboxed builds"
        >
          <motion.div layout className="flex flex-wrap gap-2">
            {(["isolated", "readonly", "readwrite"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => updateSetting("sandboxFilesystem", mode)}
                className={`rounded-lg border px-4 py-2 text-sm capitalize transition-all ${
                  settings.sandboxFilesystem === mode
                    ? "border-neon-purple/50 bg-neon-purple/10 text-neon-purple"
                    : "border-surface-border bg-[#07070c] text-slate-400 hover:border-slate-600"
                }`}
              >
                {mode}
              </button>
            ))}
          </motion.div>
        </SettingRow>
      </SettingsCard>

      <SettingsCard title="Resource Limits" icon={Activity}>
        <SettingRow
          label="Execution Timeout"
          description="Maximum time allowed for a single build (seconds)"
        >
          <div className="flex items-center gap-2">
            <input
              type="number"
              min={5}
              value={settings.sandboxTimeout}
              onChange={(e) =>
                updateSetting(
                  "sandboxTimeout",
                  Number.parseInt(e.target.value, 10) || 30,
                )
              }
              className="w-24 rounded-lg border border-surface-border bg-[#07070c] px-3 py-2 text-sm text-white focus:border-neon-cyan/50 focus:outline-none"
            />
            <span className="text-sm text-slate-500">seconds</span>
          </div>
        </SettingRow>
        <SettingRow
          label="Memory Limit"
          description="Maximum memory per build process"
        >
          <select
            value={settings.sandboxMemory}
            onChange={(e) => updateSetting("sandboxMemory", e.target.value)}
            className="rounded-lg border border-surface-border bg-[#07070c] px-3 py-2 text-sm text-white"
          >
            <option value="256MB">256 MB</option>
            <option value="512MB">512 MB</option>
            <option value="1GB">1 GB</option>
            <option value="2GB">2 GB</option>
            <option value="unlimited">Unlimited</option>
          </select>
        </SettingRow>
        <SettingRow label="CPU Cores" description="Maximum CPU cores per build">
          <input
            type="number"
            value={settings.sandboxCpu}
            onChange={(e) =>
              updateSetting(
                "sandboxCpu",
                Number.parseInt(e.target.value, 10) || 1,
              )
            }
            min={1}
            max={32}
            className="w-24 rounded-lg border border-surface-border bg-[#07070c] px-3 py-2 text-sm text-white focus:border-neon-cyan/50 focus:outline-none"
          />
        </SettingRow>
      </SettingsCard>

      <SettingsCard title="Binary Fingerprinting" icon={Hash}>
        <div className="rounded-lg border border-neon-purple/20 bg-gradient-to-r from-neon-purple/5 to-neon-cyan/5 p-4">
          <motion.div layout className="flex items-start gap-3">
            <Key className="mt-0.5 h-5 w-5 shrink-0 text-neon-purple" />
            <div className="flex-1">
              <div className="mb-1 font-medium text-white">
                SHA-256 Baseline Validation
              </div>
              <p className="mb-3 text-sm text-slate-400">
                RMake validates compiler binaries against a known-good hash
                baseline to detect supply-chain tampering. Update the baseline
                after manually verifying a compiler.
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="rounded-lg border border-neon-purple/30 bg-neon-purple/20 px-3 py-1.5 text-xs text-neon-purple hover:bg-neon-purple/30"
                >
                  Update Baseline
                </button>
                <button
                  type="button"
                  className="rounded-lg border border-surface-border bg-[#07070c] px-3 py-1.5 text-xs text-slate-400 hover:border-slate-600"
                >
                  View History
                </button>
              </div>
            </div>
          </motion.div>
        </div>
      </SettingsCard>
    </div>
  );
}

function BuildSection({
  settings,
  updateSetting,
}: {
  settings: RMakeSettings;
  updateSetting: UpdateSetting;
}) {
  return (
    <div className="space-y-6">
      <SectionHeader
        icon={GitBranch}
        title="Build & Regression"
        description="Parallel jobs, caching, and test execution policies"
      />

      <SettingsCard title="Build Performance" icon={Zap}>
        <SettingRow
          label="Parallel Jobs"
          description="Number of concurrent build processes"
        >
          <div className="flex items-center gap-3">
            <input
              type="range"
              min={1}
              max={16}
              value={settings.buildParallelJobs}
              onChange={(e) =>
                updateSetting(
                  "buildParallelJobs",
                  Number.parseInt(e.target.value, 10),
                )
              }
              className="w-48 accent-cyan-500"
            />
            <span className="w-8 font-mono text-sm text-white">
              {settings.buildParallelJobs}
            </span>
          </div>
        </SettingRow>
        <ToggleRow
          label="Build Cache"
          description="Cache compilation artifacts to speed up incremental builds"
          value={settings.buildCacheEnabled}
          onChange={(v) => updateSetting("buildCacheEnabled", v)}
        />
        <SettingRow
          label="Cache Directory"
          description="Path to store cached build artifacts"
        >
          <input
            type="text"
            value={settings.buildCacheDir}
            onChange={(e) => updateSetting("buildCacheDir", e.target.value)}
            className="w-full max-w-md rounded-lg border border-surface-border bg-[#07070c] px-3 py-2 font-mono text-sm text-white focus:border-neon-cyan/50 focus:outline-none sm:w-96"
          />
        </SettingRow>
      </SettingsCard>

      <SettingsCard title="Regression Policy" icon={Database}>
        <ToggleRow
          label="Auto-run on changes"
          description="Automatically run regression tests when source files change"
          value={settings.regressionAutoRun}
          onChange={(v) => updateSetting("regressionAutoRun", v)}
        />
        <ToggleRow
          label="Fail fast"
          description="Stop test execution on first failure"
          value={settings.regressionFailFast}
          onChange={(v) => updateSetting("regressionFailFast", v)}
        />
      </SettingsCard>
    </div>
  );
}

function NotificationsSection({
  settings,
  updateSetting,
}: {
  settings: RMakeSettings;
  updateSetting: UpdateSetting;
}) {
  const [showTeamsSecret, setShowTeamsSecret] = useState(false);
  const [showSlackSecret, setShowSlackSecret] = useState(false);

  return (
    <div className="space-y-6">
      <SectionHeader
        icon={Bell}
        title="Notifications"
        description="Configure alerts for build and regression events"
      />

      <SettingsCard title="Channels" icon={MessageSquare}>
        <ToggleRow
          label="Microsoft Teams"
          description="Send notifications to a Teams channel via webhook"
          value={settings.notifyTeams}
          onChange={(v) => updateSetting("notifyTeams", v)}
          icon={Users}
        />
        {settings.notifyTeams && (
          <SettingRow
            label="Teams Webhook URL"
            description="Incoming webhook URL from Teams channel"
          >
            <SecretInput
              value={settings.teamsWebhook}
              onChange={(v) => updateSetting("teamsWebhook", v)}
              revealed={showTeamsSecret}
              onToggle={() => setShowTeamsSecret((s) => !s)}
            />
          </SettingRow>
        )}

        <ToggleRow
          label="Slack"
          description="Send notifications to a Slack channel via webhook"
          value={settings.notifySlack}
          onChange={(v) => updateSetting("notifySlack", v)}
          icon={MessageCircle}
        />
        {settings.notifySlack && (
          <SettingRow
            label="Slack Webhook URL"
            description="Incoming webhook URL from Slack app"
          >
            <SecretInput
              value={settings.slackWebhook}
              onChange={(v) => updateSetting("slackWebhook", v)}
              revealed={showSlackSecret}
              onToggle={() => setShowSlackSecret((s) => !s)}
            />
          </SettingRow>
        )}

        <ToggleRow
          label="Email"
          description="Send email notifications for critical events"
          value={settings.notifyEmail}
          onChange={(v) => updateSetting("notifyEmail", v)}
          icon={Mail}
        />
        {settings.notifyEmail && (
          <SettingRow
            label="Recipient Email"
            description="Email address for notifications"
          >
            <input
              type="email"
              value={settings.emailRecipient}
              onChange={(e) => updateSetting("emailRecipient", e.target.value)}
              className="w-full max-w-md rounded-lg border border-surface-border bg-[#07070c] px-3 py-2 text-sm text-white focus:border-neon-cyan/50 focus:outline-none sm:w-96"
            />
          </SettingRow>
        )}
      </SettingsCard>

      <SettingsCard title="Event Triggers" icon={Bell}>
        <ToggleRow
          label="On Success"
          description="Notify when all tests pass"
          value={settings.notifyOnSuccess}
          onChange={(v) => updateSetting("notifyOnSuccess", v)}
        />
        <ToggleRow
          label="On Failure"
          description="Notify when any test fails (recommended)"
          value={settings.notifyOnFailure}
          onChange={(v) => updateSetting("notifyOnFailure", v)}
          highlight
        />
        <ToggleRow
          label="On Warning"
          description="Notify when suspicious flags are detected"
          value={settings.notifyOnWarning}
          onChange={(v) => updateSetting("notifyOnWarning", v)}
        />
      </SettingsCard>
    </div>
  );
}

function AboutSection() {
  const [copied, setCopied] = useState(false);

  const copyEmail = () => {
    void navigator.clipboard.writeText("rabbittrix@hotmail.com");
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="space-y-6">
      <SectionHeader
        icon={Info}
        title="About RMake"
        description="Version, license, and project information"
      />

      <div className="rounded-lg border border-cyan-900/30 bg-gradient-to-br from-neon-cyan/5 via-neon-purple/5 to-transparent p-8 text-center">
        <div className="mx-auto mb-4 flex h-24 w-24 items-center justify-center rounded-2xl border-2 border-neon-cyan/50 bg-gradient-to-br from-neon-cyan/20 to-neon-purple/20 shadow-[0_0_40px_rgba(0,243,255,0.3)]">
          <span className="bg-gradient-to-r from-cyan-400 to-purple-400 bg-clip-text text-5xl font-bold text-transparent">
            R
          </span>
        </div>
        <h2 className="mb-2 bg-gradient-to-r from-cyan-400 to-purple-400 bg-clip-text text-3xl font-bold text-transparent">
          RMake
        </h2>
        <p className="mb-1 text-sm text-slate-400">
          Compiler Validation & Build Orchestration Tool
        </p>
        <div className="mt-3 flex items-center justify-center gap-2">
          <span className="rounded-full border border-neon-cyan/30 bg-neon-cyan/10 px-3 py-1 font-mono text-xs text-neon-cyan">
            v0.1.0-mvp
          </span>
          <span className="rounded-full border border-neon-purple/30 bg-neon-purple/10 px-3 py-1 text-xs text-neon-purple">
            2026
          </span>
        </div>
      </div>

      <div className="rounded-lg border border-cyan-900/30 bg-[#0a0a0f] p-6">
        <h3 className="mb-4 flex items-center gap-2 font-bold text-white">
          <Users className="h-5 w-5 text-neon-cyan" />
          Author & Contact
        </h3>
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-surface-border bg-[#07070c] p-3">
          <div className="flex items-center gap-3">
            <motion.div
              layout
              className="flex h-10 w-10 items-center justify-center rounded-lg border border-neon-cyan/30 bg-gradient-to-br from-neon-cyan/20 to-neon-purple/20"
            >
              <span className="font-bold text-neon-cyan">RS</span>
            </motion.div>
            <div>
              <div className="font-medium text-white">Roberto de Souza</div>
              <motion.div layout className="text-xs text-slate-500">
                Project Lead & Creator
              </motion.div>
            </div>
          </div>
          <button
            type="button"
            onClick={copyEmail}
            className="flex items-center gap-2 rounded-lg border border-neon-cyan/30 bg-neon-cyan/10 px-3 py-1.5 text-xs text-neon-cyan hover:bg-neon-cyan/20"
          >
            {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
            {copied ? "Copied!" : "rabbittrix@hotmail.com"}
          </button>
        </div>
      </div>

      <div className="rounded-lg border border-purple-900/30 bg-[#0a0a0f] p-6">
        <h3 className="mb-4 flex items-center gap-2 font-bold text-white">
          <FileText className="h-5 w-5 text-neon-purple" />
          License
        </h3>
        <div className="rounded-lg border border-neon-purple/20 bg-gradient-to-r from-neon-purple/5 to-neon-cyan/5 p-4">
          <div className="flex items-start gap-3">
            <Shield className="mt-0.5 h-5 w-5 shrink-0 text-neon-purple" />
            <motion.div layout>
              <div className="mb-1 font-medium text-white">
                Apache License 2.0 (Restricted)
              </div>
              <p className="text-sm leading-relaxed text-slate-400">
                The core codebase is under Apache 2.0 for educational, personal,
                and open-source use. Commercial deployment or proprietary
                integration{" "}
                <span className="font-medium text-neon-purple">
                  requires written authorization
                </span>{" "}
                from Roberto de Souza — see NOTICE.
              </p>
              <div className="mt-3 flex items-center gap-2 text-xs text-amber-400">
                <AlertTriangle className="h-3 w-3" />
                Enterprise licensing: rabbittrix@hotmail.com
              </div>
            </motion.div>
          </div>
        </div>
      </div>

      <div className="rounded-lg border border-cyan-900/30 bg-[#0a0a0f] p-6">
        <h3 className="mb-4 flex items-center gap-2 font-bold text-white">
          <Layers className="h-5 w-5 text-neon-cyan" />
          Technology Stack
        </h3>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {[
            { name: "Rust", desc: "Backend core & CLI" },
            { name: "Tauri 2.x", desc: "Desktop framework" },
            { name: "React + TypeScript", desc: "Frontend UI" },
            { name: "Tailwind CSS", desc: "Styling system" },
            { name: "React Flow + Dagre", desc: "Build graph visualization" },
            { name: "Framer Motion", desc: "Animations" },
          ].map((tech) => (
            <div
              key={tech.name}
              className="rounded-lg border border-surface-border bg-[#07070c] p-3"
            >
              <div className="text-sm font-medium text-white">{tech.name}</div>
              <div className="text-xs text-slate-500">{tech.desc}</div>
            </div>
          ))}
        </div>
      </div>

      <div className="border-t border-surface-border py-4 text-center">
        <div className="text-xs text-slate-600">
          © 2026 Roberto de Souza • Built with Rust in Portugal
        </div>
        <div className="mt-1 text-xs text-slate-700">
          Breaking the &quot;CMake as IDE&quot; barrier, one build at a time.
        </div>
      </div>
    </div>
  );
}

function SectionHeader({
  icon: Icon,
  title,
  description,
}: {
  icon: LucideIcon;
  title: string;
  description: string;
}) {
  return (
    <div className="flex items-center gap-3 border-b border-surface-border pb-4">
      <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-neon-cyan/30 bg-neon-cyan/10">
        <Icon className="h-5 w-5 text-neon-cyan" />
      </div>
      <div>
        <h2 className="text-xl font-bold text-white">{title}</h2>
        <p className="text-sm text-slate-400">{description}</p>
      </div>
    </div>
  );
}

function SettingsCard({
  title,
  icon: Icon,
  children,
}: {
  title: string;
  icon: LucideIcon;
  children: ReactNode;
}) {
  return (
    <div className="rounded-lg border border-cyan-900/30 bg-[#0a0a0f] p-6">
      <h3 className="mb-4 flex items-center gap-2 font-bold text-white">
        <Icon className="h-4 w-4 text-neon-cyan" />
        {title}
      </h3>
      <div className="space-y-4">{children}</div>
    </div>
  );
}

function SettingRow({
  label,
  description,
  children,
}: {
  label: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 border-b border-surface-border/50 py-2 last:border-0 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex-1 pr-4">
        <div className="text-sm font-medium text-white">{label}</div>
        <div className="mt-0.5 text-xs text-slate-500">{description}</div>
      </div>
      <motion.div layout className="shrink-0">
        {children}
      </motion.div>
    </div>
  );
}

function ToggleRow({
  label,
  description,
  value,
  onChange,
  warning,
  highlight,
  icon: Icon,
}: {
  label: string;
  description: string;
  value: boolean;
  onChange: (value: boolean) => void;
  warning?: boolean;
  highlight?: boolean;
  icon?: LucideIcon;
}) {
  return (
    <div
      className={`flex items-center justify-between border-b border-surface-border/50 py-3 last:border-0 ${
        highlight
          ? "-mx-4 rounded-lg border border-red-500/20 bg-red-500/5 px-4"
          : ""
      }`}
    >
      <div className="flex flex-1 items-center gap-3">
        {Icon && <Icon className="h-4 w-4 text-slate-400" />}
        <div>
          <div className="flex items-center gap-2 text-sm font-medium text-white">
            {label}
            {warning && (
              <span className="rounded border border-amber-500/30 bg-amber-500/20 px-1.5 py-0.5 font-mono text-[10px] text-amber-400">
                DEMO
              </span>
            )}
          </div>
          <div className="mt-0.5 text-xs text-slate-500">{description}</div>
        </div>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={value}
        onClick={() => onChange(!value)}
        className={`relative h-6 w-11 shrink-0 rounded-full transition-all ${
          value ? "bg-neon-cyan" : "bg-slate-700"
        }`}
      >
        <span
          className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow-md transition-all ${
            value ? "left-[22px]" : "left-0.5"
          }`}
        />
      </button>
    </div>
  );
}

function SecretInput({
  value,
  onChange,
  revealed,
  onToggle,
}: {
  value: string;
  onChange: (value: string) => void;
  revealed: boolean;
  onToggle: () => void;
}) {
  return (
    <motion.div layout className="flex w-full max-w-lg items-center gap-2">
      <input
        type={revealed ? "text" : "password"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="flex-1 rounded-lg border border-surface-border bg-[#07070c] px-3 py-2 font-mono text-sm text-white focus:border-neon-cyan/50 focus:outline-none"
      />
      <button
        type="button"
        onClick={onToggle}
        className="rounded-lg border border-surface-border bg-[#07070c] px-3 py-2 text-slate-400 hover:border-slate-600"
        aria-label={revealed ? "Hide secret" : "Show secret"}
      >
        {revealed ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
      </button>
    </motion.div>
  );
}