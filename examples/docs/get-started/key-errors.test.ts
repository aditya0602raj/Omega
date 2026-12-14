// What a new user sees when the key is missing: one plain line and exit code 1, the full error only with --debug;
// the troubleshooting page the line links; and a clean run of the keyless example. Each case spawns the example as a
// user runs it. The refused-key and offline cases are in key-errors-refused.test.ts and key-errors-offline*.test.ts.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { HELLO, HINT, MISSING, ROOT, run } from "./key-errors-run.ts";
import { runExample } from "./run-example.ts";

const FAKE = fileURLToPath(new URL("./fake-401-preload.ts", import.meta.url));
const OFFLINE = fileURLToPath(new URL("./offline-preload.ts", import.meta.url));

test("hello.ts with no key: one plain line on stderr, no stack, exit 1", () => {
  const { stderr, status, stdout } = run([HELLO, "anthropic:claude-sonnet-4-6"], {}, [FAKE]);
  assert.equal(status, 1);
  assert.equal(stdout, "");
  assert.equal(stderr, `No API key for anthropic. Set ANTHROPIC_API_KEY and run again. See ${MISSING}. ${HINT}\n`);
  assert.equal(stderr.trimEnd().split("\n").length, 1);
  assert.ok(!stderr.includes("    at "), "no stack frame");
});

test("hello.ts on the default OpenAI route with no key: one plain line, exit 1", () => {
  const { stderr, status } = run([HELLO], {}, [FAKE]);
  assert.equal(status, 1);
  assert.equal(stderr, `No API key for openai. Set OPENAI_API_KEY and run again. See ${MISSING}. ${HINT}\n`);
});

test("hello.ts --debug prints the full error with its stack", () => {
  const { stderr, status } = run([HELLO, "anthropic:claude-sonnet-4-6", "--debug"], {}, [FAKE]);
  assert.equal(status, 1);
  assert.match(stderr, /No API key for anthropic\./);
  assert.match(stderr, /\n\s+at /);
});

test("hello.ts --debug with no key says no request was sent, and shows no vendor status", () => {
  const { stderr, status } = run([HELLO, "anthropic:claude-sonnet-4-6", "--debug"], {}, [FAKE]);
  assert.equal(status, 1);
  const lines = stderr.split("\n");
  assert.equal(lines[0], `ModelProviderHttpError: No API key for anthropic. Set ANTHROPIC_API_KEY and run again. See ${MISSING}.`);
  assert.equal(lines[1], "No request was sent.");
  assert.doesNotMatch(stderr, /status:? 401/);
});

test("hello.ts --debug with no key says no request was sent once, without a dispatched: false line", () => {
  const { stderr, status } = run([HELLO, "anthropic:claude-sonnet-4-6", "--debug"], {}, [FAKE]);
  assert.equal(status, 1);
  const lines = stderr.split("\n");
  assert.equal(lines.filter((line) => line === "No request was sent.").length, 1, stderr);
  assert.ok(!lines.some((line) => line.startsWith("dispatched")), stderr);
});

