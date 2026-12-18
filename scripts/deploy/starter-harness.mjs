#!/usr/bin/env node
/**
 * Automated runnable framework starter verification harness.
 *
 * Boots every runnable deploy starter under `examples/deploy-matrix/` through
 * Omega's real `@omega/agent-server` (`startAgentServer`), validates deploy
 * preflight (`checkDeployProject`) and CLI `--secret` argument acceptance
 * (`parseDeployArgs`), forwards secrets into the bridge environment, invokes a
 * deterministic local mock OpenAI-compatible HTTP provider, and verifies real
 * `/studio/v1` responses and fail-closed missing-secret behavior.
 */

import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, "..", "..");
export const AGENT_SERVER_DIST = path.join(
  REPO_ROOT,
  "packages",
  "agent-server",
  "dist",
  "index.js",
);
export const CLI_DEPLOY_DIST = path.join(REPO_ROOT, "packages", "cli", "dist", "deploy-command.js");

export const STARTER_REGISTRY = Object.freeze([
  {
    id: "omega-ts",
    frameworkId: "omega-ts",
    name: "Omega TypeScript",
    starterDir: "examples/deploy-matrix/omega-ts",
    runtime: "node",
    requiredSecrets: ["OPENAI_API_KEY"],
  },
  {
    id: "langgraph-python",
    frameworkId: "langgraph",
    name: "LangGraph Python",
    starterDir: "examples/deploy-matrix/langgraph-python",
    runtime: "python",
    requiredSecrets: ["OPENAI_API_KEY"],
  },
  {
    id: "mastra-ts",
    frameworkId: "mastra",
    name: "Mastra",
    starterDir: "examples/deploy-matrix/mastra-ts",
    runtime: "node",
    requiredSecrets: ["OPENAI_API_KEY"],
  },
  {
    id: "crewai-python",
    frameworkId: "crewai",
    name: "CrewAI",
    starterDir: "examples/deploy-matrix/crewai-python",
    runtime: "python",
    requiredSecrets: ["OPENAI_API_KEY"],
  },
  {
    id: "openai-agents-python",
    frameworkId: "openai-agents",
    name: "OpenAI Agents",
    starterDir: "examples/deploy-matrix/openai-agents-python",
    runtime: "python",
    requiredSecrets: ["OPENAI_API_KEY"],
  },
]);

export function resolveStarterDir(starter) {
  return path.resolve(REPO_ROOT, starter.starterDir);
}

export async function startMockOpenAiProvider() {
  const calls = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "not_found" }));
        return;
      }
      const raw = Buffer.concat(chunks).toString("utf8");
      const body = raw.length > 0 ? JSON.parse(raw) : {};
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const userMessages = messages.filter((m) => m?.role === "user");
      const lastUser =
        userMessages.length > 0 ? String(userMessages[userMessages.length - 1].content ?? "") : "";
      const model = typeof body.model === "string" ? body.model : "gpt-4o-mini";
      calls.push({
        authorization: req.headers.authorization ?? "",
        model,
        messages,
      });
      const content = `OK from mock provider (${model}, turns=${userMessages.length}): ${lastUser}`;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: `chatcmpl-mock-${calls.length}`,
          object: "chat.completion",
          model,
          choices: [
            {
              index: 0,
              message: { role: "assistant", content },
              finish_reason: "stop",
            },
          ],
          usage: {
            prompt_tokens: 12,
            completion_tokens: 8,
            total_tokens: 20,
          },
        }),
      );
    });
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === "object" && addr !== null ? addr.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    calls,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

async function loadOmegaModules() {
  if (!existsSync(AGENT_SERVER_DIST)) {
    throw new Error(
      `Built @omega/agent-server missing at ${AGENT_SERVER_DIST}; run pnpm build first.`,
    );
  }
  if (!existsSync(CLI_DEPLOY_DIST)) {
    throw new Error(
      `Built @omega/cli deploy module missing at ${CLI_DEPLOY_DIST}; run pnpm build first.`,
    );
  }
  const agentServer = await import(pathToFileURL(AGENT_SERVER_DIST).href);
  const cliDeploy = await import(pathToFileURL(CLI_DEPLOY_DIST).href);
  return {
    startAgentServer: agentServer.startAgentServer,
    checkDeployProject: agentServer.checkDeployProject,
    parseDeployArgs: cliDeploy.parseDeployArgs,
  };
}

