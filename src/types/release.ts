/** Mirrors the serde types in `rmake-core` (pipeline.rs, toolchain.rs, triage.rs). */

export type StageStatus =
  | "pending"
  | "running"
  | "passed"
  | "failed"
  | "timed_out"
  | "cancelled"
  | "skipped";

export type Verdict = "READY" | "NOT_READY" | "PARTIAL" | "CANCELLED";

export interface Brief {
  id: string;
  name: string;
}

export interface GateBrief {
  id: string;
  description: string;
  kind: string;
}

export interface PipelinePlan {
  project: string;
  pipeline_file: string;
  name: string;
  version: string;
  sandbox_mode: string;
  timeout_secs: number;
  stages: Brief[];
  reproducibility: Brief[];
  gates: GateBrief[];
}

export interface StageResult {
  id: string;
  name: string;
  status: Exclude<StageStatus, "pending" | "running">;
  exit_code: number | null;
  duration_ms: number;
  command: string[];
  log_file: string | null;
  log_tail: string[];
}

export interface ReproResult {
  id: string;
  name: string;
  status: "identical" | "different" | "failed" | "skipped";
  files: number;
  mismatches: string[];
  hashes: Record<string, string>;
}

export interface GateResult {
  id: string;
  description: string;
  passed: boolean;
  detail: string;
}

export interface ArtifactInfo {
  name: string;
  path: string;
  size: number;
  sha256: string;
}

export type Severity = "info" | "low" | "medium" | "high" | "critical";

export interface Finding {
  category: string;
  severity: Severity;
  cascade: boolean;
  summary: string;
  evidence: string[];
  suggestion: string;
  suggested_test: string | null;
  line: number;
  count: number;
}

export interface TriageReport {
  headline: string;
  root_cause: Finding | null;
  findings: Finding[];
  lines_scanned: number;
}

export interface StageTriage {
  stage: string;
  report: TriageReport;
}

export interface Sanity {
  ok: boolean;
  detail: string;
}

export interface ToolInfo {
  id: string;
  kind: string;
  found: boolean;
  path: string | null;
  version: string | null;
  banner: string | null;
  target: string | null;
  sha256: string | null;
  sanity: Sanity | null;
}

export interface PipelineReport {
  run_id: string;
  pipeline: string;
  project: string;
  version: string;
  git_commit: string | null;
  git_dirty: boolean | null;
  host: string;
  started_utc: string;
  duration_ms: number;
  verdict: Verdict;
  stages: StageResult[];
  reproducibility: ReproResult[];
  gates: GateResult[];
  artifacts: ArtifactInfo[];
  toolchain: ToolInfo[];
  triage: StageTriage[];
  run_dir: string;
}

/** Payload of the `pipeline-event` Tauri event (serde tag = "type"). */
export type PipelineEvent =
  | {
      type: "run_started";
      run_id: string;
      pipeline: string;
      version: string;
      stages: Brief[];
      repro: Brief[];
    }
  | { type: "stage_started"; id: string }
  | { type: "log"; stage: string; stream: "stdout" | "stderr"; line: string }
  | { type: "stage_finished"; result: StageResult }
  | { type: "repro_finished"; result: ReproResult }
  | { type: "gate_evaluated"; result: GateResult }
  | { type: "run_finished"; report: PipelineReport };
