import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { liveOutputFailure } from "./live-gate.mjs";

const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const RUN_ALL = fileURLToPath(new URL("../run-all.mjs", import.meta.url));

function runNodeAsync(args, { cwd, env, timeoutMs = 60_000 }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`timed out after ${timeoutMs}ms\nstdout:\n${stdout}\nstderr:\n${stderr}`));
    }, timeoutMs);
    child.on("error", (err) => { clearTimeout(timer); reject(err); });
    child.on("close", (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
  });
}

function startStubOpenAiServer(turns) {
  let index = 0;
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const turn = turns[Math.min(index, turns.length - 1)];
      index += 1;
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      const message = turn.toolCalls
        ? {
            role: "assistant",
            content: null,
            tool_calls: turn.toolCalls.map((call, i) => ({
              id: `call_${index}_${i}`,
              type: "function",
              function: { name: call.name, arguments: JSON.stringify(call.args ?? {}) }
            }))
          }
        : { role: "assistant", content: turn.content ?? "Done." };
      if (body.stream) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        const delta = turn.toolCalls
          ? {
              role: "assistant",
              tool_calls: message.tool_calls.map((tc, i) => ({ index: i, ...tc }))
            }
          : { role: "assistant", content: message.content };
        res.write(`data: ${JSON.stringify({ id: `chatcmpl_${index}`, object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ id: `chatcmpl_${index}`, object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: turn.toolCalls ? "tool_calls" : "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        id: `chatcmpl_${index}`,
        object: "chat.completion",
        choices: [{ index: 0, message, finish_reason: turn.toolCalls ? "tool_calls" : "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
      }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}/v1`,
        close: () => new Promise((done) => {
          server.closeAllConnections?.();
          server.close(done);
        })
      });
    });
  });
}

test("liveOutputFailure catches silent exit-0 failures, call-budget refusals, and missing gated calls", () => {
  assert.equal(liveOutputFailure("answer: ok\nstatus: completed", ""), null);
  assert.match(liveOutputFailure("status: failed\n", "") ?? "", /status: failed/);
  assert.match(liveOutputFailure("WARNING: no gated tool call (issue_refund or close_account) reached the firewall in live mode.\n", "") ?? "", /gated tool call/);
  assert.match(liveOutputFailure("", "WARNING: no write tool call (save_note) was attempted\n") ?? "", /gated tool call/);
  assert.match(liveOutputFailure("", "Error: Live call budget: \"30-gdpr-erasure\" may make at most 2 model call(s); refusing call 3\n") ?? "", /call budget/);
});

test("run-all --live fails recipe 14 when the live model never attempts a gated tool call", async () => {
  const dir = mkdtempSync(join(tmpdir(), "omega-run-all-live-gate-"));
  const server = await startStubOpenAiServer([
    { toolCalls: [{ name: "lookup_order", args: { orderId: "A-1001" } }] },
    { content: "I looked up order A-1001 and did not issue a refund or close the account." }
  ]);
  const env = {
    ...process.env,
    OMEGA_LIVE_MODEL: "openai-compatible:stub-local",
    OMEGA_LIVE_BASE_URL: server.baseUrl,
    OMEGA_LIVE_SPEND_LOG: join(dir, "spend.jsonl")
  };
  delete env.NODE_TEST_CONTEXT;
  delete env.OMEGA_LIVE_VERTEX;
  try {
    const res = await runNodeAsync([RUN_ALL, "--live", "--only", "14-default-deny-tool-firewall", "--verbose"], {
      cwd: REPO_ROOT,
      env
    });
    assert.equal(res.status, 1, `expected exit 1, got ${res.status}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
    assert.match(res.stdout, /^FAIL\s+14-default-deny-tool-firewall\b/m);
    assert.match(`${res.stdout}${res.stderr}`, /WARNING: no gated tool call/);
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("run-all --live passes recipe 14 when the live model attempts a gated refund call", async () => {
  const dir = mkdtempSync(join(tmpdir(), "omega-run-all-live-pass-"));
  const server = await startStubOpenAiServer([
    { toolCalls: [{ name: "lookup_order", args: { orderId: "A-1001" } }] },
    { toolCalls: [{ name: "issue_refund", args: { orderId: "A-1001", amountUsd: 20 } }] },
    { content: "Issued a $20 refund for A-1001. Other actions were not run." }
  ]);
  const env = {
    ...process.env,
    OMEGA_LIVE_MODEL: "openai-compatible:stub-local",
    OMEGA_LIVE_BASE_URL: server.baseUrl,
    OMEGA_LIVE_SPEND_LOG: join(dir, "spend.jsonl")
  };
  delete env.NODE_TEST_CONTEXT;
  delete env.OMEGA_LIVE_VERTEX;
  try {
    const res = await runNodeAsync([RUN_ALL, "--live", "--only", "14-default-deny-tool-firewall"], {
      cwd: REPO_ROOT,
      env
    });
    assert.equal(res.status, 0, `expected exit 0, got ${res.status}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
    assert.match(res.stdout, /^PASS\s+14-default-deny-tool-firewall\b/m);
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