test("the refused-key section of the linked page says where to check the key in the vendor's console", () => {
  const page = readFileSync(join(ROOT, "docs/public-docs/help/troubleshooting/models-and-keys.md"), "utf8");
  const start = page.indexOf("\n## The model provider refused the key (401 or 403)\n");
  assert.ok(start >= 0, "the refused-key heading exists");
  const next = page.indexOf("\n## ", start + 1);
  const section = page.slice(start, next === -1 ? undefined : next);
  assert.match(section, /vendor's console/);
  assert.match(section, /active or revoked/);
});

test("the refused-key section links each vendor's key console and tests a key with the key read from the environment", () => {
  const page = readFileSync(join(ROOT, "docs/public-docs/help/troubleshooting/models-and-keys.md"), "utf8");
  const start = page.indexOf("\n## The model provider refused the key (401 or 403)\n");
  const next = page.indexOf("\n## ", start + 1);
  const section = page.slice(start, next === -1 ? undefined : next);
  for (const console of ["https://platform.openai.com/api-keys", "https://console.anthropic.com/settings/keys", "https://aistudio.google.com/apikey"]) {
    assert.ok(section.includes(`(${console})`), `links ${console}`);
  }
  const vendors = [["api.openai.com/v1/models", "OPENAI_API_KEY"], ["api.anthropic.com/v1/models", "ANTHROPIC_API_KEY"], ["generativelanguage.googleapis.com/v1beta/models", "GEMINI_API_KEY"]] as const;
  for (const [host, variable] of vendors) {
    const line = section.split("\n").find((entry) => entry.startsWith("curl ") && entry.includes(host));
    assert.ok(line !== undefined, `a curl that lists ${host}`);
    assert.ok(line.includes("$" + variable), `${host} reads ${variable} from the environment`);
    assert.doesNotMatch(line, /sk-[A-Za-z0-9]|AIza[0-9A-Za-z]/, "no key inline");
  }
});

test("the refused-key section stays within the docs gate's word budget per entry", () => {
  const page = "docs/public-docs/help/troubleshooting/models-and-keys.md";
  const gate = spawnSync(process.execPath, ["scripts/check-public-docs.mjs", "--json", "--only", "page-meta", "--paths", page], { cwd: ROOT, encoding: "utf8" });
  const report = JSON.parse(gate.stdout) as { violations: { code: string; message: string }[] };
  const over = report.violations.filter((violation) => violation.message.includes("The model provider refused the key"));
  assert.deepEqual(over.map((violation) => `${violation.code}: ${violation.message}`), []);
});

test("offline with no key: the key sentence, because nothing is sent", () => {
  const { stderr, status } = run([HELLO, "anthropic:claude-sonnet-4-6"], {}, [OFFLINE]);
  assert.equal(status, 1);
  assert.equal(stderr, `No API key for anthropic. Set ANTHROPIC_API_KEY and run again. See ${MISSING}. ${HINT}\n`);
});

test("the keyless example prints its two lines and no test stand-in warning", () => {
  const { stderr, stdout, status } = run(["examples/docs/get-started/hello-no-key.ts"]);
  assert.equal(status, 0, stderr);
  assert.match(stdout, /^tool get_weather ok=true/);
  assert.ok(!stderr.includes("OMEGA_MODEL_FETCH_TEST_STAND_IN"), stderr);
  assert.equal(stderr, "");
});

/** Runs runExample in this process with `argv`, and returns what it wrote to stderr. */
async function runInProcess(main: () => Promise<unknown>, argv: readonly string[]): Promise<string> {
  const saved = { argv: process.argv, error: console.error, exitCode: process.exitCode };
  const written: string[] = [];
  process.argv = [process.argv[0]!, "example.ts", ...argv];
  console.error = (...parts: unknown[]) => void written.push(parts.map(String).join(" "));
  try {
    await runExample(main);
  } finally {
    process.argv = saved.argv;
    console.error = saved.error;
    process.exitCode = saved.exitCode;
  }
  return written.join("\n");
}

test("--debug does not print a wrapper's request fields, which can carry a key", async () => {
  const error = Object.assign(new Error("wrapped"), { request: { headers: { authorization: "Bearer sk-PLANTED-debug" } }, errorType: "auth" });
  const printed = await runInProcess(async () => { throw error; }, ["--debug"]);
  assert.ok(!printed.includes("sk-PLANTED-debug"), printed);
  assert.match(printed, /^Error: wrapped\nerrorType: 'auth'/);
});

test("a thrown value that cannot be read still fails the run with one line", async () => {
  const hostile = { get message(): string { throw new Error("boom"); } };
  assert.equal(await runInProcess(async () => { throw Object.create(null); }, []), "[Object: null prototype] {} Run with --debug for the full error.");
  const printed = await runInProcess(async () => { throw hostile; }, ["--debug"]);
  assert.ok(printed.length > 0 && !printed.includes("boom"), printed);
});
