"""Shared helpers for the TCS test-suite (pure standard library)."""

from __future__ import annotations

import os
import random
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "python"))

MODELS_DIR = Path(os.environ.get("TCS_MODELS", ROOT / "models"))
MODEL_NAMES = sorted(p.stem for p in MODELS_DIR.glob("*.tcsm"))


def model_source(name: str) -> str:
    return (MODELS_DIR / f"{name}.tcsm").read_text(encoding="utf-8")


def input_width(image) -> int:
    return image.buffer_sizes[image.input_buffer]


def vectors(width: int, seed: int, count: int) -> list:
    """Random i8 vectors plus the extremes that stress saturation."""
    rng = random.Random(seed)
    out = [[-128] * width, [127] * width, [0] * width, [(-1) ** i * 127 for i in range(width)]]
    out += [[rng.randint(-128, 127) for _ in range(width)] for _ in range(count)]
    return out
