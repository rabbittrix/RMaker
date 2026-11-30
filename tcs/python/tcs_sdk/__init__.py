"""tcs_sdk - developer SDK for the TCS toolchain.

Independent image reader, reference interpreter and golden-output harness.
Deliberately does NOT import ``tcsc`` so it can cross-check the compiler.
"""

__version__ = "0.1.0"

from .image import Image, ImageError, parse_image  # noqa: E402,F401
from .reference import run_reference  # noqa: E402,F401
