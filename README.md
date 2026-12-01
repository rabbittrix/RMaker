<p align="center">
  <img src="./assets/rmake-banner.svg" alt="RMake Banner" width="100%">
</p>

<div align="center">

<br/>

# ⚡ RMake

**Compiler validation and build orchestration — without treating CMake as your IDE.**

A local-first, security-oriented desktop toolchain cockpit built with **Rust + Tauri 2.x**.
Visual build graphs, sandboxed regression runs, binary bloat analysis, and compiler
fingerprinting — things CMake rarely surfaces, made visible in one place.

**Author:** Roberto de Souza · [rabbittrix@hotmail.com](mailto:rabbittrix@hotmail.com)

[![License](https://img.shields.io/badge/License-Apache%202.0%20(Restricted)-bc13fe?style=for-the-badge)](./LICENSE) [![Rust](https://img.shields.io/badge/Rust-1.75%2B-00f3ff?style=for-the-badge&logo=rust&logoColor=white)](https://www.rust-lang.org/) [![Tauri](https://img.shields.io/badge/Tauri-2.x-00f3ff?style=for-the-badge&logo=tauri&logoColor=white)](https://tauri.app/) [![React](https://img.shields.io/badge/React-TypeScript-61dafb?style=for-the-badge&logo=react&logoColor=white)](https://react.dev/) [![Status](https://img.shields.io/badge/Status-Release%20Candidate-green?style=for-the-badge)](#-roadmap) [![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20Linux-gray?style=for-the-badge)](https://tauri.app/)

<br/>

**[Features](#-features)** · **[Why over CMake](#-why-over-cmake)** · **[Quick Start](#-quick-start)** · **[Architecture](#-architecture)** · **[Security](#-security-model)** · **[License](#-license)**

</div>

---

## 💡 The Problem

Modern teams run **automated regression testing, validation, and compiler releases**, yet
many still lean on **CMake as a de-facto IDE**. CMake is a *build-file generator*, not a
development cockpit. It tends to hide:

- 🔍 **What the compiler actually does** (flags, include chains, link order)
- 🐌 **Where long builds spend time** (little per-file profiling in the loop)
- 📦 **Why a binary is huge** (no friendly section/symbol breakdown)
- 🔗 **Which headers trigger rebuild storms** (weak circular/heavy-include visibility)
- 🛡️ **Whether the toolchain was tampered with** (limited supply-chain fingerprinting)

**RMake makes build behavior local, inspectable, and easier to harden.**

---

## 🎯 Why over CMake

| Capability | CMake | Ninja | **RMake** |
|---|:---:|:---:|:---:|
| Visual build dependency graph | ❌ | ❌ | ✅ React Flow + Dagre |
| Per-file build profiling (timeline) | ❌ | ❌ | ✅ UI (mock → live timings) |
| Include analyzer (circular / heavy / unused) | ❌ | ❌ | ✅ UI + export |
| Binary size breakdown (sections / symbols) | ❌ | ❌ | ✅ Treemap + tables |
| Compiler SHA-256 fingerprinting | ❌ | ❌ | ✅ `scan_compilers` / `detect_compilers` |
| Sandboxed build execution | ❌ | ❌ | ✅ `sandbox.rs` + streamed events |
| Live colorized build output | ⚠️ raw | ⚠️ raw | ✅ Tauri events |
| Demo mode (no compilers required) | ❌ | ❌ | ✅ `MOCK_MODE` / settings |
| Teams / Slack / email alerting | ❌ | ❌ | ⚙️ Settings UI (webhooks) |
| A/B compiler flag comparison | ❌ | ❌ | ✅ Flag Comparator |
| Release gates, reproducibility check, release bundle | ❌ | ❌ | ✅ [Release & Validation](#-release--validation-engine) |
| Automated failure triage | ❌ | ❌ | ✅ rule engine, root cause vs symptoms |
| Searchable, explained CMake/CTest/CPack command reference you can run | ⚠️ `--help` only | ❌ | ✅ CMake Commands tab (107 commands) |

> **Bottom line:** CMake *generates* builds. RMake *validates, profiles, and visualizes* them.

---

## ✨ Features

### 📊 Dashboard

Build telemetry, compiler status, warnings, success rate, live log stream, and quick navigation
into analyzers. Demo scenarios when mock mode is on.

### 🔧 Compiler Manager

Scans `PATH` for **GCC, Clang, LLVM tools (`llc`, `opt`, `lld`), MLIR (`mlir-opt`, `mlir-translate`),
rustc, CMake, Ninja, Python, Docker** and more. Shows version, target triple, path and
**SHA-256**. **Add compiler…** probes *any* executable you point at, and **Verify** compiles and runs
a test program inside the sandbox runner (for `mlir-opt`: parses a test module) so "connected"
means "works", not just "exists". **Use for pipeline** feeds a compiler into `CC` / `CXX`.

### ⌨️ CMake Commands (new)

A searchable reference of **107 commands** for driving CMake, CTest and CPack — configure, build,
install, test, package, cache, debug, portable `cmake -E` tools, presets and help — each with
**what it does and when to use it**, the CMake version that introduced newer flags, and badges for
*most used* (30), *writes files* and *deletes files*. Templates are filled from your `{src}`
`{build}` `{generator}` `{config}` `{jobs}` settings; `<placeholders>` are highlighted for you to
replace. **Copy** any command, or **Run** it in the desktop app: the runner executes only
`cmake` / `ctest` / `cpack` (no shell, so `;` `&&` `|` are plain arguments) through the same
sandbox runner as pipelines, then triages the output if it fails. An **RMake workflows** group has
recipes that feed the Build Graph, Flag Comparator and the release pipeline.

### 📦 Release & Validation (new)

Runs a project's `rmake.pipeline.json` through a controlled sandbox: configure → build → unit /
golden / differential tests → packaging → package smoke test → **byte-for-byte reproducibility**
→ **qualification gates** that decide `READY` / `NOT READY`. Live stage timeline and log,
automatic **failure triage**, toolchain provenance, artifact hashes, and a **release bundle**
(artifacts, `SHA256SUMS`, `manifest.json`, `RELEASE_NOTES.md`) that is only created for a `READY`
build. See [Release & Validation](#-release--validation-engine).

### 🕸️ Build Dependency Graph

Parses `compile_commands.json` (Rust `parser.rs`) into a layered graph: headers → sources →
artifact. Inspect nodes for compiler commands; suspicious flags are highlighted.

### 🔥 Build Profiler

Heatmap timeline of compile time per translation unit, filters, cache/parallel stats, and JSON
export (`saveJsonReport`).

### 🌐 Include Analyzer

Surfaces **circular includes**, **heavy headers**, and **unused headers**. Critical-issue
actions (copy fix snippet, dismiss unused). JSON export.

### 📦 Binary Size Analyzer

Section treemap, largest object files/libraries, searchable symbol table, build-over-build
delta (mock data today). JSON map export.

### 🔀 Flag Comparator

Run the same target with two flag sets and compare build time, binary size and warnings, with
the deltas highlighted. The numbers are **simulated sample data** today; wiring it to real builds
is on the roadmap.

### 🧪 Regression Tests

Suite list, sandbox policy, history chart, pass/fail/skip, and streamed logs (mock UI wired for
desktop events).

### ⚙️ Settings

Theme, language, default compiler, sandbox limits, webhook placeholders, import/export JSON.
**Demo / mock mode** for presentations and CI smoke tests without a full toolchain.

**Themes — Dark, Light and System.** The choice applies instantly and is remembered across
restarts (it is applied before first paint, so there is no dark flash). *System* follows the OS
and updates live when the OS switches. Light is a full theme, not an inversion: surfaces, text,
status colors and the neon accents are re-tuned for contrast, and the build graph canvas follows
along. Under the hood every component uses semantic tokens (`bg-panel`, `bg-field`,
`bg-console`, `text-slate-*`, …) that `src/index.css` re-points under
`html[data-theme="light"]` — to add a color, use a token or add it there instead of a raw hex.

### 🛣️ Coming soon

- **Real ELF/Mach-O parsing** in Rust (replace mock binary/include data)
- **Live `compile_commands.json` watcher**

---

## 🚀 Quick Start

### Prerequisites

- [Rust](https://rustup.rs/) **1.75+**
- [Node.js](https://nodejs.org/) **18+**
- [Tauri 2.x system dependencies](https://v2.tauri.app/start/prerequisites/)

### Development

```bash
git clone https://github.com/<your-org>/RMake.git
cd RMake
npm install
npm run tauri dev
```

Use **`npm run tauri dev`** (not a separate `npm run dev` tab) so the WebView and Vite share
port **1420** without lock conflicts.

### Production build

```bash
npm run tauri build
```

### Demo mode (no real compilers)

```bash
npm run tauri:demo
```

Or enable **Demo / Mock Mode** under **Settings → General**. Backend commands
(`detect_compilers`, `execute_build`, `parse_compile_commands`, etc.) return realistic fixtures;
analyzer pages ship rich mock datasets until live parsers land.

### Frontend-only (browser)

```bash
npm run dev
```

Opens Vite at `http://localhost:1420` with IPC mocks via `src/lib/tauriBridge.ts` (no native
save dialog unless you use the desktop app).

---

## 🏗️ Architecture

```mermaid
graph TD
    subgraph Frontend["React + TypeScript + Tailwind"]
        DASH[Dashboard]
        CM[Compiler Manager]
        BG[Build Graph]
        BP[Build Profiler]
        IA[Include Analyzer]
        BSA[Binary Size Analyzer]
        FC[Flag Comparator]
        RP[Release Pipeline]
        CC[CMake Commands]
        RT[Regression Tests]
        SET[Settings]
    end

    subgraph Bridge["Tauri 2.x IPC"]
        CMD[invoke commands]
        EVT[events: build-log, build-complete]
        DLG[dialog: save / open]
    end

    subgraph Backend["Rust"]
        CMDS[commands.rs · compilers + SHA-256]
        SBX[sandbox.rs · tokio::process + mock]
        PAR[parser.rs · compile_commands.json]
        REL[release.rs · thin Tauri adapter]
    end

    subgraph Core["rmake-core (no Tauri dependency)"]
        CSBX[sandbox · timeout, tree kill, env allow-list]
        PIPE[pipeline · stages, repro, gates]
        TRI[triage · rule engine]
        TCH[toolchain · scan / probe]
        CMT[cmake_tools · validated cmake/ctest/cpack runner]
        CI[rmake-ci · headless CLI]
    end

    DASH & CM & BG & BP & IA & BSA & FC & RP & CC & RT & SET --> CMD
    BP & IA & BSA & SET --> DLG
    CMD --> CMDS & SBX & PAR & REL
    REL --> PIPE & TRI & TCH & CMT
    PIPE & CMT --> CSBX
    CI --> PIPE
    SBX --> EVT
    PIPE --> EVT
    EVT --> DASH & RT & RP
```

### Tauri commands (today)

| Command | Role |
|---------|------|
| `scan_toolchains` / `probe_toolchain` | Discover GCC/Clang/LLVM/MLIR/Rust/build tools; probe any path; optional compile-and-run sanity check |
| `load_pipeline_plan` / `run_release_pipeline` / `cancel_release_pipeline` | Run a pipeline in the sandbox; streams `pipeline-event` |
| `create_release_bundle` | Assemble the release bundle (refused unless `READY`) |
| `triage_log` / `read_text_file` | Classify a failure log / read a stage log |
| `run_cmake_command` | Run one `cmake` / `ctest` / `cpack` command line (validated, sandboxed, 10 min timeout) |
| `default_pipeline_project` | Locate the bundled `tcs/` sample |
| `detect_compilers` / `scan_compilers` | Discover toolchains, hash binaries |
| `execute_build` / `execute_build_command` | Run build, stream logs |
| `parse_compile_commands` | JSON → graph nodes/edges |
| `default_compile_commands_path` | Default mock or project path |
| `is_mock_mode_enabled` | Runtime demo flag |
| `write_text_file` | Persist exported JSON after save dialog |

### Project layout

```text
RMake/
├── assets/
│   └── rmake-banner.svg          # README / docs banner
├── public/
│   ├── favicon.svg
│   └── mock-compile_commands.json
├── src/
│   ├── App.tsx                    # view routing + sidebar
│   ├── assets/rmake-logo.svg
│   ├── data/cmakeCommands.ts      # the 107-command CMake/CTest/CPack catalog
│   ├── lib/
│   │   ├── tauriBridge.ts         # safe IPC + browser mocks
│   │   └── saveJsonReport.ts      # export (dialog + download)
│   └── components/
│       ├── Dashboard.tsx
│       ├── CompilerManager.tsx
│       ├── BuildGraph.tsx
│       ├── BuildProfiler.tsx
│       ├── IncludeAnalyzer.tsx
│       ├── BinarySizeAnalyzer.tsx
│       ├── FlagComparator.tsx
│       ├── ReleasePipeline.tsx     # release & validation cockpit
│       ├── CmakeCommands.tsx       # CMake/CTest/CPack reference + runner
│       ├── RegressionTests.tsx
│       └── Settings.tsx
├── src-tauri/
│   └── src/
│       ├── main.rs
│       ├── lib.rs
│       ├── commands.rs             # compilers, builds, write_text_file
│       ├── release.rs              # IPC adapter for rmake-core
│       ├── sandbox.rs              # sandboxed / mock execution (legacy demo path)
│       └── parser.rs               # compile_commands → graph
├── rmake-core/                     # engine: sandbox, pipeline, repro, gates, release, triage,
│   └── src/                        #   toolchain, cmake_tools (+ the headless `rmake-ci` binary)
└── tcs/                            # fictional "TCS" AI-compiler stack to release & validate
    ├── python/tcsc/                #   compiler: text model → MLIR-style IR → binary image
    ├── python/tcs_sdk/             #   SDK: image reader, reference interpreter, golden tooling
    ├── runtime/                    #   tcsrt: Rust runtime that executes images
    ├── models/ golden/ tests/      #   inputs, pinned outputs, test suites
    ├── packaging/ CMakeLists.txt   #   launchers, ctest labels, CPack TGZ+ZIP
    └── rmake.pipeline.json         #   the release contract (stages, repro, gates)
```

---

## ⌨️ CMake Commands runner

The **CMake Commands** tab (`src/data/cmakeCommands.ts` + `src/components/CmakeCommands.tsx`) is
a catalog, not a terminal. Safety rules enforced in `rmake-core/src/cmake_tools.rs` and
unit-tested:

- The program must be a bare `cmake`, `ctest` or `cpack` name — no paths, no `rm`, nothing else.
- The line is split with shell-word rules and executed **without a shell**; `;`, `&&`, `|` and `>`
  are just arguments.
- A command that still contains an unfilled `<placeholder>` is refused.
- Runs use the sandbox runner: scrubbed environment, 10-minute timeout with whole-tree kill,
  2 MiB output cap. Commands that delete files ask for confirmation first.

It runs only in the desktop app (`run_cmake_command`); in the browser preview you can still
search and copy. Flags in the catalog were checked against CMake 4.0.3; 33 commands carry a
"since" badge with the CMake version that introduced the flag.

---

## 📦 Release & Validation Engine

RMake can act as the **release and validation cockpit for a compiler toolchain**. The repository
ships a self-contained, fictional stack to practise on — **TCS**: a small compiler turns a text
model into a deterministic binary image, and a runtime executes it. Nothing talks to a real
accelerator; the point is the engineering *around* the compiler.

### The three packaged pieces

| Piece | Language | What it does |
|-------|----------|--------------|
| `tcsc` — compiler | Python (stdlib only) | Parses `.tcsm` models, emits **MLIR-style IR** (generic op syntax, `verify` / `fuse-dense-relu` / `dce` passes, `O0` / `O1`) and a **deterministic image** (canonical metadata, SHA-256 footer = image id) |
| `tcsrt` — runtime | Rust | Validates and executes images; reports output, instruction count and simulated cycles; rejects corrupt images with distinct exit codes |
| `tcs` — SDK | Python (stdlib only) | Independent image reader and **reference interpreter**, `inspect` / `verify` / `run`, and **golden-output** tooling |

### Run it

```bash
# Headless, exactly what CI runs (from the repo root):
cargo build --release --manifest-path rmake-core/Cargo.toml
./rmake-core/target/release/rmake-ci run --project tcs --release
```

Or open **Release Pipeline** in the desktop app. Requirements for the sample: CMake ≥ 3.20, Ninja,
Rust (stable), Python ≥ 3.10. `mlir-opt` is optional: when found, every emitted `.mlir` is also
parsed by LLVM's MLIR. Run `rmake-ci doctor --project tcs` to see what this machine has and lacks
(see [Doctor](#-doctor-find-the-tools-before-anything-runs)).

### What a run does

1. **Stages** from `rmake.pipeline.json` (argv arrays, never shell strings; `{src}` `{build}`
   `{dist}` `{version}` placeholders): configure → build → `unit` / `golden` / `differential`
   test labels → CPack TGZ+ZIP → **smoke-test the extracted package** using only shipped files.
2. **Reproducibility**: the compiler output (16 files: images + MLIR, `O0` and `O1`) is built
   *twice* with different working directory, `TZ`, `LC_ALL` and `PYTHONHASHSEED`, then compared
   byte-for-byte.
3. **Qualification gates** define "ready": stages passed, zero golden drift (only counts as
   evidence if the stage actually ran), reproducibility, package verified, artifacts present,
   time budget. Any failing gate → `NOT READY`.
4. **Triage** of every failing stage (below), **toolchain provenance** (version + SHA-256 of each
   tool used) and artifact hashes in `report.json`.
5. **Release bundle** (`--release` / button): artifacts, `SHA256SUMS` (verifiable with
   `sha256sum -c`), `manifest.json`, `RELEASE_NOTES.md` drafted from `git log` (grouped by
   conventional-commit type) plus the gate table. **Refused unless the verdict is `READY`.**

### The sandbox

| Control | `process` mode (default) | `docker` mode |
|---------|--------------------------|---------------|
| Environment | allow-list only; everything else dropped | per-stage `-e` only |
| Timeout | wall-clock, kills the **whole process tree** | same + `docker rm -f` |
| Output cap | yes (default 16 MiB) | yes |
| Cancel | cooperative flag, tree kill | same |
| Filesystem isolation | **no** (host paths visible) | only the project dir is mounted |
| Network isolation | **no** | `--network none` |

Be precise about what this means: `process` mode is **hygiene, not isolation**. Use `docker` mode
(`"sandbox": {"mode": "docker", "image": "…"}`) when you need an isolation boundary.

### The triage "agent"

A **deterministic rule engine** (`rmake-core/src/triage.rs`), not an LLM — chosen on purpose so
its output is reproducible, unit-tested and auditable. It reads logs (gcc/clang diagnostics, linker
errors, CMake/ninja/ctest, Python tracebacks, Rust errors, TCS compiler/golden/smoke messages,
timeouts, missing tools, disk/network/OOM), **separates symptoms from the probable root cause**
(e.g. ctest's "1 test failed" is a symptom of the golden mismatch printed above it) and suggests a
next step and a regression test. Its `Finding` shape is the contract an LLM-backed agent would also
need to satisfy; such output should go through the same gates as everything else.

### Demonstrated failure drills

All of these were run for real against a scratch copy of `tcs/`:

| Induced fault | Result |
|---------------|--------|
| One golden output value changed | `NOT READY`; triage names the model, the exact input vector and expected vs actual |
| Compiler regression (LCG constant) | unit stage fails; triage points at `test_lcg_is_pinned`; later stages skipped |
| Required tool missing | stage fails fast; triage: `missing-tool` |
| Hung stage (timeout 2 s) | process tree killed after ~2 s; triage: `timeout` |
| Corrupt golden file | `GOLDEN MISMATCH … unreadable-golden-file`, not a traceback |

### Honest limits

- The TCS "hardware" is a simulator; cycle counts are a model, not measurements.
- LLVM lowering is **not** implemented. The IR is MLIR-*style* text; it is parsed by real
  `mlir-opt` only when that tool is installed (`--allow-unregistered-dialect`, since `tcs.*` ops
  have no registered dialect). The emitted IR has **not yet been checked against a real
  `mlir-opt`** in the development environment (none installed); the CI job installs it on Linux
  and will tell you.
- Docker mode requires a running Docker daemon and an image containing the stages' tools; it is
  implemented but was **not exercised** in the development environment (no daemon available).
- Reproducibility covers the compiler's outputs. The Rust runtime binary and the archives are not
  claimed bit-reproducible (timestamps, absolute paths, toolchain differences).
- Windows `process` mode has no network or filesystem isolation.

---

## 🩺 Doctor: find the tools before anything runs

`rmake-ci doctor --project <dir>` reads the project's pipeline and checks this machine for
everything it needs: every stage's and reproducibility check's `requires`, plus the program each
stage actually runs (`ctest` and `cpack` count as CMake). It also lists the compiler toolchain it
finds: **GCC, Clang, LLVM tools (`llc`, `opt`, `lld`), and MLIR (`mlir-opt`, `mlir-translate`)**.
Without `--project` it only reports the toolchain.

```
REQUIRED by this project
  [ok     ] cmake           4.0.3        (needs >= 3.20)  needed by: build, configure, golden, ...
  [MISSING] ninja           -            needed by: configure
             to fix: winget install Ninja-build.Ninja
  [PROBLEM] python          -            needed by: configure, repro:images, smoke
             found on PATH but it does not run (on Windows 'python' is often the Microsoft Store stub)
COMPILER TOOLCHAIN on this machine (GCC, Clang/LLVM, MLIR)
  MLIR tools present: no (the MLIR stage will be skipped)
DOCTOR: NOT READY - 2 problem(s)
```

What it catches that a plain `which` does not: a tool that is on `PATH` but **does not run** (the
Windows Store `python` stub), a version **older than the project's `min_versions`**, and a stage
that runs `python` literally on a Linux box that only has `python3`. Exit `0` ready, `1` not.
Install commands are suggestions for the matching OS (`winget`, `apt`, `dnf`); **doctor never
installs anything**. MLIR/LLVM tools are optional: without `mlir-opt` the MLIR stage is skipped, not
failed. Set minimums in the pipeline file, e.g. `"min_versions": { "cmake": "3.20" }`.

---

## 🛫 Preflight: catch it before it reaches the pipeline

`rmake-ci preflight` runs the **fast subset** of the pipeline on your working tree (default:
configure → build → unit → golden) and applies the gates that subset can decide. Run it by hand,
or install it as a `pre-push` hook. If it fails, an **optional AI agent** may propose a fix. The
agent is treated as *untrusted input*: its patch is only ever a proposal until it has been
verified and you approve it.

```bash
rmake-ci preflight --project tcs                 # fast checks, exit 0 only if everything passes
rmake-ci preflight --project tcs --agent         # on failure, ask the configured agent for fixes
rmake-ci preflight-apply --project tcs           # YOU approve: apply the recommended verified fix
rmake-ci preflight-apply --project tcs --option 2   # ...or another option you prefer
rmake-ci install-hook --project .                # git pre-push hook (never overwrites a foreign hook without --force)
```

Exit codes: `0` passed, `1` failed, `2` usage/config error, **`3` failed but a verified fix is
ready for you to review** (the pre-push hook still blocks on `3`).

### Several fixes, one recommended, you decide

With `preflight.candidates: N` (default 1, at most `max_attempts`), the engine keeps asking until it
holds N **different verified** fixes, then ranks them. Fixes that leave identical files are
dropped. The order is: fewest changed lines, then fewest files, then fewest creations or
deletions, so the one that is easiest to review comes first and is marked **RECOMMENDED**, with the
reason printed beside every option:

```
PREFLIGHT: failed, but 2 VERIFIED fixes are ready (best first)
  option 1  <- RECOMMENDED
    summary : restore the LCG multiplier
    ranking : recommended: the smallest of 2 verified fixes (2 changed line(s) in 1 file(s)), ...
  option 2
    summary : restore the multiplier and document it
    ranking : also verified, but larger than the recommended one (3 ...)
  Nothing has been changed in your project. ...
```

"Best" here means *smallest and simplest to review among fixes that already passed every check*.
It does not mean the model is right about what you intended; that is why applying is always a
separate, explicit step, and why doing nothing is always an option.

### How a proposal is verified

1. The agent gets a `request.json` (failing stage, triage findings, your uncommitted diff, the
   likely files; secrets-like paths excluded) and must write a `response.json` with a unified diff.
2. The patch is inspected with `git apply --numstat/--summary` and **refused** if it touches a
   protected path (`.rmake/`, `.git/`, `.github/`, the pipeline file, plus your `preflight.protected`
   globs, e.g. `tests/**` and `golden/**`), changes modes, renames, adds binaries or symlinks,
   deletes files (unless `allow_delete`), or exceeds `max_files` / `max_changed_lines`.
3. It is applied to a **scratch copy**, where the same stages and gates run again. A patch that
   makes the suite run **fewer tests** is refused (deleting a failing test is not a fix).
4. If the agent edited your real working tree directly, that is detected, undone and the attempt
   refused.
5. A verified proposal stores the exact verified bytes. `preflight-apply` re-checks that your tree
   is unchanged since the run, that the files are still unprotected and that their hashes match,
   then copies those bytes. Nothing is applied without that explicit command.

### Plugging in an agent

`preflight.agent.command` in `rmake.pipeline.json` is any program (argv, no shell) that takes
`{request}` and `{response}` file paths (`{src}` is also available). Schemas:
`rmake.agent.request/1` and `rmake.agent.response/1` (`summary`, `rationale`, `patch`). The agent
runs with a clean environment plus the variables you list in `env_passthrough`. No agent is
configured by default, and `auto: false` means it only runs with `--agent`.

`tcs/tools/agent_openai.py` is a reference adapter for any OpenAI-compatible
`/chat/completions` endpoint (Ollama, llama.cpp, vLLM, a hosted API). It asks the model for full
replacement files and computes the diff itself.

| Variable | Meaning |
|----------|---------|
| `RMAKE_AGENT_MODEL` | model name (required) |
| `RMAKE_AGENT_URL` | default `http://127.0.0.1:11434/v1` (local Ollama) |
| `RMAKE_AGENT_KEY` | bearer token, if the endpoint needs one |
| `RMAKE_AGENT_TIMEOUT` | seconds, default 150 |
| `RMAKE_AGENT_ALLOW_REMOTE=1` | required to talk to a non-loopback host |

> **Data egress.** With a hosted model, the failing log, your uncommitted diff and up to 8 source
> files leave your machine. The adapter refuses non-loopback hosts unless you opt in. For a
> proprietary compiler, prefer a local model.

### Verified, and what is not

- Tested for real: the full flow on a scratch copy of `tcs/` (injected compiler bug → failing unit
  stage → agent proposal → verified in scratch → approved → pipeline green), a blocked `git push`
  with the hook, and 14 end-to-end tests with scripted agents (bad fixes, protected files, a
  tampering agent, fewer tests, crashing / garbage output, stale tree, altered verified bytes,
  several fixes ranked and de-duplicated, choosing a non-recommended option, an agent with no
  alternative). Disabling each of the three key guardrails makes its test fail.
- **Not tested:** the quality of fixes from a real model (the adapter was exercised against a fake
  server), and any real third-party compiler. Wiring a real compiler means writing the
  `configure`/`build` stage commands for its CLI; preflight itself is compiler-agnostic.
- Agents run in `process` mode, **not isolated**: an agent command could write outside the project.
  Only run agents you trust with that. Docker mode is not used for agents because they need network.
- The hook checks the **working tree** at push time, not every commit being pushed, and
  `git push --no-verify` bypasses it. The real gate is still the CI pipeline.
- The hook fails open (with a warning) if `rmake-ci` is not on `PATH`; set
  `RMAKE_PREFLIGHT_STRICT=1` to make it block instead.
- Preflight has no UI panel yet; it is CLI-only.

---

## 🔒 Security Model

RMake treats the **toolchain as an attack surface**:

1. **Fingerprinting** — detected compiler binaries are hashed (SHA-256) and labeled for
   baseline comparison (supply-chain awareness).
2. **Sandboxing** — builds run under configurable policy: timeouts, resource limits, and
   mock/network-isolated paths in demo mode (`sandbox.rs`).
3. **Flag auditing** — the build graph highlights risky options (e.g. `-fno-stack-protector`,
   `-O0`, missing PIE) so they are visible before release.

Hardening and policy enforcement will keep expanding with real CI and enterprise workflows.

---

## 🏷️ Releases and repository control

Releases are deliberate, owner-only and never automatic.

**Cutting a release** (from `main`, as the repository owner). First, always:

1. bump the version in `package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` and
   `rmake-core/Cargo.toml`, and push that to `main`.

Then start it either way:

- **From the browser (the visible control).** GitHub → **Actions** → **Release** → **Run
  workflow**, branch `main`, type the version (`0.2.0`, or `0.2.0-rc1` for a pre-release). No tag
  has to exist. This button appears only once `release.yml` is on the default branch.
- **From a terminal.** `git tag v0.2.0` then `git push origin v0.2.0`.

`.github/workflows/release.yml` then runs, in order:

1. **Authorize**: refuses anyone but the repo owner, a version that does not match all four
   version files, a commit that is not on `main`, and (browser start) a version whose tag already
   exists.
2. **Qualification gate**: the TCS pipeline must say `READY` (deterministic engine and triage, no
   model decides this). A `NOT READY` stops the release.
3. **Build and test on Windows and Linux**: `rmake-core` tests, then `rmake-ci` for Windows x86_64
   and Linux x86_64, and the **desktop app** (Windows NSIS/MSI and a portable `.exe`, Linux
   AppImage/deb). There is no macOS build.
4. **USB kit** (below) and `SHA256SUMS`.
5. A **draft** release. Nothing is public until you open **Releases** and click **Publish
   release**. Tags containing `-` (e.g. `v0.2.0-rc1`) are marked pre-release. A draft is visible
   only to people with write access, and the **Releases** box on the repository home page keeps
   saying "No releases published" until you publish. When started from the browser, the tag
   does not exist until you click Publish, so it is created by you, not by the workflow.

> **Verified vs not.** Verified locally: the `rmake-ci` release build, the Windows desktop build
> (NSIS installer 2.2 MB, portable exe launches), the USB kit scripts, and the YAML of every
> workflow. **Not yet run on GitHub**: the whole `release.yml`, and in particular the Linux
> AppImage and the MSI, which cannot be built on this Windows machine.
> Expect to fix small things on the first run; run it with version `0.1.1-rc1` to try it safely
> (it stays a draft). The new browser start and its tag logic were tested only as a script here. **No binary is code-signed**, so Windows SmartScreen will warn. Signing needs a
> code-signing certificate.

### 🔌 USB kit: detect, fix, package on a customer's machine

Each release includes `rmake-usb-kit-<tag>.zip`. Unzip it onto a USB stick, then on the customer's
machine run the launcher for that system (nothing is installed; a temporary copy runs and is
removed):

| System | Launcher |
|--------|----------|
| Windows | `RMake-Windows.cmd` (double-click for a menu, or `RMake-Windows.cmd check D:\project`) |
| Linux x86_64 | `sh RMake-Linux.sh check ~/project` |

| Action | What it does | Changes the customer's files? |
|--------|--------------|-------------------------------|
| `doctor` | detect the tools this machine has and the project needs, with how to install gaps | no |
| `scan` | list compilers and toolchains found | no |
| `check` | **doctor first** (stops if something is missing), then the fast pipeline subset | no (writes `.rmake/` reports) |
| `fix` | check; on failure, AI **options** verified in a scratch copy, ranked, one recommended; you pick one or none | only if you pick one |
| `apply` | apply a verified fix you already reviewed: `apply <project> --option N` | **yes**, only the verified files |
| `package` | doctor, then the full pipeline and release bundle (only if `READY`) | no (writes `.rmake/dist`) |

In `fix`, after the options are printed you are asked `Apply which option?`. A number applies that
one and re-checks the real project; **Enter applies nothing** (the default, and also what happens
when there is no keyboard). The exit code is `3` while a verified fix is waiting.

Every run's log is saved to `reports/` on the stick. The launchers check the binaries against
`SHA256SUMS` (this catches a corrupted copy, not a tampered stick; compare with the release page
for that), and cope with exFAT/FAT sticks that lose the executable bit.

Be realistic about what runs there: the customer's machine must already have the tools the
project's pipeline uses; the kit does not bring them, but `doctor` finds out what is missing in
seconds and prints the install command (it never installs by itself). **`fix` needs an AI agent
reachable from that machine.** Customer sites are often offline and often forbid sending code
out, so use a local model, or skip `fix` and just use `check` and `package`.
Pipeline stages run as ordinary processes there, not in a sandbox.

### 🤖 AI in CI

The qualification gate is deterministic on purpose. Optionally, when the TCS pipeline fails in
CI, a model can **propose** a fix. This is off unless you set the repository variable
`RMAKE_AGENT_MODEL` (and optionally `RMAKE_AGENT_URL`, plus the secret `RMAKE_AGENT_KEY`). The
proposal goes through the same guardrails as `preflight`, is re-verified in a scratch copy, and
appears **only in the job summary**: nothing is committed, pushed or merged. It does not run for
pull requests from forks. With a hosted model, the failing log, diff and source files leave
GitHub's runner for that service. This step has not been run against a real model.

**Only the owner commits.** Three layers, because each alone is weak:

| Layer | What it does | Strength |
|-------|--------------|----------|
| `.githooks/` (`git config core.hooksPath .githooks`) | Blocks a commit unless author **and** committer are `rabbittrix@hotmail.com`; blocks `Co-authored-by:` trailers (Cursor adds one when an agent runs `git commit`) | Local, bypassable with `--no-verify` |
| `ci.yml` `owner-only` job | Fails any direct push to `main` by someone other than the owner | Detects after the fact |
| `.github/rulesets/*.json` | Blocks deleting or force-pushing `main`, requires an owner-reviewed PR, and restricts creating, moving or deleting `v*` tags to repo admins | **Enforced by GitHub**, but you must import them once |

Import the rulesets in **GitHub → Settings → Rules → Rulesets → New ruleset → Import a ruleset**,
and don't add collaborators with write access. Contributors keep using fork + pull request;
`CODEOWNERS` makes you the required reviewer.

---

## 🛣️ Roadmap

| Phase | Items |
|-------|--------|
| **Now** | Dashboard, compiler manager (probe any compiler), graph, profiler, include/binary analyzers, flag comparator, **release & validation pipeline** (sandbox, reproducibility, gates, release bundle, triage), TCS sample stack, headless `rmake-ci`, CI workflow, **CMake Commands** reference + runner, **preflight** (`rmake-ci preflight`, git hook, guard-railed pluggable AI fix agent) |
| **Next** | LLVM lowering for TCS, LLM-backed triage / release-note agent behind the same gates, signed hash registry for compilers, live compile timings, include graph from real scans |
| **Later** | ELF/Mach-O via `object`/`goblin`, `compile_commands` watcher, GitHub/GitLab CI reporters, Nix/DevShell checks, plugin API |

---

## 🤝 Contributing

Contributions are welcome for **educational, personal, and open-source community** use.

For **commercial deployment or enterprise integration**, see [NOTICE](./NOTICE) — Apache 2.0
applies, but commercial use requires **explicit written authorization** from the author.

### Fork → branch → commit → PR

```bash
# 1. Fork the upstream repo on GitHub (web UI), then clone your fork
git clone https://github.com/<your-user>/RMake.git
cd RMake
git remote add upstream https://github.com/<upstream-org>/RMake.git

# 2. Branch from main
git checkout main
git pull upstream main
git checkout -b feature/your-idea

# 3. Develop & verify
npm install
npm run build
cargo check --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path rmake-core/Cargo.toml   # 33 tests

# 4. Commit
git add -A
git commit -m "Describe your change clearly"

# 5. Push and open a PR against upstream main
git push -u origin feature/your-idea
# Open a Pull Request on GitHub: your-fork → upstream main
```

Replace `feature/your-idea` with a short slug (e.g. `feature/include-analyzer-fixes`).

**Checks before PR:** `npm run build`, `cargo check`, `cargo test` (rmake-core), screenshots for UI changes, no secrets in the diff.

---

## 📜 License

Licensed under the **Apache License, Version 2.0**.

> **Restriction:** While the codebase is provided under Apache 2.0 for **educational, personal, and open-source community** use, any **commercial deployment**, **enterprise integration**, or **alteration for proprietary systems** requires **explicit written authorization** from the author.

See [LICENSE](./LICENSE) and [NOTICE](./NOTICE) for full terms.

**Enterprise licensing & sponsorship:** [rabbittrix@hotmail.com](mailto:rabbittrix@hotmail.com)

---

## 👤 Author

**Roberto de Souza**  
📧 [rabbittrix@hotmail.com](mailto:rabbittrix@hotmail.com)

Breaking the “CMake as IDE” barrier, one build at a time. 🇵🇹

---

<div align="center">

Built with Rust 🦀 · Tauri 🐉 · React ⚛️ · and ❤️

*Made possible because somebody got tired of `cmake --build .` being a black box.*

<br/>

Copyright © 2026 Roberto de Souza

</div>
