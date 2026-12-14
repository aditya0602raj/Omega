// Keyless test for cookbook 69. Run: node --test examples/cookbook/69-a2a-client/index.test.mjs
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { A2AHttpClient } from "@omega/core";
import { PEER_TOKEN, PUSH_TOKEN, createFxClient, createModel, operatorSession, runTravelAgent, verifyPushPayloads } from "./index.mjs";
import { startFxPeer } from "./peer.mjs";

// Keyless by construction, even if the shell exported OMEGA_LIVE_VERTEX=1.
delete process.env.OMEGA_LIVE_VERTEX;

let peer;
let cli;
let push;
before(async () => {
  peer = await startFxPeer({ token: PEER_TOKEN });
  cli = await operatorSession({ peer });
  push = await verifyPushPayloads({ taskId: cli.taskId });
});
after(async () => {
  await peer?.close();
});

test("your agent delegates to the remote agent through the A2A client tool and answers from its reply", async () => {
  const seen = peer.requests.length;
  const model = createModel();
  const result = await runTravelAgent({ client: createFxClient({ cardUrl: peer.cardUrl, token: PEER_TOKEN }), model });

  // What went over the wire: the card fetch, then one JSON-RPC message/send with the model's request as a text part.
  // The token goes only to the endpoint: no endpointUrl is configured, so the card fetch carries none.
  const sent = peer.requests.slice(seen);
  assert.deepEqual(sent.map((request) => [request.method, request.path, request.rpcMethod, request.authorization]), [
    ["GET", "/.well-known/agent-card.json", undefined, null],
    ["POST", "/a2a", "message/send", `Bearer ${PEER_TOKEN}`]
  ]);
  assert.equal(sent[1].params.message.role, "user");
  assert.deepEqual(sent[1].params.message.parts, [{ kind: "text", text: "250 USD to EUR" }]);

  // What the tool returned, what the model was shown, and the answer built from it.
  assert.equal(model.calls, 2);
  assert.deepEqual(model.requests[0].tools.map((schema) => schema.name), ["ask_fx_desk"]);
  const [call] = result.toolResults;
  assert.equal(call.ok, true);
  assert.equal(call.content.state, "completed");
  assert.equal(call.content.answer, "250 USD = 230.00 EUR at 0.92");
  assert.match(call.content.taskId, /^task-\d+$/);
  const shown = JSON.parse(model.requests[1].messages.find((message) => message.role === "tool").content);
  assert.equal(shown.answer, "250 USD = 230.00 EUR at 0.92");
  assert.equal(result.content, `The FX desk quotes 250 USD = 230.00 EUR at 0.92 (task ${call.content.taskId}).`);
});

test("without a token, authPolicy enforce refuses before sending; with the policy off, the peer answers 401", async () => {
  const seen = peer.requests.length;
  await assert.rejects(
    createFxClient({ cardUrl: peer.cardUrl }).sendMessage({ content: "100 USD to EUR" }),
    { name: "A2AClientError", message: /^A2A auth policy rejected message\/send: .*do not satisfy any Agent Card security requirement/ }
  );
  // Only the card was fetched: the message never left this process.
  assert.deepEqual(peer.requests.slice(seen).map((request) => request.method), ["GET"]);

  await assert.rejects(new A2AHttpClient({ agentCardUrl: peer.cardUrl }).sendMessage({ content: "100 USD to EUR" }), /A2A message\/send failed with HTTP 401\./);
  assert.deepEqual(peer.requests.slice(seen).map((request) => request.method), ["GET", "GET", "POST"]);
});

test("omega a2a card-url and auth-profile: inspect a peer before you call it", () => {
  // card-url builds the A2A 0.3 well-known path. This peer serves both paths.
  assert.equal(cli.steps.cardUrl.exit, 0);
  assert.equal(cli.steps.cardUrl.stdout, `${peer.base}/.well-known/agent-card.json\n`);
  assert.deepEqual(cli.steps.cardUrl.peerRequests, []);

  const profile = cli.steps.authProfile;
  assert.equal(profile.exit, 1);
  assert.match(profile.stdout, /^A2A auth profile: failed$/m);
  assert.match(profile.stdout, /^Required: yes$/m);
  assert.match(profile.stdout, /^Schemes: bearer:http\/bearer$/m);
  assert.match(profile.stdout, /^Missing: bearer$/m);

  const withToken = cli.steps.authProfileWithToken;
  assert.equal(withToken.exit, 0);
  assert.match(withToken.stdout, /^Authenticated: yes$/m);
  assert.match(withToken.stdout, /^Satisfied: bearer$/m);
  assert.deepEqual(withToken.peerRequests.map((request) => request.method), ["GET"]);
});

