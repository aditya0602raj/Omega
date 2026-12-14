// What a new user sees when the model provider cannot be reached: one sentence that names the host and what the
// network code means, exit code 1, and the network cause with --debug. Each case spawns the example as a user runs it.
// The run retries before it gives up, so these cases are slow; the per-code cases are in key-errors-offline-codes.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { HELLO, HINT, reach, run } from "./key-errors-run.ts";

const OFFLINE = fileURLToPath(new URL("./offline-preload.ts", import.meta.url));

test("offline, a keyed run says which host it could not reach and why", () => {
  const { stderr, status } = run([HELLO, "anthropic:claude-sonnet-4-6"], { ANTHROPIC_API_KEY: "sk-ant-invalid-walk" }, [OFFLINE]);
  assert.equal(status, 1);
  assert.equal(stderr, `${reach("api.anthropic.com", "ENOTFOUND")} ${HINT}\n`);
});

test("offline on the default OpenAI route: the same sentence with OpenAI's host", () => {
  const { stderr, status } = run([HELLO], { OPENAI_API_KEY: "sk-invalid-walk", OFFLINE_CODE: "EAI_AGAIN" }, [OFFLINE]);
  assert.equal(status, 1);
  assert.equal(stderr, `${reach("api.openai.com", "EAI_AGAIN")} ${HINT}\n`);
});

test("a refused connection names the address and the code", () => {
  const { stderr, status } = run([HELLO, "anthropic:claude-sonnet-4-6"], { ANTHROPIC_API_KEY: "sk-ant-invalid-walk", OFFLINE_CODE: "ECONNREFUSED" }, [OFFLINE]);
  assert.equal(status, 1);
  assert.equal(stderr, `${reach("192.0.2.10:443", "ECONNREFUSED")} ${HINT}\n`);
});

test("offline --debug leads with the host sentence and the network cause, then the frames", () => {
  const { stderr, status } = run([HELLO, "anthropic:claude-sonnet-4-6", "--debug"], { ANTHROPIC_API_KEY: "sk-ant-invalid-walk" }, [OFFLINE]);
  assert.equal(status, 1);
  const lines = stderr.split("\n");
  assert.equal(lines[0], reach("api.anthropic.com", "ENOTFOUND"));
  assert.equal(lines[1], "Network: host api.anthropic.com, proxy none, DNS lookup failed (ENOTFOUND)");
  assert.equal(lines[2], "TypeError: fetch failed");
  assert.equal(lines[3], "Cause: getaddrinfo ENOTFOUND api.anthropic.com (code ENOTFOUND)");
  const frame = lines.findIndex((line) => line.startsWith("    at "));
  assert.ok(frame > 3, stderr);
});

test("a refused connection on every address names the first one, an IPv6 address in brackets", () => {
  const { stderr, status } = run([HELLO, "anthropic:claude-sonnet-4-6"], { ANTHROPIC_API_KEY: "sk-ant-invalid-walk", OFFLINE_CODE: "AGGREGATE" }, [OFFLINE]);
  assert.equal(status, 1);
  assert.equal(stderr, `${reach("[::1]:443", "ECONNREFUSED")} ${HINT}\n`);
});
