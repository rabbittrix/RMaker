"""Reference interpreter - the executable specification of TCS-ISA v0.

The Rust runtime (tcsrt) must agree with this module bit-for-bit, including
the simulated cycle count. Differential tests enforce that.
"""

from __future__ import annotations

import struct

from .image import Image, ImageError


def _ceil_div(a: int, b: int) -> int:
    return -(-a // b)


def _clamp8(v: int) -> int:
    return max(-128, min(127, v))


def run_reference(img: Image, inputs: list) -> dict:
    expected = img.buffer_sizes[img.input_buffer]
    if len(inputs) != expected:
        raise ImageError(f"input has {len(inputs)} values, model expects {expected}")
    if any(not -128 <= v <= 127 for v in inputs):
        raise ImageError("input value outside i8 range")

    bufs = [[0] * n for n in img.buffer_sizes]
    bufs[img.input_buffer] = list(inputs)
    cycles = 0
    executed = 0
    for name, *ops in img.code:
        executed += 1
        if name == "halt":
            break
        if name in ("dense", "dense_relu"):
            dst, src, w_off, b_off, rows, cols, shift = ops
            x = bufs[src]
            for r in range(rows):
                w = struct.unpack_from(f"<{cols}b", img.data, w_off + r * cols)
                (b,) = struct.unpack_from("<i", img.data, b_off + 4 * r)
                acc = b + sum(wi * xi for wi, xi in zip(w, x))
                y = _clamp8(acc >> shift)
                bufs[dst][r] = max(0, y) if name == "dense_relu" else y
            cycles += _ceil_div(rows * cols, 16) + rows
        elif name == "relu":
            dst, src, n = ops
            bufs[dst] = [max(0, v) for v in bufs[src][:n]]
            cycles += _ceil_div(n, 8)
        elif name == "add":
            dst, a, b, n = ops
            bufs[dst] = [_clamp8(bufs[a][i] + bufs[b][i]) for i in range(n)]
            cycles += _ceil_div(n, 8)
        elif name == "argmax":
            dst, src, n = ops
            vals = bufs[src][:n]
            best = 0
            for i, v in enumerate(vals):
                if v > vals[best]:
                    best = i
            bufs[dst] = [best]
            cycles += n
    return {
        "output": bufs[img.output_buffer],
        "cycles": cycles,
        "instructions": executed,
    }
