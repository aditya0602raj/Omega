import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import { loadExtensionManifest } from "../../../../packages/cli/src/chat-slash-registry.js";

test("custom project slash command manifest example loads as /user:release-check", () => {
  const raw = JSON.parse(readFileSync(new URL("./release-check.json", import.meta.url), "utf8"));
  const result = loadExtensionManifest(raw, "release-check.json", new Set(["/help"]));
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.name, "/user:release-check");
    assert.equal(result.effect.kind, "prompt");
  }
});
