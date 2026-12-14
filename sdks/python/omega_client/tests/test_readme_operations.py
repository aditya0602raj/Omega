"""The README's Operations list names each client resource once, with exactly the methods it exposes.

The README is also the PyPI page, so a stale or duplicated bullet is what a new user reads first. No network is used.
"""
import argparse
import importlib.util
import inspect
import json
from pathlib import Path
import re
import sys
import unittest

sys.dont_write_bytecode = True
_spec = importlib.util.spec_from_file_location("readme_operations_helpers", Path(__file__).with_name("test_client.py"))
_helpers = importlib.util.module_from_spec(_spec)
sys.modules[_spec.name] = _helpers
_spec.loader.exec_module(_helpers)
import omega_client  # noqa: E402  (test_client.py puts this checkout's src first on sys.path)

README = Path(__file__).resolve().parent.parent / "README.md"
# A method list: a bullet that opens with `resource.method` followed by at least one more backticked method name,
# joined by ", " or " and ". A bullet about one method ("`crons.update` also takes ...") is contract prose, not a list.
LEAD = re.compile(r"- `(?P<resource>[a-z_]+(?:\.[a-z_]+)*)\.(?P<first>[a-z_]+)`(?P<rest>(?:(?:, | and )`[a-z_]+`)+)")
# Bullets that open with a few methods and then state a shared contract ("`runs.create`, `wait` and `stream` take ...").
CONTRACT_VERB = re.compile(r"\s+(?:take|takes|accept|accepts)\b")
# A resource with one method is listed by a bullet that is only that method: "- `traces.get`."
SINGLE = re.compile(r"- `(?P<resource>[a-z_]+(?:\.[a-z_]+)*)\.(?P<first>[a-z_]+)`\.$")


def operations_section(text):
    start = text.index("\n## Operations\n")
    end = text.find("\n## ", start + 1)
    return text[start:end if end != -1 else len(text)]


def method_lists(section):
    """{resource: [list of method lists]}, one entry per listing bullet."""
    found = {}
    for line in section.splitlines():
        single = SINGLE.match(line)
        if single:
            found.setdefault(single["resource"], []).append([single["first"]])
            continue
        match = LEAD.match(line)
        if not match or CONTRACT_VERB.match(line[match.end():]):
            continue
        methods = [match["first"], *re.findall(r"`([a-z_]+)`", match["rest"])]
        found.setdefault(match["resource"], []).append(methods)
    return found


def resources(obj, prefix=""):
    out = {}
    for name, value in vars(obj).items():
        if name.startswith("_") or type(value).__module__.split(".")[0] != omega_client.__name__ or not type(value).__name__.startswith("_"):
            continue
        out[prefix + name] = value
        out.update(resources(value, prefix + name + "."))
    return out


def public_methods(obj):
    # camelCase aliases kept for TS SDK parity (`memory.dreamHistory`) are not listed; their snake_case names are.
    return sorted(name for name, value in inspect.getmembers(type(obj))
                  if not name.startswith("_") and callable(value) and name == name.lower())


class ReadmeOperations(unittest.TestCase):
    def setUp(self):
        self.lists = method_lists(operations_section(README.read_text(encoding="utf-8")))
        # Construction sends no request.
        self.resources = resources(omega_client.connect("http://127.0.0.1:9", "synthetic-token"))

    def test_the_client_exposes_the_resources_the_readme_documents(self):
        self.assertTrue({"threads", "threads.chat", "runs", "assistants", "interrupts", "crons", "store"} <= set(self.resources))

    def test_each_resource_has_exactly_one_method_list(self):
        for name in sorted(self.resources):
            with self.subTest(resource=name):
                self.assertEqual(len(self.lists.get(name, [])), 1, f"{name}: {self.lists.get(name)}")

    def test_each_method_list_matches_the_public_methods(self):
        for name, obj in sorted(self.resources.items()):
            listed = self.lists.get(name, [[]])[0]
            with self.subTest(resource=name):
                self.assertEqual(len(listed), len(set(listed)), f"{name} lists a method twice: {listed}")
                self.assertEqual(sorted(listed), public_methods(obj))

    def test_no_method_list_names_an_unknown_resource(self):
        self.assertEqual(sorted(set(self.lists) - set(self.resources)), [])


def load_tests(_loader, _tests, _pattern):
    return unittest.TestSuite(ReadmeOperations(name) for name in sorted(ReadmeOperations.__dict__)
                              if name.startswith("test_"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", type=Path)
    args = parser.parse_args()
    if args.report is not None and not args.report.is_absolute():
        parser.error("--report must be an absolute path")
    result = unittest.TextTestRunner(verbosity=2, resultclass=_helpers.JsonResult).run(load_tests(None, None, None))
    if args.report is not None:
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(json.dumps({"evidence": "static-readme-check", "native_acceptance": False,
            "tests_run": result.testsRun, "successful": result.wasSuccessful(),
            "counts": {status: sum(case["status"] == status for case in result.cases)
                       for status in ("PASS", "FAIL", "ERROR", "SKIP")}, "cases": result.cases}, indent=2) + "\n", encoding="utf-8")
    raise SystemExit(0 if result.wasSuccessful() else 1)