test("omega a2a send: refused before dispatch without the token; with it, the peer's task comes back", () => {
  const refused = cli.steps.sendRefused;
  assert.equal(refused.exit, 1);
  assert.match(refused.stderr, /A2A auth policy rejected message\/send/);
  assert.deepEqual(refused.peerRequests.map((request) => request.method), ["GET"]);

  const sent = cli.steps.send;
  assert.equal(sent.exit, 0, sent.stderr);
  assert.deepEqual(sent.peerRequests.map((request) => [request.method, request.rpcMethod, request.authorization]), [
    ["GET", undefined, null],
    ["POST", "message/send", `Bearer ${PEER_TOKEN}`]
  ]);
  const json = JSON.parse(sent.stdout);
  assert.equal(json.request.method, "message/send");
  assert.deepEqual(json.request.params.message.parts, [{ kind: "text", text: "100 USD to GBP" }]);
  const task = json.responses[0].result;
  assert.equal(task.id, cli.taskId);
  assert.equal(task.status.state, "completed");
  assert.equal(task.artifacts[0].parts[0].text, "100 USD = 79.00 GBP at 0.79");

  // The peer's reply is only in artifacts: the interaction trace turns it into a message from the peer
  // (and `a2a send`/`task get` print it as the Response: line).
  const kinds = ["agent.task.delegated", "agent.message.sent", "agent.task.completed"];
  assert.deepEqual(json.interactionTrace.events.map((event) => event.kind), kinds);
  assert.deepEqual(cli.trace.map((event) => event.kind), kinds);
  assert.equal(json.interactionTrace.events[1].metadata.source, "artifact");
  assert.equal(readFileSync(join(cli.dir, "a2a-trace.json"), "utf8").includes(PEER_TOKEN), false);
});

test("omega a2a task get and task cancel: look the task up, and a finished task cannot be cancelled", () => {
  const get = cli.steps.taskGet;
  assert.equal(get.exit, 0, get.stderr);
  assert.match(get.stdout, new RegExp(`^Task: ${cli.taskId}$`, "m"));
  assert.match(get.stdout, /^Response: 100 USD = 79\.00 GBP at 0\.79$/m);
  assert.match(get.stdout, /^Trace events: 3$/m);
  assert.deepEqual(get.peerRequests.map((request) => request.rpcMethod ?? request.method), ["GET", "tasks/get"]);
  assert.deepEqual(get.peerRequests[1].params, { id: cli.taskId });

  const cancel = cli.steps.taskCancel;
  assert.equal(cancel.exit, 1);
  assert.equal(cancel.stderr.trim(), "A2A JSON-RPC error -32002: Task cannot be canceled");
  assert.deepEqual(cancel.peerRequests.map((request) => request.rpcMethod ?? request.method), ["GET", "tasks/cancel"]);
});

test("omega a2a push verify-payload accepts the right task and token, and flags the wrong token, a replay and an unknown task", () => {
  const accepted = push.accepted;
  assert.equal(accepted.exit, 0, accepted.stderr);
  const { report } = JSON.parse(accepted.stdout);
  assert.equal(report.ok, true);
  assert.equal(report.recommendedStatus, 202);
  assert.equal(report.taskId, cli.taskId);
  assert.equal(report.deliveryId, "delivery-1");
  assert.deepEqual(report.issues, []);
  assert.equal(JSON.stringify(report).includes(PUSH_TOKEN), false);

  assert.equal(push.wrongToken.exit, 1);
  assert.match(push.wrongToken.stdout, /^A2A push payload: rejected$/m);
  assert.match(push.wrongToken.stdout, /^Recommended status: 401$/m);
  assert.match(push.wrongToken.stdout, /^Issue: token_mismatch /m);

  // A replayed delivery is acknowledged (so the sender stops retrying) but not accepted.
  assert.equal(push.replayed.exit, 0);
  assert.match(push.replayed.stdout, /^A2A push payload: duplicate acknowledged$/m);
  assert.match(push.replayed.stdout, /^Recommended status: 202$/m);
  assert.match(push.replayed.stdout, /^Issue: duplicate_delivery /m);

  assert.equal(push.otherTask.exit, 1);
  assert.match(push.otherTask.stdout, /^Issue: unexpected_task_id /m);
});

test("node examples/cookbook/69-a2a-client/index.mjs prints the agent's answer and every CLI step", () => {
  const env = { ...process.env };
  delete env.OMEGA_LIVE_VERTEX;
  const run = spawnSync(process.execPath, [fileURLToPath(new URL("./index.mjs", import.meta.url))], { env, encoding: "utf8", timeout: 90_000 });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^travel desk: The FX desk quotes 250 USD = 230\.00 EUR at 0\.92 \(task task-1\)\.$/m);
  assert.match(run.stdout, /^omega a2a send \(no token\)\s+exit 1 {2}A2A auth policy rejected message\/send/m);
  assert.match(run.stdout, /^omega a2a send\s+exit 0 {2}task-2 completed: 100 USD = 79\.00 GBP at 0\.79$/m);
  assert.match(run.stdout, /^omega a2a task cancel task-2\s+exit 1 {2}A2A JSON-RPC error -32002: Task cannot be canceled$/m);
  assert.match(run.stdout, /^push accepted\s+exit 0 {2}accepted, HTTP 202$/m);
  assert.match(run.stdout, /^push replayed\s+exit 0 {2}duplicate acknowledged, HTTP 202 \(duplicate_delivery task-2\)$/m);
});

