#!/usr/bin/env python3
"""RMake preflight agent: reference adapter for any OpenAI-compatible chat endpoint.

Works with local servers (Ollama, llama.cpp, vLLM, LM Studio) and hosted APIs. Pure standard
library. RMake runs this as:  python tools/agent_openai.py <request.json> <response.json>

The model is asked for COMPLETE replacement files, not a diff: language models are unreliable at
hunk headers and line counts, so this adapter computes a correct unified diff itself with
difflib. RMake then treats that diff as untrusted anyway (protected paths, size limits,
verification in a scratch copy) - this script has no special standing.

Environment (declare the names in `preflight.agent.env_passthrough` in rmake.pipeline.json):
  RMAKE_AGENT_MODEL         model name (required)
  RMAKE_AGENT_URL           base URL, default http://127.0.0.1:11434/v1 (Ollama)
  RMAKE_AGENT_KEY           API key, if the endpoint needs one
  RMAKE_AGENT_TIMEOUT       seconds, default 150
  RMAKE_AGENT_ALLOW_REMOTE  must be "1" to talk to a non-loopback host

DATA EGRESS: the prompt contains failing logs, the working-tree diff and the content of files
named in the failure. With a remote endpoint that is your source code leaving the machine, which
is why remote hosts are refused unless explicitly allowed.
"""

from __future__ import annotations

import difflib
import ipaddress
import json
import os
import re
import socket
import sys
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import urlparse

REQUEST_SCHEMA = "rmake.agent.request/1"
RESPONSE_SCHEMA = "rmake.agent.response/1"

SYSTEM_PROMPT = """You are a release engineer's assistant for a compiler toolchain. A fast
pre-push check failed. Find the cause in the source code and fix it.

Rules (they are enforced by the caller, patches that break them are discarded):
- Fix the cause in source code. Never weaken, skip, delete or reorder tests, golden files or
  checks, and never edit build or pipeline configuration.
- Do not touch files in the protected list.
- Change as little as possible. Prefer a one-line fix over a rewrite.
- If you cannot fix it safely from the information given, say so: return no files.

Reply with ONE JSON object and nothing else:
{"summary": "<one sentence>", "rationale": "<why this is the cause>",
 "files": [{"path": "<relative path>", "content": "<the COMPLETE new content of that file>"}]}
Only list files you change. Never rewrite a file whose context is marked truncated."""


class AdapterError(Exception):
    pass


def is_loopback(host: str) -> bool:
    if host == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        pass
    try:
        infos = socket.getaddrinfo(host, None)
    except OSError:
        return False
    return bool(infos) and all(ipaddress.ip_address(i[4][0]).is_loopback for i in infos)


def build_messages(req: dict) -> list:
    triage = req.get("triage") or {}
    root = triage.get("root_cause") or {}
    parts = [
        f"Project: {req.get('project')}",
        f"Failed stage: {req.get('failed_stage')}",
        f"Attempt: {req.get('attempt')}",
        f"Triage headline: {triage.get('headline', '(none)')}",
    ]
    if root:
        parts.append(f"Probable root cause (rule-based): {root.get('summary')}")
        parts.append(f"Evidence: {(root.get('evidence') or [''])[0]}")
    parts.append("Protected (do not change): " + ", ".join(req.get("constraints", {}).get("protected", [])))
    parts.append("Log tail:\n" + "\n".join((req.get("log_tail") or [])[-60:]))
    if req.get("diff"):
        parts.append("Uncommitted changes (git diff):\n" + req["diff"])
    prev = req.get("previous")
    if prev:
        parts.append(
            f"Your previous attempt was refused: {prev.get('rejected_because')}\n"
            f"Verification triage after your patch: {json.dumps(prev.get('verification_triage'))[:1500]}"
        )
    for f in req.get("context_files", []):
        note = "  (TRUNCATED - do not rewrite this file)" if f.get("truncated") else ""
        parts.append(f"=== file: {f['path']}{note} ===\n{f['content']}")
    return [{"role": "system", "content": SYSTEM_PROMPT}, {"role": "user", "content": "\n\n".join(parts)}]


