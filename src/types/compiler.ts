export type SecurityStatus = "verified" | "unknown" | "tampered";

export interface CompilerInfo {
  id: string;
  name: string;
  path: string;
  version: string;
  sha256: string;
  security_status: SecurityStatus;
}

export interface BuildLogPayload {
  stream: string;
  line: string;
}

export interface BuildCompletePayload {
  success: boolean;
  exit_code: number;
}

export interface BuildLogEvent {
  timestamp: string;
  level: string;
  message: string;
  source: string;
}

export interface BuildResult {
  success: boolean;
  duration_ms: number;
  warnings: number;
  errors: number;
  binary_hash: string | null;
}

export interface SandboxConfig {
  mock_mode: boolean;
  compiler: string;
  target_project: string;
  timeout_secs: number;
}

export type AppView =
  | "dashboard"
  | "compilers"
  | "cmake-commands"
  | "build-graph"
  | "build-profiler"
  | "include-analyzer"
  | "binary-analyzer"
  | "flag-comparator"
  | "release-pipeline"
  | "regression"
  | "settings";