export function extractModelCalls(runBody) {
  const candidates = [
    runBody?.usage?.modelCalls,
    runBody?.modelCalls,
    runBody?.output?.modelCalls,
    runBody?.output?.usage?.modelCalls,
  ];
  for (const value of candidates) {
    const n = Number(value);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return 0;
}

export async function verifyStarter(starter, options = {}) {
  const { startAgentServer, checkDeployProject, parseDeployArgs } = await loadOmegaModules();
  const absDir = resolveStarterDir(starter);
  const model = options.model ?? "gpt-4o-mini";
  const secretValue = options.secretValue ?? `omega-starter-harness-secret-${starter.id}`;
  const serverToken = `omega-studio-harness-token-${starter.id}`;
  const provider = await startMockOpenAiProvider();
  const scratchDir = mkdtempSync(path.join(tmpdir(), `omega-starter-harness-${starter.id}-`));
  const workDir = path.join(scratchDir, "project");
  cpSync(absDir, workDir, { recursive: true });
  let server;
  try {
    // 1. Validate deployable project structure
    const checked = checkDeployProject(workDir);

    // 2. Validate CLI `--secret` argument acceptance for `omega deploy --local-docker`
    const deployArgs = [
      "--local-docker",
      "--project",
      workDir,
      ...starter.requiredSecrets.flatMap((name) => ["--secret", name]),
      "--env",
      `OPENAI_BASE_URL=${provider.baseUrl}`,
      "--env",
      `OPENAI_MODEL=${model}`,
      "--json",
    ];
    const parsedDeploy = parseDeployArgs(deployArgs, REPO_ROOT, {
      ...process.env,
      OPENAI_API_KEY: secretValue,
    });
    const secretsAccepted = starter.requiredSecrets.every((name) =>
      parsedDeploy.secrets.includes(name),
    );
    if (!secretsAccepted) {
      throw new Error(`parseDeployArgs did not record required secrets for ${starter.id}`);
    }

    // 3. Boot real Omega agent-server with forwarded secret environment
    server = await startAgentServer({
      projectPath: workDir,
      port: 0,
      host: "127.0.0.1",
      token: serverToken,
      storePath: path.join(scratchDir, "runs.sqlite"),
      graceMs: 100,
      env: {
        ...process.env,
        OPENAI_API_KEY: secretValue,
        OPENAI_BASE_URL: provider.baseUrl,
        OPENAI_MODEL: model,
        OMEGA_BRIDGE_DEPLOY_DECLARED_ENV: "OPENAI_API_KEY,OPENAI_BASE_URL,OPENAI_MODEL",
        OMEGA_DEPLOYMENT_STOPPED: "",
      },
    });

    const authHeaders = {
      authorization: `Bearer ${serverToken}`,
      "content-type": "application/json",
    };

    // 4. Health & /studio/v1/entries
    const healthRes = await fetch(`${server.url}/health`);
    if (healthRes.status !== 200) {
      throw new Error(`${starter.id}: /health returned HTTP ${healthRes.status}`);
    }
    const entriesRes = await fetch(`${server.url}/studio/v1/entries`, { headers: authHeaders });
    if (entriesRes.status !== 200) {
      throw new Error(`${starter.id}: /studio/v1/entries returned HTTP ${entriesRes.status}`);
    }
    const entriesBody = await entriesRes.json();
    const entries = Array.isArray(entriesBody?.entries) ? entriesBody.entries : [];
    const agentEntry = entries.find((e) => e.id === "agent");
    if (!agentEntry || agentEntry.status !== "ready") {
      throw new Error(`${starter.id}: agent entry not ready (${JSON.stringify(entries)})`);
    }

    // 5. Stateless POST /studio/v1/runs
    const runRes = await fetch(`${server.url}/studio/v1/runs`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        entry: "agent",
        input: { messages: [{ role: "user", content: "Reply with OK." }] },
      }),
    });
    const runBody = await runRes.json();
    const modelCalls = extractModelCalls(runBody);
    const providerAuthMatched =
      provider.calls.length >= 1 && provider.calls[0].authorization === `Bearer ${secretValue}`;

    // 6. Multi-turn thread replay on /studio/v1/threads/{id}/runs
    const threadRes = await fetch(`${server.url}/studio/v1/threads`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({}),
    });
    const threadBody = await threadRes.json();
    const turn1Res = await fetch(`${server.url}/studio/v1/threads/${threadBody.id}/runs`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ entry: "agent", input: { message: "Remember alpha." } }),
    });
    const turn1Body = await turn1Res.json();
    const turn2Res = await fetch(`${server.url}/studio/v1/threads/${threadBody.id}/runs`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ entry: "agent", input: { message: "Repeat keyword." } }),
    });
    const turn2Body = await turn2Res.json();
    const lastProviderCall = provider.calls[provider.calls.length - 1];
    const replayPreserved =
      turn1Res.status === 200 &&
      turn1Body.status === "succeeded" &&
      turn2Res.status === 200 &&
      turn2Body.status === "succeeded" &&
      Array.isArray(lastProviderCall?.messages) &&
      lastProviderCall.messages.some((m) => String(m.content ?? "").includes("Remember alpha."));

    const passed =
      runRes.status === 200 &&
      runBody.status === "succeeded" &&
      modelCalls >= 1 &&
      providerAuthMatched &&
      replayPreserved;

    return {
      id: starter.id,
      frameworkId: starter.frameworkId,
      name: starter.name,
      starterDir: starter.starterDir,
      projectName: checked.name,
      secretsAccepted,
      healthStatus: healthRes.status,
      entryReady: true,
      runStatus: runBody.status,
      modelCalls,
      providerCalls: provider.calls.length,
      providerAuthMatched,
      replayPreserved,
      outputText: runBody?.output?.text ?? "",
      passed,
    };
  } finally {
    if (server) {
      await server.close().catch(() => undefined);
    }
    await provider.close();
    rmSync(scratchDir, { recursive: true, force: true });
  }
}

