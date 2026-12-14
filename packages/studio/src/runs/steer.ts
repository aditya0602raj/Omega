// Steer a running agent turn (POST /studio/v1/runs/{runId}/steer): one concern. The run is an indexed run or an asked
// (child) run. The message goes to the worker that executes the run's agent (core steerRun), which folds it in at the
// agent's next tool boundary; the answer says what happened to it. Every answered steer writes one `run.steer` audit
// receipt holding length and sha256 only (never the message text). A run that has settled answers 200 not_delivered
// with the command that sends the message again; a refused steer (400, 404, 409 run_not_steerable) writes no receipt.

import { createHash } from "node:crypto";
import { steerRun, type JsonObject, type RunSteerOutcome } from "@omega/core";
import {
  parseStudioRunSteerRequest, STUDIO_LOCAL_ACTOR, STUDIO_RECEIPT_HEADER, StudioProtocolError,
  studioSteerDeliveredReceipt, studioSteerNotDeliveredReceipt, studioSteerQueuedReceipt,
  studioSteerResendCommand, studioSteerResendTemplate, type StudioRunSteerAgent, type StudioRunSteerResult, type StudioRunView
} from "@omega/studio-protocol";
import { parseJsonBody, readBody } from "../http/body.js";
import { studioReceiptActor } from "../receipts/receipt-actor.js";
import type { StudioRouteContext, StudioServerState } from "../routes/route.js";
import { readRunInspectionView, readRunView, runInThreadScopeOnSeam } from "../threads/run-views.js";
import { studioThreadScope } from "../threads/thread-stamp.js";
import { readAskedRun } from "./read-asked-run.js";

/** How long a steer waits to be folded in; past it the answer is `queued` and the message still lands at the next step. */
export const STEER_WAIT_MS = 60_000;
let steerWaitOverrideMs: number | undefined;
const TERMINAL = new Set(["succeeded", "failed", "cancelled"]);
/** A Studio model call id starts with its agent's run id (calls/model-calls.ts): the agent run an active run is executing. */
const MODEL_CALL_RUN = /^model_(run_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})_/;

/** Internal test seam to shorten the queued timeout without touching production defaults. */
export function setSteerWaitMsForTesting(ms: number | undefined): void {
  steerWaitOverrideMs = ms;
}

interface Target {
  /** The agent runs the message may go to, newest first. */
  readonly agentRuns: readonly string[];
  readonly agent: StudioRunSteerAgent;
  /** Whether a run that is executing here owns the agent runs. */
  readonly executing: boolean;
  /** Owning indexed run when targeting an asked child run. */
  readonly parentRunId?: string;
  readonly threadId: string | null;
}

const notSteerable = (message: string, details?: Record<string, unknown>): StudioProtocolError =>
  new StudioProtocolError("run_not_steerable", message, 409, details as never);

const notFound = (runId: string): StudioProtocolError =>
  new StudioProtocolError("not_found", `run ${runId} was not found`, 404);

/** The agent run an active run is executing, newest first, from the model calls its log has recorded. */
function liveAgentRuns(events: readonly { readonly kind?: unknown; readonly metadata?: unknown }[]): string[] {
  const found: string[] = [];
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]!;
    if (event.kind !== "studio.model.called") continue;
    const metadata = event.metadata as { modelCall?: { callId?: unknown } } | undefined;
    const callId = metadata?.modelCall?.callId;
    const run = typeof callId === "string" ? MODEL_CALL_RUN.exec(callId)?.[1] : undefined;
    if (run !== undefined && !found.includes(run)) found.push(run);
  }
  return found;
}

/** The name a person knows an asked agent by: the asking run's ask call names it, else its id. */
async function askedAgentName(state: StudioServerState, parentId: string, childId: string, agentId: string): Promise<string> {
  try {
    const parent = await readRunInspectionView(state, parentId);
    const named = parent.askCalls?.find(({ ask }) => ask.runId === childId)?.ask.agentName;
    if (typeof named === "string" && named !== "") return named;
  } catch { /* the id is a fine name */ }
  return agentId;
}

