import { parseStudioChangeFrame } from "@omega/studio-protocol";
import type { StudioClient } from "@omega/studio-protocol/client";

type FeedStream = ReturnType<StudioClient["openStream"]>;
type FeedHandlers = Parameters<StudioClient["openStream"]>[1];
export type RunChangeFeedOpen = (handlers: FeedHandlers) => FeedStream;

export interface RunChangeFeed {
  /** Wakes onNotice whenever Studio reports a change to this run, and on every feed up/down transition. */
  subscribe(runId: string, onNotice: () => void): () => void;
  /** True while the feed is connected and delivering; task streams poll with backoff otherwise. */
  live(): boolean;
  close(): void;
}

const RETRY_AFTER_DROP_MS = 1_000;
// A feed Studio refused (an older worker, a 404) or that kept dropping is not asked again on every stream.
const RETRY_AFTER_REFUSAL_MS = 30_000;

/**
 * One Studio change feed per front, shared by every A2A task stream on it. A notice is only a wakeup: the task
 * stream still reads the run and checks each subscriber's policy before anything is delivered. The feed is opened
 * by the first subscriber and closed with the last one.
 */
export function createRunChangeFeed(open: RunChangeFeedOpen): RunChangeFeed {
  const listeners = new Map<string, Set<() => void>>();
  let stream: FeedStream | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let isLive = false,
    closed = false;
  const wake = (ids?: readonly string[]) => {
    const sets =
      ids === undefined
        ? [...listeners.values()]
        : ids.map((id) => listeners.get(id)).filter((set) => set !== undefined);
    for (const set of sets)
      for (const onNotice of [...set]) {
        try {
          onNotice();
        } catch {
          /* One stream's wakeup never blocks another's. */
        }
      }
  };
  // Either transition wakes every stream: up reconciles anything missed while down, down switches them to polling.
  const setLive = (next: boolean) => {
    if (isLive !== next) {
      isLive = next;
      wake();
    }
  };
  const stop = () => {
    if (retry !== undefined) {
      clearTimeout(retry);
      retry = undefined;
    }
    const current = stream;
    stream = undefined;
    isLive = false;
    current?.close();
  };
  const connect = () => {
    if (closed || stream !== undefined || retry !== undefined || listeners.size === 0) return;
    let failed = false;
    const current = open({
      onFrame: (frame) => {
        const change = parseStudioChangeFrame(frame);
        if (!change || stream !== current) return;
        if (change.kind === "studio.snapshot" || !isLive) {
          if (isLive) wake();
          else setLive(true);
          return;
        }
        wake([...change.runs.map((run) => run.id), ...change.removedRunIds]);
      },
      onReconnect: () => {
        if (stream === current) setLive(false);
      },
    });
    stream = current;
    void current.done
      .catch(() => {
        failed = true;
      })
      .then(() => {
        if (stream !== current) return;
        stream = undefined;
        setLive(false);
        if (closed || listeners.size === 0) return;
        retry = setTimeout(
          () => {
            retry = undefined;
            connect();
          },
          failed ? RETRY_AFTER_REFUSAL_MS : RETRY_AFTER_DROP_MS,
        );
        retry.unref?.();
      });
  };
  return {
    subscribe(runId, onNotice) {
      let set = listeners.get(runId);
      if (!set) {
        set = new Set();
        listeners.set(runId, set);
      }
      set.add(onNotice);
      connect();
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        const current = listeners.get(runId);
        current?.delete(onNotice);
        if (current?.size === 0) listeners.delete(runId);
        if (listeners.size === 0) stop();
      };
    },
    live: () => isLive,
    close() {
      closed = true;
      listeners.clear();
      stop();
    },
  };
}
