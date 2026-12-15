import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

test("resolve-workspace.ts resolves @future-agi/omega-core without installing the offline network guard", () => {
  const probe = [
    'import { createOmega } from "@future-agi/omega-core";',
    'const guarded = Boolean(globalThis[Symbol.for("omega.docs.snippetRunner")]);',
    "const standIn = Boolean(process.env.OMEGA_MODEL_FETCH_TEST_STAND_IN);",
    'console.log(JSON.stringify({ hasCreateOmega: typeof createOmega === "function", guarded, standIn }));',
  ].join(" ");
  const res = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "--import",
      "./examples/docs/_shared/resolve-workspace.ts",
      "--input-type=module",
      "-e",
      probe,
    ],
    {
      cwd: REPO,
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" },
    },
  );
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  const parsed = JSON.parse(res.stdout.trim()) as {
    hasCreateOmega: boolean;
    guarded: boolean;
    standIn: boolean;
  };
  assert.equal(parsed.hasCreateOmega, true);
  assert.equal(parsed.guarded, false);
  assert.equal(parsed.standIn, false);
});