async function resolveTarget(
  state: StudioServerState, runId: string, scope: Readonly<Record<string, string>> | undefined
): Promise<{ target: Target; row: StudioRunView | undefined }> {
  const asked = await readAskedRun(state, runId);
  if (asked !== undefined) {
    const parentId = await state.devStore.askedRuns?.parentOf(runId);
    if (parentId === undefined) throw notFound(runId);
    if (scope !== undefined && !await runInThreadScopeOnSeam(state, parentId, scope)) throw notFound(runId);
    const agentId = asked.view.workflowId;
    const executing = state.reads.registry.active.has(parentId);
    const parent = executing ? undefined : await readRunView(state, parentId);
    if (parent?.status === "running") throw notSteerable(`Run ${runId} is executing in another process; steer it there.`);
    const threadId = parent?.threadId ?? (await state.devStore.records.threads.linkOf(parentId))?.threadId ?? null;
    return {
      target: {
        agentRuns: [runId],
        agent: { id: agentId, name: await askedAgentName(state, parentId, runId, agentId) },
        executing,
        parentRunId: parentId,
        threadId
      },
      row: parent
    };
  }
  if (scope !== undefined && !await runInThreadScopeOnSeam(state, runId, scope)) throw notFound(runId);
  const active = state.reads.registry.active.get(runId);
  if (active !== undefined) {
    const link = await state.devStore.records.threads.linkOf(runId);
    const entryId = link?.entryId ?? undefined;
    const entry = entryId === undefined ? undefined : state.entries.get(entryId);
    const id = entryId ?? active.snapshot.workflowId;
    return {
      target: { agentRuns: liveAgentRuns(active.events as never), agent: { id, name: entry?.label ?? id }, executing: true, threadId: link?.threadId ?? null },
      row: undefined
    };
  }
  const view = await readRunView(state, runId);
  const id = view.entryId ?? view.workflowId;
  if (!TERMINAL.has(view.status)) throw notSteerable(`Run ${runId} is ${view.status === "running" ? "executing in another process" : view.status}; it takes no steer.`, { status: view.status });
  return {
    target: { agentRuns: [], agent: { id, name: state.entries.get(id)?.label ?? id }, executing: false, threadId: view.threadId },
    row: view
  };
}

/** Forward to the worker that executes the run, or to this process's core when the runs are in it. */
function forward(state: StudioServerState, request: { runId: string; message: string; from?: string }): Promise<RunSteerOutcome> {
  return state.dev?.steerRun === undefined ? steerRun(request.runId, request.from === undefined ? { message: request.message } : { message: request.message, from: request.from })
    : state.dev.steerRun(request);
}

function notDelivered(runId: string, agent: StudioRunSteerAgent, message: string, origin: string | undefined): StudioRunSteerResult {
  return { runId, status: "not_delivered", reason: "finished_first", agent, receipt: studioSteerNotDeliveredReceipt(agent.name),
    resend: studioSteerResendCommand(runId, message, origin) };
}

function steerReceiptSummary(result: StudioRunSteerResult, agent: StudioRunSteerAgent): string {
  if (result.status === "delivered") return `Steered ${agent.name} at step ${result.step}`;
  if (result.status === "queued") return `Queued a steer for ${agent.name}`;
  return `Steer for ${agent.name} was not delivered`;
}

async function appendSteerReceipt(
  state: StudioServerState,
  params: {
    readonly actor: string;
    readonly runId: string;
    readonly parentRunId?: string;
    readonly agentRunId?: string;
    readonly threadId: string | null;
    readonly agent: StudioRunSteerAgent;
    readonly result: StudioRunSteerResult;
    readonly source: "route" | "runtime";
    readonly message: string;
    readonly submittedAt: string;
  }
): Promise<string> {
  const time = state.devStore.clock().toISOString();
  const messageSha256 = `sha256:${createHash("sha256").update(params.message).digest("hex")}`;
  const detail: JsonObject = {
    runId: params.runId,
    ...(params.parentRunId === undefined ? {} : { parentRunId: params.parentRunId }),
    ...(params.agentRunId === undefined ? {} : { agentRunId: params.agentRunId }),
    agent: { id: params.agent.id, name: params.agent.name },
    status: params.result.status,
    step: params.result.status === "delivered" ? params.result.step : null,
    afterTool: params.result.status === "delivered" ? (params.result.afterTool ?? null) : null,
    ...(params.result.status === "not_delivered"
      ? { reason: params.result.reason, resend: studioSteerResendTemplate(params.runId) }
      : {}),
    source: params.source,
    messageLength: params.message.length,
    messageSha256,
    submittedAt: params.submittedAt,
    time
  };
  const receipt = await state.controls.receipts.append({
    action: "run.steer",
    operationId: "steerRun",
    actor: params.actor,
    summary: steerReceiptSummary(params.result, params.agent),
    runId: params.runId,
    threadId: params.threadId,
    at: time,
    detail
  });
  return receipt.id;
}

