"""Front-end: parse and type-check the .tcsm text model language.

Grammar (one statement per line, ``#`` starts a comment)::

    model  NAME
    target tcs-sim-v0
    input  NAME   : i8[N]
    weights NAME  : i8[R,C]  = INIT
    bias    NAME  : i32[R]   = INIT
    NAME = dense(X, W, B, shift=S)
    NAME = relu(X)
    NAME = add(A, B)
    NAME = argmax(X)
    output NAME

``INIT`` is ``zeros``, ``lcg(seed=N, range=LO..HI)`` or a flat literal list
``[a, b, ...]`` in row-major order. All arithmetic is integer-only so results
are bit-exact on every host.
"""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass, field
from typing import Optional

SUPPORTED_TARGETS = ("tcs-sim-v0",)
DTYPE_RANGE = {"i8": (-128, 127), "i32": (-(2**31), 2**31 - 1)}
MAX_DIM = 4096
MAX_ELEMENTS = 1 << 20

_IDENT = r"[A-Za-z_][A-Za-z0-9_]*"
_RE_MODEL = re.compile(rf"^model\s+({_IDENT})$")
_RE_TARGET = re.compile(r"^target\s+([A-Za-z0-9_.-]+)$")
_RE_INPUT = re.compile(rf"^input\s+({_IDENT})\s*:\s*(i8|i32)\[([0-9,\s]+)\]$")
_RE_CONST = re.compile(
    rf"^(weights|bias)\s+({_IDENT})\s*:\s*(i8|i32)\[([0-9,\s]+)\]\s*=\s*(.+)$"
)
_RE_OUTPUT = re.compile(rf"^output\s+({_IDENT})$")
_RE_OP = re.compile(rf"^({_IDENT})\s*=\s*({_IDENT})\((.*)\)$")
_RE_LCG = re.compile(
    r"^lcg\(\s*seed\s*=\s*(\d+)\s*,\s*range\s*=\s*(-?\d+)\s*\.\.\s*(-?\d+)\s*\)$"
)


class TcsError(Exception):
    """Compile error with an optional source line."""

    def __init__(self, message: str, line: Optional[int] = None):
        super().__init__(message)
        self.message = message
        self.line = line

    def format(self, filename: str = "<input>") -> str:
        where = f"{filename}:{self.line}" if self.line else filename
        return f"{where}: {self.message}"


@dataclass(frozen=True)
class TensorType:
    dtype: str
    shape: tuple

    @property
    def numel(self) -> int:
        n = 1
        for d in self.shape:
            n *= d
        return n

    def mlir(self) -> str:
        dims = "x".join(str(d) for d in self.shape)
        return f"tensor<{dims}x{self.dtype}>"


@dataclass
class Value:
    name: str
    op: str  # input | const | dense | dense_relu | relu | add | argmax
    ttype: TensorType
    operands: list = field(default_factory=list)
    attrs: dict = field(default_factory=dict)
    data: Optional[list] = None  # flat row-major constant payload
    line: int = 0


@dataclass
class Module:
    name: str
    target: str
    values: list
    input: str
    output: str
    source_sha256: str

    def get(self, name: str) -> Value:
        for v in self.values:
            if v.name == name:
                return v
        raise KeyError(name)

    def uses(self, name: str) -> int:
        return sum(1 for v in self.values for o in v.operands if o == name)


def normalize_source(text: str) -> str:
    """CRLF/CR -> LF and strip a BOM so hashes match across checkouts."""
    if text.startswith("\ufeff"):
        text = text[1:]
    return text.replace("\r\n", "\n").replace("\r", "\n")


