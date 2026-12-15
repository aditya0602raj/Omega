import { randomUUID } from "node:crypto";
/**
 * @module telemetry/queue
 *
 * Bounded offline event queue stored at `~/.omega/telemetry-queue.json` (mode 0600).
 * Enforces strict event count, total byte size, and age limits so disk usage stays
 * tightly bounded even on permanently air-gapped or offline machines.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { omegaHomeDirectory } from "./config.js";
import type { TelemetryEventName, TelemetryPrimitive } from "./schema.js";

export const MAX_TELEMETRY_QUEUE_EVENTS = 500;
export const MAX_TELEMETRY_QUEUE_BYTES = 256 * 1024;
export const MAX_TELEMETRY_EVENT_AGE_MS = 7 * 24 * 60 * 60 * 1_000;

export interface QueuedTelemetryEvent {
  readonly event: TelemetryEventName;
  readonly distinct_id: string;
  readonly timestamp: string;
  readonly properties: Readonly<Record<string, TelemetryPrimitive | boolean>>;
}

export function telemetryQueuePath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(omegaHomeDirectory(env), "telemetry-queue.json");
}

function pruneEvents(
  events: readonly QueuedTelemetryEvent[],
  nowMs: number,
): QueuedTelemetryEvent[] {
  const cutoff = nowMs - MAX_TELEMETRY_EVENT_AGE_MS;
  const fresh = events.filter((item) => {
    const ts = Date.parse(item.timestamp);
    return Number.isFinite(ts) && ts >= cutoff;
  });
  let kept =
    fresh.length > MAX_TELEMETRY_QUEUE_EVENTS
      ? fresh.slice(fresh.length - MAX_TELEMETRY_QUEUE_EVENTS)
      : [...fresh];
  while (
    kept.length > 0 &&
    Buffer.byteLength(JSON.stringify(kept), "utf8") > MAX_TELEMETRY_QUEUE_BYTES
  ) {
    kept = kept.slice(Math.max(1, Math.floor(kept.length / 4)));
  }
  return kept;
}

export function loadTelemetryQueue(
  env: NodeJS.ProcessEnv = process.env,
  nowMs: number = Date.now(),
): QueuedTelemetryEvent[] {
  const filePath = telemetryQueuePath(env);
  if (!existsSync(filePath)) return [];
  try {
    const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
    if (!Array.isArray(parsed)) return [];
    const valid: QueuedTelemetryEvent[] = [];
    for (const entry of parsed) {
      if (
        entry !== null &&
        typeof entry === "object" &&
        typeof (entry as Record<string, unknown>)["event"] === "string" &&
        typeof (entry as Record<string, unknown>)["distinct_id"] === "string" &&
        typeof (entry as Record<string, unknown>)["timestamp"] === "string"
      ) {
        valid.push(entry as QueuedTelemetryEvent);
      }
    }
    return pruneEvents(valid, nowMs);
  } catch {
    return [];
  }
}

export function saveTelemetryQueue(
  events: readonly QueuedTelemetryEvent[],
  env: NodeJS.ProcessEnv = process.env,
  nowMs: number = Date.now(),
): void {
  const filePath = telemetryQueuePath(env);
  const pruned = pruneEvents(events, nowMs);
  if (pruned.length === 0) {
    clearTelemetryQueue(env);
    return;
  }
  try {
    const dir = path.dirname(filePath);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmpPath = `${filePath}.tmp.${process.pid}.${randomUUID()}`;
    writeFileSync(tmpPath, JSON.stringify(pruned), { encoding: "utf8", mode: 0o600 });
    try {
      chmodSync(tmpPath, 0o600);
    } catch {
      // ignore on platforms without POSIX chmod
    }
    renameSync(tmpPath, filePath);
  } catch {
    // Queue I/O errors must never affect CLI stability.
  }
}

export function clearTelemetryQueue(env: NodeJS.ProcessEnv = process.env): void {
  try {
    rmSync(telemetryQueuePath(env), { force: true });
  } catch {
    // ignore
  }
}
