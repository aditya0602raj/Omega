// One server stream per run on a page, read by every part that follows the run: one concern. A browser keeps at most six
// HTTP/1.1 connections to one host and an open stream holds one. A page that shows a run holds three already (the dev and
// the change stream, and the run's agent events, a stream in its own mode). The run and, twice, the calls of the step the
// story shows running each opened one more of the same run, so all six were taken and nothing else got through until the
// run ended: a Stop pressed meanwhile did nothing. Streams in a mode (`streamRunModes`) are not shared here.
// Each reader still sees the stream as its own:
//  - a reader is sent only events after the id it asked for, also while the shared stream has not reached that id yet;
//  - a reader that joins late is first sent the events it missed, then the replay barrier if it passed;
//  - reconnects and the stream's failure reach every reader; closing one reader leaves the others', the last closes it;
//  - an ended stream is not joined: the next reader (of a continued run) opens a new one.
// A reader that asks for events after an id while no stream is shared keeps a stream of its own (nothing kept would tell
// it more). What is kept for late readers is bounded; past the bound the stream goes on, and a late reader opens another.

import type {
  StudioEventStream,
  StudioSseFrame,
  StudioStreamHandlers,
} from "@omega/studio-protocol/client";

type Open = (runId: string, handlers: StudioStreamHandlers) => StudioEventStream;

/** The characters of event data kept for readers that join late. */
export const KEPT_CHARS = 8 * 1024 * 1024;

interface Reader {
  readonly handlers: StudioStreamHandlers;
  /** The id it asked for: it has the events up to it already. */
  readonly from: number;
  /** False until the reader was sent what came before it joined. */
  caughtUp: boolean;
  last: string | undefined;
}

interface Shared {
  readonly stream: StudioEventStream;
  readonly readers: Set<Reader>;
  readonly frames: StudioSseFrame[];
  kept: number;
  /** The latest `studio.replayed` frame: sent once to a late reader, after the events. */
  barrier: StudioSseFrame | undefined;
}

export function sharedRunStreams(open: Open, keptChars: number = KEPT_CHARS): Open {
  const live = new Map<string, Shared>();

  const start = (runId: string): Shared => {
    const readers = new Set<Reader>();
    const frames: StudioSseFrame[] = [];
    const leave = () => {
      if (live.get(runId) === shared) live.delete(runId);
    };
    const onFrame = (frame: StudioSseFrame) => {
      if (frame.event === "studio.replayed") shared.barrier = frame;
      else if (live.get(runId) === shared || [...readers].some((reader) => !reader.caughtUp)) {
        frames.push(frame);
        shared.kept += frame.data.length;
      } else frames.length = 0;
      if (frame.event === "studio.end" || shared.kept > keptChars) leave();
      eachReader(readers, (reader) => {
        if (reader.caughtUp) deliver(reader, frame);
      });
    };
    const stream = open(runId, {
      lastEventId: "0",
      onFrame,
      onHeartbeat: () => eachReader(readers, (reader) => reader.handlers.onHeartbeat?.()),
      onReconnect: (attempt, error) =>
        eachReader(readers, (reader) => reader.handlers.onReconnect?.(attempt, error)),
    });
    const shared: Shared = { stream, readers, frames, kept: 0, barrier: undefined };
    live.set(runId, shared);
    stream.done.then(leave, leave);
    return shared;
  };

  return (runId, handlers) => {
    const from = handlers.lastEventId ?? "0";
    const running = live.get(runId);
    if (
      handlers.signal?.aborted === true ||
      !/^\d+$/.test(from) ||
      (running === undefined && Number(from) !== 0)
    )
      return open(runId, handlers);
    const shared = running ?? start(runId);
    const reader: Reader = {
      handlers,
      from: Number(from),
      caughtUp: running === undefined,
      last: handlers.lastEventId,
    };
    shared.readers.add(reader);
    let closed: () => void = () => undefined;
    const left = new Promise<void>((resolve) => {
      closed = resolve;
    });
    const close = () => {
      if (!shared.readers.delete(reader)) return;
      handlers.signal?.removeEventListener("abort", close);
      closed();
      if (shared.readers.size > 0) return;
      if (live.get(runId) === shared) live.delete(runId);
      shared.stream.close();
    };
    handlers.signal?.addEventListener("abort", close, { once: true });
    // After the caller has its stream: nothing is sent to a reader before streamRun returned, as on a stream of its own.
    const caughtUp =
      running === undefined
        ? Promise.resolve()
        : Promise.resolve().then(() => {
            const send = (frame: StudioSseFrame) => {
              if (shared.readers.has(reader)) deliver(reader, frame);
            };
            const missed = [...shared.frames];
            const end = missed.findIndex((frame) => frame.event === "studio.end");
            reader.caughtUp = true;
            missed.slice(0, end < 0 ? undefined : end).forEach(send);
            if (shared.barrier !== undefined) send(shared.barrier);
            if (end >= 0) send(missed[end]!);
          });
    const done = Promise.race([left, caughtUp.then(() => shared.stream.done)]).finally(close);
    return { done, lastEventId: () => reader.last, close };
  };
}

function deliver(reader: Reader, frame: StudioSseFrame): void {
  if (frame.id !== undefined && Number(frame.id) <= reader.from) return;
  if (frame.id !== undefined) reader.last = frame.id;
  reader.handlers.onFrame(frame);
}

/** Tells every reader still following, also when one throws; the first failure is thrown on, as a single reader's would be. */
function eachReader(readers: ReadonlySet<Reader>, tell: (reader: Reader) => void): void {
  const failures: unknown[] = [];
  for (const reader of [...readers]) {
    if (!readers.has(reader)) continue;
    try {
      tell(reader);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) throw failures[0];
}