def _shape(text: str, line: int) -> tuple:
    try:
        dims = tuple(int(p) for p in text.replace(" ", "").split(",") if p != "")
    except ValueError as exc:
        raise TcsError(f"invalid shape '[{text}]'", line) from exc
    if not dims or any(d <= 0 for d in dims):
        raise TcsError(f"shape dimensions must be positive: [{text}]", line)
    if any(d > MAX_DIM for d in dims):
        raise TcsError(f"dimension exceeds limit of {MAX_DIM}: [{text}]", line)
    n = 1
    for d in dims:
        n *= d
    if n > MAX_ELEMENTS:
        raise TcsError(f"tensor too large ({n} elements, max {MAX_ELEMENTS})", line)
    return dims


def lcg_stream(seed: int, lo: int, hi: int, count: int) -> list:
    """Deterministic generator: x' = 1664525*x + 1013904223 (mod 2^32)."""
    span = hi - lo + 1
    x = seed & 0xFFFFFFFF
    out = []
    for _ in range(count):
        x = (1664525 * x + 1013904223) & 0xFFFFFFFF
        out.append(lo + ((x >> 16) % span))
    return out


def _init_data(init: str, ttype: TensorType, line: int) -> list:
    lo, hi = DTYPE_RANGE[ttype.dtype]
    n = ttype.numel
    init = init.strip()
    if init == "zeros":
        return [0] * n
    m = _RE_LCG.match(init)
    if m:
        seed, a, b = int(m.group(1)), int(m.group(2)), int(m.group(3))
        if a > b:
            raise TcsError(f"empty lcg range {a}..{b}", line)
        if a < lo or b > hi:
            raise TcsError(f"lcg range {a}..{b} exceeds {ttype.dtype}", line)
        return lcg_stream(seed, a, b, n)
    if init.startswith("[") and init.endswith("]"):
        body = init[1:-1].strip()
        try:
            values = [int(p) for p in body.split(",") if p.strip() != ""]
        except ValueError as exc:
            raise TcsError("literal list must contain integers", line) from exc
        if len(values) != n:
            raise TcsError(f"literal has {len(values)} values, shape needs {n}", line)
        for v in values:
            if v < lo or v > hi:
                raise TcsError(f"value {v} out of {ttype.dtype} range", line)
        return values
    raise TcsError(f"unrecognised initializer '{init}'", line)


def _split_args(text: str) -> tuple:
    positional, keywords = [], {}
    for part in [p.strip() for p in text.split(",") if p.strip()]:
        if "=" in part:
            k, v = [s.strip() for s in part.split("=", 1)]
            keywords[k] = v
        else:
            positional.append(part)
    return positional, keywords


