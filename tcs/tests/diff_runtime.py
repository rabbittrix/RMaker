"""Differential test: Rust runtime (tcsrt) vs the Python reference interpreter.

Every model, both optimisation levels, extreme + seeded random vectors; output
AND simulated cycles must match exactly.
"""

import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

import _common as c
from tcs_sdk import parse_image, run_reference
from tcsc import compile_source


def main() -> int:
    runtime = os.environ.get("TCSRT")
    if not runtime or not Path(runtime).exists():
        print("diff_runtime: TCSRT is not set or the runtime is not built", file=sys.stderr)
        return 2
    checked = failures = 0
    with tempfile.TemporaryDirectory() as tmp:
        for name in c.MODEL_NAMES:
            for opt in ("O0", "O1"):
                raw = compile_source(c.model_source(name), opt)
                img = parse_image(raw)
                path = Path(tmp) / f"{name}.{opt}.tcsimg"
                path.write_bytes(raw)
                for vec in c.vectors(c.input_width(img), seed=2026, count=40):
                    proc = subprocess.run(
                        [runtime, "run", str(path), "--input", ",".join(map(str, vec))],
                        capture_output=True, text=True, timeout=30,
                    )
                    checked += 1
                    if proc.returncode != 0:
                        failures += 1
                        print(f"MISMATCH model={name} opt={opt} runtime-exit={proc.returncode} {proc.stderr.strip()}")
                        continue
                    got = json.loads(proc.stdout)
                    want = run_reference(img, vec)
                    if (got["output"], got["cycles"], got["instructions"]) != (
                        want["output"], want["cycles"], want["instructions"],
                    ):
                        failures += 1
                        print(f"MISMATCH model={name} opt={opt} input={vec} runtime={got} reference={want}")
                    if got["image_id"] != img.image_id:
                        failures += 1
                        print(f"MISMATCH model={name} opt={opt} image_id runtime={got['image_id']} sdk={img.image_id}")
    print(f"diff_runtime: {checked} executions, {failures} mismatches")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
