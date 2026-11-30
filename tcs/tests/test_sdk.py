"""Unit tests for the SDK's independent image reader and reference interpreter."""

import hashlib
import struct
import unittest

import _common as c
from tcs_sdk import ImageError, parse_image, run_reference
from tcs_sdk.image import disassemble
from tcsc import compile_source


def refresh_checksum(raw: bytearray) -> bytes:
    raw[-32:] = hashlib.sha256(bytes(raw[:-32])).digest()
    return bytes(raw)


class SdkTests(unittest.TestCase):
    def setUp(self):
        self.raw = compile_source(c.model_source("tiny_mlp"))
        self.img = parse_image(self.raw)

    def test_image_id_is_footer_digest(self):
        self.assertEqual(self.img.image_id, hashlib.sha256(self.raw[:-32]).hexdigest())

    def test_metadata_is_canonical_json(self):
        self.assertEqual(self.img.meta["input"]["shape"], [4])
        self.assertEqual(self.img.meta["output"]["dtype"], "i32")
        self.assertEqual(self.img.meta["target"], "tcs-sim-v0")

    def test_disassembly_ends_with_halt(self):
        lines = disassemble(self.img)
        self.assertTrue(lines[-1].rstrip().endswith("halt"))

    def test_flipped_byte_is_detected(self):
        for pos in (0, 9, 40, len(self.raw) // 2, len(self.raw) - 40):
            bad = bytearray(self.raw)
            bad[pos] ^= 0xFF
            with self.subTest(pos=pos), self.assertRaises(ImageError):
                parse_image(bytes(bad))

    def test_truncation_is_detected(self):
        for n in (0, 8, 47, len(self.raw) - 1):
            with self.subTest(n=n), self.assertRaises(ImageError):
                parse_image(self.raw[:n])

    def test_bad_magic(self):
        bad = bytearray(self.raw)
        bad[0] = ord("X")
        with self.assertRaisesRegex(ImageError, "bad magic"):
            parse_image(refresh_checksum(bad))

    def test_illegal_opcode_with_valid_checksum(self):
        bad = bytearray(self.raw)
        count = struct.unpack_from("<I", bad, 12)[0]
        for i in range(count):
            tag = bytes(bad[16 + 12 * i : 20 + 12 * i])
            if tag == b"CODE":
                off = struct.unpack_from("<I", bad, 20 + 12 * i)[0]
                struct.pack_into("<I", bad, off, 0x77)
        with self.assertRaisesRegex(ImageError, "illegal opcode"):
            parse_image(refresh_checksum(bad))

    def test_reference_rejects_wrong_arity(self):
        with self.assertRaisesRegex(ImageError, "expects 4"):
            run_reference(self.img, [1, 2, 3])

    def test_reference_rejects_out_of_range_input(self):
        with self.assertRaisesRegex(ImageError, "i8 range"):
            run_reference(self.img, [0, 0, 0, 200])

    def test_reference_is_pure(self):
        vec = [5, -6, 7, -8]
        self.assertEqual(run_reference(self.img, vec), run_reference(self.img, vec))


if __name__ == "__main__":
    unittest.main(verbosity=2)