// README section 5, as a reader runs it: peer.mjs started on its own in one terminal, its export lines
// pasted into a second one, then the command block top to bottom. Only the `omega` function is
// repointed, to the built CLI by absolute path, so the commands can run in a scratch directory.
function section5Fences() {
  const readme = readFileSync(new URL("./README.md", import.meta.url), "utf8");
  const section = readme.slice(readme.indexOf("### 5. The same peer from the command line"), readme.indexOf("### 6. "));
  return [...section.matchAll(/^```bash\n([\s\S]*?)^```$/gm)].map((match) => match[1].trimEnd().split("\n"));
}

async function startPeerProcess() {
  const child = spawn(process.execPath, [fileURLToPath(new URL("./peer.mjs", import.meta.url))], { stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const lines = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`peer.mjs printed no export lines in 20 s: ${stdout}${stderr}`)), 20_000);
    child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`peer.mjs exited ${code} before printing: ${stderr}`)); });
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      const found = stdout.split("\n").filter((line) => line.startsWith("export "));
      if (found.length >= 3) { clearTimeout(timer); resolve(found); }
    });
  });
  child.removeAllListeners("exit");
  return { child, lines, vars: Object.fromEntries(lines.map((line) => /^export ([A-Z]+)=(.*)$/.exec(line).slice(1))) };
}

test("README section 5 runs as written against node peer.mjs: every variable is defined and the task id is captured", async (t) => {
  if (process.platform === "win32") return t.skip("the README block is bash");
  const fences = section5Fences();
  assert.equal(fences.length, 2);
  assert.deepEqual(fences[0], ["node examples/cookbook/69-a2a-client/peer.mjs"]);
  const block = fences[1];
  assert.equal(block[0], 'omega() { node packages/cli/dist/index.js "$@"; }');
  assert.doesNotMatch(block.join("\n"), /task-\d/, "no hard-coded task id");
  const used = new Set([...block.join("\n").matchAll(/\$\{?([A-Za-z_][A-Za-z0-9_]*)/g)].map((match) => match[1]));
  assert.deepEqual([...used].sort(), ["CARD", "PEER", "TASK", "TOKEN"]);
  assert.ok(block.some((line) => line.startsWith("TASK=$(")), "TASK is assigned in the block");

  const peerProcess = await startPeerProcess();
  const dir = mkdtempSync(join(tmpdir(), "omega-cookbook-69-readme-"));
  try {
    const { vars } = peerProcess;
    assert.deepEqual(Object.keys(vars), ["PEER", "CARD", "TOKEN"]);
    assert.match(vars.PEER, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.equal(vars.CARD, `${vars.PEER}/.well-known/agent-card.json`);
    assert.equal(vars.TOKEN, PEER_TOKEN);

    const omegaBin = fileURLToPath(new URL("../../../packages/cli/dist/index.js", import.meta.url));
    const script = ["set -o pipefail", ...peerProcess.lines, `omega() { node ${JSON.stringify(omegaBin)} "$@"; }`, ...block.slice(1).map((line) => `${line}\necho "::rc $?"`)].join("\n");
    const env = { ...process.env, HOME: dir, OMEGA_NO_UPDATE_CHECK: "1" };
    for (const name of ["OMEGA_LIVE_VERTEX", "OMEGA_TRACE_FILE", "PEER", "CARD", "TOKEN", "TASK"]) delete env[name];
    const run = spawnSync("bash", ["-c", script], { cwd: dir, env, encoding: "utf8", timeout: 120_000 });
    assert.equal(run.status, 0, run.stderr);
    const exits = [...run.stdout.matchAll(/^::rc (\d+)$/gm)].map((match) => Number(match[1]));
    // card-url, auth-profile, send without the token (refused), send, task get, task cancel (a finished task)
    assert.deepEqual(exits, [0, 0, 1, 0, 0, 1], `${run.stdout}\n${run.stderr}`);
    assert.match(run.stdout, /^Task: task-1$/m);
    assert.match(run.stdout, /^Response: 100 USD = 79\.00 GBP at 0\.79$/m);
    assert.match(run.stderr, /^A2A JSON-RPC error -32002: Task cannot be canceled$/m);
    assert.doesNotMatch(run.stderr, /Task not found/);
    assert.equal(existsSync(join(dir, "a2a-trace.json")), true);
  } finally {
    const { child } = peerProcess;
    const exited = child.exitCode !== null ? [child.exitCode] : once(child, "exit");
    child.kill("SIGTERM");
    const [code] = await exited;
    rmSync(dir, { recursive: true, force: true });
    assert.equal(code, 0, "peer.mjs stops cleanly on SIGTERM");
  }
});
