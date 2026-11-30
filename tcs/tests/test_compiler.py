"""Unit tests for the tcsc compiler (front-end, passes, codegen)."""

import unittest

import _common as c
from tcs_sdk import parse_image, run_reference
from tcsc import __version__, compile_source
from tcsc.model import TcsError, lcg_stream, parse_model

BASE = """model m
input x : i8[4]
weights w : i8[2,4] = zeros
bias b : i32[2] = zeros
"""


def expect_error(testcase, source, fragment, line=None):
    with testcase.assertRaises(TcsError) as ctx:
        compile_source(source)
    testcase.assertIn(fragment, ctx.exception.message)
    if line is not None:
        testcase.assertEqual(ctx.exception.line, line)


class CompilerTests(unittest.TestCase):
    def test_version_matches_release_file(self):
        self.assertEqual(__version__, (c.ROOT / "VERSION").read_text().strip())

    def test_models_present(self):
        self.assertGreaterEqual(len(c.MODEL_NAMES), 4)

    def test_every_model_compiles_at_both_levels(self):
        for name in c.MODEL_NAMES:
            for opt in ("O0", "O1"):
                with self.subTest(model=name, opt=opt):
                    img = parse_image(compile_source(c.model_source(name), opt))
                    self.assertEqual(img.meta["opt"], opt)
                    self.assertEqual(img.meta["model"], name)

    def test_compilation_is_deterministic(self):
        for name in c.MODEL_NAMES:
            with self.subTest(model=name):
                src = c.model_source(name)
                self.assertEqual(compile_source(src), compile_source(src))

    def test_line_endings_do_not_change_the_image(self):
        src = c.model_source("tiny_mlp")
        crlf = src.replace("\n", "\r\n")
        self.assertEqual(compile_source(src), compile_source(crlf))
        self.assertEqual(compile_source(src), compile_source("\ufeff" + src))

    def test_lcg_is_pinned(self):
        self.assertEqual(lcg_stream(1, 0, 255, 4), [136, 136, 22, 115])

    def test_fusion_reduces_instructions_and_cycles(self):
        src = c.model_source("tiny_mlp")
        o0, o1 = parse_image(compile_source(src, "O0")), parse_image(compile_source(src, "O1"))
        self.assertLess(len(o1.code), len(o0.code))
        self.assertIn("dense_relu", [i[0] for i in o1.code])
        self.assertNotIn("dense_relu", [i[0] for i in o0.code])
        vec = [10, -20, 30, -40]
        self.assertLess(run_reference(o1, vec)["cycles"], run_reference(o0, vec)["cycles"])

    def test_optimizer_preserves_semantics(self):
        for name in c.MODEL_NAMES:
            src = c.model_source(name)
            o0, o1 = parse_image(compile_source(src, "O0")), parse_image(compile_source(src, "O1"))
            for vec in c.vectors(c.input_width(o0), seed=7, count=25):
                with self.subTest(model=name, vec=vec[:4]):
                    self.assertEqual(run_reference(o0, vec)["output"], run_reference(o1, vec)["output"])

    def test_dead_code_is_eliminated(self):
        img = parse_image(compile_source(c.model_source("dead_code")))
        self.assertEqual([i[0] for i in img.code].count("dense"), 1)
        # Only the live 2x6 weights (12 B) + 2 biases (8 B) may remain in DATA;
        # the dead 9x6 branch alone would be 54 B of weights.
        self.assertEqual(len(img.data), 12 + 8)

    def test_saturation_semantics(self):
        img = parse_image(compile_source(c.model_source("saturate")))
        # row0 saturates high, row1 saturates low then relu -> 0, row2 = x0, row3 = 5 - x3
        self.assertEqual(run_reference(img, [100, 100, 100, 100])["output"], [127, 0, 100, 0])
        self.assertEqual(run_reference(img, [-128, -128, -128, -128])["output"], [0, 127, 0, 127])

    def test_argmax_prefers_first_maximum(self):
        src = BASE + "y = dense(x, w, b, shift=0)\nz = argmax(y)\noutput z\n"
        self.assertEqual(run_reference(parse_image(compile_source(src)), [1, 2, 3, 4])["output"], [0])

    def test_mlir_emission_shape(self):
        text = compile_source(c.model_source("tiny_mlp"), "O1", "mlir")
        self.assertTrue(text.startswith("module @tiny_mlp attributes {"))
        self.assertIn('"tcs.dense_relu"', text)
        self.assertIn("func.return %y : tensor<1xi32>", text)
        self.assertEqual(text.count("{"), text.count("}"))
        self.assertNotIn('"tcs.relu"', text)

    def test_error_undefined_value(self):
        expect_error(self, BASE + "y = relu(nope)\noutput y\n", "undefined value 'nope'", line=5)

    def test_error_shape_mismatch(self):
        src = "model m\ninput x : i8[3]\nweights w : i8[2,4] = zeros\nbias b : i32[2] = zeros\ny = dense(x, w, b, shift=0)\noutput y\n"
        expect_error(self, src, "does not match weights", line=5)

    def test_error_bias_mismatch(self):
        src = "model m\ninput x : i8[4]\nweights w : i8[2,4] = zeros\nbias b : i32[3] = zeros\ny = dense(x, w, b, shift=0)\noutput y\n"
        expect_error(self, src, "bias shape")

    def test_error_bad_shift(self):
        expect_error(self, BASE + "y = dense(x, w, b, shift=40)\noutput y\n", "shift must be")

    def test_error_unknown_op(self):
        expect_error(self, BASE + "y = conv(x)\noutput y\n", "unknown operation 'conv'", line=5)

    def test_error_missing_output(self):
        expect_error(self, BASE + "y = relu(x)\n", "missing 'output'")

    def test_error_missing_model(self):
        expect_error(self, "input x : i8[2]\n", "missing 'model")

    def test_error_redefinition(self):
        expect_error(self, BASE + "x = relu(x)\noutput x\n", "redefinition of 'x'", line=5)

    def test_error_literal_length(self):
        src = "model m\ninput x : i8[2]\nweights w : i8[1,2] = [1, 2, 3]\n"
        expect_error(self, src, "literal has 3 values", line=3)

    def test_error_literal_range(self):
        src = "model m\ninput x : i8[2]\nweights w : i8[1,2] = [1, 300]\n"
        expect_error(self, src, "out of i8 range", line=3)

    def test_error_unsupported_target(self):
        expect_error(self, "model m\ntarget gpu-9000\n", "unsupported target")

    def test_error_dimension_limit(self):
        expect_error(self, "model m\ninput x : i8[999999]\n", "exceeds limit")

    def test_error_output_must_be_computed(self):
        expect_error(self, BASE + "output x\n", "output must be a computed value")

    def test_error_garbage_statement(self):
        expect_error(self, BASE + "this is not tcs\n", "cannot parse statement", line=5)

    def test_error_unknown_opt_level(self):
        with self.assertRaises(TcsError):
            compile_source(BASE + "y = relu(x)\noutput y\n", "O9")

    def test_parser_reports_source_hash(self):
        m1 = parse_model(c.model_source("tiny_mlp"))
        m2 = parse_model(c.model_source("tiny_mlp") + "\n# trailing comment\n")
        self.assertNotEqual(m1.source_sha256, m2.source_sha256)


if __name__ == "__main__":
    unittest.main(verbosity=2)
