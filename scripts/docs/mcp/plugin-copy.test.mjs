/**
 * The docs MCP server from a copy with no `.git` (OME-2574): the Claude Code plugin cache
 * (`claude plugin install omega@omega` copies the tree to ~/.claude/plugins/cache/omega/omega/<version>
 * without `.git`), a GitHub "Download ZIP" or a release tarball. Copy this checkout's tracked files
 * into a plugin-cache-shaped temporary directory, start the server there exactly as
 * `.claude-plugin/plugin.json` does (`server.mjs --auto-build`, default site directory), and check
 *   - search_docs returns hits (before the fix every call answered "built from dev, but the
 *     checkout is at unknown", and --auto-build could never fix it);
 *   - `status` then reports the site as current, matched by the package version it recorded;
 *   - a site recorded for another source is still refused, naming the build command.
 *
 *   node --test scripts/docs/mcp/plugin-copy.test.mjs
 */

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { constants, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { STAMP } from "./site.mjs";
import { startClient } from "./test-client.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-docs-mcp-plugin-")));
const plugin = path.join(scratch, "plugins", "cache", "omega", "omega", "0.0.1");
const server = path.join(plugin, "scripts", "docs", "mcp", "server.mjs");
const site = path.join(plugin, ".omega", "docs-site");
// GIT_CEILING_DIRECTORIES keeps git from finding a repository above the copy (a TMPDIR inside a checkout).
const env = { ...process.env, NODE_NO_WARNINGS: "1", OMEGA_DOCS_SITE: "", GIT_CEILING_DIRECTORIES: scratch };
const version = JSON.parse(readFileSync(path.join(REPO, "package.json"), "utf8")).version;

before(() => {
  // The tracked files, as the plugin installer copies them: no .git, nothing ignored.
  const files = execFileSync("git", ["-C", REPO, "ls-files", "-z", "--cached"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split("\0").filter(Boolean);
  for (const file of files) {
    const from = path.join(REPO, file);
    const to = path.join(plugin, file);
    mkdirSync(path.dirname(to), { recursive: true });
    try {
      copyFileSync(from, to, constants.COPYFILE_FICLONE);
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "EISDIR") throw error; // a deleted file, or a submodule
    }
  }
  const git = spawnSync("git", ["rev-parse", "HEAD"], { cwd: plugin, env, encoding: "utf8" });
  assert.notEqual(git.status, 0, "the copy must not be inside a git checkout");
});

after(() => {
  rmSync(scratch, { recursive: true, force: true });
});

function status() {
  const run = spawnSync(process.execPath, [server, "status"], { cwd: scratch, env, encoding: "utf8" });
  return { code: run.status, state: JSON.parse(run.stdout) };
}

test("a plugin copy with no .git: --auto-build builds a site the server accepts, and search_docs answers", async () => {
  const client = startClient(process.execPath, [server, "--auto-build"], { cwd: scratch, env, timeoutMs: 300_000 });
  try {
    await client.initialize();
    const tools = (await client.request("tools/list")).result.tools;
    assert.ok(tools.some((tool) => tool.name === "search_docs"));
    const result = await client.callTool("search_docs", { query: "OMEGA_OFFLINE", limit: 3 });
    assert.equal(result.isError, false, result.content?.[0]?.text);
    assert.ok(result.structuredContent.hits.length > 0, "at least one hit");
    assert.equal(result.structuredContent.hits[0].page, "reference/env");
    const again = await client.callTool("list_pages", {});
    assert.equal(again.isError, false, again.content?.[0]?.text);
    assert.deepEqual(client.stray, []);
  } finally {
    await client.close();
  }
  const stamp = JSON.parse(readFileSync(path.join(site, STAMP), "utf8"));
  assert.equal(stamp.source, `package-${version}`);
  const { code, state } = status();
  assert.equal(state.head, "unknown");
  assert.equal(state.source, `package-${version}`);
  assert.equal(state.current, true, state.problem);
  assert.equal(code, 0);
});

test("a plugin copy with no .git: a site recorded for another source is refused with the build command", () => {
  const file = path.join(site, STAMP);
  const original = readFileSync(file, "utf8");
  try {
    writeFileSync(file, JSON.stringify({ ...JSON.parse(original), source: "package-0.0.0-older" }));
    const { code, state } = status();
    assert.equal(code, 1);
    assert.equal(state.current, false);
    assert.match(state.problem, /built from package-0\.0\.0-older, but this copy \(no git checkout\) is package-.*server\.mjs build/);
  } finally {
    writeFileSync(file, original);
  }
  assert.equal(status().state.current, true, "restored");
});
