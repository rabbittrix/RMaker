"""Build every model at every opt level, as images and MLIR, into one directory.

Used by the release pipeline's reproducibility check: it runs this twice, from different
working directories and with different TZ / PYTHONHASHSEED / LC_ALL, then compares every byte.
"""

import sys
from pathlib import Path

from _common import MODELS_DIR, MODEL_NAMES, model_source  # noqa: F401  (sets up sys.path)
from tcsc import compile_source


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: repro_build.py OUT_DIR", file=sys.stderr)
        return 2
    out = Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    count = 0
    for name in MODEL_NAMES:
        src = model_source(name)
        for opt in ("O0", "O1"):
            (out / f"{name}.{opt}.tcsimg").write_bytes(compile_source(src, opt=opt, emit="image"))
            (out / f"{name}.{opt}.mlir").write_text(compile_source(src, opt=opt, emit="mlir"), encoding="utf-8", newline="\n")
            count += 2
    print(f"repro_build: wrote {count} files to {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
