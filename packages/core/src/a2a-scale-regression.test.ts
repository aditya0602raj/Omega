import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  A2AClientError,
  A2AHttpClient,
  createA2AAgentCardJwsSigningInput,
  InMemoryAskAgentHandleStore,
  RemoteA2aConversationLimitError,
  canonicalJson,
  createAskAgentTools,
  remoteA2aAgent,
  type AskAgentDirectory,
  type AskAgentHandleRecord,
  type AskAgentHandleScope,
  type AskAgentPeer,
  type JsonObject,
  type RemoteA2aAgentClient,
  type RemoteA2aConversationSlot,
  type RemoteA2aConversationStore,
  type ToolExecutionContext,
} from "./index.js";
import { noteCollected } from "./ask-agent-collected-handles.js";
import { remoteAgentRunner } from "./remote-a2a-agent.js";
import type { TraceEvent, TraceSink } from "./types.js";
function createTestTrace(): TraceSink & { listEvents(): TraceEvent[] } {
  const events: TraceEvent[] = [];
  return {
    async record(e) {
      events.push(e);
    },
    listEvents() {
      return events;
    },
  };
}

function signedCard(
  privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"],
  kid: string,
  url = "https://peer.example/rpc",
): JsonObject {
  const card: Record<string, unknown> = {
    name: "Signed Peer",
    url,
    capabilities: { streaming: true },
  };
  const protectedHeader = Buffer.from(canonicalJson({ alg: "ES256", typ: "JOSE", kid })).toString(
    "base64url",
  );
  const payload = Buffer.from(canonicalJson(card)).toString("base64url");
  const signature = sign("sha256", Buffer.from(`${protectedHeader}.${payload}`, "ascii"), {
    key: privateKey,
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
  return { ...card, signatures: [{ protected: protectedHeader, signature }] } as JsonObject;
}

describe("remoteA2aAgent conversation slots at scale", () => {
  it("preserves contextId across 2,000 interleaved sessions on one spec", async () => {
    const sentContexts: Array<{ sessionId: string; contextId: string | undefined }> = [];
    const client: RemoteA2aAgentClient = {
      async requestV1(_method, params) {
        const msg = params.message as JsonObject;
        const text = ((msg.parts as JsonObject[])[0] as JsonObject).text as string;
        const sessionId = text.split(":")[0]!;
        const existingCtx = msg.contextId as string | undefined;
        sentContexts.push({ sessionId, contextId: existingCtx });
        const ctxId = existingCtx ?? `ctx-${sessionId}`;
        return {
          message: {
            messageId: `m-${sentContexts.length}`,
            role: "ROLE_AGENT",
            contextId: ctxId,
            parts: [{ text: "ok" }],
          },
        };
      },
    };
    const spec = remoteA2aAgent({ id: "scale-peer", client });
    const runner = remoteAgentRunner(spec)!;
    const trace = createTestTrace();
    const total = 2000;
    for (let i = 0; i < total; i++) {
      await runner(spec, { input: `s-${i}:turn1`, sessionId: `s-${i}` }, undefined, trace);
    }
    for (let i = 0; i < total; i++) {
      await runner(spec, { input: `s-${i}:turn2`, sessionId: `s-${i}` }, undefined, trace);
    }
    const turn2 = sentContexts.slice(total);
    expect(turn2).toHaveLength(total);
    for (let i = 0; i < total; i++) {
      expect(turn2[i]).toEqual({ sessionId: `s-${i}`, contextId: `ctx-s-${i}` });
    }
  });

  it("never evicts an INPUT_REQUIRED taskId across many intervening turns and emits eviction trace events", async () => {
    const receivedTaskIds: Array<string | undefined> = [];
    let callNum = 0;
    const client: RemoteA2aAgentClient = {
      async requestV1(_method, params) {
        callNum += 1;
        const msg = params.message as JsonObject;
        const text = ((msg.parts as JsonObject[])[0] as JsonObject).text as string;
        receivedTaskIds.push(msg.taskId as string | undefined);
        if (text === "start-pending") {
          return {
            task: {
              id: "task-pending-1",
              contextId: "ctx-pending-1",
              status: {
                state: "TASK_STATE_INPUT_REQUIRED",
                message: {
                  messageId: "m-ask",
                  role: "ROLE_AGENT",
                  parts: [{ text: "Need input" }],
                },
              },
            },
          };
        }
        return {
          task: {
            id: `task-${callNum}`,
            contextId: (msg.contextId as string | undefined) ?? `ctx-${callNum}`,
            status: { state: "TASK_STATE_COMPLETED" },
            artifacts: [{ artifactId: "a1", parts: [{ text: "done" }] }],
          },
        };
      },
    };
    const spec = remoteA2aAgent({ id: "pending-peer", client, maxConversations: 4 });
    const runner = remoteAgentRunner(spec)!;
    const trace = createTestTrace();
    await runner(spec, { input: "start-pending", sessionId: "pending-session" }, undefined, trace);
    for (let i = 0; i < 40; i++) {
      await runner(
        spec,
        { input: `other-${i}`, sessionId: `other-session-${i}` },
        undefined,
        trace,
      );
    }
    await runner(spec, { input: "answer-pending", sessionId: "pending-session" }, undefined, trace);
    expect(receivedTaskIds.at(-1)).toBe("task-pending-1");
    const evictions = trace
      .listEvents()
      .filter((e) => e.kind === "remote_a2a.conversation_evicted");
    expect(evictions.length).toBeGreaterThan(0);
  });

  it("throws RemoteA2aConversationLimitError when all slots are protected at cap", async () => {
    let n = 0;
    const client: RemoteA2aAgentClient = {
      async requestV1() {
        n += 1;
        return {
          task: {
            id: `pending-${n}`,
            contextId: `ctx-${n}`,
            status: {
              state: "TASK_STATE_INPUT_REQUIRED",
              message: { messageId: `m-${n}`, role: "ROLE_AGENT", parts: [{ text: "wait" }] },
            },
          },
        };
      },
    };
    const spec = remoteA2aAgent({ id: "capped-peer", client, maxConversations: 2 });
    const runner = remoteAgentRunner(spec)!;
    const trace = createTestTrace();
    await runner(spec, { input: "a", sessionId: "s1" }, undefined, trace);
    await runner(spec, { input: "b", sessionId: "s2" }, undefined, trace);
    await expect(
      runner(spec, { input: "c", sessionId: "s3" }, undefined, trace),
    ).rejects.toBeInstanceOf(RemoteA2aConversationLimitError);
  });

  it("retains contextId across simulated restart with a durable conversationStore", async () => {
    const backing = new Map<string, RemoteA2aConversationSlot>();
    const store: RemoteA2aConversationStore = {
      get: async (key) => backing.get(key),
      set: async (key, slot) => {
        backing.set(key, slot);
      },
    };
    const seenContexts: Array<string | undefined> = [];
    const client: RemoteA2aAgentClient = {
      async requestV1(_method, params) {
        const msg = params.message as JsonObject;
        seenContexts.push(msg.contextId as string | undefined);
        return {
          message: {
            messageId: "m1",
            role: "ROLE_AGENT",
            contextId: (msg.contextId as string | undefined) ?? "durable-ctx-1",
            parts: [{ text: "ok" }],
          },
        };
      },
    };
    const trace = createTestTrace();
    const spec1 = remoteA2aAgent({ id: "durable-peer", client, conversationStore: store });
    await remoteAgentRunner(spec1)!(
      spec1,
      { input: "turn 1", sessionId: "sess-1" },
      undefined,
      trace,
    );
    // Simulate process restart with a fresh remoteA2aAgent instance backed by the same store.
    const spec2 = remoteA2aAgent({ id: "durable-peer", client, conversationStore: store });
    await remoteAgentRunner(spec2)!(
      spec2,
      { input: "turn 2", sessionId: "sess-1" },
      undefined,
      trace,
    );
    expect(seenContexts).toEqual([undefined, "durable-ctx-1"]);
  });
});

describe("A2AHttpClient trust-provider key-set caching and legacy stream validation", () => {
  it("deduplicates concurrent cold calls and caches JWKS across 1,000 calls", async () => {
    const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = {
      ...pair.publicKey.export({ format: "jwk" }),
      kid: "k1",
      alg: "ES256",
      use: "sig",
    };
    const card = signedCard(pair.privateKey, "k1");
    let jwksFetches = 0;
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url === "https://trust.example/jwks.json") {
        jwksFetches += 1;
        await new Promise((r) => setTimeout(r, 5));
        return new Response(JSON.stringify({ keys: [jwk] }), {
          status: 200,
          headers: { "cache-control": "max-age=300" },
        });
      }
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: "1",
          result: { kind: "message", messageId: "m1", role: "agent", parts: [{ text: "ok" }] },
        }),
        { status: 200 },
      );
    };
    const client = new A2AHttpClient({
      agentCard: card,
      fetch: fetchImpl,
      signaturePolicy: {
        mode: "enforce",
        trustProviders: [{ id: "tp", url: "https://trust.example/jwks.json" }],
      },
    });
    // 20 concurrent cold calls share a single key-set fetch.
    await Promise.all(Array.from({ length: 20 }, () => client.fetchAgentCard()));
    expect(jwksFetches).toBe(1);
    // 1,000 subsequent calls within max-age cause zero additional fetches.
    for (let i = 0; i < 1000; i++) {
      await client.fetchAgentCard();
    }
    expect(jwksFetches).toBe(1);
  });

  it("serves stale-if-error during key-server 503 outages and picks up rotated keys", async () => {
    const pair1 = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const pair2 = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk1 = {
      ...pair1.publicKey.export({ format: "jwk" }),
      kid: "k1",
      alg: "ES256",
      use: "sig",
    };
    const jwk2 = {
      ...pair2.publicKey.export({ format: "jwk" }),
      kid: "k2",
      alg: "ES256",
      use: "sig",
    };
    let mode: "k1" | "503" | "k2" = "k1";
    let jwksFetches = 0;
    let currentCard = signedCard(pair1.privateKey, "k1");
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url === "https://trust.example/jwks.json") {
        jwksFetches += 1;
        if (mode === "503") return new Response("unavailable", { status: 503 });
        return new Response(JSON.stringify({ keys: mode === "k1" ? [jwk1] : [jwk1, jwk2] }), {
          status: 200,
          headers: { "cache-control": "max-age=300" },
        });
      }
      return new Response(JSON.stringify(currentCard), {
        status: 200,
        headers: { "cache-control": "max-age=0" },
      });
    };
    const client = new A2AHttpClient({
      agentCardUrl: "https://peer.example/.well-known/agent-card.json",
      fetch: fetchImpl,
      signaturePolicy: {
        mode: "enforce",
        trustProviders: [{ id: "tp", url: "https://trust.example/jwks.json" }],
      },
    });
    const first = await client.fetchAgentCard();
    expect(first.signature?.ok).toBe(true);
    expect(jwksFetches).toBe(1);
    // Outage: key server returns 503, cached key still verifies under enforce.
    mode = "503";
    const duringOutage = await client.fetchAgentCard();
    expect(duringOutage.signature?.ok).toBe(true);
    // Rotation: peer signs card with k2; client refetches JWKS and verifies k2.
    mode = "k2";
    currentCard = signedCard(pair2.privateKey, "k2");
    const rotated = await client.fetchAgentCard();
    expect(rotated.signature?.ok).toBe(true);
    expect(jwksFetches).toBe(2);
  });

  it("keys the signature verdict cache on every policy input, including inline provider key sets", async () => {
    const good = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const other = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const v1Card = {
      name: "Remote",
      supportedInterfaces: [{ protocolBinding: "JSONRPC", protocolVersion: "1.0", url: "/rpc" }],
    };
    const input = createA2AAgentCardJwsSigningInput(v1Card, { alg: "ES256", kid: "k1" });
    const signature = sign("sha256", Buffer.from(input, "ascii"), {
      key: good.privateKey,
      dsaEncoding: "ieee-p1363",
    }).toString("base64url");
    const signedV1 = { ...v1Card, signatures: [{ protected: input.split(".")[0]!, signature }] };
    let posts = 0;
    const fetchImpl: typeof fetch = async (_input, init = {}) => {
      if (init.method === "GET")
        return new Response(JSON.stringify(signedV1), {
          status: 200,
          headers: { "cache-control": "max-age=300" },
        });
      posts += 1;
      const body = JSON.parse(String(init.body)) as JsonObject;
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { answer: "ready" } }),
        { status: 200 },
      );
    };
    const client = new A2AHttpClient({ endpointUrl: "https://remote.example", fetch: fetchImpl });
    const jwk = (pair: typeof good) => ({
      ...pair.publicKey.export({ format: "jwk" }),
      kid: "k1",
      alg: "ES256",
      use: "sig",
    });
    const policy = (pair: typeof good) => ({
      signaturePolicy: {
        mode: "enforce" as const,
        trustProviders: [{ id: "tp", jwks: { keys: [jwk(pair)] } as JsonObject }],
      },
    });
    await expect(client.requestV1("GetTask", { id: "t" }, policy(good))).resolves.toEqual({
      answer: "ready",
    });
    // Same provider id, different inline key set: a cached "ok" for the first set must not pass the second.
    await expect(client.requestV1("GetTask", { id: "t" }, policy(other))).rejects.toThrow(
      /signature/i,
    );
    expect(posts).toBe(1);
  });

  it("a failed shared card fetch rejects every waiter without an unhandled rejection", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      const fetchImpl: typeof fetch = async () => new Response("not json", { status: 200 });
      const legacy = new A2AHttpClient({
        agentCardUrl: "https://peer.example/.well-known/agent-card.json",
        fetch: fetchImpl,
      });
      const results = await Promise.allSettled([legacy.fetchAgentCard(), legacy.fetchAgentCard()]);
      expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
      const v1 = new A2AHttpClient({ endpointUrl: "https://remote.example", fetch: fetchImpl });
      const v1Results = await Promise.allSettled([
        v1.requestV1("GetTask", { id: "t" }),
        v1.requestV1("GetTask", { id: "t" }),
      ]);
      expect(v1Results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("refuses non-terminal legacy streamMessage snapshots as a completed result", async () => {
    const fetchImpl: typeof fetch = async () =>
      new Response(
        `data: ${JSON.stringify({ jsonrpc: "2.0", id: "req-1", result: { id: "t1", contextId: "c1", status: { state: "working" } } })}\n\n`,
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );
    const client = new A2AHttpClient({
      agentCard: {
        name: "Stream Peer",
        url: "https://peer.example/rpc",
        capabilities: { streaming: true },
      },
      fetch: fetchImpl,
    });
    await expect(
      client.streamMessage({ text: "hello" }, { rpcId: "req-1" }),
    ).rejects.toBeInstanceOf(A2AClientError);
  });
});

