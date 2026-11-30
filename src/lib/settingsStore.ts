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

/**
 * The theme is an appearance preference, so it is persisted the moment it changes
 * (localStorage, survives restarts) instead of waiting for the Settings "Save" button.
 * `index.html` reads the same key before first paint so there is no dark flash.
 */
export const THEME_STORAGE_KEY = "rmake.theme.v1";

export type ResolvedTheme = "dark" | "light";

function isThemePref(v: unknown): v is SettingsTheme {
  return v === "dark" || v === "light" || v === "system";
}

export function readStoredTheme(): SettingsTheme | null {
  try {
    const v = localStorage.getItem(THEME_STORAGE_KEY);
    return isThemePref(v) ? v : null;
  } catch {
    return null;
  }
}

export function loadSettings(): RMakeSettings {
  let settings: RMakeSettings = { ...DEFAULT_SETTINGS };
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (raw) {
      settings = { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<RMakeSettings>) };
    }
  } catch {
    settings = { ...DEFAULT_SETTINGS };
  }
  const storedTheme = readStoredTheme();
  if (storedTheme) settings.theme = storedTheme;
  if (!isThemePref(settings.theme)) settings.theme = DEFAULT_SETTINGS.theme;
  return settings;
}

export function saveSettings(settings: RMakeSettings): void {
  sessionStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
}

let systemQuery: MediaQueryList | null = null;
let systemListener: (() => void) | null = null;

function systemPrefersDark(): boolean {
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? true;
}

export function resolveTheme(theme: SettingsTheme): ResolvedTheme {
  if (theme === "system") return systemPrefersDark() ? "dark" : "light";
  return theme;
}

function paint(resolved: ResolvedTheme): void {
  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.style.colorScheme = resolved;
}

/**
 * Applies and persists a theme preference. "system" follows the OS live: the
 * listener is installed only while "system" is selected and removed otherwise.
 */
export function applyThemePreference(theme: SettingsTheme): void {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    /* storage unavailable: the theme still applies for this session */
  }

  if (systemQuery && systemListener) {
    systemQuery.removeEventListener("change", systemListener);
  }
  systemQuery = null;
  systemListener = null;

  if (theme === "system" && window.matchMedia) {
    systemQuery = window.matchMedia("(prefers-color-scheme: dark)");
    systemListener = () => paint(resolveTheme("system"));
    systemQuery.addEventListener("change", systemListener);
  }
  paint(resolveTheme(theme));
}