"""Execute the documented resource and tool functions against loopback HTTP."""
import argparse
import contextlib
import importlib
import importlib.util
import io
import json
from pathlib import Path
import re
import sys
import unittest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.dont_write_bytecode = True
from test_client import END, TOKEN, JsonResult, RemoteClientTests, json_reply, run_record, sse_reply

README_URL, README_TOKEN = '"http://127.0.0.1:4100"', '"YOUR_BEARER_TOKEN"'


def readme_python_blocks():
    """The README's quickstart block and its waiting-run follow-up block (None when either is missing)."""
    text = (HERE.parent / "README.md").read_text(encoding="utf-8")
    blocks = re.findall(r"```python\n(.*?)```", text, re.S)
    quickstart = next((block for block in blocks if README_URL in block), None)
    follow_up = next((block for block in blocks if 'while run["status"] == "waiting"' in block), None)
    return quickstart, follow_up


class ExampleTests(RemoteClientTests):
    def example(self):
        spec = importlib.util.spec_from_file_location("python_client_example_s2", HERE.parent / "examples" / "connect.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def test_documented_assistant_run(self):
        server = self.fixture([
            json_reply({"id": "preset/1", "entryId": "echo"}),
            json_reply(run_record(output="assistant answer")),
        ])
        client = self.client(server)
        self.assertTrue(hasattr(client, "assistants"), "The documented assistants API must exist")
        result = self.example().run_assistant(client, "preset/1", "hello")
        self.assertEqual(result["output"], "assistant answer")
        self.wire(server, [("GET", "/studio/v1/presets/preset%2F1"), ("POST", "/studio/v1/runs")])
        self.assertEqual(server.calls[1]["body"], {"entry": "echo", "preset": {"id": "preset/1"}, "input": "hello"})
        self.assertEqual(server.calls[1]["headers"].get("prefer"), "respond-early")

    def test_documented_interrupt_answer(self):
        server = self.fixture([
            json_reply({"id": "pause/1", "decisions": ["answer"]}),
            json_reply({"interrupt": {"id": "pause/1", "status": "resolved"}}, 202),
        ])
        client = self.client(server)
        self.assertTrue(hasattr(client, "interrupts"), "The documented interrupts API must exist")
        result = self.example().answer_interrupt(client, "pause/1", {"choice": "blue"}, "answer-once")
        self.assertEqual(result["interrupt"]["status"], "resolved")
        self.wire(server, [("GET", "/studio/v1/interrupts/pause%2F1"),
                           ("POST", "/studio/v1/interrupts/pause%2F1/resolve")])
        self.assertEqual(server.calls[1]["body"], {"decision": "answer", "answer": {"choice": "blue"}})
        self.assertEqual(server.calls[1]["headers"]["prefer"], "respond-async")
        self.assertEqual(server.calls[1]["headers"]["idempotency-key"], "answer-once")

    def test_documented_interrupt_refuses_inapplicable_answer(self):
        server = self.fixture([json_reply({"id": "approval", "decisions": ["approve", "reject"]})])
        client = self.client(server)
        self.assertTrue(hasattr(client, "interrupts"), "The documented interrupts API must exist")
        with self.assertRaisesRegex(ValueError, "does not accept an answer"):
            self.example().answer_interrupt(client, "approval", True, "answer-once")
        self.assertEqual(len(server.calls), 1)
        self.assertEqual(server.calls[0]["method"], "GET")

    def test_documented_tool_call(self):
        api = importlib.import_module("omega_client")
        self.assertTrue(callable(getattr(api, "as_tool", None)), "The documented as_tool API must exist")
        server = self.fixture([
            json_reply(run_record("r-tool", "running"), 202),
            sse_reply(END),
            json_reply(run_record("r-tool", output={"answer": "from deployed run"})),
        ])
        result = self.example().ask_deployed_agent(self.client(server), "echo", "hello", "calling-run", "tool-call")
        self.assertEqual(result, {"answer": "from deployed run"})
        self.wire(server, [("POST", "/studio/v1/runs"), ("GET", "/studio/v1/runs/r-tool/stream"),
                           ("GET", "/studio/v1/runs/r-tool")])
        self.assertEqual(server.calls[0]["body"], {"entry": "echo", "input": "hello"})
        self.assertEqual(server.calls[0]["headers"]["prefer"], "respond-async")
        self.assertEqual(server.calls[0]["headers"]["idempotency-key"], "remote_answer:calling-run:tool-call")


    def run_readme(self, server, *blocks):
        quickstart = blocks[0]
        self.assertIn(README_URL, quickstart)
        self.assertIn(README_TOKEN, quickstart)
        local = quickstart.replace(README_URL, repr(server.url)).replace(README_TOKEN, repr(TOKEN))
        namespace, out = {}, io.StringIO()
        with contextlib.redirect_stdout(out):
            for block in (local, *blocks[1:]):
                exec(compile(block, "README.md", "exec"), namespace)
        return out.getvalue().splitlines()

    def test_readme_quickstart_runs_the_named_entry(self):
        quickstart, _ = readme_python_blocks()
        self.assertIsNotNone(quickstart, "The README must keep its Python quickstart")
        self.assertNotIn('["entries"][0]', quickstart, "The quickstart must pick its entry by id, not by list position")
        server = self.fixture([
            json_reply({"id": "t1", "entryId": "support"}),
            json_reply(run_record(status="succeeded", threadId="t1", entryId="support", output="Your order is in transit.")),
        ])
        lines = self.run_readme(server, quickstart)
        self.wire(server, [("POST", "/studio/v1/threads"), ("POST", "/studio/v1/threads/t1/runs")])
        self.assertEqual(server.calls[0]["body"], {"entryId": "support"})
        self.assertEqual(server.calls[1]["body"]["input"], {"message": "Where is my order A-1001?"})
        self.assertEqual(lines, ["succeeded Your order is in transit."])

    def test_readme_resolves_a_waiting_run(self):
        quickstart, follow_up = readme_python_blocks()
        self.assertIsNotNone(quickstart, "The README must keep its Python quickstart")
        self.assertIsNotNone(follow_up, "The README must show how to resolve a waiting run")
        waiting = {"waiting": {"kind": "approval", "label": "Policy approval"}}
        pause = {"id": "pause-1", "runId": "r1", "kind": "approval", "label": "Policy approval",
                 "decisions": ["approve", "reject"], "status": "pending"}
        server = self.fixture([
            json_reply({"id": "t1", "entryId": "support"}),
            json_reply(run_record(status="waiting", threadId="t1", entryId="support", output=waiting)),
            json_reply({"interrupts": [pause], "pending": 1, "lastEventId": None}),
            json_reply({"interrupt": {**pause, "status": "resolved"}, "receipt": {}, "run": run_record(status="running")}),
            json_reply(run_record(status="succeeded", threadId="t1", entryId="support", output="Approved and sent.")),
        ])
        lines = self.run_readme(server, quickstart, follow_up)
        self.wire(server, [("POST", "/studio/v1/threads"), ("POST", "/studio/v1/threads/t1/runs"),
                           ("GET", "/studio/v1/interrupts?status=pending&runId=r1"),
                           ("POST", "/studio/v1/interrupts/pause-1/resolve"), ("GET", "/studio/v1/runs/r1/join")])
        self.assertEqual(server.calls[3]["body"], {"decision": "approve"})
        self.assertEqual(lines[0].split()[0], "waiting")
        self.assertEqual(lines[1:], ["waiting on approval Policy approval ['approve', 'reject']", "succeeded Approved and sent."])


def load_tests(_loader, _tests, _pattern):
    return unittest.TestSuite(ExampleTests(name) for name in sorted(ExampleTests.__dict__) if name.startswith("test_"))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", required=True, type=Path)
    args = parser.parse_args()
    if not args.report.is_absolute():
        parser.error("--report must be absolute")
    suite = load_tests(None, None, None)
    result = unittest.TextTestRunner(verbosity=2, resultclass=JsonResult).run(suite)
    report = {"evidence": "deterministic-loopback-executable-examples", "tests_run": result.testsRun,
              "successful": result.wasSuccessful(), "cases": result.cases,
              "counts": {status: sum(case["status"] == status for case in result.cases)
                         for status in ("PASS", "FAIL", "ERROR", "SKIP")}}
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    return 0 if result.wasSuccessful() else 1


if __name__ == "__main__":
    raise SystemExit(main())
