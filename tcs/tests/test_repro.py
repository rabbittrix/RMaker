"""Cross-process reproducibility: same bytes regardless of cwd, locale, hash seed or TZ."""

import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import _common as c


def compile_in_subprocess(model: str, cwd: Path, env_extra: dict, out: Path) -> bytes:
    env = {k: v for k, v in os.environ.items() if k not in ("PYTHONHASHSEED", "TZ", "LC_ALL")}
    env.update(env_extra)
    env["PYTHONPATH"] = str(c.ROOT / "python")
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    proc = subprocess.run(
        [sys.executable, "-m", "tcsc", "compile", str(c.MODELS_DIR / f"{model}.tcsm"), "-o", str(out)],
        cwd=cwd, env=env, capture_output=True, text=True,
    )
    assert proc.returncode == 0, proc.stderr
    return out.read_bytes()


class ReproTests(unittest.TestCase):
    def test_images_identical_across_environments(self):
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            for model in c.MODEL_NAMES:
                with self.subTest(model=model):
                    one = compile_in_subprocess(model, Path(a), {"PYTHONHASHSEED": "0", "TZ": "UTC", "LC_ALL": "C"}, Path(a) / "x" / "out.tcsimg")
                    two = compile_in_subprocess(model, Path(b), {"PYTHONHASHSEED": "12345", "TZ": "Asia/Tokyo", "LC_ALL": "C.UTF-8"}, Path(b) / "y" / "deep" / "out.tcsimg")
                    self.assertEqual(one, two)

    def test_mlir_output_is_reproducible(self):
        outs = []
        for seed in ("1", "99"):
            env = dict(os.environ, PYTHONHASHSEED=seed, PYTHONPATH=str(c.ROOT / "python"))
            proc = subprocess.run(
                [sys.executable, "-m", "tcsc", "compile", str(c.MODELS_DIR / "classifier.tcsm"), "-o", "-", "--emit", "mlir"],
                env=env, capture_output=True, text=True,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            outs.append(proc.stdout)
        self.assertEqual(outs[0], outs[1])

    def test_cli_reports_errors_with_location(self):
        with tempfile.TemporaryDirectory() as d:
            bad = Path(d) / "bad.tcsm"
            bad.write_text("model m\ninput x : i8[2]\ny = relu(ghost)\n", encoding="utf-8")
            env = dict(os.environ, PYTHONPATH=str(c.ROOT / "python"))
            proc = subprocess.run(
                [sys.executable, "-m", "tcsc", "compile", str(bad), "-o", str(Path(d) / "o.tcsimg")],
                env=env, capture_output=True, text=True,
            )
            self.assertEqual(proc.returncode, 1)
            self.assertIn("bad.tcsm:3", proc.stderr)
            self.assertIn("undefined value 'ghost'", proc.stderr)
            self.assertFalse((Path(d) / "o.tcsimg").exists())


if __name__ == "__main__":
    unittest.main(verbosity=2)
