import assert from "node:assert/strict";
import { test } from "node:test";
import { lintFileContent } from "./lint-format-check.mjs";

test("accepts clean LF text and valid JSON", () => {
  assert.deepEqual(lintFileContent("packages/core/src/a.ts", "export const x = 1;\n"), []);
  assert.deepEqual(lintFileContent("package.json", '{"name":"ok"}\n'), []);
});

test("flags CRLF, missing EOF newline, invalid JSON, conflict markers, and focused tests", () => {
  assert.ok(lintFileContent("a.ts", "const x = 1;\r\n").some((m) => /CRLF/.test(m)));
  assert.ok(lintFileContent("a.ts", "const x = 1;").some((m) => /trailing newline/.test(m)));
  assert.ok(lintFileContent("a.json", "{bad}\n").some((m) => /invalid JSON/.test(m)));
  const conflict = `${"<".repeat(7)} HEAD\nfoo\n${"=".repeat(7)}\nbar\n${">".repeat(7)} main\n`;
  assert.ok(lintFileContent("a.ts", conflict).some((m) => /conflict markers/.test(m)));
  const focused = `${"it"}.only("x", () => {});\n`;
  assert.ok(lintFileContent("a.test.ts", focused).some((m) => /focused test/.test(m)));
});