def chat(url: str, model: str, key: str | None, timeout: float, messages: list) -> str:
    body = json.dumps({"model": model, "messages": messages, "temperature": 0}).encode("utf-8")
    headers = {"Content-Type": "application/json"}
    if key:
        headers["Authorization"] = f"Bearer {key}"
    request = urllib.request.Request(url.rstrip("/") + "/chat/completions", data=body, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=timeout) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        raise AdapterError(f"model endpoint returned HTTP {e.code}: {e.read()[:300]!r}") from e
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise AdapterError(f"cannot reach the model endpoint: {e}") from e
    try:
        return data["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError) as e:
        raise AdapterError(f"unexpected response shape from the model endpoint: {str(data)[:300]}") from e


def parse_model_json(text: str) -> dict:
    """Models wrap JSON in prose or ``` fences; take the outermost object."""
    fenced = re.search(r"```(?:json)?\s*(\{.*\})\s*```", text, re.DOTALL)
    candidate = fenced.group(1) if fenced else text
    start, end = candidate.find("{"), candidate.rfind("}")
    if start < 0 or end <= start:
        raise AdapterError("the model reply contains no JSON object")
    try:
        return json.loads(candidate[start : end + 1])
    except json.JSONDecodeError as e:
        raise AdapterError(f"the model reply is not valid JSON: {e}") from e


def safe_rel(path: str) -> str:
    if not isinstance(path, str) or not path or path.startswith("/") or "\\" in path or ":" in path:
        raise AdapterError(f"unsafe path from the model: {path!r}")
    if any(part in ("", ".", "..") for part in path.split("/")):
        raise AdapterError(f"unsafe path from the model: {path!r}")
    return path


def make_patch(root: Path, files: list, truncated: set) -> str:
    chunks = []
    for item in files:
        rel = safe_rel(item.get("path"))
        content = item.get("content")
        if not isinstance(content, str):
            raise AdapterError(f"no content for {rel}")
        if rel in truncated:
            raise AdapterError(f"{rel} was truncated in the context; refusing to rewrite it blind")
        target = root / rel
        if target.exists():
            try:
                old = target.read_bytes().decode("utf-8")
            except UnicodeDecodeError as e:
                raise AdapterError(f"{rel} is not UTF-8 text") from e
            crlf = "\r\n" in old
            new = content.replace("\r\n", "\n")
            if not new.endswith("\n"):
                new += "\n"
            if not old.endswith("\n"):
                raise AdapterError(f"{rel} has no trailing newline; unsupported by this adapter")
            if crlf:
                new = new.replace("\n", "\r\n")
            if old == new:
                continue
            diff = difflib.unified_diff(old.splitlines(True), new.splitlines(True), f"a/{rel}", f"b/{rel}", n=3)
            chunks.append(f"diff --git a/{rel} b/{rel}\n" + "".join(diff))
        else:
            new = content.replace("\r\n", "\n")
            if not new.endswith("\n"):
                new += "\n"
            lines = new.splitlines(True)
            chunks.append(
                f"diff --git a/{rel} b/{rel}\nnew file mode 100644\n--- /dev/null\n+++ b/{rel}\n"
                f"@@ -0,0 +1,{len(lines)} @@\n" + "".join("+" + line for line in lines)
            )
    return "".join(chunks)


def write_response(path: str, summary: str, rationale: str, patch: str) -> None:
    with open(path, "w", encoding="utf-8", newline="") as fh:
        json.dump({"schema": RESPONSE_SCHEMA, "summary": summary, "rationale": rationale, "patch": patch}, fh)


def main(argv: list) -> int:
    if len(argv) != 3:
        print("usage: agent_openai.py <request.json> <response.json>", file=sys.stderr)
        return 2
    req_path, resp_path = argv[1], argv[2]
    try:
        with open(req_path, encoding="utf-8") as fh:
            req = json.load(fh)
        if req.get("schema") != REQUEST_SCHEMA:
            raise AdapterError(f"unsupported request schema {req.get('schema')!r}")
        model = os.environ.get("RMAKE_AGENT_MODEL")
        if not model:
            raise AdapterError("RMAKE_AGENT_MODEL is not set (and listed in preflight.agent.env_passthrough?)")
        url = os.environ.get("RMAKE_AGENT_URL", "http://127.0.0.1:11434/v1")
        host = urlparse(url).hostname or ""
        if not is_loopback(host) and os.environ.get("RMAKE_AGENT_ALLOW_REMOTE") != "1":
            raise AdapterError(
                f"{host!r} is not a loopback address. The prompt contains source code; "
                "set RMAKE_AGENT_ALLOW_REMOTE=1 only if sending it there is acceptable."
            )
        timeout = float(os.environ.get("RMAKE_AGENT_TIMEOUT", "150"))
        reply = chat(url, model, os.environ.get("RMAKE_AGENT_KEY"), timeout, build_messages(req))
        try:
            data = parse_model_json(reply)
        except AdapterError as e:
            write_response(resp_path, f"no usable fix: {e}", "", "")
            return 0
        files = data.get("files") or []
        truncated = {f["path"] for f in req.get("context_files", []) if f.get("truncated")}
        patch = make_patch(Path.cwd(), files, truncated) if files else ""
        write_response(resp_path, str(data.get("summary", "")), str(data.get("rationale", "")), patch)
        return 0
    except AdapterError as e:
        print(f"agent_openai: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
