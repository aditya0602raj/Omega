import { describe, expect, it } from "vitest";
import type { JsonObject, ToolExecutionContext } from "@omega/core";
import { createRemoteA2aTool } from "./remote-a2a-tool.js";

const origin = "https://remote-scale.example";
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const context = (overrides: Partial<ToolExecutionContext> = {}) =>
  ({
    runId: "run-1",
    traceId: "trace-1",
    sessionId: "session-1",
    orgId: "org-1",
    userId: "user-1",
    workspaceId: "ws-1",
    agent: { id: "planner", name: "Planner", instructions: "Plan", model: "scripted" },
    ...overrides,
  }) as ToolExecutionContext;

function makePeer(reply: (callIndex: number) => unknown | Promise<unknown>) {
  let posts = 0;
  const fetchImpl: typeof fetch = async (_input, init = {}) => {
    if (init.method === "GET") {
      return json({
        name: "Remote",
        supportedInterfaces: [{ protocolBinding: "JSONRPC", protocolVersion: "1.0", url: "/rpc" }],
      });
    }
    const body = JSON.parse(String(init.body ?? "{}")) as JsonObject;
    const result = await reply(posts++);
    return result instanceof Response ? result : json({ jsonrpc: "2.0", id: body.id, result });
  };
  return fetchImpl;
}

describe("createRemoteA2aTool concurrent slot scaling", () => {
  it("serves 1,000 sequential completed runs across distinct sessions without slot_limit", async () => {
    const fetchImpl = makePeer((index) => ({
      task: {
        id: `task-${index}`,
        contextId: `ctx-${index}`,
        status: { state: "TASK_STATE_COMPLETED" },
        artifacts: [{ artifactId: "a", parts: [{ text: "ok" }] }],
      },
    }));
    const tool = createRemoteA2aTool({ name: "remote_peer", origin }, { fetch: fetchImpl });
    for (let i = 0; i < 1000; i++) {
      const res = await tool.execute(
        { operation: "send", text: `ping ${i}` },
        context({ sessionId: `seq-${i}` }),
      );
      expect(res).toMatchObject({ completed: true, state: "TASK_STATE_COMPLETED", text: "ok" });
    }
  });

  it("enforces configurable maxConcurrentConversations on pending tasks", async () => {
    const fetchImpl = makePeer((index) => ({
      task: {
        id: `task-${index}`,
        contextId: `ctx-${index}`,
        status: { state: "TASK_STATE_INPUT_REQUIRED" },
      },
    }));
    const tool = createRemoteA2aTool(
      { name: "remote_peer", origin, maxConcurrentConversations: 4 },
      { fetch: fetchImpl },
    );
    for (let i = 0; i < 4; i++) {
      await tool.execute(
        { operation: "send", text: "work" },
        context({ sessionId: `pending-${i}` }),
      );
    }
    await expect(
      tool.execute({ operation: "send", text: "work" }, context({ sessionId: "pending-4" })),
    ).rejects.toMatchObject({ kind: "slot_limit" });
  });

  it("preserves an outcome_unknown slot across 200 subsequent completed sessions", async () => {
    let failFirst = true;
    const fetchImpl = makePeer((index) => {
      if (failFirst) {
        failFirst = false;
        throw new Error("connection reset");
      }
      return {
        task: {
          id: `task-${index}`,
          contextId: `ctx-${index}`,
          status: { state: "TASK_STATE_COMPLETED" },
          artifacts: [{ artifactId: "a", parts: [{ text: "ok" }] }],
        },
      };
    });
    const tool = createRemoteA2aTool({ name: "remote_peer", origin }, { fetch: fetchImpl });
    await expect(
      tool.execute(
        { operation: "send", text: "ambiguous" },
        context({ sessionId: "unknown-sess" }),
      ),
    ).rejects.toMatchObject({ kind: "transport_error" });
    for (let i = 0; i < 200; i++) {
      await tool.execute(
        { operation: "send", text: "other" },
        context({ sessionId: `other-${i}` }),
      );
    }
    await expect(
      tool.execute({ operation: "send", text: "retry" }, context({ sessionId: "unknown-sess" })),
    ).rejects.toMatchObject({ kind: "outcome_unknown" });
  });
});