export async function verifyStarterMissingSecret(starter, options = {}) {
  const { startAgentServer } = await loadOmegaModules();
  const absDir = resolveStarterDir(starter);
  const model = options.model ?? "gpt-4o-mini";
  const serverToken = `omega-studio-nosecret-token-${starter.id}`;
  const provider = await startMockOpenAiProvider();
  const scratchDir = mkdtempSync(path.join(tmpdir(), `omega-starter-nosecret-${starter.id}-`));
  const workDir = path.join(scratchDir, "project");
  cpSync(absDir, workDir, { recursive: true });
  let server;
  try {
    const cleanEnv = { ...process.env };
    delete cleanEnv.OPENAI_API_KEY;
    server = await startAgentServer({
      projectPath: workDir,
      port: 0,
      host: "127.0.0.1",
      token: serverToken,
      storePath: path.join(scratchDir, "runs.sqlite"),
      graceMs: 100,
      env: {
        ...cleanEnv,
        OPENAI_BASE_URL: provider.baseUrl,
        OPENAI_MODEL: model,
        OMEGA_BRIDGE_DEPLOY_DECLARED_ENV: "OPENAI_BASE_URL,OPENAI_MODEL",
        OMEGA_DEPLOYMENT_STOPPED: "",
      },
    });
    const res = await fetch(`${server.url}/studio/v1/runs`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${serverToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        entry: "agent",
        input: { messages: [{ role: "user", content: "Reply with OK." }] },
      }),
    });
    const body = await res.json().catch(() => ({}));
    const failedClosed =
      (res.status >= 400 || body.status === "failed") && provider.calls.length === 0;
    return {
      id: starter.id,
      httpStatus: res.status,
      runStatus: body.status ?? null,
      providerCalls: provider.calls.length,
      failedClosed,
    };
  } finally {
    if (server) {
      await server.close().catch(() => undefined);
    }
    await provider.close();
    rmSync(scratchDir, { recursive: true, force: true });
  }
}

export async function runStarterHarnessCli(
  argv = process.argv.slice(2),
  io = { stdout: (s) => process.stdout.write(s), stderr: (s) => process.stderr.write(s) },
) {
  const json = argv.includes("--json");
  const filterIdx = argv.indexOf("--starter");
  const selected =
    filterIdx !== -1 && argv[filterIdx + 1]
      ? argv[filterIdx + 1]
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;
  const targets = STARTER_REGISTRY.filter(
    (s) => !selected || selected.includes(s.id) || selected.includes(s.frameworkId),
  );
  if (targets.length === 0) {
    io.stderr("starter-harness: no matching starters selected.\n");
    return 2;
  }
  const results = [];
  for (const starter of targets) {
    results.push(await verifyStarter(starter));
  }
  if (json) {
    io.stdout(`${JSON.stringify({ schemaVersion: 1, starters: results }, null, 2)}\n`);
  } else {
    for (const row of results) {
      io.stdout(
        `${row.id.padEnd(22)} | ${row.passed ? "PASS" : "FAIL"} | modelCalls=${row.modelCalls} | providerCalls=${row.providerCalls} | auth=${row.providerAuthMatched}\n`,
      );
    }
  }
  return results.every((r) => r.passed) ? 0 : 1;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runStarterHarnessCli().then((code) => {
    process.exitCode = code;
  });
}
