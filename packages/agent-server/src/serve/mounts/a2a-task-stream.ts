import { setTimeout as delay } from "node:timers/promises";
import type { StudioRunView } from "@omega/studio-protocol";

// Internal, already formatted events, shared by every subscriber at the same observation boundary.
export type TaskStreamEvents = {
  v1: unknown[]; legacy: unknown[]; contextId: string; final: boolean; interrupted: boolean;
};
type Queued = { events: TaskStreamEvents; permission: Promise<void> };
type Subscriber = {
  check(force?: boolean): Promise<void>;
  enqueue(events: TaskStreamEvents, permission: Promise<void>): void;
  fail(error: unknown): void;
  close(): void;
};
export interface TaskStreamOptions {
  /** Optional change-feed subscription for this task; invoking onNotice wakes the producer immediately. */
  readonly subscribeChanges?: (onNotice: () => void) => () => void;
  /** Whether the change feed is currently delivering; while it is not, the producer polls with backoff. Default: always. */
  readonly changeFeedLive?: () => boolean;
  /** Initial polling interval when no change feed is attached (ms). Default 1000. */
  readonly initialPollMs?: number;
  /** Maximum backoff polling interval when idle (ms). Default 8000. */
  readonly maxPollMs?: number;
  /** Idle reconcile interval when a change feed is attached (ms). Default 30000. */
  readonly changeFeedReconcileMs?: number;
  /** Short TTL for caching subscriber allow verdicts on idle ticks (ms). Default 5000. */
  readonly authCacheTtlMs?: number;
}
const MAX_QUEUED_BATCHES = 32;
const DEFAULT_INITIAL_POLL_MS = 1_000;
const DEFAULT_MAX_POLL_MS = 8_000;
const DEFAULT_CHANGE_FEED_RECONCILE_MS = 30_000;
const DEFAULT_AUTH_CACHE_TTL_MS = 5_000;

