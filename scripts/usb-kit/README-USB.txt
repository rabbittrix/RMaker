RMake USB kit  (Windows x86_64 and Linux x86_64)
================================================

Copy this folder to a USB stick. On the customer's machine, run the launcher for that system.
Nothing is installed. The tool is copied to a temporary folder, run, and removed afterwards.

  Windows : double-click RMake-Windows.cmd           (or: RMake-Windows.cmd check D:\project)
  Linux   : sh RMake-Linux.sh                         (or: sh RMake-Linux.sh check ~/project)

There is no macOS build.

Actions
  doctor   Detect the tools this machine has and the project needs (cmake, ninja, python,
           Rust, GCC, Clang/LLVM, MLIR...). Anything missing or too old is listed with the
           command to install it. It never installs anything by itself.
  scan     List the compilers and toolchains found.
  check    Fast checks on a project. Runs doctor first and stops if something is missing.
           Read-only; no AI; your files are not changed.
  fix      Runs check; if it fails, asks the configured AI agent for fixes. Each proposal is
           verified in a scratch copy (same stages and gates, same number of tests) before you
           see it. You get the verified options ranked best first (smallest change first), with
           the recommended one marked. YOU choose which to apply, or none. Press Enter to apply
           nothing. After applying, the project is re-checked.
  apply    Apply a verified fix you already reviewed:  apply <project> --option N
  package  Full pipeline + release bundle, created only if every gate says READY.

Logs of every run are written to the "reports" folder on the stick.

Requirements on the customer's machine
  * The project needs an rmake.pipeline.json (doctor and scan work without one).
  * The tools its pipeline uses must be installed there. The kit does not bring them; doctor
    tells you which are missing and how to get them.
  * "fix" needs an AI agent configured in the project's rmake.pipeline.json and reachable from
    this machine. With no agent it reports the failure and its probable cause. If the agent is a
    hosted model, the failing log, the uncommitted diff and up to 8 source files are sent to
    that service. Get the customer's permission first. A local model avoids that.

Known limits
  * Unsigned binaries: Windows SmartScreen may warn. Verify the checksums from the GitHub
    release page before running on a customer machine.
  * The checksum check against SHA256SUMS on the stick only detects a corrupted copy.
  * Linux build is x86_64 only. The Windows build is x86_64 (runs on ARM via emulation).
  * Sticks formatted exFAT/FAT lose the executable bit; the launchers cope with that (use `sh`)
    and run a temporary copy.
  * Pipeline stages run as normal processes on the customer's machine, not in a sandbox.
  * The AI proposes; it can be wrong. Verification catches fixes that break the pipeline or
    hide failures by running fewer tests, but it cannot prove a fix is what the customer wants.
