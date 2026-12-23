// One server stream per run on a page, however many parts follow the run: a browser's six connections stay free for the
// requests a person makes (a Stop once waited until the run had ended by itself).
import { describe, expect, it } from "vitest";
import type {
  StudioEventStream,
  StudioSseFrame,
  StudioStreamHandlers,
} from "@omega/studio-protocol/client";
import { sharedRunStreams } from "./shared-run-stream.js";
import { StudioConnection } from "./connection.js";

interface Opened {
  readonly runId: string;
  readonly handlers: StudioStreamHandlers;
  closed: boolean;
  end(): void;
  fail(error: unknown): void;
}

function server() {
  const opened: Opened[] = [];
  const open = (runId: string, handlers: StudioStreamHandlers): StudioEventStream => {
    let end: () => void = () => undefined,
      fail: (error: unknown) => void = () => undefined;
    const done = new Promise<void>((resolve, reject) => {
      end = resolve;
      fail = reject;
    });
    const one: Opened = { runId, handlers, closed: false, end, fail };
    opened.push(one);
    return {
      done,
      lastEventId: () => undefined,
      close: () => {
        one.closed = true;
        end();
      },
    };
  };
  return { opened, open };
}
const event = (id: number): StudioSseFrame => ({
  id: String(id),
  event: "workflow.step.started",
  data: `{"n":${String(id)}}`,
});
const bare = (name: string): StudioSseFrame => ({ id: undefined, event: name, data: "{}" });
const names = (frames: readonly StudioSseFrame[]) => frames.map((frame) => frame.id ?? frame.event);
const settle = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

