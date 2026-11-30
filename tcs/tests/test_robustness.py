"""Robustness: the runtime must reject bad images/inputs with the documented exit codes."""

import os
import subprocess
import tempfile
import unittest
from pathlib import Path

import _common as c
from tcsc import compile_source

EXIT_USAGE, EXIT_IMAGE, EXIT_RUNTIME = 2, 3, 4


class RuntimeRobustness(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.runtime = os.environ.get("TCSRT", "")
        if not cls.runtime or not Path(cls.runtime).exists():
            raise unittest.SkipTest("TCSRT not set / runtime not built")
        cls.tmp = tempfile.TemporaryDirectory()
        cls.raw = compile_source(c.model_source("tiny_mlp"))
        cls.good = Path(cls.tmp.name) / "good.tcsimg"
        cls.good.write_bytes(cls.raw)

    @classmethod
    def tearDownClass(cls):
        if hasattr(cls, "tmp"):
            cls.tmp.cleanup()

    def run_rt(self, *args):
        return subprocess.run([self.runtime, *args], capture_output=True, text=True, timeout=30)

    def write(self, name: str, data: bytes) -> str:
        path = Path(self.tmp.name) / name
        path.write_bytes(data)
        return str(path)

    def test_good_image_runs(self):
        proc = self.run_rt("run", str(self.good), "--input", "1,2,3,4")
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn('"output":[', proc.stdout)

    def test_every_sampled_byte_flip_is_rejected(self):
        positions = list(range(0, 80)) + list(range(80, len(self.raw), 7))
        for pos in positions:
            bad = bytearray(self.raw)
            bad[pos] ^= 0x5A
            proc = self.run_rt("verify", self.write("flip.tcsimg", bytes(bad)))
            self.assertEqual(proc.returncode, EXIT_IMAGE, f"byte {pos} was accepted: {proc.stdout}")

    def test_truncated_images_are_rejected(self):
        for n in (0, 1, 15, 47, 100, len(self.raw) - 1):
            proc = self.run_rt("verify", self.write("short.tcsimg", self.raw[:n]))
            self.assertEqual(proc.returncode, EXIT_IMAGE, f"truncation to {n} bytes")

    def test_missing_file(self):
        self.assertEqual(self.run_rt("verify", str(Path(self.tmp.name) / "nope.tcsimg")).returncode, EXIT_IMAGE)

    def test_wrong_input_arity(self):
        proc = self.run_rt("run", str(self.good), "--input", "1,2,3")
        self.assertEqual(proc.returncode, EXIT_RUNTIME)
        self.assertIn("expects 4", proc.stderr)

    def test_out_of_range_input(self):
        self.assertEqual(self.run_rt("run", str(self.good), "--input", "1,2,3,128").returncode, EXIT_RUNTIME)

    def test_non_numeric_input(self):
        self.assertEqual(self.run_rt("run", str(self.good), "--input", "1,two,3,4").returncode, EXIT_RUNTIME)

    def test_usage_errors(self):
        self.assertEqual(self.run_rt().returncode, EXIT_USAGE)
        self.assertEqual(self.run_rt("frobnicate").returncode, EXIT_USAGE)
        self.assertEqual(self.run_rt("run", str(self.good)).returncode, EXIT_USAGE)

    def test_version_flag(self):
        proc = self.run_rt("--version")
        self.assertEqual(proc.returncode, 0)
        self.assertEqual(proc.stdout.strip(), f"tcsrt {(c.ROOT / 'VERSION').read_text().strip()}")


class GoldenFileRobustness(unittest.TestCase):
    """A damaged golden file must produce a parseable GOLDEN MISMATCH line, not a traceback."""

    def check(self, content: bytes) -> subprocess.CompletedProcess:
        runtime = os.environ.get("TCSRT", "")
        if not runtime or not Path(runtime).exists():
            self.skipTest("TCSRT not set / runtime not built")
        with tempfile.TemporaryDirectory() as tmp:
            golden = Path(tmp) / "golden"
            golden.mkdir()
            (golden / "tiny_mlp.json").write_bytes(content)
            env = dict(os.environ, PYTHONPATH=str(c.ROOT / "python"))
            return subprocess.run(
                ["python", "-m", "tcs_sdk", "golden", "check", "--models", str(c.MODELS_DIR),
                 "--golden", str(golden), "--runtime", runtime, "--work", str(Path(tmp) / "w"),
                 "--only", "tiny_mlp"],
                capture_output=True, text=True, timeout=60, env=env,
            )

    def test_garbage_json(self):
        proc = self.check(b"{not json")
        self.assertEqual(proc.returncode, 1)
        self.assertIn("GOLDEN MISMATCH model=tiny_mlp reason=unreadable-golden-file", proc.stdout)
        self.assertNotIn("Traceback", proc.stderr)

    def test_missing_keys(self):
        proc = self.check(b'{"opt": "O1"}')
        self.assertEqual(proc.returncode, 1)
        self.assertIn("missing key 'image_id'", proc.stdout)

    def test_bom_is_tolerated_and_content_still_checked(self):
        good = (c.ROOT / "golden" / "tiny_mlp.json").read_bytes()
        proc = self.check(b"\xef\xbb\xbf" + good)
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)


if __name__ == "__main__":
    unittest.main(verbosity=2)
