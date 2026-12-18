import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { DEFAULT_MATRIX_PATH, loadMatrixSpec } from "./check-framework-deploy-matrix.mjs";
import {
  resolveStarterDir,
  STARTER_REGISTRY,
  verifyStarter,
  verifyStarterMissingSecret,
} from "./starter-harness.mjs";

test("all 5 runnable framework starters exist with valid omega.studio.json and match matrix-results.json", () => {
  assert.equal(STARTER_REGISTRY.length, 5);
  const spec = loadMatrixSpec(DEFAULT_MATRIX_PATH);
  for (const starter of STARTER_REGISTRY) {
    const dir = resolveStarterDir(starter);
    const manifestPath = path.join(dir, "omega.studio.json");
    assert.ok(existsSync(manifestPath), `missing manifest for ${starter.id}`);
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    assert.ok(Array.isArray(manifest.bridge?.command) && manifest.bridge.command.length >= 2);
    assert.ok(
      manifest.bridge?.env?.includes("OPENAI_API_KEY"),
      `${starter.id} bridge.env must declare OPENAI_API_KEY`,
    );
    assert.ok(
      manifest.bridge?.env?.includes("OPENAI_BASE_URL"),
      `${starter.id} bridge.env must declare OPENAI_BASE_URL`,
    );
  }
  const specStarters = spec.starters ?? [];
  assert.equal(specStarters.length, STARTER_REGISTRY.length);
  for (const starter of STARTER_REGISTRY) {
    const row = specStarters.find((s) => s.id === starter.id);
    assert.ok(row, `matrix-results.json missing starter ${starter.id}`);
    assert.equal(row.starterDir, starter.starterDir);
    assert.equal(row.starterVerified, true);
  }
});

for (const starter of STARTER_REGISTRY) {
  test(`starter ${starter.id} boots via @omega/agent-server, forwards --secret, calls provider, and answers /studio/v1`, async () => {
    const result = await verifyStarter(starter);
    assert.equal(result.passed, true, JSON.stringify(result));
    assert.equal(result.secretsAccepted, true);
    assert.equal(result.healthStatus, 200);
    assert.equal(result.entryReady, true);
    assert.equal(result.runStatus, "succeeded");
    assert.equal(result.modelCalls, 1);
    assert.equal(result.providerCalls, 3);
    assert.equal(result.providerAuthMatched, true);
    assert.equal(result.replayPreserved, true);
    assert.match(result.outputText, /OK from mock provider/);
  });
}

test("starters fail closed when OPENAI_API_KEY secret is omitted (0 provider calls)", async () => {
  for (const starter of [STARTER_REGISTRY[0], STARTER_REGISTRY[1]]) {
    const result = await verifyStarterMissingSecret(starter);
    assert.equal(result.failedClosed, true, JSON.stringify(result));
    assert.equal(result.providerCalls, 0);
  }
});
