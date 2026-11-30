"""Middle-end: MLIR-style textual IR and the optimisation passes.

The IR is printed in MLIR *generic* operation syntax so that, when LLVM's
``mlir-opt`` is installed, ``mlir-opt --allow-unregistered-dialect`` can parse
it. ``tcs.*`` is an unregistered dialect.
"""

from __future__ import annotations

from .model import Module, TcsError, Value

PIPELINES = {
    "O0": ["verify", "dce"],
    "O1": ["verify", "fuse-dense-relu", "dce", "verify"],
}


def _literal(v: Value) -> str:
    shape, data = v.ttype.shape, v.data
    if len(shape) == 1:
        return "[" + ", ".join(str(x) for x in data) + "]"
    rows, cols = shape
    return (
        "["
        + ", ".join(
            "[" + ", ".join(str(x) for x in data[r * cols : (r + 1) * cols]) + "]"
            for r in range(rows)
        )
        + "]"
    )


def to_mlir(module: Module, passes: list | None = None, opt: str = "O1") -> str:
    inp = module.get(module.input)
    out = module.get(module.output)
    attrs = (
        f'tcs.target = "{module.target}", tcs.opt = "{opt}", '
        f'tcs.source_sha256 = "{module.source_sha256}"'
    )
    if passes:
        attrs += f', tcs.passes = "{",".join(passes)}"'
    lines = [
        f"module @{module.name} attributes {{{attrs}}} {{",
        f"  func.func @main(%{inp.name}: {inp.ttype.mlir()}) -> {out.ttype.mlir()} {{",
    ]
    for v in module.values:
        if v.op == "input":
            continue
        t = v.ttype.mlir()
        if v.op == "const":
            lines.append(
                f'    %{v.name} = "tcs.const"() {{value = dense<{_literal(v)}> : {t}, '
                f'kind = "{v.attrs["kind"]}"}} : () -> {t}'
            )
            continue
        ops = ", ".join(f"%{o}" for o in v.operands)
        sig = ", ".join(module.get(o).ttype.mlir() for o in v.operands)
        attr = f" {{shift = {v.attrs['shift']} : i32}}" if "shift" in v.attrs else ""
        lines.append(f'    %{v.name} = "tcs.{v.op}"({ops}){attr} : ({sig}) -> {t}')
    lines.append(f"    func.return %{out.name} : {out.ttype.mlir()}")
    lines.append("  }")
    lines.append("}")
    return "\n".join(lines) + "\n"


def verify(module: Module) -> None:
    seen = set()
    for v in module.values:
        for o in v.operands:
            if o not in seen:
                raise TcsError(f"IR verifier: '{v.name}' uses '{o}' before definition")
        seen.add(v.name)
    if module.output not in seen:
        raise TcsError("IR verifier: output value was eliminated")


def fuse_dense_relu(module: Module) -> int:
    """dense -> relu (single use) becomes one dense_relu op."""
    fused = 0
    values = module.values
    i = 0
    while i < len(values):
        v = values[i]
        if v.op == "relu":
            src = module.get(v.operands[0])
            if src.op == "dense" and module.uses(src.name) == 1 and src.name != module.output:
                v.op = "dense_relu"
                v.operands = list(src.operands)
                v.attrs = dict(src.attrs)
                values.remove(src)
                fused += 1
                continue
        i += 1
    return fused


def dce(module: Module) -> int:
    live = {module.output, module.input}
    for v in reversed(module.values):
        if v.name in live:
            live.update(v.operands)
    before = len(module.values)
    module.values[:] = [v for v in module.values if v.name in live]
    return before - len(module.values)


_PASS_FUNCS = {"verify": verify, "fuse-dense-relu": fuse_dense_relu, "dce": dce}


def run_passes(module: Module, opt: str = "O1") -> list:
    if opt not in PIPELINES:
        raise TcsError(f"unknown optimisation level '{opt}' (use O0 or O1)")
    applied = []
    for name in PIPELINES[opt]:
        _PASS_FUNCS[name](module)
        applied.append(name)
    return applied
