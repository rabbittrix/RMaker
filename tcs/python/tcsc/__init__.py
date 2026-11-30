"""tcsc - the TCS reference compiler.

Turns a small text model (.tcsm) into a deterministic binary image (.tcsimg)
that the ``tcsrt`` runtime executes. TCS is a fictional semiconductor-AI stack;
nothing here talks to real hardware.

Pipeline:  text model -> typed graph -> MLIR-style IR -> passes -> image
"""

__version__ = "0.1.0"

from .model import Module, TcsError, Value, parse_model  # noqa: E402,F401
from .ir import PIPELINES, run_passes, to_mlir  # noqa: E402,F401
from .image import compile_source, emit_image  # noqa: E402,F401
