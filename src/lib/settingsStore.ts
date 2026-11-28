const STORAGE_KEY = "rmake.settings.v1";

export type SettingsTheme = "dark" | "light" | "system";
export type SandboxFilesystem = "isolated" | "readonly" | "readwrite";

export interface RMakeSettings {
  theme: SettingsTheme;
  language: string;
  autoUpdate: boolean;
  mockMode: boolean;
  defaultCompiler: string;
  compilerPaths: Record<string, string>;
  sandboxNetwork: boolean;
  sandboxFilesystem: SandboxFilesystem;
  sandboxTimeout: number;
  sandboxMemory: string;
  sandboxCpu: number;
  buildParallelJobs: number;
  buildCacheEnabled: boolean;
  buildCacheDir: string;
  regressionAutoRun: boolean;
  regressionFailFast: boolean;
  notifyTeams: boolean;
  notifySlack: boolean;
  notifyEmail: boolean;
  teamsWebhook: string;
  slackWebhook: string;
  emailRecipient: string;
  notifyOnSuccess: boolean;
  notifyOnFailure: boolean;
  notifyOnWarning: boolean;
}

export const DEFAULT_SETTINGS: RMakeSettings = {
  theme: "dark",
  language: "en-US",
  autoUpdate: true,
  mockMode: true,
  defaultCompiler: "rustc",
  compilerPaths: {
    gcc: "/usr/bin/gcc",
    clang: "/usr/bin/clang",
    rustc: "C:\\Users\\rabbi\\.cargo\\bin\\rustc.exe",
  },
  sandboxNetwork: false,
  sandboxFilesystem: "isolated",
  sandboxTimeout: 30,
  sandboxMemory: "512MB",
  sandboxCpu: 2,
  buildParallelJobs: 4,
  buildCacheEnabled: true,
  buildCacheDir: "/tmp/rmake-cache",
  regressionAutoRun: false,
  regressionFailFast: true,
  notifyTeams: true,
  notifySlack: false,
  notifyEmail: false,
  teamsWebhook: "https://outlook.office.com/webhook/...",
  slackWebhook: "https://hooks.slack.com/services/...",
  emailRecipient: "rabbittrix@hotmail.com",
  notifyOnSuccess: false,
  notifyOnFailure: true,
  notifyOnWarning: true,
};

export function loadSettings(): RMakeSettings {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<RMakeSettings>;
    return { ...DEFAULT_SETTINGS, ...parsed };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings: RMakeSettings): void {
  sessionStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
}

export function applyThemePreference(theme: SettingsTheme): void {
  const root = document.documentElement;
  const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  const useDark =
    theme === "dark" || (theme === "system" && prefersDark);
  root.style.colorScheme = useDark ? "dark" : "light";
}