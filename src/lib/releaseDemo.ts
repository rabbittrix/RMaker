/**
 * Demo fixtures used ONLY when the UI runs in a plain browser (no Tauri runtime).
 * The desktop app never uses these: it runs the real `rmake-core` engine.
 */
import type {
  PipelinePlan,
  PipelineReport,
  ToolInfo,
} from "../types/release";

export const DEMO_PLAN: PipelinePlan = {
  project: "demo/tcs",
  pipeline_file: "demo/tcs/rmake.pipeline.json",
  name: "tcs-toolchain",
  version: "0.1.0",
  sandbox_mode: "process",
  timeout_secs: 900,
  stages: [
    { id: "configure", name: "Configure (CMake)" },
    { id: "build", name: "Build (compiler outputs + Rust runtime)" },
    { id: "unit", name: "Unit tests" },
    { id: "golden", name: "Golden outputs" },
    { id: "differential", name: "Runtime vs reference + robustness" },
    { id: "mlir", name: "MLIR parse check (only when mlir-opt exists)" },
    { id: "package", name: "Package (CPack TGZ + ZIP)" },
    { id: "smoke", name: "Smoke-test the shipped package" },
  ],
  reproducibility: [
    {
      id: "repro:images",
      name: "Compiler output (images + MLIR) is byte-identical across builds",
    },
  ],
  gates: [
    { id: "build-green", description: "Configure and build succeed", kind: "stages_passed" },
    { id: "tests-green", description: "Unit, golden and differential suites pass", kind: "stages_passed" },
    { id: "zero-golden-mismatch", description: "No golden output drift", kind: "log_absent" },
    { id: "images-reproducible", description: "Two builds with perturbed environment produce identical bytes", kind: "reproducible" },
    { id: "package-verified", description: "Archive builds and its contents run bit-exact", kind: "stages_passed" },
    { id: "artifacts-present", description: "TGZ and ZIP produced", kind: "artifacts_min" },
    { id: "time-budget", description: "Whole pipeline within 15 minutes", kind: "max_duration_secs" },
  ],
};

const ms = [1100, 5400, 2600, 900, 8800, 100, 400, 1500];

export const DEMO_REPORT: PipelineReport = {
  run_id: "run-demo",
  pipeline: "tcs-toolchain",
  project: "demo/tcs",
  version: "0.1.0",
  git_commit: "demo000",
  git_dirty: false,
  host: "browser-demo",
  started_utc: "2026-01-01T00:00:00Z",
  duration_ms: 24000,
  verdict: "READY",
  stages: DEMO_PLAN.stages.map((s, i) => ({
    id: s.id,
    name: s.name,
    status: "passed" as const,
    exit_code: 0,
    duration_ms: ms[i] ?? 1000,
    command: [],
    log_file: null,
    log_tail: ["(demo data — run the desktop app for real logs)"],
  })),
  reproducibility: [
    {
      id: "images",
      name: DEMO_PLAN.reproducibility[0].name,
      status: "identical",
      files: 16,
      mismatches: [],
      hashes: {},
    },
  ],
  gates: DEMO_PLAN.gates.map((g) => ({
    id: g.id,
    description: g.description,
    passed: true,
    detail: "demo data",
  })),
  artifacts: [
    { name: "tcs-toolchain-0.1.0-Windows.tar.gz", path: "demo", size: 109545, sha256: "899a5d3e3a3b…" },
    { name: "tcs-toolchain-0.1.0-Windows.zip", path: "demo", size: 118325, sha256: "aea357b2dc5e…" },
  ],
  toolchain: [],
  triage: [],
  run_dir: "demo/.rmake/runs/run-demo",
};

export const DEMO_TOOLS: ToolInfo[] = [
  { id: "gcc", kind: "gcc", found: true, path: "C:\\mock\\gcc.exe", version: "13.2.0", banner: "gcc (demo) 13.2.0", target: "x86_64-w64-mingw32", sha256: "a3f5c8d9e1b2…", sanity: { ok: true, detail: "compiled and ran a test program" } },
  { id: "clang", kind: "clang", found: true, path: "C:\\mock\\clang.exe", version: "17.0.1", banner: "clang version 17.0.1", target: "x86_64-pc-windows-msvc", sha256: "b7e2f1a4c6d8…", sanity: null },
  { id: "mlir-opt", kind: "mlir", found: false, path: null, version: null, banner: null, target: null, sha256: null, sanity: null },
  { id: "rustc", kind: "rust", found: true, path: "C:\\Users\\rabbi\\.cargo\\bin\\rustc.exe", version: "1.97.1", banner: "rustc 1.97.1", target: null, sha256: "88d8258d…", sanity: null },
  { id: "cmake", kind: "build", found: true, path: "C:\\Program Files\\CMake\\bin\\cmake.exe", version: "4.0.3", banner: "cmake version 4.0.3", target: null, sha256: "c0ffee00…", sanity: null },
];
