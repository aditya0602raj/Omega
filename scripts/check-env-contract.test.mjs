import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  parseEnvExample, isConsumed, aliasesFor, findUnwired, composeForwardedNames, listedEnvExampleNames, findUnlisted
} from "./check-env-contract.mjs";

test("parses names, skipping comments and blanks", () => {
  assert.deepEqual(
    parseEnvExample("# a comment\n\nFOO=1\nexport BAR=\n   \nBAZ=x=y\n"),
    ["FOO", "BAR", "BAZ"]
  );
});

test("recognises every legitimate consumer shape", () => {
  for (const text of [
    'process.env.FOO',
    'process.env["FOO"]',
    'env?.["FOO"]',          // optional chaining — the shape that defeated the first sweep
    'env?.FOO',
    'image: ${FOO:-default}',
    'echo "$FOO"',
    "environment:\n      FOO: bar",
  ]) {
    assert.equal(isConsumed("FOO", text), true, `should be consumed: ${text}`);
  }
});

test("a bare mention is not a consumer", () => {
  assert.equal(isConsumed("FOO", "# set FOO before running\nFOO=1\n"), false);
  assert.equal(isConsumed("FOO", "the FOO variable controls things"), false);
});

test("resolves the `const X_ENV = \"NAME\"` indirection across files", () => {
  const files = ["a.ts", "b.ts"];
  const texts = { "a.ts": 'export const FOO_ENV = "FOO";', "b.ts": "const v = process.env[FOO_ENV];" };
  assert.deepEqual([...aliasesFor("FOO", texts["a.ts"])], ["FOO_ENV"]);
  assert.deepEqual(findUnwired(["FOO"], files, (f) => texts[f]), []);
});

test("reports a name nothing reads", () => {
  assert.deepEqual(
    findUnwired(["WIRED", "ORPHAN"], ["x.ts"], () => "const a = process.env.WIRED;"),
    ["ORPHAN"]
  );
});

test("a name mentioned only in prose is still unwired", () => {
  assert.deepEqual(
    findUnwired(["ORPHAN"], ["README.md"], () => "Set ORPHAN to configure the sandbox."),
    ["ORPHAN"]
  );
});

test("collects the host names compose forwards into container environments", () => {
  const compose = [
    "x-omega-env: &omega-env",
    "  OMEGA_MODEL: ${OMEGA_MODEL:-}",
    "  AGENTCC_BASE_URL: ${AGENTCC_BASE_URL}",
    "services:",
    "  app:",
    '    image: ghcr.io/x/app:${OMEGA_VERSION:-1.0.1}',
    '    user: "${UID:-1000}:${GID:-1000}"',
    "    environment: *omega-env",
    "  other:",
    "    environment:",
    '      - "LIST_STYLE=${LIST_VAR:-x}"',
    "      - PASS_THROUGH",
    "      LITERAL: $$NOT_A_HOST_VAR",
    "      # COMMENTED: ${COMMENTED_OUT}",
    "      SET_INLINE: fixed",
  ].join("\n");
  assert.deepEqual(
    [...composeForwardedNames(compose)],
    ["OMEGA_MODEL", "AGENTCC_BASE_URL", "LIST_VAR", "PASS_THROUGH"]
  );
});

test("fails on a name compose forwards that .env.example never lists (commented examples count)", () => {
  const compose = "x-env: &env\n  OPENAI_API_KEY: ${OPENAI_API_KEY:-}\n  OMEGA_VERTEX_SA: ${OMEGA_VERTEX_SA:-}\n  OMEGA_MODEL: ${OMEGA_MODEL:-}\n";
  const envExample = "# keys\nOPENAI_API_KEY=\n# OMEGA_VERTEX_SA=\n";
  assert.deepEqual([...listedEnvExampleNames(envExample)].sort(), ["OMEGA_VERTEX_SA", "OPENAI_API_KEY"]);
  assert.deepEqual(findUnlisted(compose, envExample), ["OMEGA_MODEL"]);
  assert.deepEqual(findUnlisted(compose, envExample + "# OMEGA_MODEL=openai:gpt-4o-mini\n"), []);
});

test("the repository's docker-compose.yml forwards nothing .env.example omits", () => {
  const root = new URL("../", import.meta.url);
  const compose = readFileSync(new URL("docker-compose.yml", root), "utf8");
  const envExample = readFileSync(new URL(".env.example", root), "utf8");
  for (const name of ["OMEGA_MODEL", "AGENTCC_BASE_URL", "GOOGLE_CLOUD_PROJECT", "GOOGLE_CLOUD_LOCATION", "OMEGA_VERTEX_SA"]) {
    assert.ok(composeForwardedNames(compose).has(name), `compose should forward ${name}`);
  }
  assert.deepEqual(findUnlisted(compose, envExample), []);
});
