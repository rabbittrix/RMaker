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

[![License](https://img.shields.io/badge/License-Apache%202.0%20(Restricted)-bc13fe?style=for-the-badge)](./LICENSE) [![Rust](https://img.shields.io/badge/Rust-1.75%2B-00f3ff?style=for-the-badge&logo=rust&logoColor=white)](https://www.rust-lang.org/) [![Tauri](https://img.shields.io/badge/Tauri-2.x-00f3ff?style=for-the-badge&logo=tauri&logoColor=white)](https://tauri.app/) [![React](https://img.shields.io/badge/React-TypeScript-61dafb?style=for-the-badge&logo=react&logoColor=white)](https://react.dev/) [![Status](https://img.shields.io/badge/Status-MVP-green?style=for-the-badge)](#-roadmap) [![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-gray?style=for-the-badge)](https://tauri.app/)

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
| A/B compiler flag comparison | ❌ | ❌ | 🛣️ [Roadmap](#-roadmap) |

> **Bottom line:** CMake *generates* builds. RMake *validates, profiles, and visualizes* them.

---

## ✨ Features

### 📊 Dashboard
Build telemetry, compiler status, warnings, success rate, live log stream, and quick navigation
into analyzers. Demo scenarios when mock mode is on.

### 🔧 Compiler Manager
Scans `PATH` for `gcc`, `clang`, and `rustc`. Shows version, path, **SHA-256 hash**, and
security badge (`verified` / `unknown` / `tampered`).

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

### 🧪 Regression Tests
Suite list, sandbox policy, history chart, pass/fail/skip, and streamed logs (mock UI wired for
desktop events).

### ⚙️ Settings
Theme, language, default compiler, sandbox limits, webhook placeholders, import/export JSON.
**Demo / mock mode** for presentations and CI smoke tests without a full toolchain.

### 🛣️ Coming soon
- **Flag Comparator (A/B)** — side-by-side flags, time, size, warnings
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
    end

    DASH & CM & BG & BP & IA & BSA & RT & SET --> CMD
    BP & IA & BSA & SET --> DLG
    CMD --> CMDS & SBX & PAR
    SBX --> EVT
    EVT --> DASH & RT
```

### Tauri commands (today)

| Command | Role |
|---------|------|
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
│       ├── RegressionTests.tsx
│       └── Settings.tsx
└── src-tauri/
    └── src/
        ├── main.rs
        ├── lib.rs
        ├── commands.rs             # compilers, builds, write_text_file
        ├── sandbox.rs              # sandboxed / mock execution
        └── parser.rs               # compile_commands → graph
```

---

## 🔒 Security Model

RMake treats the **toolchain as an attack surface**:

1. **Fingerprinting** — detected compiler binaries are hashed (SHA-256) and labeled for
   baseline comparison (supply-chain awareness).
2. **Sandboxing** — builds run under configurable policy: timeouts, resource limits, and
   mock/network-isolated paths in demo mode (`sandbox.rs`).
3. **Flag auditing** — the build graph highlights risky options (e.g. `-fno-stack-protector`,
   `-O0`, missing PIE) so they are visible before release.

This is an MVP: hardening and policy enforcement will expand with real CI and enterprise
workflows.

---

## 🛣️ Roadmap

| Phase | Items |
|-------|--------|
| **Now (MVP)** | Dashboard, compilers, graph, profiler, include/binary analyzers, regression UI, settings, mock mode |
| **Next** | Flag Comparator, live compile timings, include graph from real scans |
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

# 4. Commit
git add -A
git commit -m "Describe your change clearly"

# 5. Push and open a PR against upstream main
git push -u origin feature/your-idea
# Open a Pull Request on GitHub: your-fork → upstream main
```

Replace `feature/your-idea` with a short slug (e.g. `feature/include-analyzer-fixes`).

**Checks before PR:** `npm run build`, `cargo check`, screenshots for UI changes, no secrets in the diff.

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