"""`tcs` developer CLI: inspect / verify / run / golden."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from . import __version__
from .golden import run_golden
from .image import ImageError, disassemble, parse_image
from .reference import run_reference


def _load(path: str):
    try:
        return parse_image(Path(path).read_bytes())
    except OSError as exc:
        print(f"tcs: error: cannot read {path}: {exc.strerror}", file=sys.stderr)
        raise SystemExit(2)
    except ImageError as exc:
        print(f"tcs: error: {path}: {exc}", file=sys.stderr)
        raise SystemExit(3)


def main(argv: list | None = None) -> int:
    p = argparse.ArgumentParser(prog="tcs", description="TCS SDK developer tool")
    p.add_argument("--version", action="version", version=f"tcs-sdk {__version__}")
    sub = p.add_subparsers(dest="command", required=True)

    s = sub.add_parser("inspect", help="print image metadata and disassembly")
    s.add_argument("image")
    s = sub.add_parser("verify", help="verify image integrity")
    s.add_argument("image")
    s = sub.add_parser("run", help="run an image on the Python reference interpreter")
    s.add_argument("image")
    s.add_argument("--input", required=True, help="comma-separated i8 values")
    g = sub.add_parser("golden", help="check or update golden outputs")
    g.add_argument("action", choices=["check", "update"])
    g.add_argument("--models", type=Path, required=True)
    g.add_argument("--golden", type=Path, required=True)
    g.add_argument("--runtime", required=True, help="path to the tcsrt binary")
    g.add_argument("--work", type=Path, required=True, help="scratch directory for images")
    g.add_argument("--only", help="restrict to a single model name")

    a = p.parse_args(argv)
    if a.command == "inspect":
        img = _load(a.image)
        print(json.dumps({"image_id": img.image_id, "meta": img.meta}, indent=2, sort_keys=True))
        print("\n".join(disassemble(img)))
        return 0
    if a.command == "verify":
        img = _load(a.image)
        print(f"ok image_id={img.image_id}")
        return 0
    if a.command == "run":
        img = _load(a.image)
        try:
            vec = [int(t) for t in a.input.split(",") if t.strip()]
            print(json.dumps(run_reference(img, vec)))
        except (ValueError, ImageError) as exc:
            print(f"tcs: error: {exc}", file=sys.stderr)
            return 4
        return 0
    return run_golden(a.models, a.golden, a.runtime, a.work, a.action == "update", a.only)


if __name__ == "__main__":
    sys.exit(main())
