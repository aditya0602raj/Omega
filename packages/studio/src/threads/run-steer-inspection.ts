// Durable steer read model: one concern. Combines core's persisted `studio.run.steer` settlement events with
// `run.steer` audit receipts so every steer produces exactly one row with its final status (never stuck at `queued`
// once settled or ended, and never carrying message text). With zero steers the field is absent.

import {
  parseStudioRunSteerTraceRecord, STUDIO_LOCAL_ACTOR, STUDIO_RUN_STEER_EVENT_KIND, studioSteerResendTemplate,
  type JsonObject, type StudioReceipt, type StudioRunSteer, type StudioRunSteerAgent, type StudioRunSteerTraceRecord, type StudioRunView
} from "@omega/studio-protocol";
import type { StudioServerState } from "../routes/route.js";
import type { StudioAskedRunRecord } from "../runs/asked-run-store.js";

const TERMINAL = new Set(["succeeded", "failed", "cancelled"]);
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const own = (value: Record<string, unknown>, key: string): unknown => (Object.hasOwn(value, key) ? value[key] : undefined);

interface ParsedSteerReceipt {
  readonly targetRunId: string;
  readonly actor: string;
  readonly agent: StudioRunSteerAgent;
  readonly status: "delivered" | "queued" | "not_delivered";
  readonly step: number | null;
  readonly afterTool: string | null;
  readonly resend: string | undefined;
  readonly source: "route" | "runtime";
  readonly submittedAt: string;
  readonly time: string;
  readonly seq: number;
}

function parseSteerReceipt(receipt: StudioReceipt): ParsedSteerReceipt | undefined {
  if (receipt.action !== "run.steer" || !isObject(receipt.detail)) return undefined;
  const detail = receipt.detail;
  const rawRunId = own(detail, "runId");
  const targetRunId = typeof rawRunId === "string" && rawRunId !== "" ? rawRunId : receipt.runId;
  if (typeof targetRunId !== "string" || targetRunId === "") return undefined;
  const rawStatus = own(detail, "status");
  if (rawStatus !== "delivered" && rawStatus !== "queued" && rawStatus !== "not_delivered") return undefined;
  const rawAgent = own(detail, "agent");
  const agentId = isObject(rawAgent) && typeof own(rawAgent, "id") === "string" && own(rawAgent, "id") !== "" ? own(rawAgent, "id") as string : "agent";
  const agentName = isObject(rawAgent) && typeof own(rawAgent, "name") === "string" && own(rawAgent, "name") !== "" ? own(rawAgent, "name") as string : agentId;
  const rawStep = own(detail, "step");
  const step = typeof rawStep === "number" && Number.isInteger(rawStep) && rawStep >= 1 ? rawStep : null;
  const rawAfterTool = own(detail, "afterTool");
  const afterTool = typeof rawAfterTool === "string" && rawAfterTool !== "" ? rawAfterTool : null;
  const rawResend = own(detail, "resend");
  const resend = typeof rawResend === "string" && rawResend !== "" ? rawResend : undefined;
  const rawSource = own(detail, "source");
  const source: "route" | "runtime" = rawSource === "route" ? "route" : "runtime";
  const rawTime = own(detail, "time");
  const time = typeof rawTime === "string" && rawTime !== "" ? rawTime : receipt.at;
  const rawSubmittedAt = own(detail, "submittedAt");
  const submittedAt = typeof rawSubmittedAt === "string" && rawSubmittedAt !== "" ? rawSubmittedAt : time;
  return {
    targetRunId,
    actor: receipt.actor || STUDIO_LOCAL_ACTOR,
    agent: { id: agentId, name: agentName },
    status: rawStatus,
    step,
    afterTool,
    resend,
    source,
    submittedAt,
    time,
    seq: receipt.seq
  };
}

function extractTraceRecords(events: readonly JsonObject[]): StudioRunSteerTraceRecord[] {
  const out: StudioRunSteerTraceRecord[] = [];
  for (const event of events) {
    if (!isObject(event) || own(event, "kind") !== STUDIO_RUN_STEER_EVENT_KIND) continue;
    const parsed = parseStudioRunSteerTraceRecord(own(event, "metadata"));
    if (parsed !== undefined) out.push(parsed);
  }
  return out;
}

