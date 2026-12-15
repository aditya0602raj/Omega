#!/usr/bin/env python3
"""Verify omega_client __all__, wheel LICENSE metadata, and README Operations parity."""
from __future__ import annotations

import argparse
import json
import re
import sys
import tomllib
import unittest
from pathlib import Path

SDK_ROOT = Path(__file__).resolve().parents[1]
SRC_ROOT = SDK_ROOT / "src"
if str(SRC_ROOT) not in sys.path:
    sys.path.insert(0, str(SRC_ROOT))

import omega_client  # noqa: E402


class TestPublicApiAndDocs(unittest.TestCase):
    def test_license_file_and_pyproject_config(self) -> None:
        license_path = SDK_ROOT / "LICENSE"
        self.assertTrue(license_path.is_file(), "sdks/python/omega_client/LICENSE must exist")
        self.assertIn("Apache License", license_path.read_text(encoding="utf-8"))
        meta = tomllib.loads((SDK_ROOT / "pyproject.toml").read_text(encoding="utf-8"))
        setuptools_cfg = meta.get("tool", {}).get("setuptools", {})
        self.assertIn("LICENSE", setuptools_cfg.get("license-files", []))

    def test_dunder_all_excludes_stdlib_and_typing_leaks(self) -> None:
        self.assertTrue(hasattr(omega_client, "__all__"), "omega_client must define __all__")
        exported = list(omega_client.__all__)
        self.assertGreater(len(exported), 20)
        self.assertEqual(len(exported), len(set(exported)), "__all__ must not have duplicates")
        forbidden_leaks = {
            "Any", "Callable", "Dict", "Iterator", "List", "Mapping", "Optional",
            "Sequence", "Union", "annotations", "get_args", "overload",
            "inspect", "io", "json", "math", "os", "re", "socket", "threading", "time",
            "HTTPError", "URLError", "HTTPException", "HTTPRedirectHandler", "ProxyHandler",
            "Request", "SimpleNamespace", "build_opener", "quote", "unquote", "urlencode",
            "urlsplit",
        }
        leaked = forbidden_leaks.intersection(exported)
        self.assertEqual(leaked, set(), f"stdlib/typing names leaked into __all__: {sorted(leaked)}")
        for name in exported:
            self.assertTrue(hasattr(omega_client, name), f"{name!r} in __all__ is missing on omega_client")
        ns: dict[str, object] = {}
        exec("from omega_client import *", ns)
        imported = {k for k in ns if not k.startswith("__")}
        self.assertEqual(imported, set(exported))

    def test_readme_quickstart_selects_entry_by_id_and_prints_status(self) -> None:
        readme = (SDK_ROOT / "README.md").read_text(encoding="utf-8")
        self.assertNotIn('entries()["entries"][0]', readme)
        self.assertIn('"entryId": entry_id', readme)
        self.assertIn('"support"', readme)
        self.assertIn('run["status"]', readme)
        self.assertIn("interrupts.resolve", readme)

    def test_readme_operations_list_matches_client_public_methods_once_each(self) -> None:
        readme = (SDK_ROOT / "README.md").read_text(encoding="utf-8")
        section = readme.split("## Operations", 1)[1].split("\n## ", 1)[0]
        client = omega_client.connect("http://127.0.0.1:4100", "tok")

        # Parse bullet lines: - **`resource`**: `m1`, `m2`, ...
        resource_bullets: dict[str, list[str]] = {}
        top_level_methods: set[str] = set()
        for line in section.splitlines():
            stripped = line.strip()
            if not stripped.startswith("- "):
                continue
            m_top = re.match(r"^-\s+\*\*Top-level client\*\*:(.*)$", stripped)
            if m_top:
                top_level_methods.update(re.findall(r"`([A-Za-z_][A-Za-z0-9_]*)`", m_top.group(1)))
                continue
            m_res = re.match(r"^-\s+\*\*`([A-Za-z_][A-Za-z0-9_]*)`\*\*:(.*)$", stripped)
            if m_res:
                res_name = m_res.group(1)
                self.assertNotIn(res_name, resource_bullets, f"duplicate resource bullet for {res_name}")
                # Extract method names before any parenthetical sub-resource notes
                main_part = m_res.group(2).split("(", 1)[0]
                resource_bullets[res_name] = re.findall(r"`([A-Za-z_][A-Za-z0-9_]*)`", main_part)

        # Verify every resource object on Client appears once with all public methods
        for attr in sorted(dir(client)):
            if attr.startswith("_"):
                continue
            val = getattr(client, attr)
            if callable(val):
                self.assertIn(attr, top_level_methods, f"top-level method {attr!r} missing from Operations")
                continue
            if isinstance(val, (str, int, float, bool, type(None))):
                continue
            methods = sorted(m for m in dir(val) if not m.startswith("_") and callable(getattr(val, m)))
            if not methods:
                continue
            self.assertIn(attr, resource_bullets, f"resource {attr!r} missing from README Operations")
            documented = resource_bullets[attr]
            self.assertEqual(len(documented), len(set(documented)), f"duplicate methods listed under {attr}")
            missing = set(methods) - set(documented)
            extra = set(documented) - set(methods)
            self.assertEqual(missing, set(), f"resource {attr} missing methods in README: {sorted(missing)}")
            self.assertEqual(extra, set(), f"resource {attr} lists nonexistent methods in README: {sorted(extra)}")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--report", default=None)
    args, remaining = parser.parse_known_args()
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(TestPublicApiAndDocs)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    if args.report:
        Path(args.report).write_text(
            json.dumps({"ok": result.wasSuccessful(), "tests": result.testsRun, "failures": len(result.failures), "errors": len(result.errors)}),
            encoding="utf-8",
        )
    return 0 if result.wasSuccessful() else 1


if __name__ == "__main__":
    raise SystemExit(main())
