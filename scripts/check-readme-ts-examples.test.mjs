import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { REPO_ROOT, loadDistribution } from "./release/coordinates.mjs";
import { stageLibrary } from "./release/stage-npm.mjs";

function runAsync(cmd, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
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

function extractReadmeIncludedCode(readme, includePrefix) {
  const marker = `<!-- include: ${includePrefix}`;
  const idx = readme.indexOf(marker);
  assert.ok(idx >= 0, `README.md must include ${includePrefix}`);
  const rest = readme.slice(idx);
  const fenceStart = rest.indexOf("```ts\n");
  assert.ok(fenceStart >= 0, `README.md ${includePrefix} must be followed by a ts fence`);
  const body = rest.slice(fenceStart + 6);
  const fenceEnd = body.indexOf("\n```");
  assert.ok(fenceEnd >= 0, `README.md ${includePrefix} fence must be closed`);
  return body.slice(0, fenceEnd);
}

function startStubOpenAiServer() {
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          model: "llama3.2",
          created_at: "2026-12-13T00:00:00Z",
          message: {
            role: "assistant",
            content: "Billing (high urgency): duplicate charge detected.",
          },
          done: true,
          prompt_eval_count: 12,
          eval_count: 8,
        }),
      );
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

test("README TypeScript blocks run as pasted in a clean npm project, print results with a key, and print one readable line without a key", async () => {
  const readme = readFileSync(path.join(REPO_ROOT, "README.md"), "utf8");
  const crewCode = extractReadmeIncludedCode(
    readme,
    "examples/docs/orchestration/crew/crew.ts",
  ).replaceAll('"@omega/core"', '"@future-agi/omega-core"');
  const durableCode = extractReadmeIncludedCode(
    readme,
    "examples/docs/orchestration/durable-runs/smallest-example.ts",
  ).replaceAll('"@omega/core"', '"@future-agi/omega-core"');

  const dist = loadDistribution();
  const root = mkdtempSync(path.join(tmpdir(), "omega-readme-ts-test-"));
  const { server, baseUrl } = await startStubOpenAiServer();
  try {
    const stageRoot = path.join(root, "staged");
    await stageLibrary(dist, {
      repoRoot: REPO_ROOT,
      workspaceName: "@omega/memory",
      version: "1.0.1",
      outDir: stageRoot,
      publicRegistry: true,
    });
    await stageLibrary(dist, {
      repoRoot: REPO_ROOT,
      workspaceName: "@omega/core",
      version: "1.0.1",
      outDir: stageRoot,
      publicRegistry: true,
    });

    const proj = path.join(root, "app");
    mkdirSync(path.join(proj, "node_modules", "@future-agi"), { recursive: true });
    writeFileSync(
      path.join(proj, "package.json"),
      JSON.stringify({ name: "readme-ts-app", version: "1.0.0", type: "module" }, null, 2),
    );
    cpSync(
      path.join(stageRoot, "memory"),
      path.join(proj, "node_modules", "@future-agi", "omega-memory"),
      { recursive: true },
    );
    cpSync(
      path.join(stageRoot, "core"),
      path.join(proj, "node_modules", "@future-agi", "omega-core"),
      { recursive: true },
    );
    symlinkSync(
      path.join(REPO_ROOT, "node_modules", "zod"),
      path.join(proj, "node_modules", "zod"),
    );

    writeFileSync(path.join(proj, "crew.ts"), crewCode + "\n");
    writeFileSync(path.join(proj, "durable.ts"), durableCode + "\n");

    const baseEnv = { PATH: process.env.PATH, HOME: root, NODE_NO_WARNINGS: "1" };

    // 1. No API key -> exit non-zero with a concise single-line key message (no stack trace)
    const crewNoKey = await runAsync(process.execPath, ["crew.ts"], {
      cwd: proj,
      env: baseEnv,
      encoding: "utf8",
    });
    assert.notEqual(crewNoKey.status, 0, "crew.ts without a key must exit non-zero");
    const crewErrLines = crewNoKey.stderr.trim().split("\n").filter(Boolean);
    assert.equal(
      crewErrLines.length,
      1,
      `crew.ts without a key must print one line, got:\n${crewNoKey.stderr}`,
    );
    assert.match(crewErrLines[0], /OPENAI_API_KEY|API key/i);

    const durableNoKey = await runAsync(process.execPath, ["durable.ts"], {
      cwd: proj,
      env: baseEnv,
      encoding: "utf8",
    });
    assert.notEqual(durableNoKey.status, 0, "durable.ts without a key must exit non-zero");
    assert.match(durableNoKey.stdout, /failed:.*(OPENAI_API_KEY|API key)/i);
    assert.equal(
      durableNoKey.stderr.trim(),
      "",
      "durable.ts without a key must not dump a stack trace",
    );

    // 2. With a key (pointing at the local stub server) -> exit 0 and print results
    const liveEnv = { ...baseEnv, OMEGA_MODEL: "ollama:llama3.2", OLLAMA_HOST: baseUrl };
    const crewOk = await runAsync(process.execPath, ["crew.ts"], {
      cwd: proj,
      env: liveEnv,
      encoding: "utf8",
    });
    assert.equal(crewOk.status, 0, `crew.ts failed: ${crewOk.stderr}`);
    const crewOut = JSON.parse(crewOk.stdout);
    assert.equal(crewOut.tasks.length, 2);
    assert.match(crewOut.output, /Billing/);

    rmSync(path.join(proj, ".omega"), { recursive: true, force: true });
    const durableOk = await runAsync(process.execPath, ["durable.ts"], {
      cwd: proj,
      env: liveEnv,
      encoding: "utf8",
    });
    assert.equal(durableOk.status, 0, `durable.ts failed: ${durableOk.stderr}`);
    assert.match(durableOk.stdout, /submitted ticket-triage: queued/);
    assert.match(durableOk.stdout, /succeeded: Billing/);
  } finally {
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
});
