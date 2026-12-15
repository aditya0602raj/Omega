import { StudioDevStore, recordStudioVerdict } from "@omega/studio";
import { describe, expect, it } from "vitest";
import { SERVE_ACTION_TABLE, type ServeAuthHandlers } from "./auth/actions.js";
import { bindThreadResourceAuth } from "./auth/thread-resources.js";

describe("GET /studio/v1/verdicts/{verdictId} serve authorization", () => {
  it("registers getVerdict as runs:read in SERVE_ACTION_TABLE", () => {
    expect(SERVE_ACTION_TABLE.getVerdict).toEqual({
      resource: "runs",
      action: "read",
    });
  });

  it("allows reading a verdict only when caller can read BOTH candidate and baseline runs, returning 404 otherwise", async () => {
    const store = await StudioDevStore.open({ location: ":memory:" });
    try {
      const now = "2026-01-01T00:00:00Z";
      const aliceThread = store.threads.create({
        id: "thread_alice",
        entryId: "echo",
        name: "Alice",
        metadata: { tenant: "alice" },
        createdAt: now,
        updatedAt: now,
      });
      const bobThread = store.threads.create({
        id: "thread_bob",
        entryId: "echo",
        name: "Bob",
        metadata: { tenant: "bob" },
        createdAt: now,
        updatedAt: now,
      });
      store.threads.link({
        runId: "run_alice_cand",
        threadId: aliceThread.id,
        entryId: "echo",
        createdAt: now,
      });
      store.threads.link({
        runId: "run_alice_base",
        threadId: aliceThread.id,
        entryId: "echo",
        createdAt: now,
      });
      store.threads.link({
        runId: "run_bob_base",
        threadId: bobThread.id,
        entryId: "echo",
        createdAt: now,
      });

      recordStudioVerdict(store, {
        verdictId: "verd_same_tenant",
        candidateRunId: "run_alice_cand",
        baselineRunId: "run_alice_base",
        metric: "accuracy",
        candidateScore: 0.92,
        baselineScore: 0.85,
        bar: 0.9,
        decision: "promoted",
        reason: "exceeded bar",
      });
      recordStudioVerdict(store, {
        verdictId: "verd_cross_tenant",
        candidateRunId: "run_alice_cand",
        baselineRunId: "run_bob_base",
        metric: "accuracy",
        candidateScore: 0.92,
        baselineScore: 0.85,
        bar: 0.9,
        decision: "promoted",
        reason: "exceeded bar",
      });

      const handlers: ServeAuthHandlers = {
        "runs:read": () => ({ allow: true, filter: { tenant: "alice" } }),
      };
      const wrapped = bindThreadResourceAuth(handlers, store);
      const decide = wrapped["*"]!;
      const principal = { identity: "alice", scopes: ["runs:read"] };

      const bothReadable = await decide({
        principal,
        method: "GET",
        pathname: "/studio/v1/verdicts/verd_same_tenant",
        resource: "runs",
        action: "read",
        operationId: "getVerdict",
      } as never);
      expect(bothReadable.allow).toBe(true);

      const onlyCandidateReadable = await decide({
        principal,
        method: "GET",
        pathname: "/studio/v1/verdicts/verd_cross_tenant",
        resource: "runs",
        action: "read",
        operationId: "getVerdict",
      } as never);
      const unknownVerdict = await decide({
        principal,
        method: "GET",
        pathname: "/studio/v1/verdicts/verd_does_not_exist",
        resource: "runs",
        action: "read",
        operationId: "getVerdict",
      } as never);

      expect(onlyCandidateReadable).toEqual({ allow: false, status: 404, reason: "Not found" });
      expect(onlyCandidateReadable).toEqual(unknownVerdict);
    } finally {
      store.close();
    }
  });
});