/** POST /studio/v1/runs/{runId}/steer. */
export async function steerRunRoute(context: StudioRouteContext): Promise<void> {
  const { state, req } = context;
  const runId = decodeURIComponent(context.params.runId ?? "");
  let request;
  try { request = parseStudioRunSteerRequest(parseJsonBody(await readBody(req, state.maxBodyBytes))); }
  catch (error) {
    if (error instanceof TypeError) throw new StudioProtocolError("invalid_request", error.message, 400);
    throw error;
  }
  const actor = studioReceiptActor(context);
  const from = actor === STUDIO_LOCAL_ACTOR ? undefined : actor;
  const scope = studioThreadScope(context);
  // The Host this route sees is Studio's own listener behind omega serve, which refuses the access token; the client
  // that sent the steer knows the address it used and adds it (omega runs steer, Studio's receipt).
  const origin = undefined;
  const { target } = await resolveTarget(state, runId, scope);
  const { agent } = target;
  const submittedAt = state.devStore.clock().toISOString();

  if (!target.executing) {
    const result = notDelivered(runId, agent, request.message, origin);
    const receiptId = await appendSteerReceipt(state, {
      actor, runId, ...(target.parentRunId === undefined ? {} : { parentRunId: target.parentRunId }),
      threadId: target.threadId, agent, result, source: "route", message: request.message, submittedAt
    });
    context.reply.json(200, result, { [STUDIO_RECEIPT_HEADER]: receiptId });
    return;
  }
  if (target.agentRuns.length === 0) {
    throw notSteerable(`Run ${runId} has not started an agent turn; send the steer again in a moment.`, { retryable: true });
  }
  const waitMs = steerWaitOverrideMs ?? STEER_WAIT_MS;
  const wait = new Promise<"queued">((resolve) => { setTimeout(() => resolve("queued"), waitMs).unref(); });
  const first = target.agentRuns[0]!;
  const steering = forward(state, { runId: first, message: request.message, ...(from === undefined ? {} : { from }) });
  const outcome = await Promise.race([steering, wait]);
  if (outcome === "queued") {
    void steering.catch(() => undefined);
    const result: StudioRunSteerResult = { runId, status: "queued", agent, receipt: studioSteerQueuedReceipt(agent.name) };
    const receiptId = await appendSteerReceipt(state, {
      actor, runId, ...(target.parentRunId === undefined ? {} : { parentRunId: target.parentRunId }),
      agentRunId: first, threadId: target.threadId, agent, result, source: "runtime", message: request.message, submittedAt
    });
    context.reply.json(200, result, { [STUDIO_RECEIPT_HEADER]: receiptId });
    return;
  }
  if (outcome.status === "delivered") {
    const named: StudioRunSteerAgent = { id: outcome.agentId, name: outcome.agentName };
    const result: StudioRunSteerResult = {
      runId, status: "delivered", agent: named, step: outcome.step,
      ...(outcome.afterTool === undefined ? {} : { afterTool: outcome.afterTool }),
      receipt: studioSteerDeliveredReceipt(named.name, outcome.step)
    };
    const receiptId = await appendSteerReceipt(state, {
      actor, runId, ...(target.parentRunId === undefined ? {} : { parentRunId: target.parentRunId }),
      agentRunId: first, threadId: target.threadId, agent: named, result, source: "runtime", message: request.message, submittedAt
    });
    context.reply.json(200, result, { [STUDIO_RECEIPT_HEADER]: receiptId });
    return;
  }
  const named: StudioRunSteerAgent = outcome.status === "not_delivered" ? { id: outcome.agentId, name: outcome.agentName } : agent;
  const source: "route" | "runtime" = outcome.status === "not_delivered" ? "runtime" : "route";
  const result = notDelivered(runId, named, request.message, origin);
  const receiptId = await appendSteerReceipt(state, {
    actor, runId, ...(target.parentRunId === undefined ? {} : { parentRunId: target.parentRunId }),
    agentRunId: first, threadId: target.threadId, agent: named, result, source, message: request.message, submittedAt
  });
  context.reply.json(200, result, { [STUDIO_RECEIPT_HEADER]: receiptId });
}
