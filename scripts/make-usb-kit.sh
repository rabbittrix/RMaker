#!/bin/sh
# Assemble the RMake USB kit (Windows x86_64 + Linux x86_64).
#   make-usb-kit.sh <tag> <bin-root> <out-dir>
# <bin-root> must contain:
#   windows-x86_64/rmake-ci.exe   linux-x86_64/rmake-ci
set -eu
tag=${1:?tag}; bins=${2:?bin-root}; out=${3:?out-dir}
repo=$(cd "$(dirname "$0")/.." && pwd)

for f in windows-x86_64/rmake-ci.exe linux-x86_64/rmake-ci; do
  [ -f "$bins/$f" ] || { echo "missing $bins/$f" >&2; exit 1; }
done

kit="$out/rmake-usb-kit-$tag"
rm -rf "$kit"; mkdir -p "$kit/bin"
for d in windows-x86_64 linux-x86_64; do
  mkdir -p "$kit/bin/$d"; cp "$bins/$d"/rmake-ci* "$kit/bin/$d/"
done
chmod +x "$kit/bin/linux-x86_64/rmake-ci"

cp "$repo/scripts/usb-kit/"* "$kit/"
# Shell launchers must be LF even if this checkout has CRLF (Windows autocrlf).
for f in rmake-unix.sh RMake-Linux.sh; do
  tr -d '\r' < "$kit/$f" > "$kit/$f.tmp" && mv "$kit/$f.tmp" "$kit/$f"
done
cp "$repo/LICENSE" "$repo/NOTICE" "$kit/"
chmod +x "$kit/RMake-Linux.sh" "$kit/rmake-unix.sh"
printf '%s\n' "$tag" > "$kit/VERSION"

( cd "$kit"
  if command -v sha256sum >/dev/null 2>&1; then h="sha256sum"; else h="shasum -a 256"; fi
  # "hash  path" (two spaces, no binary-mode '*'), the format the launchers parse.
  $h bin/windows-x86_64/rmake-ci.exe bin/linux-x86_64/rmake-ci | sed 's/ \*/  /' > SHA256SUMS )
echo "$kit"
