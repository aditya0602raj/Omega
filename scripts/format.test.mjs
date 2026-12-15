import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { addedFiles, biomeArgs, parseArgs, resolveBase, selectFiles } from "./format.mjs";

test("parseArgs reads --check, --all and --base, and refuses anything else", () => {
  assert.deepEqual(parseArgs([]), { check: false, all: false, base: null });
  assert.deepEqual(parseArgs(["--check", "--base", "origin/dev"]), {
    check: true,
    all: false,
    base: "origin/dev",
  });
  assert.deepEqual(parseArgs(["--all", "--base=v1"]), { check: false, all: true, base: "v1" });
  assert.equal(parseArgs([], { OMEGA_FORMAT_BASE: "upstream/main" }).base, "upstream/main");
  assert.throws(() => parseArgs(["--write"]), /unknown option --write/);
  assert.throws(() => parseArgs(["--base"]), /needs a git ref/);
});

test("selectFiles keeps JavaScript and TypeScript files once, sorted", () => {
  assert.deepEqual(selectFiles(["b.ts", "", "a.mjs", "README.md", "b.ts", "x.json", "c.tsx "]), [
    "a.mjs",
    "b.ts",
    "c.tsx",
  ]);
});

test("biomeArgs checks without --write and formats with it", () => {
  assert.deepEqual(biomeArgs({ check: true, all: false }, ["a.ts"]), [
    "format",
    "--no-errors-on-unmatched",
    "--files-ignore-unknown=true",
    "a.ts",
  ]);
  assert.deepEqual(biomeArgs({ check: false, all: true }, []), [
    "format",
    "--no-errors-on-unmatched",
    "--files-ignore-unknown=true",
    "--write",
    ".",
  ]);
});

test("addedFiles lists only the files added since the base, plus untracked new ones", () => {
  const dir = mkdtempSync(join(tmpdir(), "omega-format-"));
  const git = (...args) => {
    const result = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  try {
    git("init", "-q", "-b", "main");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "test");
    writeFileSync(join(dir, "old.ts"), "export const a = 1;\n");
    git("add", ".");
    git("commit", "-q", "-m", "base");
    git("checkout", "-q", "-b", "change");
    writeFileSync(
      join(dir, "old.ts"),
      readFileSync(join(dir, "old.ts"), "utf8") + "export const b = 2;\n",
    );
    writeFileSync(join(dir, "new.ts"), "export const c = 3;\n");
    writeFileSync(join(dir, "notes.md"), "# notes\n");
    git("add", ".");
    git("commit", "-q", "-m", "change");
    writeFileSync(join(dir, "untracked.mjs"), "export {};\n");
    const base = resolveBase("main", dir);
    assert.deepEqual(addedFiles(base, dir), ["new.ts", "untracked.mjs"]);
    assert.throws(() => resolveBase("no-such-branch", dir), /cannot find the base branch/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
