#!/bin/sh
# RMake USB kit launcher for Linux (x86_64).
#   sh RMake-Linux.sh [doctor|scan|check|fix|apply|package] [project-dir] [extra rmake-ci args]
#
#   doctor   detect the tools this machine has and the project needs, with how to install gaps
#   scan     list compilers/toolchains found
#   check    fast checks (doctor runs first). Read-only, no AI
#   fix      checks, then AI fix OPTIONS; you choose which to apply, if any
#   apply    apply a verified fix you already reviewed (add: --option N)
#   package  full pipeline + release bundle (only if READY)
set -u

HERE=$(cd "$(dirname "$0")" && pwd)
os=$(uname -s)
arch=$(uname -m)

if [ -n "${RMAKE_KIT_PLATFORM:-}" ]; then
  dir=$RMAKE_KIT_PLATFORM            # test override
else
  case "$os" in
    Linux)
      case "$arch" in
        x86_64|amd64) dir=linux-x86_64 ;;
        *) echo "This kit has no Linux build for '$arch' (only x86_64)." >&2; exit 2 ;;
      esac ;;
    *) echo "Unsupported system '$os'. This kit supports Linux x86_64 (use RMake-Windows.cmd on Windows)." >&2; exit 2 ;;
  esac
fi
rel="bin/$dir/rmake-ci"
src="$HERE/$rel"
[ -f "$src" ] || { echo "Missing $rel in this kit." >&2; exit 2; }

# Integrity: catches a corrupted copy. It does NOT protect against someone replacing both
# the binary and SHA256SUMS on the stick; verify the release checksums on GitHub for that.
if [ -f "$HERE/SHA256SUMS" ]; then
  want=$(grep -F -- "$rel" "$HERE/SHA256SUMS" | awk '{print $1}' | head -n1)
  [ -n "$want" ] || { echo "SHA256SUMS has no entry for $rel. The kit is incomplete." >&2; exit 2; }
  if command -v sha256sum >/dev/null 2>&1; then got=$(sha256sum "$src" | awk '{print $1}')
  else got=$(shasum -a 256 "$src" | awk '{print $1}'); fi
  if [ "$want" != "$got" ]; then echo "Checksum mismatch for $rel. The kit is corrupted." >&2; exit 2; fi
fi

action=${1:-menu}
[ $# -gt 0 ] && shift
if [ "$action" = "menu" ]; then
  echo
  echo "RMake USB kit"
  echo "  1) doctor   detect the tools this machine has / the project needs"
  echo "  2) scan     list compilers and toolchains found"
  echo "  3) check    fast checks on a project (read-only)"
  echo "  4) fix      checks + AI fix options; you choose what to apply"
  echo "  5) package  full pipeline + release bundle"
  printf "Choose 1-5: "; read -r pick
  case "$pick" in 1) action=doctor;; 2) action=scan;; 3) action=check;; 4) action=fix;; 5) action=package;;
    *) echo "Nothing chosen."; exit 2;; esac
fi

case "$action" in doctor|scan|check|fix|apply|package) ;;
  *) echo "Unknown action '$action'. Use: doctor, scan, check, fix, apply, package." >&2; exit 2 ;;
esac

needs_project=0
case "$action" in check|fix|apply|package) needs_project=1 ;; esac

project=""
# A leading --flag is an rmake-ci option, not a folder.
if [ $# -gt 0 ]; then case "$1" in --*) ;; *) project=$1; shift ;; esac; fi
if [ "$needs_project" = 1 ] && [ -z "$project" ]; then
  printf "Project folder (Enter = current folder): "; read -r project
  [ -n "$project" ] || project=$(pwd)
fi
if [ -n "$project" ]; then
  [ -d "$project" ] || { echo "Not a folder: $project" >&2; exit 2; }
  project=$(cd "$project" && pwd)
  if [ "$needs_project" = 1 ] && [ "$action" != "apply" ] && [ ! -f "$project/rmake.pipeline.json" ]; then
    echo "No rmake.pipeline.json in $project. This project has not been set up for RMake." >&2
    exit 2
  fi
fi

work=$(mktemp -d 2>/dev/null || mktemp -d -t rmake) || { echo "Cannot create a temp folder." >&2; exit 2; }
trap 'rm -rf "$work"' EXIT INT TERM
# Run a temp copy: USB sticks formatted exFAT/FAT lose the executable bit or are mounted noexec.
cp "$src" "$work/rmake-ci" && chmod +x "$work/rmake-ci" || { echo "Cannot prepare the binary." >&2; exit 2; }

log=""
if mkdir -p "$HERE/reports" 2>/dev/null && [ -w "$HERE/reports" ]; then
  log="$HERE/reports/$(date +%Y%m%d-%H%M%S)-$(hostname)-$action.txt"
fi

rc=0
# Run rmake-ci, show and log its output, keep its real exit code in $rc.
# POSIX sh has no pipefail: carry the code through a file so `tee` cannot hide it.
run_ci() {
  if [ -n "$log" ]; then
    ( "$work/rmake-ci" "$@"; echo $? > "$work/rc" ) 2>&1 | tee -a "$log"
    rc=$(cat "$work/rc" 2>/dev/null || echo 2)
  else
    "$work/rmake-ci" "$@"; rc=$?
  fi
}

# Always look at the machine first: what is missing is cheaper to hear now than as a mid-pipeline failure.
case "$action" in check|fix|package)
  run_ci doctor --project "$project"
  if [ "$rc" -ne 0 ]; then
    echo
    echo 'Stopped: this machine is missing something the project needs (see "to fix" above).'
    echo 'Nothing was installed or changed. Install what you agree to, then run this again.'
    exit "$rc"
  fi ;;
esac

case "$action" in
  doctor)  if [ -n "$project" ]; then run_ci doctor --project "$project" "$@"; else run_ci doctor "$@"; fi ;;
  scan)    run_ci scan "$@" ;;
  check)   run_ci preflight --project "$project" --no-agent "$@" ;;
  apply)   run_ci preflight-apply --project "$project" "$@" ;;
  package) run_ci run --project "$project" --release "$@" ;;
  fix)
    run_ci preflight --project "$project" --agent "$@"
    if [ "$rc" -eq 3 ]; then
      # rmake-ci found one or more VERIFIED fixes and printed them, best first. Nothing is changed yet.
      answer=${RMAKE_KIT_ANSWER:-}      # lets a script pre-answer; normally unset, and we ask
      if [ -z "$answer" ] && [ -t 0 ]; then
        echo
        printf 'Apply which option? (a number to apply it, or just Enter to apply nothing): '
        read -r answer
      fi
      case "$answer" in
        ''|*[!0-9]*)
          echo
          echo 'Nothing was applied. To apply later:  sh RMake-Linux.sh apply <project> --option N' ;;
        *)
          run_ci preflight-apply --project "$project" --option "$answer"
          if [ "$rc" -eq 0 ]; then
            echo; echo 'Applied. Re-checking the real project to confirm...'
            run_ci preflight --project "$project" --no-agent
          fi ;;
      esac
    fi ;;
esac

[ -n "$log" ] && { echo; echo "Log saved to: $log"; }
exit "$rc"