def parse_model(source: str) -> Module:
    text = normalize_source(source)
    digest = hashlib.sha256(text.encode("utf-8")).hexdigest()

    name = None
    target = "tcs-sim-v0"
    values: list = []
    defined: dict = {}
    input_name = None
    output_name = None

    def define(v: Value) -> None:
        if v.name in defined:
            raise TcsError(f"redefinition of '{v.name}'", v.line)
        defined[v.name] = v
        values.append(v)

    def operand(ident: str, line: int) -> Value:
        if ident not in defined:
            raise TcsError(f"use of undefined value '{ident}'", line)
        return defined[ident]

    for lineno, raw in enumerate(text.split("\n"), start=1):
        stmt = raw.split("#", 1)[0].strip()
        if not stmt:
            continue

        if m := _RE_MODEL.match(stmt):
            if name is not None:
                raise TcsError("duplicate 'model' declaration", lineno)
            name = m.group(1)
        elif m := _RE_TARGET.match(stmt):
            if m.group(1) not in SUPPORTED_TARGETS:
                raise TcsError(
                    f"unsupported target '{m.group(1)}' (supported: "
                    f"{', '.join(SUPPORTED_TARGETS)})",
                    lineno,
                )
            target = m.group(1)
        elif m := _RE_INPUT.match(stmt):
            if input_name is not None:
                raise TcsError("only one 'input' is supported", lineno)
            shape = _shape(m.group(3), lineno)
            if len(shape) != 1:
                raise TcsError("input must be rank-1", lineno)
            input_name = m.group(1)
            define(
                Value(input_name, "input", TensorType(m.group(2), shape), line=lineno)
            )
        elif m := _RE_CONST.match(stmt):
            kind, cname, dtype, shape_txt, init = m.groups()
            shape = _shape(shape_txt, lineno)
            if kind == "weights" and (dtype != "i8" or len(shape) != 2):
                raise TcsError("weights must be i8 and rank-2 [out,in]", lineno)
            if kind == "bias" and (dtype != "i32" or len(shape) != 1):
                raise TcsError("bias must be i32 and rank-1", lineno)
            ttype = TensorType(dtype, shape)
            define(
                Value(
                    cname,
                    "const",
                    ttype,
                    attrs={"kind": kind},
                    data=_init_data(init, ttype, lineno),
                    line=lineno,
                )
            )
        elif m := _RE_OUTPUT.match(stmt):
            if output_name is not None:
                raise TcsError("duplicate 'output' declaration", lineno)
            output_name = m.group(1)
            operand(output_name, lineno)
        elif m := _RE_OP.match(stmt):
            dst, op, argtxt = m.groups()
            args, kw = _split_args(argtxt)
            if op == "dense":
                if len(args) != 3 or set(kw) - {"shift"}:
                    raise TcsError("dense(x, w, b, shift=N) expects 3 operands", lineno)
                x, w, b = (operand(a, lineno) for a in args)
                shift = int(kw.get("shift", "0")) if kw.get("shift", "0").lstrip("-").isdigit() else -1
                if not 0 <= shift <= 31:
                    raise TcsError("shift must be an integer in 0..31", lineno)
                if w.attrs.get("kind") != "weights" or b.attrs.get("kind") != "bias":
                    raise TcsError("dense operands must be (x, weights, bias)", lineno)
                rows, cols = w.ttype.shape
                if x.ttype.dtype != "i8" or x.ttype.shape != (cols,):
                    raise TcsError(
                        f"dense input shape {list(x.ttype.shape)}:{x.ttype.dtype} "
                        f"does not match weights [{rows},{cols}] (needs i8[{cols}])",
                        lineno,
                    )
                if b.ttype.shape != (rows,):
                    raise TcsError(
                        f"bias shape {list(b.ttype.shape)} does not match {rows} rows",
                        lineno,
                    )
                define(
                    Value(
                        dst,
                        "dense",
                        TensorType("i8", (rows,)),
                        [x.name, w.name, b.name],
                        {"shift": shift},
                        line=lineno,
                    )
                )
            elif op in ("relu", "argmax"):
                if len(args) != 1 or kw:
                    raise TcsError(f"{op}(x) expects exactly 1 operand", lineno)
                x = operand(args[0], lineno)
                if x.attrs.get("kind"):
                    raise TcsError(f"{op} cannot consume a constant", lineno)
                rtype = x.ttype if op == "relu" else TensorType("i32", (1,))
                define(Value(dst, op, rtype, [x.name], line=lineno))
            elif op == "add":
                if len(args) != 2 or kw:
                    raise TcsError("add(a, b) expects exactly 2 operands", lineno)
                a, b = (operand(x, lineno) for x in args)
                if a.ttype != b.ttype or a.ttype.dtype != "i8":
                    raise TcsError("add operands must be i8 tensors of equal shape", lineno)
                define(Value(dst, "add", a.ttype, [a.name, b.name], line=lineno))
            else:
                raise TcsError(f"unknown operation '{op}'", lineno)
        else:
            raise TcsError(f"cannot parse statement: {stmt!r}", lineno)

    if name is None:
        raise TcsError("missing 'model NAME' declaration")
    if input_name is None:
        raise TcsError("missing 'input' declaration")
    if output_name is None:
        raise TcsError("missing 'output' declaration")
    if defined[output_name].op in ("input", "const"):
        raise TcsError("output must be a computed value")
    return Module(name, target, values, input_name, output_name, digest)
