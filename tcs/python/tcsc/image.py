"""Back-end: lower the IR to the TCS-ISA v0 binary image (.tcsimg).

Layout (little-endian)::

    0   magic  b"TCSIMG\\0\\1"
    8   u16 format_version (=1)      10  u16 flags (bit0 = fused ops)
    12  u32 section_count
    16  section table: count * {tag[4], u32 offset, u32 length}
        payloads (each 4-byte aligned): META BUFS CODE DATA
    -32 SHA-256 of every preceding byte

The image is a pure function of (source text, target, opt level, compiler
version): no timestamps, paths, hostnames or hash-ordering leak into it.
"""

from __future__ import annotations

import hashlib
import json
import struct

from . import __version__
from .ir import run_passes, to_mlir
from .model import Module, TcsError, parse_model

MAGIC = b"TCSIMG\x00\x01"
FORMAT_VERSION = 1
OP_HALT, OP_DENSE, OP_RELU, OP_ARGMAX, OP_DENSE_RELU, OP_ADD = 0xFF, 1, 2, 3, 4, 5
INSTR_WORDS = 8  # opcode + 7 operands, u32 each


def _align4(buf: bytearray) -> None:
    while len(buf) % 4:
        buf.append(0)


def _instr(op: int, *operands: int) -> bytes:
    words = [op, *operands] + [0] * (INSTR_WORDS - 1 - len(operands))
    return struct.pack("<8I", *words)


def emit_image(module: Module, opt: str, passes: list) -> bytes:
    buffers = {}
    sizes = []
    for v in module.values:
        if v.op != "const":
            buffers[v.name] = len(sizes)
            sizes.append(v.ttype.numel)

    data = bytearray()
    offsets = {}
    for v in module.values:
        if v.op != "const":
            continue
        _align4(data)
        offsets[v.name] = len(data)
        if v.attrs["kind"] == "weights":
            data += struct.pack(f"<{len(v.data)}b", *v.data)
        else:
            data += struct.pack(f"<{len(v.data)}i", *v.data)
    _align4(data)

    code = bytearray()
    fused = False
    for v in module.values:
        if v.op in ("input", "const"):
            continue
        dst = buffers[v.name]
        src = buffers[v.operands[0]] if v.operands[0] in buffers else None
        if v.op in ("dense", "dense_relu"):
            w, b = module.get(v.operands[1]), module.get(v.operands[2])
            rows, cols = w.ttype.shape
            fused |= v.op == "dense_relu"
            code += _instr(
                OP_DENSE if v.op == "dense" else OP_DENSE_RELU,
                dst, src, offsets[w.name], offsets[b.name], rows, cols, v.attrs["shift"],
            )
        elif v.op == "relu":
            code += _instr(OP_RELU, dst, src, v.ttype.numel)
        elif v.op == "argmax":
            code += _instr(OP_ARGMAX, dst, src, module.get(v.operands[0]).ttype.numel)
        elif v.op == "add":
            code += _instr(OP_ADD, dst, buffers[v.operands[0]], buffers[v.operands[1]], v.ttype.numel)
        else:  # pragma: no cover - guarded by the parser
            raise TcsError(f"codegen: unsupported op '{v.op}'")
    code += _instr(OP_HALT)

    inp, out = module.get(module.input), module.get(module.output)
    meta = {
        "format": FORMAT_VERSION,
        "model": module.name,
        "target": module.target,
        "compiler": f"tcsc {__version__}",
        "opt": opt,
        "passes": passes,
        "source_sha256": module.source_sha256,
        "input": {"buffer": buffers[inp.name], "dtype": inp.ttype.dtype, "shape": list(inp.ttype.shape)},
        "output": {"buffer": buffers[out.name], "dtype": out.ttype.dtype, "shape": list(out.ttype.shape)},
    }
    meta_bytes = json.dumps(meta, sort_keys=True, separators=(",", ":")).encode("utf-8")
    bufs = struct.pack("<3I", buffers[inp.name], buffers[out.name], len(sizes))
    bufs += struct.pack(f"<{len(sizes)}I", *sizes)

    sections = [(b"META", meta_bytes), (b"BUFS", bufs), (b"CODE", bytes(code)), (b"DATA", bytes(data))]
    table_end = 16 + 12 * len(sections)
    image = bytearray(MAGIC)
    image += struct.pack("<HHI", FORMAT_VERSION, 1 if fused else 0, len(sections))
    payload = bytearray()
    cursor = table_end
    for tag, body in sections:
        image += tag + struct.pack("<II", cursor, len(body))
        padded = bytes(body) + b"\x00" * (-len(body) % 4)
        payload += padded
        cursor += len(padded)
    image += payload
    image += hashlib.sha256(bytes(image)).digest()
    return bytes(image)


def compile_source(source: str, opt: str = "O1", emit: str = "image"):
    """Compile model text. ``emit`` is ``image`` (bytes) or ``mlir`` (str)."""
    module = parse_model(source)
    passes = run_passes(module, opt)
    if emit == "mlir":
        return to_mlir(module, passes, opt)
    if emit == "image":
        return emit_image(module, opt, passes)
    raise TcsError(f"unknown --emit kind '{emit}'")
