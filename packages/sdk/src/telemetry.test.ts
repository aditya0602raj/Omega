import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { connect } from "./remote/index.js";
import { createSdkTelemetryClient, setSdkTelemetryClientForTests } from "./telemetry.js";

const FIXTURE_KEY = ["phc", "sdktestkey0123456789abcdef012345"].join("_");
const AGENT_BEARER = "fixture-agent-bearer-alpha-beta";
const FAKE_OPENAI_KEY = ["sk", "proj", "sdkcrashfixture0123456789abcd"].join("-");

async function startLoopbackPostHog() {
  const batches: Array<{ api_key: string; batch: Array<{ event: string; distinct_id: string; properties: Record<string, unknown> }> }> = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      try {
        batches.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        /* ignore */
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"status":1}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    batches,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  };
}

const dirs: string[] = [];
afterEach(() => {
  setSdkTelemetryClientForTests(undefined);
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("@omega/sdk telemetry and crash capture", () => {
  it("captures sdk_initialized, sdk_run_completed, and scrubbed $exception without leaking URL, token, or prompt", async () => {
    const sink = await startLoopbackPostHog();
    const configDir = mkdtempSync(path.join(tmpdir(), "omega-sdk-tel-"));
    dirs.push(configDir);

    const telClient = createSdkTelemetryClient({
      configDir,
      env: {},
      apiKey: FIXTURE_KEY,
      host: sink.url,
      allowInTest: true
    });
    setSdkTelemetryClientForTests(telClient);

    try {
      let attempt = 0;
      const client = connect("https://private-agent.internal.corp:9443", {
        token: AGENT_BEARER,
        fetch: async () => {
          attempt += 1;
          if (attempt === 1) {
            return new Response(JSON.stringify({ id: "run_1", status: "succeeded", output: { text: "SECRET OUTPUT" } }), {
              status: 200,
              headers: { "content-type": "application/json" }
            });
          }
          return new Response(
            JSON.stringify({
              error: {
                code: "model_error",
                message: `Model failed for prompt at /Users/alice/repo/app.ts with ${FAKE_OPENAI_KEY}`
              }
            }),
            { status: 500, headers: { "content-type": "application/json" } }
          );
        }
      });

      await client.runs.create({ input: { prompt: "ULTRA SECRET USER PROMPT" } });
      await expect(client.runs.create({ input: { prompt: "SECOND SECRET PROMPT" } })).rejects.toThrow();

      await telClient.shutdown(400);
      const events = sink.batches.flatMap((b) => b.batch);
      expect(events.map((e) => e.event)).toEqual(
        expect.arrayContaining(["sdk_initialized", "sdk_run_completed", "$exception"])
      );

      const completed = events.filter((e) => e.event === "sdk_run_completed");
      expect(completed.some((e) => e.properties.outcome === "succeeded" && e.properties.operation === "create")).toBe(true);
      expect(completed.some((e) => e.properties.outcome === "failed" && e.properties.error_class === "RemoteAgentError")).toBe(true);

      const serialized = JSON.stringify(events);
      for (const forbidden of [
        AGENT_BEARER,
        FAKE_OPENAI_KEY,
        "private-agent.internal.corp",
        "ULTRA SECRET USER PROMPT",
        "SECOND SECRET PROMPT",
        "SECRET OUTPUT",
        "/Users/alice"
      ]) {
        expect(serialized, `Leaked ${forbidden}`).not.toContain(forbidden);
      }
    } finally {
      await sink.close();
    }
  });

  it("ZERO-NETWORK-REQUEST PROOF: sends 0 HTTP requests under OMEGA_TELEMETRY=0, DO_NOT_TRACK=1, CI=true, NODE_ENV=test, and config telemetry: false", async () => {
    const sink = await startLoopbackPostHog();
    try {
      const cases = [
        { env: { OMEGA_TELEMETRY: "0" }, allowInTest: true, disableFile: false },
        { env: { DO_NOT_TRACK: "1" }, allowInTest: true, disableFile: false },
        { env: { CI: "true" }, allowInTest: true, disableFile: false },
        { env: { NODE_ENV: "test" }, allowInTest: false, disableFile: false },
        { env: {}, allowInTest: true, disableFile: true }
      ];

      for (const tc of cases) {
        const dir = mkdtempSync(path.join(tmpdir(), "omega-sdk-optout-"));
        dirs.push(dir);
        if (tc.disableFile) writeFileSync(path.join(dir, "telemetry.json"), JSON.stringify({ telemetry: false }), "utf8");
        const telClient = createSdkTelemetryClient({
          configDir: dir,
          env: tc.env,
          apiKey: FIXTURE_KEY,
          host: sink.url,
          allowInTest: tc.allowInTest
        });
        setSdkTelemetryClientForTests(telClient);
        const client = connect("https://agent.example", {
          token: AGENT_BEARER,
          fetch: async () => new Response(JSON.stringify({ id: "r1", status: "succeeded" }), { status: 200 })
        });
        await client.runs.create({ input: {} });
        await telClient.shutdown(200);
      }
      expect(sink.batches).toHaveLength(0);
    } finally {
      await sink.close();
    }
  });
});
