/**
 * When the agent-facing outputs say "Omega is pre-release" (OME-2570).
 *
 * The root package.json of a pnpm workspace is `"private": true` even when its packages are
 * published, so the flag follows the version alone: 0.x or a pre-release suffix says
 * pre-release, a 1.x release does not.
 *
 *   node --test docs/public-docs/site/tests/prerelease-flag.test.mjs
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { isPrerelease } from "../emit/_agent.mjs";

function repoWith(pkg) {
  const root = mkdtempSync(path.join(tmpdir(), "omega-prerelease-"));
  if (pkg) writeFileSync(path.join(root, "package.json"), JSON.stringify(pkg));
  return root;
}

const cases = [
  ["a private workspace root at a released version", { private: true, version: "1.0.1" }, false],
  ["a public root at a released version", { version: "2.3.0" }, false],
  ["a 0.x version", { private: true, version: "0.1.0" }, true],
  ["a pre-release suffix", { private: true, version: "1.1.0-rc.1" }, true],
  ["no version", { private: true }, true],
  ["no package.json", null, true],
];

for (const [name, pkg, expected] of cases) {
  test(`prerelease flag: ${name} -> ${expected}`, () => {
    const root = repoWith(pkg);
    try {
      assert.equal(isPrerelease(root), expected);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}
