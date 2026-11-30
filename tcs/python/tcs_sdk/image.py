"""Independent .tcsimg reader: parse, verify integrity, disassemble."""

from __future__ import annotations

import hashlib
import json
import struct
from dataclasses import dataclass

MAGIC = b"TCSIMG\x00\x01"
FORMAT_VERSION = 1
OPCODES = {
    0xFF: "halt",
    1: "dense",
    2: "relu",
    3: "argmax",
    4: "dense_relu",
    5: "add",
}
OPERAND_COUNT = {"halt": 0, "dense": 7, "dense_relu": 7, "relu": 3, "argmax": 3, "add": 4}


class ImageError(Exception):
    """Raised for malformed or corrupted images."""


@dataclass
class Image:
    raw: bytes
    flags: int
    meta: dict
    input_buffer: int
    output_buffer: int
    buffer_sizes: list
    code: list  # [(mnemonic, operands...)]
    data: bytes

    @property
    def image_id(self) -> str:
        """Footer digest (SHA-256 of everything before it), hex."""
        return self.raw[-32:].hex()


def parse_image(raw: bytes) -> Image:
    if len(raw) < 16 + 32:
        raise ImageError("image too short")
    if raw[:8] != MAGIC:
        raise ImageError("bad magic")
    if hashlib.sha256(raw[:-32]).digest() != raw[-32:]:
        raise ImageError("checksum mismatch (image corrupted or tampered)")
    version, flags, count = struct.unpack_from("<HHI", raw, 8)
    if version != FORMAT_VERSION:
        raise ImageError(f"unsupported format version {version}")
    body_end = len(raw) - 32
    sections = {}
    for i in range(count):
        base = 16 + 12 * i
        if base + 12 > body_end:
            raise ImageError("section table truncated")
        tag = raw[base : base + 4]
        off, length = struct.unpack_from("<II", raw, base + 4)
        if off + length > body_end:
            raise ImageError(f"section {tag!r} out of bounds")
        sections[tag] = raw[off : off + length]
    for need in (b"META", b"BUFS", b"CODE", b"DATA"):
        if need not in sections:
            raise ImageError(f"missing section {need.decode()}")

    meta = json.loads(sections[b"META"].decode("utf-8"))
    bufs = sections[b"BUFS"]
    in_buf, out_buf, n = struct.unpack_from("<3I", bufs, 0)
    sizes = list(struct.unpack_from(f"<{n}I", bufs, 12))

    code_raw = sections[b"CODE"]
    if len(code_raw) % 32:
        raise ImageError("CODE section is not a multiple of 32 bytes")
    code = []
    for off in range(0, len(code_raw), 32):
        words = struct.unpack_from("<8I", code_raw, off)
        name = OPCODES.get(words[0])
        if name is None:
            raise ImageError(f"illegal opcode 0x{words[0]:02x} at +{off}")
        code.append((name, *words[1 : 1 + OPERAND_COUNT[name]]))
    if not code or code[-1][0] != "halt":
        raise ImageError("program does not end with halt")
    return Image(raw, flags, meta, in_buf, out_buf, sizes, code, sections[b"DATA"])


def disassemble(img: Image) -> list:
    lines = []
    for pc, (name, *ops) in enumerate(img.code):
        lines.append(f"{pc:04d}  {name:<10} " + ", ".join(str(o) for o in ops))
    return lines