function askedRunEnded(events: readonly { readonly event: JsonObject }[]): boolean {
  const tail = events.at(-1)?.event;
  if (!isObject(tail)) return false;
  const kind = own(tail, "kind");
  return (kind === "workflow.finished" || kind === "workflow.failed") && typeof own(tail, "timestamp") === "string";
}

function fallbackAgentOf(
  state: StudioServerState, run: StudioRunView, targetRunId: string, childAgents: ReadonlyMap<string, StudioRunSteerAgent>
): StudioRunSteerAgent {
  const child = childAgents.get(targetRunId);
  if (child !== undefined) return child;
  const fromAsk = run.askCalls?.find(({ ask }) => ask.runId === targetRunId)?.ask;
  if (fromAsk !== undefined && fromAsk.agentId !== null) return { id: fromAsk.agentId, name: fromAsk.agentName ?? fromAsk.agentId };
  const id = run.entryId ?? run.workflowId;
  return { id, name: state.entries?.get(id)?.label ?? id };
}

/**
 * Reconcile core steer trace events and `run.steer` audit receipts for one target run into durable rows.
 * Invariant: one row per steer; a `queued` receipt never stays `queued` once settled or after the target ends.
 */
export function reconcileTargetSteers(
  targetRunId: string,
  traces: readonly StudioRunSteerTraceRecord[],
  receipts: readonly ParsedSteerReceipt[],
  targetEnded: boolean,
  fallbackAgent: StudioRunSteerAgent
): StudioRunSteer[] {
  const routeReceipts = receipts.filter((item) => item.source === "route");
  const runtimeReceipts = receipts
    .filter((item) => item.source === "runtime")
    .slice()
    .sort((a, b) => Date.parse(a.submittedAt) - Date.parse(b.submittedAt) || a.seq - b.seq);

  const rows: Array<{ readonly steer: StudioRunSteer; readonly sortMs: number; readonly order: number }> = [];
  let order = 0;

  const count = Math.max(traces.length, runtimeReceipts.length);
  for (let i = 0; i < count; i += 1) {
    const trace = traces[i];
    const receipt = runtimeReceipts[i];
    if (trace !== undefined) {
      const actor = receipt?.actor ?? trace.from ?? STUDIO_LOCAL_ACTOR;
      const agent = receipt?.agent ?? fallbackAgent;
      const at = trace.at;
      const steer: StudioRunSteer = trace.status === "delivered"
        ? {
            runId: targetRunId, actor, agent, status: "delivered", step: trace.step,
            ...(trace.afterTool === null ? {} : { afterTool: trace.afterTool }), at
          }
        : {
            runId: targetRunId, actor, agent, status: "not_delivered", reason: "finished_first",
            resend: receipt?.resend ?? studioSteerResendTemplate(targetRunId), at
          };
      rows.push({ steer, sortMs: Date.parse(at) || 0, order: order++ });
    } else if (receipt !== undefined) {
      let steer: StudioRunSteer;
      if (receipt.status === "delivered" && receipt.step !== null) {
        steer = {
          runId: targetRunId, actor: receipt.actor, agent: receipt.agent, status: "delivered", step: receipt.step,
          ...(receipt.afterTool === null ? {} : { afterTool: receipt.afterTool }), at: receipt.time
        };
      } else if (receipt.status === "not_delivered" || targetEnded) {
        steer = {
          runId: targetRunId, actor: receipt.actor, agent: receipt.agent, status: "not_delivered", reason: "finished_first",
          resend: receipt.resend ?? studioSteerResendTemplate(targetRunId), at: receipt.time
        };
      } else {
        steer = { runId: targetRunId, actor: receipt.actor, agent: receipt.agent, status: "queued", at: receipt.time };
      }
      rows.push({ steer, sortMs: Date.parse(receipt.time) || 0, order: order++ });
    }
  }

  for (const receipt of routeReceipts) {
    const steer: StudioRunSteer = {
      runId: targetRunId, actor: receipt.actor, agent: receipt.agent, status: "not_delivered", reason: "finished_first",
      resend: receipt.resend ?? studioSteerResendTemplate(targetRunId), at: receipt.time
    };
    rows.push({ steer, sortMs: Date.parse(receipt.time) || 0, order: order++ });
  }

  rows.sort((a, b) => a.sortMs - b.sortMs || a.order - b.order);
  return rows.map((item) => item.steer);
}

