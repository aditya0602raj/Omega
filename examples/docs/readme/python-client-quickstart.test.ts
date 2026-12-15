import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..", "..");

function runPython(
  script: string,
  env: NodeJS.ProcessEnv,
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("python3", [script], { cwd: REPO, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += String(d);
    });
    child.stderr.on("data", (d) => {
      stderr += String(d);
    });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

test("README Python quickstart runs verbatim against a local /studio/v1 server", async () => {
  const token = "readme-python-fixture-token";
  const server = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    if (req.method === "POST" && req.url === "/studio/v1/threads") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "th_readme_1", entryId: "support" }));
      return;
    }
    if (req.method === "POST" && req.url === "/studio/v1/threads/th_readme_1/runs") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "run_readme_1",
          status: "succeeded",
          output: { reply: "Order A-1001 is in transit." },
        }),
      );
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not_found", url: req.url }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    const run = await runPython(path.join(HERE, "python-client-quickstart.py"), {
      PATH: process.env.PATH ?? "",
      PYTHONPATH: path.join(REPO, "sdks", "python", "omega_client", "src"),
      OMEGA_SERVER_URL: `http://127.0.0.1:${addr.port}`,
      OMEGA_SERVE_TOKEN: token,
    });
    assert.equal(run.status, 0, `stderr: ${run.stderr}`);
    assert.match(run.stdout, /status=succeeded/);
    assert.match(run.stdout, /Order A-1001 is in transit/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
