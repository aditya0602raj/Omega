// Each network code an unreachable model provider can fail with reads as the host sentence, not "fetch failed". Each
// case spawns the example as a user runs it, and the run retries before it gives up, so this file is kept on its own.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { HELLO, HINT, reach, run } from "./key-errors-run.ts";

const OFFLINE = fileURLToPath(new URL("./offline-preload.ts", import.meta.url));

for (const [code, host] of [["ECONNRESET", "the model provider"], ["EHOSTUNREACH", "192.0.2.10:443"], ["UND_ERR_SOCKET", "192.0.2.10:443"], ["UND_ERR_CONNECT_TIMEOUT", "api.anthropic.com:443"]] as const) {
  test(`offline with ${code}: the host sentence, not fetch failed`, () => {
    const { stderr, status } = run([HELLO, "anthropic:claude-sonnet-4-6"], { ANTHROPIC_API_KEY: "sk-ant-invalid-walk", OFFLINE_CODE: code }, [OFFLINE]);
    assert.equal(status, 1);
    assert.equal(stderr, `${reach(host, code)} ${HINT}\n`);
  });
}
