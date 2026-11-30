/**
 * Safe Tauri IPC — avoids crashing when `window.__TAURI_INTERNALS__` is missing
 * (e.g. Vite-only `npm run dev` in a browser tab).
 */
import type { BuildGraph } from "../types/graph";
import type { BuildResult, CompilerInfo } from "../types/compiler";
import { DEMO_PLAN, DEMO_REPORT, DEMO_TOOLS } from "./releaseDemo";

declare global {
  interface Window {
    __TAURI_INTERNALS__?: {
      invoke: (
        cmd: string,
        args?: Record<string, unknown>,
        options?: unknown,
      ) => Promise<unknown>;
    };
  }
}

export function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.__TAURI_INTERNALS__?.invoke === "function"
  );
}

const MOCK_COMPILERS: CompilerInfo[] = [
  {
    id: "mock-gcc",
    name: "gcc",
    path: "C:\\mock\\gcc.exe",
    version: "13.2.0 (demo)",
    sha256: "sha256:a3f5c8d9e1b2…",
    security_status: "verified",
  },
  {
    id: "mock-clang",
    name: "clang",
    path: "C:\\mock\\clang.exe",
    version: "17.0.1 (demo)",
    sha256: "sha256:b7e2f1a4c6d8…",
    security_status: "verified",
  },
  {
    id: "mock-rustc",
    name: "rustc",
    path: "C:\\Users\\rabbi\\.cargo\\bin\\rustc.exe",
    version: "1.97.1 (demo)",
    sha256: "sha256:88d8258d…",
    security_status: "unknown",
  },
];

async function mockInvoke<T>(cmd: string, _args?: Record<string, unknown>): Promise<T> {
  switch (cmd) {
    case "is_mock_mode_enabled":
      return true as T;
    case "detect_compilers":
    case "scan_compilers":
      return MOCK_COMPILERS as T;
    case "execute_build": {
      const success = true;
      return {
        success,
        duration_ms: 4200,
        warnings: 1,
        errors: success ? 0 : 1,
        binary_hash: "sha256:demo…",
      } satisfies BuildResult as T;
    }
    case "default_pipeline_project":
      return DEMO_PLAN.project as T;
    case "load_pipeline_plan":
      return DEMO_PLAN as T;
    case "run_release_pipeline":
      await new Promise((r) => setTimeout(r, 600));
      return DEMO_REPORT as T;
    case "cancel_release_pipeline":
      return false as T;
    case "create_release_bundle":
      return `${DEMO_PLAN.project}/.rmake/dist/release-${DEMO_PLAN.version}` as T;
    case "scan_toolchains":
      return DEMO_TOOLS as T;
    case "default_compile_commands_path":
      return "/public/mock-compile_commands.json" as T;
    case "parse_compile_commands":
      try {
        const res = await fetch("/mock-compile_commands.json");
        if (!res.ok) {
          return { nodes: [], edges: [] } satisfies BuildGraph as T;
        }
        const entries = (await res.json()) as {
          directory: string;
          file: string;
          command?: string;
        }[];
        const nodes = entries.map((e) => ({
          id: `${e.directory}/${e.file}`.replace(/\\/g, "/"),
          name: e.file.split(/[/\\]/).pop() ?? e.file,
          lang: e.file.endsWith(".rs")
            ? "rust"
            : e.file.endsWith(".c") && !e.file.endsWith(".cpp")
              ? "c"
              : "cpp",
          command: e.command ?? "",
        }));
        return { nodes, edges: [] } satisfies BuildGraph as T;
      } catch {
        return { nodes: [], edges: [] } satisfies BuildGraph as T;
      }
    default:
      throw new Error(
        `RMake: command "${cmd}" requires the desktop app (npm run tauri dev).`,
      );
  }
}

export async function appInvoke<T>(
  cmd: string,
  args?: Record<string, unknown>,
): Promise<T> {
  if (!isTauriRuntime()) {
    return mockInvoke<T>(cmd, args);
  }
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

export async function appListen<T>(
  event: string,
  handler: (event: { payload: T }) => void,
): Promise<() => void> {
  if (!isTauriRuntime()) {
    return () => undefined;
  }
  const { listen } = await import("@tauri-apps/api/event");
  return listen<T>(event, handler);
}

export async function pickFile(options?: {
  title?: string;
  filters?: { name: string; extensions: string[] }[];
}): Promise<string | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({
    multiple: false,
    title: options?.title,
    filters: options?.filters,
  });
  return typeof selected === "string" ? selected : null;
}