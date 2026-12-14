// OME-2624: CONTRIBUTING's setup is enough for the API report checks, and it names the packages
// the API report rule covers by pointing at the files that list them, which agree with each other.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { TOOL_DIRECTORY } from "./api-reports.mjs";
import { REPO_ROOT, REPORTS_DIRECTORY, STABILITY_FILE, readJson } from "./lib/policy.mjs";

const contributing = readFileSync(path.join(REPO_ROOT, "CONTRIBUTING.md"), "utf8");

test("CONTRIBUTING's setup block installs API Extractor", () => {
  const setup = /## Your first change[\s\S]*?```bash\n([\s\S]*?)```/.exec(contributing)?.[1] ?? "";
  assert.match(setup, new RegExp(`^npm ci --ignore-scripts --prefix ${TOOL_DIRECTORY}$`, "m"));
});

test("CONTRIBUTING points the API report rule at the shipped-package lists, and those lists agree", () => {
  assert.match(contributing, /`release\/distribution\.json`/);
  assert.match(contributing, /`release\/export-stability\.json`/);
  const { ship } = readJson(REPO_ROOT, "release/distribution.json");
  const shipped = [ship.cli, ...ship.libraries].sort();
  const reported = Object.keys(readJson(REPO_ROOT, STABILITY_FILE).packages).sort();
  assert.deepEqual(reported, shipped);
  const folders = readdirSync(path.join(REPO_ROOT, REPORTS_DIRECTORY))
    .filter((name) => statSync(path.join(REPO_ROOT, REPORTS_DIRECTORY, name)).isDirectory())
    .sort();
  assert.deepEqual(folders, shipped.map((name) => name.replace(/^@omega\//, "")).sort());
});