describe("InMemoryAskAgentHandleStore and ask_agent capacity protection", () => {
  it("preserves all 100 uncollected finished asks alongside 2,000 running asks and evicts collected ones first", async () => {
    const store = new InMemoryAskAgentHandleStore();
    const now = () => new Date().toISOString();
    const scope = (i: number | string): AskAgentHandleScope => ({
      agentId: `agent-${i}`,
      sessionId: `s-${i}`,
    });
    const peer: AskAgentPeer = { id: "peer", name: "Peer" };
    for (let i = 0; i < 2000; i++) {
      await store.put({
        askId: `ask-${i}`,
        scope: scope(i),
        agent: peer,
        status: "running",
        createdAt: now(),
        updatedAt: now(),
      });
    }
    for (let i = 0; i < 100; i++) {
      await store.update(`ask-${i}`, scope(i), {
        status: "done",
        result: { askId: `ask-${i}`, status: "done", agent: peer, answer: `answer ${i}` },
      });
    }
    await store.put({
      askId: "ask-extra",
      scope: scope("extra"),
      agent: peer,
      status: "running",
      createdAt: now(),
      updatedAt: now(),
    });
    let kept = 0;
    for (let i = 0; i < 100; i++) {
      if ((await store.get(`ask-${i}`, scope(i))) !== undefined) kept += 1;
    }
    expect(kept).toBe(100);

    // Collected records are evicted before uncollected ones when pruning at capacity.
    const small = new InMemoryAskAgentHandleStore({ maxRecords: 2 });
    const s: AskAgentHandleScope = { agentId: "a", sessionId: "s" };
    await small.put({
      askId: "c1",
      scope: s,
      agent: peer,
      status: "running",
      createdAt: now(),
      updatedAt: now(),
    });
    await small.update("c1", s, {
      status: "done",
      result: { askId: "c1", status: "done", agent: peer, answer: "a1" },
    });
    noteCollected(small, "c1");
    await small.put({
      askId: "u1",
      scope: s,
      agent: peer,
      status: "running",
      createdAt: now(),
      updatedAt: now(),
    });
    await small.update("u1", s, {
      status: "done",
      result: { askId: "u1", status: "done", agent: peer, answer: "a2" },
    });
    await small.put({
      askId: "r2",
      scope: s,
      agent: peer,
      status: "running",
      createdAt: now(),
      updatedAt: now(),
    });
    expect(await small.get("c1", s)).toBeUndefined();
    expect(await small.get("u1", s)).toBeDefined();
    expect(await small.get("r2", s)).toBeDefined();
  });

  it("refuses a new wait:handle ask before dispatch when handle store is at capacity", async () => {
    const store = new InMemoryAskAgentHandleStore({ maxRecords: 1 });
    const now = new Date().toISOString();
    const peer: AskAgentPeer = { id: "target", name: "Target" };
    const existing: AskAgentHandleRecord = {
      askId: "ask-existing",
      scope: { agentId: "asker", sessionId: "sess-1" },
      agent: peer,
      status: "running",
      createdAt: now,
      updatedAt: now,
    };
    await store.put(existing);
    const runTarget = vi.fn(async () => ({
      id: "r1",
      agentId: "target",
      sessionId: "s",
      content: "hi",
      messages: [],
      toolResults: [],
      learningItems: [],
      memoriesWritten: [],
      traceId: "t1",
    }));
    const directory: AskAgentDirectory = {
      resolve: async () => [{ id: "target", name: "Target", run: runTarget }],
    };
    const [askTool] = createAskAgentTools({ directory, handles: store });
    const ctx = {
      runId: "run-1",
      traceId: "trace-1",
      sessionId: "sess-1",
      agent: { id: "asker", name: "Asker", instructions: "", model: "scripted" },
    } as unknown as ToolExecutionContext;
    const raw = await askTool!.execute({ agent: "target", request: "hello", wait: "handle" }, ctx);
    expect(runTarget).not.toHaveBeenCalled();
    expect(raw).toMatchObject({ status: "not_sent", code: "ask_concurrency_limit" });
  });
});