/** One producer per task. Request-local policy and backpressure never become another reader's authority or wait. */
export function createTaskStream(initial: StudioRunView, read: (signal: AbortSignal) => Promise<StudioRunView>,
  events: (previous: StudioRunView, next: StudioRunView) => TaskStreamEvents, onStop: () => void,
  options: TaskStreamOptions = {}) {
  const stopped = new AbortController(), subscribers = new Set<Subscriber>();
  const initialPollMs = options.initialPollMs ?? DEFAULT_INITIAL_POLL_MS;
  const maxPollMs = Math.max(initialPollMs, options.maxPollMs ?? DEFAULT_MAX_POLL_MS);
  const changeFeedReconcileMs = options.changeFeedReconcileMs ?? DEFAULT_CHANGE_FEED_RECONCILE_MS;
  const authCacheTtlMs = options.authCacheTtlMs ?? DEFAULT_AUTH_CACHE_TTL_MS;
  let current = initial, started = false;
  let noticePending = false;
  let sleepAbort: AbortController | undefined;
  let unsubscribeChanges: (() => void) | undefined;
  const hasChangeFeed = options.subscribeChanges !== undefined;
  const wakeProducer = () => {
    noticePending = true;
    sleepAbort?.abort();
  };
  const stop = () => {
    if (!stopped.signal.aborted) {
      stopped.abort();
      sleepAbort?.abort();
      try { unsubscribeChanges?.(); } catch { /* ignore cleanup error */ }
      unsubscribeChanges = undefined;
      onStop();
    }
  };
  const produce = async () => {
    let pollMs = initialPollMs;
    if (options.subscribeChanges !== undefined && !stopped.signal.aborted) {
      unsubscribeChanges = options.subscribeChanges(wakeProducer);
    }
    try {
      while (!stopped.signal.aborted) {
        let wokeByNotice = noticePending;
        if (!wokeByNotice) {
          const waitMs = hasChangeFeed && (options.changeFeedLive?.() ?? true) ? changeFeedReconcileMs : pollMs;
          sleepAbort = new AbortController();
          const waitSignal = AbortSignal.any([stopped.signal, sleepAbort.signal]);
          try {
            await delay(waitMs, undefined, { signal: waitSignal });
          } catch (error) {
            if (stopped.signal.aborted) return;
            if (!noticePending) throw error;
          } finally {
            sleepAbort = undefined;
          }
          wokeByNotice = noticePending;
        }
        noticePending = false;
        if (stopped.signal.aborted) return;
        const permissions = new Map([...subscribers].map((subscriber) => [subscriber, subscriber.check(wokeByNotice)]));
        // A pending/denied hook must not hold up an independently authorized reader. Each queued batch
        // still waits for its own subscriber's check; at least one active allow precedes the shared read.
        const witness = await Promise.any([...permissions].map(async ([subscriber, permission]) => {
          await permission;
          if (!subscribers.has(subscriber)) throw new Error("Subscriber closed");
          return subscriber;
        }));
        if (stopped.signal.aborted) return;
        if (!subscribers.has(witness)) continue;
        const next = await read(stopped.signal);
        if (stopped.signal.aborted) return;
        const batch = events(current, next);
        current = next;
        const hasEvents = batch.v1.length > 0 || batch.legacy.length > 0 || batch.final || batch.interrupted;
        if (hasEvents) {
          pollMs = initialPollMs;
          for (const subscriber of [...subscribers]) {
            subscriber.enqueue(batch, permissions.get(subscriber) ?? subscriber.check(true));
          }
        } else {
          pollMs = Math.min(maxPollMs, pollMs * 2);
        }
        if (batch.final) stop();
      }
    } catch (error) {
      if (!stopped.signal.aborted) {
        for (const subscriber of [...subscribers]) subscriber.fail(error);
        stop();
      }
    }
  };
  return {
    notifyChange: wakeProducer,
    subscribe(authorize: () => Promise<void>, signal: AbortSignal, overflow: () => void) {
      const snapshot = current, closed = new AbortController(), queue: Queued[] = [];
      let checking: Promise<void> | undefined, wake: (() => void) | undefined;
      let failed = false, failure: unknown;
      let lastAllowedAt: number | undefined;
      const close = () => {
        if (closed.signal.aborted) return;
        closed.abort(); signal.removeEventListener("abort", close);
        subscribers.delete(subscriber); queue.length = 0;
        wake?.(); wake = undefined;
        if (subscribers.size === 0) stop();
      };
      const fail = (error: unknown) => { if (!closed.signal.aborted) { failed = true; failure = error; close(); } };
      const subscriber: Subscriber = {
        check(force = false) {
          if (!force && !checking && lastAllowedAt !== undefined && authCacheTtlMs > 0 && Date.now() - lastAllowedAt < authCacheTtlMs) {
            return Promise.resolve();
          }
          if (!checking) {
            let onAbort!: () => void;
            const pending = new Promise<void>((resolve, reject) => {
              onAbort = () => reject(closed.signal.reason);
              closed.signal.addEventListener("abort", onAbort, { once: true });
              Promise.resolve().then(() => { closed.signal.throwIfAborted(); return authorize(); }).then(resolve, reject);
            }).finally(() => closed.signal.removeEventListener("abort", onAbort));
            checking = pending;
            // Keep at most one pending policy check per subscriber, not an unbounded promise chain.
            void pending.then(() => {
              if (checking === pending) checking = undefined;
              lastAllowedAt = Date.now();
            }, (error: unknown) => {
              if (checking === pending) checking = undefined;
              lastAllowedAt = undefined;
              fail(error);
            });
          }
          return checking;
        },
        enqueue(batch, permission) {
          if (closed.signal.aborted) return;
          if (queue.length >= MAX_QUEUED_BATCHES) { close(); overflow(); return; }
          queue.push({ events: batch, permission });
          wake?.(); wake = undefined;
        },
        fail, close
      };
      subscribers.add(subscriber);
      signal.addEventListener("abort", close, { once: true });
      if (signal.aborted || stopped.signal.aborted) close();
      return {
        snapshot,
        start() {
          // The sole subscriber's initial snapshot must drain before starting reads. A late slow
          // snapshot is already registered and accumulates only this bounded queue, never stopping others.
          if (!started && !closed.signal.aborted && !stopped.signal.aborted) { started = true; void produce(); }
        },
        async next(): Promise<TaskStreamEvents | undefined> {
          while (!closed.signal.aborted && queue.length === 0) await new Promise<void>((resolve) => { wake = resolve; });
          if (failed) throw failure;
          if (closed.signal.aborted) return undefined;
          const queued = queue.shift()!;
          await queued.permission;
          // Producer checks can predate backpressure or revocation. Finish any in-flight check
          // before starting a fresh, request-bounded authorization for this batch's delivery.
          if (checking) await checking;
          await subscriber.check(true);
          if (failed) throw failure;
          return closed.signal.aborted ? undefined : queued.events;
        },
        close
      };
    },
    close() { for (const subscriber of [...subscribers]) subscriber.close(); stop(); }
  };
}
