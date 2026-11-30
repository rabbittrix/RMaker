"""Golden-output harness.

A golden file pins, per model, the compiled image id and the runtime's exact
output + cycle count for a fixed set of input vectors. ``check`` fails with
``GOLDEN MISMATCH`` lines (parsed by RMake's triage agent); ``update``
regenerates expectations after an *intentional* change.
"""

from __future__ import annotations

import json
import subprocess
import zlib
from pathlib import Path

from .image import parse_image
from .reference import run_reference

DEFAULT_CASES = 6


def _compile(model_path: Path, opt: str) -> bytes:
    # Imported lazily: golden checks are the one place the SDK needs the compiler.
    from tcsc.image import compile_source

    return compile_source(model_path.read_text(encoding="utf-8"), opt, "image")


def _run_runtime(runtime: str, image_path: Path, vector: list) -> dict:
    proc = subprocess.run(
        [runtime, "run", str(image_path), "--input", ",".join(map(str, vector))],
        capture_output=True,
        text=True,
        timeout=60,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"tcsrt exited {proc.returncode}: {proc.stderr.strip()}")
    return json.loads(proc.stdout.strip().splitlines()[-1])


def _default_vectors(model: str, width: int) -> list:
    from tcsc.model import lcg_stream

    seed = zlib.crc32(model.encode("utf-8"))
    flat = lcg_stream(seed, -128, 127, width * DEFAULT_CASES)
    return [flat[i * width : (i + 1) * width] for i in range(DEFAULT_CASES)]


def _load_golden(path: Path) -> dict:
    """Read and structurally validate a golden file; raise ValueError with a short reason."""
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))  # tolerate a BOM from editors
    except (OSError, json.JSONDecodeError) as exc:
        raise ValueError(str(exc).splitlines()[0]) from exc
    if not isinstance(data, dict):
        raise ValueError("top level is not an object")
    for key in ("opt", "image_id", "cases"):
        if key not in data:
            raise ValueError(f"missing key '{key}'")
    if data["opt"] not in ("O0", "O1"):
        raise ValueError(f"unknown opt level {data['opt']!r}")
    if not isinstance(data["cases"], list) or not data["cases"]:
        raise ValueError("'cases' must be a non-empty list")
    for i, case in enumerate(data["cases"]):
        if not isinstance(case, dict) or not {"input", "output", "cycles"} <= case.keys():
            raise ValueError(f"case {i} lacks input/output/cycles")
    return data


def run_golden(
    models_dir: Path,
    golden_dir: Path,
    runtime: str,
    work_dir: Path,
    update: bool,
    only: str | None = None,
) -> int:
    models = sorted(models_dir.glob("*.tcsm"))
    if only:
        models = [m for m in models if m.stem == only]
    if not models:
        print(f"golden: no models found in {models_dir}" + (f" matching '{only}'" if only else ""))
        return 1
    golden_dir.mkdir(parents=True, exist_ok=True)
    work_dir.mkdir(parents=True, exist_ok=True)
    mismatches = cases_checked = 0

    for model_path in models:
        name = model_path.stem
        golden_path = golden_dir / f"{name}.json"
        existing = None
        if golden_path.exists():
            try:
                existing = _load_golden(golden_path)
            except ValueError as exc:
                if not update:
                    print(f"GOLDEN MISMATCH model={name} reason=unreadable-golden-file ({golden_path.name}: {exc})")
                    mismatches += 1
                    continue
                # update mode regenerates a broken file from scratch
        if existing is None and not update:
            print(f"GOLDEN MISMATCH model={name} reason=missing-golden-file ({golden_path.name})")
            mismatches += 1
            continue
        opt = existing["opt"] if existing else "O1"
        image_bytes = _compile(model_path, opt)
        img = parse_image(image_bytes)
        image_path = work_dir / f"{name}.tcsimg"
        image_path.write_bytes(image_bytes)
        width = img.buffer_sizes[img.input_buffer]
        vectors = (
            [c["input"] for c in existing["cases"]] if existing else _default_vectors(name, width)
        )

        results = []
        for vec in vectors:
            actual = _run_runtime(runtime, image_path, vec)
            ref = run_reference(img, vec)
            if (actual["output"], actual["cycles"]) != (ref["output"], ref["cycles"]):
                print(
                    f"GOLDEN MISMATCH model={name} reason=runtime-vs-reference "
                    f"input={vec} runtime={actual['output']}/{actual['cycles']} "
                    f"reference={ref['output']}/{ref['cycles']}"
                )
                mismatches += 1
            results.append({"input": vec, "output": actual["output"], "cycles": actual["cycles"]})

        if update:
            golden = {"model": name, "opt": opt, "image_id": img.image_id, "cases": results}
            golden_path.write_text(json.dumps(golden, indent=2) + "\n", encoding="utf-8", newline="\n")
            print(f"golden: updated {golden_path.name} ({len(results)} cases, image {img.image_id[:12]})")
            cases_checked += len(results)
            continue

        if existing["image_id"] != img.image_id:
            print(
                f"GOLDEN MISMATCH model={name} reason=image-id expected={existing['image_id']} "
                f"actual={img.image_id}"
            )
            mismatches += 1
        for want, got in zip(existing["cases"], results):
            cases_checked += 1
            if (want["output"], want["cycles"]) != (got["output"], got["cycles"]):
                print(
                    f"GOLDEN MISMATCH model={name} reason=output input={want['input']} "
                    f"expected={want['output']}/{want['cycles']} actual={got['output']}/{got['cycles']}"
                )
                mismatches += 1

    verb = "updated" if update else "checked"
    print(f"golden: {verb} {len(models)} models, {cases_checked} cases, {mismatches} mismatches")
    return 1 if mismatches else 0
