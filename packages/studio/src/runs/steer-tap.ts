// Durable steer trace capture: one concern. Core records each steer settlement (`run.steer.delivered` and
// `run.steer.not_delivered`, never carrying message text) into the runtime trace sink. Studio wraps that sink once:
// an asked run's steer settlement goes to its asked-run event stream (when registered), and any other steer
// settlement goes to the active Studio run's durable event log as `studio.run.steer`.

import type { JsonObject, TraceEvent, TraceSink } from "@omega/core";
import {
  STUDIO_RUN_STEER_EVENT_KIND, STUDIO_RUN_STEERS_PROTOCOL, type StudioRunSteerTraceRecord
} from "@omega/studio-protocol";
import type { StudioRunEventEmitter } from "../handoffs/delegation-tap.js";

const MAX_REMEMBERED = 10_000;
const tapped = new WeakSet<object>();
const askedEmitters = new Map<string, (record: StudioRunSteerTraceRecord) => void>();

/** Route `run.steer.*` trace events for asked child `runId` into that child's event log until the returned cleanup runs. */
export function registerAskedRunSteerEmitter(runId: string, onSteer: (record: StudioRunSteerTraceRecord) => void): () => void {
  if (askedEmitters.size >= MAX_REMEMBERED) askedEmitters.delete(askedEmitters.keys().next().value!);
  askedEmitters.set(runId, onSteer);
  return () => {
    if (askedEmitters.get(runId) === onSteer) askedEmitters.delete(runId);
  };
}

/** Wraps `trace.record` so core `run.steer.delivered` and `run.steer.not_delivered` events persist durably without message text. */
export function tapStudioRunSteers(trace: TraceSink | undefined, emit: StudioRunEventEmitter): void {
  if (trace === undefined || tapped.has(trace)) return;
  const record = trace.record.bind(trace);
  try {
    (trace as { record: TraceSink["record"] }).record = async (event: TraceEvent) => {
      await record(event);
      observe(event, emit);
    };
    tapped.add(trace);
  } catch { /* a frozen sink: steers reconcile from receipts alone */ }
}

function observe(event: TraceEvent, emit: StudioRunEventEmitter): void {
  if (event.kind !== "run.steer.delivered" && event.kind !== "run.steer.not_delivered") return;
  const data: unknown = event.data;
  const rawRunId = own(data, "runId");
  const runId = typeof rawRunId === "string" && rawRunId !== "" ? rawRunId : event.runId;
  if (typeof runId !== "string" || runId === "") return;
  const rawFrom = own(data, "from");
  const from = typeof rawFrom === "string" && rawFrom !== "" ? rawFrom : null;
  const at = typeof event.timestamp === "string" && event.timestamp !== "" ? event.timestamp : new Date().toISOString();

  let steer: StudioRunSteerTraceRecord;
  if (event.kind === "run.steer.delivered") {
    const rawStep = own(data, "step");
    if (typeof rawStep !== "number" || !Number.isInteger(rawStep) || rawStep < 1) return;
    const rawAfterTool = own(data, "afterTool");
    const afterTool = typeof rawAfterTool === "string" && rawAfterTool !== "" ? rawAfterTool : null;
    steer = { protocol: STUDIO_RUN_STEERS_PROTOCOL, runId, status: "delivered", step: rawStep, afterTool, from, at };
  } else {
    steer = { protocol: STUDIO_RUN_STEERS_PROTOCOL, runId, status: "not_delivered", reason: "finished_first", from, at };
  }

  const askedEmitter = askedEmitters.get(runId);
  if (askedEmitter !== undefined) {
    askedEmitter(steer);
    return;
  }
  emit(STUDIO_RUN_STEER_EVENT_KIND, steer as unknown as JsonObject);
}

function own(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null && Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined;
}
