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
import { createServer } from "node:http";
import { absoluteLinks, linkStatus, relativeLinks } from "./pypi-readme-links.mjs";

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
  const check = workflow.indexOf("node scripts/ci/publish/pypi-readme-links.mjs --http sdks/python/omega_client/README.md");
  const upload = workflow.indexOf("twine upload");
  assert.ok(check > 0, "publish.yml does not run the PyPI README link check with --http (each link must answer 2xx)");
  assert.ok(check < upload, "the PyPI README link check runs after the upload");
});

test("absoluteLinks lists each distinct http(s) target once, outside code, in file order", () => {
  const text = [
    "[a](https://example.com/a#x) [m](mailto:oss@futureagi.com) [rel](docs/x.md)",
    "`[c](https://example.com/code)` [again](https://example.com/a#x)",
    '<a href="http://example.com/b">b</a>',
    "```",
    "[f](https://example.com/fenced)",
    "```",
  ].join("\n");
  assert.deepEqual(absoluteLinks(text), [
    { line: 1, target: "https://example.com/a#x" },
    { line: 3, target: "http://example.com/b" },
  ]);
});

test("linkStatus passes a 2xx, retries a 5xx, stops on a 404, and drops the #fragment", async () => {
  const calls = [];
  const fake = (answers) => async (url) => {
    calls.push(url);
    const next = answers.shift();
    if (next instanceof Error) throw next;
    return { status: next, body: null };
  };
  assert.deepEqual(await linkStatus("https://x.test/a#frag", { fetchImpl: fake([200]), delayMs: 0 }), { ok: true, status: 200 });
  assert.equal(calls.at(-1), "https://x.test/a");
  calls.length = 0;
  assert.deepEqual(await linkStatus("https://x.test/b", { fetchImpl: fake([503, new Error("reset"), 200]), delayMs: 0 }), { ok: true, status: 200 });
  assert.equal(calls.length, 3);
  calls.length = 0;
  assert.deepEqual(await linkStatus("https://x.test/c", { fetchImpl: fake([404, 200]), delayMs: 0 }), { ok: false, status: "HTTP 404" });
  assert.equal(calls.length, 1);
});

test("the CLI with --http exits 1 naming a link that does not answer 2xx, 0 when all do", async (t) => {
  const server = createServer((request, response) => {
    if (request.url === "/moved") {
      response.writeHead(301, { location: "/ok" });
      return response.end();
    }
    response.writeHead(request.url === "/ok" ? 200 : 404);
    response.end("x");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const dir = mkdtempSync(join(tmpdir(), "pypi-readme-links-http-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const good = join(dir, "good.md");
  const bad = join(dir, "bad.md");
  writeFileSync(good, `[ok](${base}/ok#anchor) [moved](${base}/moved)\n`);
  writeFileSync(bad, `[ok](${base}/ok)\n[gone](${base}/gone)\n`);
  const { spawn } = await import("node:child_process");
  const run = (...args) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [SCRIPT, ...args]);
      let stderr = "";
      child.stderr.on("data", (chunk) => (stderr += chunk));
      child.on("close", (status) => resolve({ status, stderr }));
    });
  assert.equal((await run("--http", good)).status, 0);
  const failed = await run("--http", bad);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /bad\.md:2: http:\/\/127\.0\.0\.1:\d+\/gone did not answer 2xx \(HTTP 404\)/);
  assert.equal((await run(bad)).status, 0, "without --http no request is made");
});

test("the omega-client README's Debian/Ubuntu venv prerequisite is a command, not a comment, before the venv step", () => {
  const readme = readFileSync(join(CLIENT, "README.md"), "utf8");
  const apt = readme.search(/^sudo apt-get update && sudo apt-get install -y python3-venv$/m);
  const venv = readme.search(/^python3 -m venv \.venv/m);
  assert.ok(apt >= 0, "the apt-get step must be its own runnable line, not a # comment");
  assert.ok(venv > apt, "the apt-get step must come before python3 -m venv");
  assert.doesNotMatch(readme, /^#\s*sudo apt-get/m);
});
