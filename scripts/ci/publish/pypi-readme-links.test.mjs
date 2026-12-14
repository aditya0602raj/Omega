// The PyPI long-description checks: no link PyPI cannot resolve, and GA metadata for omega-client.
// Run: node --test scripts/ci/publish/
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { REPO_ROOT } from "./lib.mjs";
import { relativeLinks } from "./pypi-readme-links.mjs";

const SCRIPT = fileURLToPath(new URL("./pypi-readme-links.mjs", import.meta.url));
const CLIENT = join(REPO_ROOT, "sdks", "python", "omega_client");

test("every relative link form is refused: parent, dot, bare, root, anchor, image, reference and HTML", () => {
  const text = [
    "See [bulk](../../../docs/x.md) and [here](./x) and [docs](docs/x.md).",
    "Root [r](/x), [frag](x.md#a), [anchor](#top) and ![logo](img/logo.png).",
    "[ref]: docs/ref.md",
    '<a href="docs/a.md">a</a> <img src="img/b.png">',
  ].join("\n");
  assert.deepEqual(relativeLinks(text), [
    { line: 1, target: "../../../docs/x.md" },
    { line: 1, target: "./x" },
    { line: 1, target: "docs/x.md" },
    { line: 2, target: "/x" },
    { line: 2, target: "x.md#a" },
    { line: 2, target: "#top" },
    { line: 2, target: "img/logo.png" },
    { line: 3, target: "docs/ref.md" },
    { line: 4, target: "docs/a.md" },
    { line: 4, target: "img/b.png" },
  ]);
});

test("absolute links pass, and nothing in fenced code, code spans or HTML comments is read", () => {
  const text = [
    "[a](https://github.com/future-agi/omega/blob/main/docs/x.md#y) [b](http://example.com) [m](mailto:oss@futureagi.com)",
    "[ref]: https://example.com/ref",
    '<a href="https://example.com">x</a>',
    "Inline `[c](docs/c.md)` stays code.",
    "<!-- [d](docs/d.md) -->",
    "```python",
    "x = '[e](docs/e.md)'",
    "```",
    "~~~",
    "[f](docs/f.md)",
    "~~~",
  ].join("\n");
  assert.deepEqual(relativeLinks(text), []);
});

test("the CLI exits 1 and names each relative link, 0 when all are absolute, 2 on usage", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pypi-readme-links-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bad = join(dir, "bad.md");
  const good = join(dir, "good.md");
  writeFileSync(bad, "ok\n[x](../docs/x.md)\n");
  writeFileSync(good, "[x](https://example.com/x)\n");
  const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
  const failed = run(bad);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /bad\.md:2: \.\.\/docs\/x\.md is not an absolute https:\/\/ link/);
  assert.equal(run(good).status, 0);
  assert.equal(run().status, 2);
  assert.equal(run(join(dir, "missing.md")).status, 2);
});

test("the omega-client README, its PyPI long description, holds no relative link", () => {
  const pyproject = readFileSync(join(CLIENT, "pyproject.toml"), "utf8");
  assert.match(pyproject, /^readme = "README\.md"$/m);
  assert.deepEqual(relativeLinks(readFileSync(join(CLIENT, "README.md"), "utf8")), []);
});

test("omega-client declares GA status and the Python versions it supports", () => {
  const pyproject = readFileSync(join(CLIENT, "pyproject.toml"), "utf8");
  assert.match(pyproject, /"Development Status :: 5 - Production\/Stable"/);
  assert.doesNotMatch(pyproject, /Development Status :: [1-4] /);
  for (const minor of ["3.10", "3.11", "3.12", "3.13"]) assert.match(pyproject, new RegExp(`"Programming Language :: Python :: ${minor.replace(".", "\\.")}"`));
  assert.match(pyproject, /^requires-python = ">=3\.10"$/m);
});

test("publish.yml runs the link check on the omega-client README before the PyPI upload", () => {
  const workflow = readFileSync(join(REPO_ROOT, ".github", "workflows", "publish.yml"), "utf8");
  const check = workflow.indexOf("node scripts/ci/publish/pypi-readme-links.mjs sdks/python/omega_client/README.md");
  const upload = workflow.indexOf("twine upload");
  assert.ok(check > 0, "publish.yml does not run the PyPI README link check");
  assert.ok(check < upload, "the PyPI README link check runs after the upload");
});
