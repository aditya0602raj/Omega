// The build-from-source route builds the workspace once (OME-2557). install.sh installs the
// dependencies and builds the CLI by itself, so README Option C runs it straight after the clone,
// with no `pnpm install` or `pnpm build` before it, and the installation page's One-command
// install gives the same steps.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const read = (file) => readFileSync(path.join(REPO, file), "utf8");

/** The text under `heading`, up to the next heading of the same or a higher level outside a fence. */
function section(file, heading) {
  const lines = read(file).split("\n");
  const start = lines.indexOf(heading);
  assert.ok(start >= 0, `${file}: expected the heading '${heading}'`);
  const level = heading.match(/^#+/)[0].length;
  const out = [];
  let fenced = false;
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith("```")) fenced = !fenced;
    else if (!fenced && new RegExp(`^#{1,${level}} `).test(line)) break;
    out.push(line);
  }
  return out.join("\n");
}

/** The commands of the first fenced block in `text`, comments dropped, up to the first `./install.sh`. */
function installSteps(text) {
  const fence = /^```[^\n]*\n([\s\S]*?)\n```/m.exec(text);
  assert.ok(fence, "expected a fenced block");
  const lines = fence[1].split("\n").map((line) => line.replace(/(^|\s+)#.*$/, "").trim()).filter(Boolean);
  const end = lines.indexOf("./install.sh");
  assert.ok(end >= 0, `expected a plain './install.sh' step in:\n${fence[1]}`);
  return lines.slice(0, end + 1);
}

const CLONE = ["git clone https://github.com/future-agi/omega.git", "cd omega"];
const OPTION_C = section("README.md", "### Option C: Build from source, CLI, and Python SDK");
const ONE_COMMAND = section("docs/public-docs/get-started/installation.md", "### One-command install");

test("README Option C runs install.sh straight after the clone, with no pnpm step before it", () => {
  assert.deepEqual(installSteps(OPTION_C), [...CLONE, "./install.sh"]);
});

test("the installation page's One-command install gives the same steps as README Option C", () => {
  assert.deepEqual(installSteps(ONE_COMMAND), ["./install.sh"]);
  const prose = ONE_COMMAND.slice(0, ONE_COMMAND.indexOf("```"));
  assert.match(prose, /After `git clone` and `cd omega`, run it alone/);
  assert.match(prose, /installs dependencies, builds/);
});

test("install.sh still installs and builds by itself when it builds from source", () => {
  const script = read("install.sh");
  assert.match(script, /^\s*pnpm install --frozen-lockfile$/m);
  assert.match(script, /^\s*pnpm --filter "@omega\/cli\.\.\." build$/m);
  assert.match(script, /^\s*pnpm --filter "@omega\/cli" bundle$/m);
});
