// Durable run.steer audit receipts, trace reconciliation, read-model projection, and serve front scope checks.
// Deterministic: scripted functionModel, in-process Studio serve, zero network or paid calls.

import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { STUDIO_RECEIPT_HEADER } from "@omega/studio-protocol";
import { listReceipts } from "@omega/studio-protocol/client";
import { setSteerWaitMsForTesting } from "@omega/studio/testing";
import { bindThreadResourceAuth } from "./auth/thread-resources.js";
import { decideServeRequest, serveActionOf, type ServeAuthHandlers } from "./auth/actions.js";
import { askCall, serveAsk, toolTurns } from "./ask-agent-serve.fixture.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  setSteerWaitMsForTesting(undefined);
  for (const close of cleanups.splice(0).reverse()) await close();
});

const until = async <T>(read: () => Promise<T | undefined>): Promise<T> => {
  for (let i = 0; i < 400; i += 1) {
    const found = await read();
    if (found !== undefined) return found;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("timed out waiting");
};

async function serveHeldReviewer(hold?: { autoReleaseMs?: number }) {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  if (hold?.autoReleaseMs !== undefined) setTimeout(release, hold.autoReleaseMs).unref();
  const s = await serveAsk({
    peers: [{ id: "reviewer", name: "Reviewer" }],
    holdProbe: held,
    askAgents: { timeoutMs: 20_000 },
    script: {
      concierge: (request) => toolTurns(request).length === 0
        ? askCall({ agent: "reviewer", request: "Review section 3.", wait: "answer" })
        : "Reviewed.",
      reviewer: (request) => toolTurns(request).length === 0
        ? { content: "", toolCalls: [{ id: "probe-1", name: "tenancy_probe", arguments: {} }] }
        : "Looked at the steer."
    }
  });
  cleanups.push(async () => { release(); await s.close(); });
  const thread = await s.client.createThread({ entryId: "concierge" });
  const turn = s.client.sendChatMessage(thread.id, { message: "Plan the review." });
  const childId = await until(async () => {
    for (const run of (await s.client.listRuns()).runs) {
      const child = (await s.devStore.askedRuns?.children(run.id))?.[0];
      if (child !== undefined) return child.id;
    }
    return undefined;
  });
  const parentId = (await s.client.listRuns()).runs[0]!.id;
  return { s, release, turn, threadId: thread.id, childId, parentId };
}

describe("durable run.steer receipts and read-model projection", () => {
  it("writes a run.steer receipt without message text and projects child steers onto parent run, child run, and chat", async () => {
    const secret = "CANARY_STEER_MESSAGE_NEVER_STORED_991";
    const expectedSha = `sha256:${createHash("sha256").update(secret).digest("hex")}`;
    const { s, release, turn, threadId, childId, parentId } = await serveHeldReviewer();

    const post = fetch(`http://${s.upstream.host}:${s.upstream.port}/studio/v1/runs/${encodeURIComponent(childId)}/steer`, {
      method: "POST",
      headers: { authorization: `Bearer ${s.upstream.token}`, "content-type": "application/json", "x-omega-actor": "user:ada" },
      body: JSON.stringify({ message: secret })
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    release();
    const res = await post;
    expect(res.status).toBe(200);
    const receiptId = res.headers.get(STUDIO_RECEIPT_HEADER);
    expect(receiptId).toMatch(/^receipt_/);
    const body = await res.json();
    expect(body).toMatchObject({ runId: childId, status: "delivered", step: 2, afterTool: "tenancy_probe" });
    expect((await turn).status).toBe("succeeded");

    const receipts = await listReceipts(s.client, { runId: childId });
    const steerReceipts = receipts.receipts.filter((r) => r.action === "run.steer");
    expect(steerReceipts).toHaveLength(1);
    const receipt = steerReceipts[0]!;
    expect(receipt.id).toBe(receiptId);
    expect(receipt.actor).toBe("user:ada");
    expect(receipt.runId).toBe(childId);
    expect(receipt.threadId).toBe(threadId);
    expect(receipt.detail).toMatchObject({
      runId: childId,
      parentRunId: parentId,
      agent: { id: "reviewer", name: "Reviewer" },
      status: "delivered",
      step: 2,
      afterTool: "tenancy_probe",
      messageLength: secret.length,
      messageSha256: expectedSha
    });
    expect(typeof receipt.detail.time).toBe("string");
    expect(JSON.stringify(receipt)).not.toContain(secret);

    // Reload parent run view, child run view, and Chat transcript.
    const parentView = await s.client.getRun(parentId);
    expect(parentView.steers).toHaveLength(1);
    expect(parentView.steers![0]).toMatchObject({
      runId: childId, actor: "user:ada", agent: { id: "reviewer", name: "Reviewer" },
      status: "delivered", step: 2, afterTool: "tenancy_probe"
    });
    expect(JSON.stringify(parentView)).not.toContain(secret);

    const childView = await s.client.getRun(childId);
    expect(childView.steers).toHaveLength(1);
    expect(childView.steers![0]).toMatchObject({
      runId: childId, actor: "user:ada", agent: { id: "reviewer", name: "Reviewer" },
      status: "delivered", step: 2, afterTool: "tenancy_probe"
    });

    const chat = await s.client.chat(threadId);
    const reply = chat.transcript.find((m) => m.role === "agent" && m.runId === parentId);
    expect(reply?.role === "agent" ? reply.steers : undefined).toHaveLength(1);
    expect(reply?.role === "agent" ? reply.steers![0] : undefined).toMatchObject({
      runId: childId, status: "delivered", step: 2, afterTool: "tenancy_probe"
    });
    expect(JSON.stringify(chat)).not.toContain(secret);
  });

  it("reconciles a queued steer to delivered at step N after tool once folded in and reloaded (one row per steer)", async () => {
    setSteerWaitMsForTesting(30);
    const { s, release, turn, threadId, childId, parentId } = await serveHeldReviewer();

    const queued = await s.client.steer(childId, "Check totals first.");
    expect(queued.status).toBe("queued");

    // While tool is still held, run view shows queued (1 row).
    const mid = await s.client.getRun(parentId);
    expect(mid.steers).toHaveLength(1);
    expect(mid.steers![0]).toMatchObject({ runId: childId, status: "queued" });

    // Release tool: core folds steer in at step 2 after tenancy_probe and finishes.
    release();
    expect((await turn).status).toBe("succeeded");

    // After reload, queued MUST NOT stay queued, and invariant holds: 1 row per steer.
    const reloaded = await s.client.getRun(parentId);
    expect(reloaded.steers).toHaveLength(1);
    expect(reloaded.steers![0]).toMatchObject({
      runId: childId, status: "delivered", step: 2, afterTool: "tenancy_probe"
    });
    const chat = await s.client.chat(threadId);
    const reply = chat.transcript.find((m) => m.role === "agent" && m.runId === parentId);
    expect(reply?.role === "agent" ? reply.steers : undefined).toHaveLength(1);
    expect(reply?.role === "agent" ? reply.steers![0] : undefined).toMatchObject({
      runId: childId, status: "delivered", step: 2, afterTool: "tenancy_probe"
    });
  });

  it("records route-level not_delivered with resend template and omits message text; refused steers write no receipt", async () => {
    const lateSecret = "LATE_SECRET_PAYLOAD_777";
    const { s, release, turn, childId, parentId } = await serveHeldReviewer();
    release();
    expect((await turn).status).toBe("succeeded");

    // Never-steered run has steers absent.
    const before = await s.client.getRun(parentId);
    expect("steers" in before).toBe(false);

    // Refused steers (404 and 400) write no run.steer receipt.
    await expect(s.client.steer("run_00000000-0000-4000-8000-000000000000", "nope")).rejects.toMatchObject({ status: 404 });
    const bad = await fetch(`http://${s.upstream.host}:${s.upstream.port}/studio/v1/runs/${encodeURIComponent(parentId)}/steer`, {
      method: "POST",
      headers: { authorization: `Bearer ${s.upstream.token}`, "content-type": "application/json" },
      body: JSON.stringify({ message: "" })
    });
    expect(bad.status).toBe(400);
    expect((await listReceipts(s.client)).receipts.filter((r) => r.action === "run.steer")).toHaveLength(0);

    // Route-level not_delivered writes 1 receipt with resend template and zero message text.
    const late = await s.client.steer(childId, lateSecret);
    expect(late.status).toBe("not_delivered");
    const steerReceipts = (await listReceipts(s.client, { runId: childId })).receipts.filter((r) => r.action === "run.steer");
    expect(steerReceipts).toHaveLength(1);
    expect(steerReceipts[0]!.detail).toMatchObject({
      status: "not_delivered",
      reason: "finished_first",
      resend: `omega runs steer ${childId} "<message>"`,
      messageLength: lateSecret.length,
      messageSha256: `sha256:${createHash("sha256").update(lateSecret).digest("hex")}`
    });
    expect(JSON.stringify(steerReceipts[0])).not.toContain(lateSecret);

    const after = await s.client.getRun(parentId);
    expect(after.steers).toHaveLength(1);
    expect(after.steers![0]).toMatchObject({
      runId: childId,
      status: "not_delivered",
      reason: "finished_first",
      resend: `omega runs steer ${childId} "<message>"`
    });
    expect(JSON.stringify(after)).not.toContain(lateSecret);
  });

  it("enforces thread scope on steerRunRoute and requires parent runs:read + runs:cancel in bindThreadResourceAuth", async () => {
    const { s, release, turn, threadId, childId, parentId } = await serveHeldReviewer();
    release();
    expect((await turn).status).toBe("succeeded");

    // Stamp thread with tenant: acme.
    await s.client.updateThread(threadId, { metadata: { tenant: "acme" }, merge: true });

    // Out-of-scope steer on both parent and asked child returns 404 and writes no receipt.
    for (const id of [parentId, childId]) {
      const res = await fetch(`http://${s.upstream.host}:${s.upstream.port}/studio/v1/runs/${encodeURIComponent(id)}/steer`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${s.upstream.token}`,
          "content-type": "application/json",
          "x-omega-thread-scope": JSON.stringify({ tenant: "other" })
        },
        body: JSON.stringify({ message: "cross tenant" })
      });
      expect(res.status).toBe(404);
    }
    expect((await listReceipts(s.client)).receipts.filter((r) => r.action === "run.steer")).toHaveLength(0);

    // bindThreadResourceAuth checks BOTH parent runs:read AND parent runs:cancel for an asked child steerRun.
    const denyReadAllowCancel: ServeAuthHandlers = {
      "runs:read": () => ({ allow: false, status: 403, reason: "no read" }),
      "runs:cancel": () => ({ allow: true })
    };
    const bound = bindThreadResourceAuth(denyReadAllowCancel, s.devStore)!;
    const denied = await decideServeRequest(bound, {
      ...serveActionOf("steerRun")!,
      operationId: "steerRun",
      method: "POST",
      pathname: `/studio/v1/runs/${encodeURIComponent(childId)}/steer`,
      principal: { id: "user:bob", kind: "user" }
    });
    expect(denied.allow).toBe(false);

    const allowScoped: ServeAuthHandlers = {
      "runs:read": () => ({ allow: true, filter: { tenant: "acme" } }),
      "runs:cancel": () => ({ allow: true, filter: { tenant: "acme" } })
    };
    const boundOk = bindThreadResourceAuth(allowScoped, s.devStore)!;
    const allowed = await decideServeRequest(boundOk, {
      ...serveActionOf("steerRun")!,
      operationId: "steerRun",
      method: "POST",
      pathname: `/studio/v1/runs/${encodeURIComponent(childId)}/steer`,
      principal: { id: "user:ada", kind: "user" }
    });
    expect(allowed.allow).toBe(true);
  });
});
