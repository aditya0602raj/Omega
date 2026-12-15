// README "Call Omega from Python": the Python file runs against a real `omega serve` of the
// support-desk sample, the project the omega-server Docker image serves, with the token file the image
// creates. Listing entries needs no model key. Runtime files live in an ignored .omega directory.
// Not covered here: it runs the client from sdks/python/omega_client/src and `omega serve` from this
// checkout, so neither the published omega-client wheel nor the docker compose commands run in this test.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL("../../../", import.meta.url));
const OMEGA_CLI = join(REPO, "packages/cli/dist/index.js");
const SAMPLE = join(REPO, "packages/studio/samples/support-desk");
const PYTHON = fileURLToPath(new URL("./connect.py", import.meta.url));
const CLIENT = join(REPO, "sdks/python/omega_client/src");

let root = "";
let url = "";
let token = "";
let serve: ChildProcess | undefined;
let serveLog = "";

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

before(async () => {
  const scratch = join(REPO, ".omega", "docs-tests");
  mkdirSync(scratch, { recursive: true });
  root = realpathSync(mkdtempSync(join(scratch, "readme-connect-")));
  const project = join(root, "support-desk");
  cpSync(SAMPLE, project, { recursive: true });
  const port = await freePort();
  const tokenFile = join(root, "serve-token");
  // The omega-server image's command, on a free loopback port.
  serve = spawn(process.execPath, [
    OMEGA_CLI, "serve", "--project", project, "--host", "127.0.0.1", "--port", String(port),
    "--store", join(root, "server.sqlite"), "--token-file", tokenFile, "--create-token-file", "--no-studio"
  ], {
    cwd: REPO,
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: root, TMPDIR: root, OMEGA_NO_UPDATE_CHECK: "1", NO_COLOR: "1", NODE_NO_WARNINGS: "1" },
    stdio: ["ignore", "pipe", "pipe"]
  });
  serve.stdout?.setEncoding("utf8").on("data", (chunk: string) => { serveLog += chunk; });
  serve.stderr?.setEncoding("utf8").on("data", (chunk: string) => { serveLog += chunk; });
  serve.on("error", (error) => { serveLog += error.message; });
  url = `http://127.0.0.1:${port}`;
  for (let attempt = 0; attempt < 300 && serve.exitCode === null; attempt += 1) {
    const health = await fetch(`${url}/health`, { signal: AbortSignal.timeout(1000) }).catch(() => undefined);
    if (health?.status === 200) {
      token = readFileSync(tokenFile, "utf8").trim();
      return;
    }
    await sleep(100);
  }
  throw new Error(`omega serve did not answer /health: ${serveLog}`);
});

after(async () => {
  if (serve !== undefined && serve.exitCode === null && serve.signalCode === null) {
    const exited = once(serve, "exit");
    serve.kill("SIGTERM");
    const kill = setTimeout(() => { serve?.kill("SIGKILL"); }, 10_000);
    try { await exited; } finally { clearTimeout(kill); }
  }
  if (root !== "") rmSync(root, { recursive: true, force: true });
});

async function runPython(env: Record<string, string>): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const code = `import sys, runpy; sys.path.insert(0, ${JSON.stringify(CLIENT)}); runpy.run_path(${JSON.stringify(PYTHON)}, run_name="__main__")`;
  const child = spawn("python3", ["-I", "-B", "-c", code], {
    cwd: root, env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: root, ...env }, stdio: ["ignore", "pipe", "pipe"]
  });
  let stdout = "", stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
  const kill = setTimeout(() => { child.kill("SIGKILL"); }, 60_000);
  try {
    const [exit] = await once(child, "close");
    return { code: exit as number | null, stdout, stderr };
  } finally { clearTimeout(kill); }
}

test("the Python snippet lists the support-desk entries with the server's token", { timeout: 120_000 }, async () => {
  assert.match(token, /\S{16,}/, "omega serve created the token file");
  const { code, stdout, stderr } = await runPython({ OMEGA_URL: url, OMEGA_TOKEN: token });
  assert.equal(code, 0, stderr);
  assert.equal(stdout, [
    "support (workflow): Support",
    "research-team (team): Research team",
    "order-router (workflow): Order router",
    "draft-review (workflow): Draft and review",
    ""
  ].join("\n"));
  assert.equal(stdout.includes(token) || stderr.includes(token), false);
});

test("without the right token the server refuses the Python snippet", { timeout: 120_000 }, async () => {
  const { code, stderr } = await runPython({ OMEGA_URL: url, OMEGA_TOKEN: "not-the-token" });
  assert.notEqual(code, 0);
  assert.match(stderr, /invalid_token|unauthorized|401/i);
});
