"""tcsc command line interface."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from . import __version__
from .image import compile_source
from .ir import PIPELINES
from .model import TcsError


def main(argv: list | None = None) -> int:
    parser = argparse.ArgumentParser(prog="tcsc", description="TCS reference compiler")
    parser.add_argument("--version", action="version", version=f"tcsc {__version__}")
    sub = parser.add_subparsers(dest="command", required=True)
    comp = sub.add_parser("compile", help="compile a .tcsm model")
    comp.add_argument("model", type=Path)
    comp.add_argument("-o", "--output", required=True, help="output path, or '-' for stdout (mlir only)")
    comp.add_argument("--opt", default="O1", choices=sorted(PIPELINES))
    comp.add_argument("--emit", default="image", choices=["image", "mlir"])
    args = parser.parse_args(argv)

    try:
        source = args.model.read_text(encoding="utf-8")
    except OSError as exc:
        print(f"tcsc: error: cannot read {args.model}: {exc.strerror}", file=sys.stderr)
        return 2
    try:
        result = compile_source(source, args.opt, args.emit)
    except TcsError as exc:
        print(f"tcsc: error: {exc.format(str(args.model))}", file=sys.stderr)
        return 1

    if args.output == "-":
        if args.emit != "mlir":
            print("tcsc: error: binary images cannot be written to stdout", file=sys.stderr)
            return 2
        sys.stdout.write(result)
        return 0
    out = Path(args.output)
    out.parent.mkdir(parents=True, exist_ok=True)
    if isinstance(result, str):
        out.write_text(result, encoding="utf-8", newline="\n")
    else:
        out.write_bytes(result)
    return 0


if __name__ == "__main__":
    sys.exit(main())