/** Project durable steer rows for a run (and its asked children on a parent view); undefined when none exist. */
export async function projectRunSteers(
  state: StudioServerState,
  run: StudioRunView,
  events: readonly JsonObject[],
  givenChildren?: readonly StudioAskedRunRecord[]
): Promise<readonly StudioRunSteer[] | undefined> {
  const isAskedChild = run.askedBy !== undefined;
  const tracesByTarget = new Map<string, StudioRunSteerTraceRecord[]>();
  const endedByTarget = new Map<string, boolean>();
  const childAgents = new Map<string, StudioRunSteerAgent>();

  const ownTraces = extractTraceRecords(events);
  if (ownTraces.length > 0) tracesByTarget.set(run.id, ownTraces);
  endedByTarget.set(run.id, TERMINAL.has(run.status));

  const receiptList = state.controls?.receipts === undefined
    ? []
    : (await state.controls.receipts.list({}, (receipt) => {
        if (receipt.action !== "run.steer") return false;
        if (receipt.runId === run.id) return true;
        return !isAskedChild && isObject(receipt.detail) && own(receipt.detail, "parentRunId") === run.id;
      })).receipts.slice().reverse();

  const receiptsByTarget = new Map<string, ParsedSteerReceipt[]>();
  const receiptChildIds = new Set<string>();
  for (const item of receiptList) {
    const parsed = parseSteerReceipt(item);
    if (parsed === undefined) continue;
    const list = receiptsByTarget.get(parsed.targetRunId) ?? [];
    list.push(parsed);
    receiptsByTarget.set(parsed.targetRunId, list);
    if (parsed.targetRunId !== run.id) receiptChildIds.add(parsed.targetRunId);
  }

  if (!isAskedChild && state.devStore?.askedRuns !== undefined) {
    const children = givenChildren ?? await state.devStore.askedRuns.children(run.id);
    const childIds = new Set<string>(receiptChildIds);
    for (const child of children) {
      childIds.add(child.id);
      const askName = run.askCalls?.find(({ ask }) => ask.runId === child.id)?.ask.agentName;
      childAgents.set(child.id, { id: child.agentId, name: askName ?? state.entries?.get(child.agentId)?.label ?? child.agentId });
    }
    for (const childId of childIds) {
      const kept = await state.devStore.askedRuns.read(childId);
      if (kept === undefined) continue;
      const childTraces = extractTraceRecords(kept.events.map(({ event }) => event));
      if (childTraces.length > 0) tracesByTarget.set(childId, childTraces);
      endedByTarget.set(childId, askedRunEnded(kept.events) || TERMINAL.has(run.status));
      if (!childAgents.has(childId)) {
        const askName = run.askCalls?.find(({ ask }) => ask.runId === childId)?.ask.agentName;
        childAgents.set(childId, { id: kept.run.agentId, name: askName ?? state.entries?.get(kept.run.agentId)?.label ?? kept.run.agentId });
      }
    }
  }

  const targetIds = new Set<string>([...tracesByTarget.keys(), ...receiptsByTarget.keys()]);
  if (targetIds.size === 0) return undefined;

  const all: Array<{ readonly steer: StudioRunSteer; readonly sortMs: number; readonly order: number }> = [];
  let order = 0;
  for (const targetId of targetIds) {
    const reconciled = reconcileTargetSteers(
      targetId,
      tracesByTarget.get(targetId) ?? [],
      receiptsByTarget.get(targetId) ?? [],
      endedByTarget.get(targetId) ?? TERMINAL.has(run.status),
      fallbackAgentOf(state, run, targetId, childAgents)
    );
    for (const steer of reconciled) {
      all.push({ steer, sortMs: Date.parse(steer.at) || 0, order: order++ });
    }
  }
  if (all.length === 0) return undefined;
  all.sort((a, b) => a.sortMs - b.sortMs || a.order - b.order);
  return all.map((item) => item.steer);
}

/** Attach `steers` to an inspection run view only when at least one steer exists. */
export async function withProjectedRunSteers(
  state: StudioServerState,
  run: StudioRunView,
  events: readonly JsonObject[],
  givenChildren?: readonly StudioAskedRunRecord[]
): Promise<StudioRunView> {
  const steers = await projectRunSteers(state, run, events, givenChildren);
  return steers === undefined ? run : { ...run, steers };
}