describe("one server stream per run on a page", () => {
  it("serves every reader of a run from one stream, and another run from its own", async () => {
    const { opened, open } = server();
    const stream = sharedRunStreams(open);
    const seen: StudioSseFrame[][] = [[], [], []];
    for (const list of seen)
      stream("run-a", { lastEventId: "0", onFrame: (frame) => list.push(frame) });
    stream("run-b", { lastEventId: "0", onFrame: () => undefined });
    await settle();
    expect(opened.map((one) => one.runId)).toEqual(["run-a", "run-b"]);
    for (const frame of [event(1), bare("studio.replayed"), event(2)])
      opened[0]!.handlers.onFrame(frame);
    for (const list of seen) expect(names(list)).toEqual(["1", "studio.replayed", "2"]);
  });

  it("sends a late reader what came after its id, then the barrier once, then the live events", async () => {
    const { opened, open } = server();
    const stream = sharedRunStreams(open);
    stream("run-a", { onFrame: () => undefined });
    for (const frame of [event(1), event(2), bare("studio.replayed"), event(3)])
      opened[0]!.handlers.onFrame(frame);
    const whole: StudioSseFrame[] = [],
      after: StudioSseFrame[] = [];
    const late = stream("run-a", { lastEventId: "0", onFrame: (frame) => whole.push(frame) });
    stream("run-a", { lastEventId: "2", onFrame: (frame) => after.push(frame) });
    expect(whole).toEqual([]);
    // Arrives before the late readers were caught up: neither lost nor sent twice.
    opened[0]!.handlers.onFrame(event(4));
    await settle();
    opened[0]!.handlers.onFrame(event(5));
    expect(names(whole)).toEqual(["1", "2", "3", "4", "studio.replayed", "5"]);
    expect(names(after)).toEqual(["3", "4", "studio.replayed", "5"]);
    expect(late.lastEventId()).toBe("5");
    expect(opened).toHaveLength(1);
  });

  it("sends a reader no event up to the id it asked for, while the shared stream has not reached that id", async () => {
    const { opened, open } = server();
    const stream = sharedRunStreams(open);
    stream("run-a", { onFrame: () => undefined });
    for (const id of [1, 2]) opened[0]!.handlers.onFrame(event(id));
    // A step's live text: it has the text up to event 4 already and adds each later piece to it.
    const after: StudioSseFrame[] = [];
    const text = stream("run-a", { lastEventId: "4", onFrame: (frame) => after.push(frame) });
    await settle();
    opened[0]!.handlers.onFrame(event(3));
    expect(text.lastEventId()).toBe("4");
    for (const frame of [event(4), event(5), bare("studio.replayed"), event(6)])
      opened[0]!.handlers.onFrame(frame);
    expect(names(after)).toEqual(["5", "studio.replayed", "6"]);
    expect(opened).toHaveLength(1);
  });

  it("closes the server's stream with its last reader only", async () => {
    const { opened, open } = server();
    const stream = sharedRunStreams(open);
    const controller = new AbortController();
    const kept: StudioSseFrame[] = [],
      gone: StudioSseFrame[] = [];
    const first = stream("run-a", {
      signal: controller.signal,
      onFrame: (frame) => gone.push(frame),
    });
    const second = stream("run-a", { onFrame: (frame) => kept.push(frame) });
    await settle();
    controller.abort();
    await first.done;
    opened[0]!.handlers.onFrame(event(1));
    expect([names(gone), names(kept), opened[0]!.closed]).toEqual([[], ["1"], false]);
    second.close();
    await second.done;
    expect(opened[0]!.closed).toBe(true);
    stream("run-a", { onFrame: () => undefined });
    expect(opened).toHaveLength(2);
  });

  it("tells every reader of a reconnect and of the stream's failure", async () => {
    const { opened, open } = server();
    const stream = sharedRunStreams(open);
    const told: string[] = [];
    const streams = ["one", "two"].map((name) =>
      stream("run-a", {
        onFrame: () => undefined,
        onReconnect: (attempt) => told.push(`${name} ${String(attempt)}`),
      }),
    );
    await settle();
    opened[0]!.handlers.onReconnect?.(1, new TypeError("cut"));
    expect(told).toEqual(["one 1", "two 1"]);
    const ends = Promise.allSettled(streams.map((one) => one.done));
    opened[0]!.fail(new Error("gave up"));
    expect((await ends).map((end) => end.status)).toEqual(["rejected", "rejected"]);
  });

  it("opens a new stream for a continued run, and gives a reader caught by the end the whole run", async () => {
    const { opened, open } = server();
    const stream = sharedRunStreams(open);
    const late: StudioSseFrame[] = [];
    stream("run-a", { onFrame: () => undefined });
    for (const frame of [event(1), bare("studio.replayed")]) opened[0]!.handlers.onFrame(frame);
    const caught = stream("run-a", { onFrame: (frame) => late.push(frame) });
    opened[0]!.handlers.onFrame(bare("studio.end"));
    opened[0]!.end();
    await caught.done;
    expect(names(late)).toEqual(["1", "studio.replayed", "studio.end"]);
    stream("run-a", { onFrame: () => undefined });
    expect(opened).toHaveLength(2);
  });

  it("keeps a bounded number of events: a reader past the bound opens a stream, the first goes on", async () => {
    const { opened, open } = server();
    const stream = sharedRunStreams(open, 10);
    const first: StudioSseFrame[] = [];
    stream("run-a", { onFrame: (frame) => first.push(frame) });
    for (const id of [1, 2, 3]) opened[0]!.handlers.onFrame(event(id));
    stream("run-a", { onFrame: () => undefined });
    await settle();
    expect(opened).toHaveLength(2);
    opened[0]!.handlers.onFrame(event(4));
    expect(names(first)).toEqual(["1", "2", "3", "4"]);
  });

  it("leaves a reader that asks for later events alone when nothing is shared", () => {
    const { opened, open } = server();
    sharedRunStreams(open)("run-a", { lastEventId: "7", onFrame: () => undefined });
    expect(opened[0]!.handlers.lastEventId).toBe("7");
  });

  it("a reader that throws does not keep an event from the others", async () => {
    const { opened, open } = server();
    const stream = sharedRunStreams(open);
    const seen: StudioSseFrame[] = [];
    stream("run-a", {
      onFrame: () => {
        throw new Error("bad frame");
      },
    });
    stream("run-a", { onFrame: (frame) => seen.push(frame) });
    await settle();
    expect(() => opened[0]!.handlers.onFrame(event(1))).toThrow("bad frame");
    expect(names(seen)).toEqual(["1"]);
  });
});

it("the page's connection asks the server for one stream of a run that five parts follow", async () => {
  const asked: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = ((input: string, init?: RequestInit) => {
    asked.push(String(input));
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        reject(new Error("closed"));
      });
    });
  }) as typeof fetch;
  try {
    const { api } = new StudioConnection("http://127.0.0.1:1", "key");
    const streams = [1, 2, 3, 4, 5].map(() =>
      api.streamRun("run-a", { lastEventId: "0", onFrame: () => undefined }),
    );
    await settle();
    expect(asked).toEqual(["http://127.0.0.1:1/studio/v1/runs/run-a/stream"]);
    for (const one of streams) one.close();
    await Promise.all(streams.map((one) => one.done));
  } finally {
    globalThis.fetch = real;
  }
});
