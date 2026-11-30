# TCS — a fictional AI-compiler stack to release and validate

TCS is a small compiler that turns a text model into a **deterministic binary image**, plus a
runtime that executes that image. Nothing here talks to a real accelerator. The point is the
engineering around the compiler: reproducible builds, golden outputs, packages, CI, and the tooling
that reads failures. It is the sample project for RMake's **Release & Validation** engine.

| Piece | Where | Notes |
|-------|-------|-------|
| `tcsc` compiler | `python/tcsc` | stdlib-only Python; `.tcsm` → MLIR-style IR or image |
| `tcsrt` runtime | `runtime/` | Rust, one dependency (`sha2`); validates then executes |
| `tcs` SDK | `python/tcs_sdk` | independent image reader, reference interpreter, golden tooling |

## Model language (`.tcsm`)

This is `models/tiny_mlp.tcsm`, exactly as shipped:

```text
model tiny_mlp
target tcs-sim-v0

input x : i8[4]

weights w1 : i8[8,4] = lcg(seed=11, range=-8..8)
bias    b1 : i32[8]  = lcg(seed=12, range=-16..16)
weights w2 : i8[3,8] = lcg(seed=13, range=-8..8)
bias    b2 : i32[3]  = zeros

h1 = dense(x, w1, b1, shift=2)
a1 = relu(h1)
h2 = dense(a1, w2, b2, shift=2)
y  = argmax(h2)

output y
```

Initialisers: `zeros`, `lcg(seed=N, range=LO..HI)`, or a literal `[a, b, c]` list. Ops: `dense`, `relu`,
`add`, `argmax`. Arithmetic is **integer-only**: `acc = bias + Σ w·x`, arithmetic `>> shift`, then
saturation to `i8`. `argmax` returns the first maximum. The LCG is `x = (1664525·x + 1013904223) mod 2³²`,
value `lo + ((x >> 16) % span)`.

## Image format (little-endian)

`TCSIMG\0\1` magic · `u16 version` · `u16 flags` (bit 0 = fused) · `u32 section_count` · section table
`{tag[4], u32 offset, u32 length}` · 4-byte-aligned payloads `META` (canonical JSON), `BUFS`, `CODE`
(8×`u32` instructions), `DATA` · 32-byte **SHA-256 footer**, which is the `image_id`.

Determinism rules: sources are normalised (CRLF, BOM), metadata is canonical JSON, and no timestamps
or paths are embedded.

## Use it

```bash
export PYTHONPATH=python
python -m tcsc compile models/tiny_mlp.tcsm -o tiny.tcsimg --opt O1
python -m tcsc compile models/tiny_mlp.tcsm --emit mlir -o -
python -m tcs_sdk inspect tiny.tcsimg
cargo build --release --manifest-path runtime/Cargo.toml
runtime/target/release/tcsrt run tiny.tcsimg --input 1,2,3,4
```

## Build, test, package

```bash
cmake -S . -B build -G Ninja
cmake --build build
ctest --test-dir build -L unit            # compiler, SDK, cross-process reproducibility
ctest --test-dir build -L golden          # pinned image ids + outputs + cycle counts
ctest --test-dir build -L differential    # runtime vs reference (352 executions) + robustness
cpack --config build/CPackConfig.cmake    # TGZ + ZIP
python tests/smoke_package.py --archive-dir . --expect-version "$(cat VERSION)"
```

Or run the whole release contract with RMake: `rmake-ci run --project tcs --release`.

## Golden files

`golden/*.json` pin, per model, the image id and the runtime's exact output and cycle count for fixed
input vectors. If you **intend** to change compiler behaviour, review the drift and run
`python -m tcs_sdk golden update --models models --golden golden --runtime <tcsrt> --work <dir>`,
committing the result. Unintended drift fails the pipeline and is triaged.

## Exit codes (`tcsrt`)

`0` ok · `2` usage · `3` invalid or corrupt image · `4` runtime error (bad input arity or range).
