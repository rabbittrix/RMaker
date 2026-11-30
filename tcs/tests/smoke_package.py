"""Smoke-test the *shipped* package: extract the archive and use only installed files.

This is the "can a developer install and use it?" gate - it deliberately does
not import anything from the source tree.
"""

import argparse
import json
import os
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path


def run(cmd, **kw):
    return subprocess.run(cmd, capture_output=True, text=True, timeout=120, **kw)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--archive-dir", required=True, type=Path)
    ap.add_argument("--expect-version", required=True)
    args = ap.parse_args()

    archives = sorted(args.archive_dir.glob("tcs-toolchain-*.tar.gz"))
    if not archives:
        print(f"SMOKE FAIL: no tcs-toolchain-*.tar.gz in {args.archive_dir}")
        return 1
    ext = ".cmd" if os.name == "nt" else ""
    exe = ".exe" if os.name == "nt" else ""
    failures = []

    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp) / "install"
        with tarfile.open(archives[0]) as tar:
            if hasattr(tarfile, "data_filter"):
                tar.extractall(root, filter="data")
            else:  # Python < 3.12 without the backport
                tar.extractall(root)
        print(f"smoke: extracted {archives[0].name}")
        for rel in ("bin/tcsrt" + exe, "bin/tcsc" + ext, "bin/tcs" + ext,
                    "lib/python/tcsc/__init__.py", "lib/python/tcs_sdk/__init__.py",
                    "share/tcs/VERSION", "share/tcs/LICENSE", "share/tcs/NOTICE",
                    "share/tcs/models/tiny_mlp.tcsm", "share/tcs/golden/tiny_mlp.json"):
            if not (root / rel).exists():
                failures.append(f"missing file in package: {rel}")
        if failures:
            print("\n".join("SMOKE FAIL: " + f for f in failures))
            return 1

        shipped_version = (root / "share/tcs/VERSION").read_text().strip()
        if shipped_version != args.expect_version:
            failures.append(f"VERSION in package is {shipped_version}, expected {args.expect_version}")

        tcsc, tcs, tcsrt = root / ("bin/tcsc" + ext), root / ("bin/tcs" + ext), root / ("bin/tcsrt" + exe)
        out = run([str(tcsc), "--version"])
        if out.returncode or args.expect_version not in out.stdout:
            failures.append(f"tcsc --version -> {out.stdout.strip()!r} {out.stderr.strip()}")
        out = run([str(tcsrt), "--version"])
        if out.returncode or args.expect_version not in out.stdout:
            failures.append(f"tcsrt --version -> {out.stdout.strip()!r}")

        model = root / "share/tcs/models/tiny_mlp.tcsm"
        image = Path(tmp) / "tiny_mlp.tcsimg"
        out = run([str(tcsc), "compile", str(model), "-o", str(image)])
        if out.returncode:
            failures.append(f"installed tcsc failed: {out.stderr.strip()}")
        else:
            golden = json.loads((root / "share/tcs/golden/tiny_mlp.json").read_text())
            verify = run([str(tcsrt), "verify", str(image)])
            if golden["image_id"] not in verify.stdout:
                failures.append(f"installed compiler produced a different image id: {verify.stdout.strip()}")
            sdk = run([str(tcs), "verify", str(image)])
            if sdk.returncode or golden["image_id"] not in sdk.stdout:
                failures.append(f"installed SDK verify failed: {sdk.stdout.strip()} {sdk.stderr.strip()}")
            for case in golden["cases"]:
                got = run([str(tcsrt), "run", str(image), "--input", ",".join(map(str, case["input"]))])
                data = json.loads(got.stdout) if got.returncode == 0 else {}
                if data.get("output") != case["output"] or data.get("cycles") != case["cycles"]:
                    failures.append(f"installed runtime output differs from golden for {case['input']}")

    if failures:
        print("\n".join("SMOKE FAIL: " + f for f in failures))
        return 1
    print(f"SMOKE OK: package {archives[0].name} installs, compiles and runs bit-exact")
    return 0


if __name__ == "__main__":
    sys.exit(main())
