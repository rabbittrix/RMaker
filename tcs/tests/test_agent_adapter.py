"""Tests for tools/agent_openai.py against a fake OpenAI-compatible server.

This verifies the adapter's protocol handling and its safety rules. It cannot say anything about
the quality of a real model's fixes.
"""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ADAPTER = ROOT / "tools" / "agent_openai.py"

OLD = "def add(a, b):\n    return a - b\n"
NEW = "def add(a, b):\n    return a + b\n"


class FakeModel(HTTPServer):
    reply = ""
    seen: list = []
    auth: list = []


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):  # noqa: N802
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.seen.append((self.path, body))
        self.server.auth.append(self.headers.get("Authorization"))
        payload = json.dumps({"choices": [{"message": {"content": self.server.reply}}]}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, *args):  # silence
        pass


def request(project_files: dict, truncated: tuple = ()) -> dict:
    return {
        "schema": "rmake.agent.request/1",
        "task": "propose_fix",
        "attempt": 1,
        "project": "mini",
        "failed_stage": "test",
        "triage": {"headline": "1 failing", "root_cause": {"summary": "bad sign", "evidence": ["FAIL t1 (calc.py)"]}},
        "log_tail": ["FAIL t1: add(2,3) = -1, expected 5 (calc.py)"],
        "diff": "",
        "context_files": [{"path": p, "content": c, "truncated": p in truncated} for p, c in project_files.items()],
        "constraints": {"protected": ["tests/**"], "max_files": 5, "max_changed_lines": 200},
        "previous": None,
    }


class AdapterTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = FakeModel(("127.0.0.1", 0), Handler)
        cls.port = cls.server.server_address[1]
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="rmake-adapter-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.server.seen.clear()
        self.server.auth.clear()

    def run_adapter(self, req: dict, model_reply: str, env_extra: dict | None = None):
        import os

        self.server.reply = model_reply
        (self.tmp / "request.json").write_text(json.dumps(req), encoding="utf-8")
        env = {
            "PATH": os.environ.get("PATH", ""),
            "SystemRoot": os.environ.get("SystemRoot", ""),
            "RMAKE_AGENT_MODEL": "test-model",
            "RMAKE_AGENT_URL": f"http://127.0.0.1:{self.port}/v1",
            "RMAKE_AGENT_TIMEOUT": "20",
        }
        env.update(env_extra or {})
        proc = subprocess.run(
            [sys.executable, str(ADAPTER), str(self.tmp / "request.json"), str(self.tmp / "response.json")],
            cwd=self.tmp, env=env, capture_output=True, text=True, timeout=60,
        )
        response = None
        if (self.tmp / "response.json").exists():
            response = json.loads((self.tmp / "response.json").read_text(encoding="utf-8"))
        return proc, response

    def git_check(self, patch: str) -> bool:
        if not shutil.which("git"):
            self.skipTest("git not available to validate the patch")
        (self.tmp / "p.patch").write_bytes(patch.encode("utf-8"))
        r = subprocess.run(["git", "apply", "--check", "p.patch"], cwd=self.tmp, capture_output=True, text=True)
        return r.returncode == 0

    def test_happy_path_returns_an_applicable_patch(self):
        (self.tmp / "calc.py").write_text(OLD, encoding="utf-8", newline="")
        reply = "Here you go:\n```json\n" + json.dumps(
            {"summary": "fix sign", "rationale": "minus instead of plus", "files": [{"path": "calc.py", "content": NEW}]}
        ) + "\n```"
        proc, resp = self.run_adapter(request({"calc.py": OLD}), reply, {"RMAKE_AGENT_KEY": "sekret"})
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(resp["schema"], "rmake.agent.response/1")
        self.assertEqual(resp["summary"], "fix sign")
        self.assertTrue(resp["patch"].startswith("diff --git a/calc.py b/calc.py\n"))
        self.assertIn("-    return a - b\n+    return a + b\n", resp["patch"])
        self.assertTrue(self.git_check(resp["patch"]), "difflib patch must apply with git")
        path, body = self.server.seen[0]
        self.assertEqual(path, "/v1/chat/completions")
        self.assertEqual(body["model"], "test-model")
        self.assertEqual(self.server.auth[0], "Bearer sekret")
        prompt = body["messages"][1]["content"]
        self.assertIn("def add(a, b)", prompt)
        self.assertIn("FAIL t1", prompt)
        self.assertNotIn("sekret", json.dumps(body), "the API key must never be put in the prompt")

    def test_crlf_files_keep_their_line_endings(self):
        crlf_old = OLD.replace("\n", "\r\n")
        (self.tmp / "calc.py").write_bytes(crlf_old.encode("utf-8"))
        reply = json.dumps({"summary": "s", "files": [{"path": "calc.py", "content": NEW}]})
        proc, resp = self.run_adapter(request({"calc.py": crlf_old}), reply)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn("\r\n", resp["patch"])
        self.assertTrue(self.git_check(resp["patch"]), "patch for a CRLF file must apply")

    def test_new_files_are_created_as_regular_files(self):
        reply = json.dumps({"summary": "s", "files": [{"path": "pkg/new.py", "content": "x = 1"}]})
        proc, resp = self.run_adapter(request({}), reply)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn("new file mode 100644", resp["patch"])
        (self.tmp / "pkg").mkdir()
        self.assertTrue(self.git_check(resp["patch"]))

    def test_remote_hosts_are_refused_without_explicit_opt_in(self):
        proc, resp = self.run_adapter(
            request({"calc.py": OLD}), "{}", {"RMAKE_AGENT_URL": "http://example.com/v1"}
        )
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("RMAKE_AGENT_ALLOW_REMOTE", proc.stderr)
        self.assertEqual(self.server.seen, [], "nothing may be sent anywhere")
        self.assertIsNone(resp)

    def test_truncated_files_are_never_rewritten(self):
        (self.tmp / "big.py").write_text("x = 1\n", encoding="utf-8")
        reply = json.dumps({"summary": "s", "files": [{"path": "big.py", "content": "x = 2\n"}]})
        proc, resp = self.run_adapter(request({"big.py": "x = 1\n"}, truncated=("big.py",)), reply)
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("truncated", proc.stderr)
        self.assertIsNone(resp)

    def test_paths_that_escape_the_project_are_refused(self):
        for bad in ["../evil.py", "/etc/passwd", "a/../../b.py", "a\\b.py", "C:/x.py"]:
            reply = json.dumps({"summary": "s", "files": [{"path": bad, "content": "x = 1\n"}]})
            proc, resp = self.run_adapter(request({}), reply)
            self.assertNotEqual(proc.returncode, 0, bad)
            self.assertIn("unsafe path", proc.stderr, bad)
            self.assertIsNone(resp, bad)
            (self.tmp / "response.json").unlink(missing_ok=True)

    def test_a_model_that_cannot_help_yields_an_empty_patch(self):
        proc, resp = self.run_adapter(request({"calc.py": OLD}), "I am not sure what is wrong, sorry.")
        self.assertEqual(proc.returncode, 0)
        self.assertEqual(resp["patch"], "")
        self.assertIn("no usable fix", resp["summary"])
        reply = json.dumps({"summary": "cannot fix safely", "files": []})
        proc, resp = self.run_adapter(request({"calc.py": OLD}), reply)
        self.assertEqual(resp["patch"], "")
        self.assertEqual(resp["summary"], "cannot fix safely")

    def test_missing_model_and_wrong_schema_fail_loudly(self):
        proc, _ = self.run_adapter(request({}), "{}", {"RMAKE_AGENT_MODEL": ""})
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("RMAKE_AGENT_MODEL", proc.stderr)
        bad = request({})
        bad["schema"] = "something/else"
        proc, _ = self.run_adapter(bad, "{}")
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("schema", proc.stderr)

    def test_unreachable_endpoint_is_an_error_not_a_hang(self):
        proc, resp = self.run_adapter(request({}), "{}", {"RMAKE_AGENT_URL": "http://127.0.0.1:1/v1"})
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("cannot reach", proc.stderr)
        self.assertIsNone(resp)


if __name__ == "__main__":
    unittest.main(verbosity=2)
