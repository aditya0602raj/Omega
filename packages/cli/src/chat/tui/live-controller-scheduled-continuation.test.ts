import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  InMemoryDurableRunStore,
  InMemoryMemoryStore,
  type ModelProvider,
  type ModelResponse,
  type ModelStreamEvent,
} from "@omega/core";
import { recordDirectoryTrustDecision } from "../directory-trust.js";
import { isListedScheduledTask } from "../scheduler.js";
import { taskTreeBackgroundContinuationPrompt } from "../task-tree-continuation-hint.js";
import { createLiveTuiController } from "./live-controller.js";
import type {
  ChatTuiController,
  TuiApprovalRequest,
  TuiEventHandlers,
  TuiMessage,
  TuiStatus,
  TuiTool,
} from "./types.js";

/**
 * A person allows Omega's continuation prompt when they schedule it. When it fires nobody may be there, so it either
 * works on what they allowed, with no card, or it does not run and says so in the chat and in the schedule list.
 */

const RESPONSE: ModelResponse = { content: "VERDICT: CORRECT\nDone." };
const FIRST_TREE = "Use a task tree to compare a.txt and b.txt";
const OTHER_TREE = "Use a task tree to check a.txt and b.txt";
const CONTINUE = taskTreeBackgroundContinuationPrompt({
  route: "direct",
  waitMs: 100,
  maxSteps: 1,
});

class AnswerProvider implements ModelProvider {
  readonly id = "fixture";
  readonly supports = ["text"] as const;
  async generate(): Promise<ModelResponse> {
    return RESPONSE;
  }
  async *stream(): AsyncIterable<ModelStreamEvent> {
    yield { kind: "model.stream.delta", content: RESPONSE.content };
    yield { kind: "model.stream.completed", response: RESPONSE };
  }
}

describe("live controller — a scheduled task-tree continuation", () => {
  let ws: string;
  let home: string;
  let sessionStore: InMemoryDurableRunStore;
  const open: ChatTuiController[] = [];
  beforeEach(async () => {
    sessionStore = new InMemoryDurableRunStore();
    ws = await mkdtemp(path.join(tmpdir(), "omega-scheduled-continuation-"));
    home = await mkdtemp(path.join(tmpdir(), "omega-scheduled-continuation-home-"));
    trust(ws);
  });
  afterEach(async () => {
    for (const live of open.splice(0)) await (live.shutdown?.() ?? Promise.resolve(live.stop()));
    for (const dir of [ws, home])
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  function trust(workspaceRoot: string): void {
    recordDirectoryTrustDecision({
      workspaceRoot,
      decision: "trusted",
      sessionId: "test",
      env: { ...process.env, OMEGA_HOME: home },
    });
  }

  async function chat(options: { readonly hold?: boolean; readonly workspaceRoot?: string } = {}) {
    const workspaceRoot = options.workspaceRoot ?? ws;
    const cards: TuiApprovalRequest[] = [];
    const messages: TuiMessage[] = [];
    const tools: TuiTool[] = [];
    const held: string[] = [];
    let settled = 0;
    const live = createLiveTuiController({
      io: {
        provider: new AnswerProvider(),
        memory: new InMemoryMemoryStore(),
        sessionStore,
        workspace: workspaceRoot,
        env: { ...process.env, OMEGA_HOME: home },
      },
      args: ["--model", "fixture", "--max-retries", "0", "--session", "scheduled"],
      workspaceRoot,
    });
    open.push(live);
    const events: TuiEventHandlers = {
      onMessage: (message) => {
        messages.push(message);
      },
      onStreamDelta: () => {},
      onStreamEnd: () => {},
      onTool: (tool) => {
        tools.push(tool);
      },
      onThinking: () => {},
      onStatus: (next: Partial<TuiStatus>) => {
        if (next.settledTurn === true) settled += 1;
      },
      onApproval: (request) => {
        cards.push(request);
        live.resolveApproval(request.id, "once");
      },
      onModelOptions: () => {},
      onSocietyTree: () => {},
      onExit: () => {},
    };
    await live.start(events);
    // What the App does with a fired prompt: run it as a turn, or keep it until the running turn is over.
    live.onScheduledFire?.((prompt) => {
      if (options.hold === true) held.push(prompt);
      else live.submit(prompt);
    });
    const say = async (text: string): Promise<void> => {
      const before = settled;
      live.submit(text);
      await vi.waitFor(() => expect(settled).toBeGreaterThan(before), { timeout: 20_000 });
    };
    return {
      live,
      cards,
      held,
      say,
      settled: () => settled,
      schedule: () =>
        live.scheduleTask!({ prompt: CONTINUE, trigger: { kind: "event", event: "later" } }),
      drives: () =>
        tools.filter((tool) => tool.name === "drive_task_tree" && tool.state === "queued").length,
      trees: () =>
        tools.filter((tool) => tool.name === "run_task_tree" && tool.state === "ok").length,
      notRun: () =>
        messages
          .filter((message) => /scheduled task \S+ not run: /u.test(message.text))
          .map((message) => message.text),
    };
  }

  it("drives the tree it was scheduled for, with no card", async () => {
    const c = await chat();
    await c.say(FIRST_TREE);
    expect(c.trees()).toBe(1);
    await c.schedule();
    const before = c.settled();
    c.live.fireSchedulerEvent!("later");
    await vi.waitFor(() => expect(c.settled()).toBeGreaterThan(before), { timeout: 20_000 });
    expect(c.drives()).toBe(1);
    expect(c.cards).toEqual([]);
    expect(c.notRun()).toEqual([]);
    expect(c.live.listScheduledTasks!()[0]?.notRun).toBeUndefined();
  }, 60_000);

  it("is still allowed after the tree went on, and each time it repeats", async () => {
    const c = await chat();
    await c.say(FIRST_TREE);
    await c.schedule();
    const { id } = await c.live.scheduleTask!({
      prompt: CONTINUE,
      trigger: { kind: "every", intervalMs: 3_000, nextAt: Date.now() + 3_000 },
    });
    await vi.waitFor(() => expect(c.drives()).toBe(2), { timeout: 30_000 });
    expect(c.live.cancelScheduledTask!(id)).toBe(true);
    await vi.waitFor(() => expect(c.settled()).toBeGreaterThan(2), { timeout: 20_000 });
    const before = c.settled();
    expect(c.live.fireSchedulerEvent!("later")).toHaveLength(1);
    await vi.waitFor(() => expect(c.settled()).toBeGreaterThan(before), { timeout: 20_000 });
    expect(c.drives()).toBe(3);
    expect(c.cards).toEqual([]);
    expect(c.notRun()).toEqual([]);
  }, 90_000);

  it("does not run after another task tree started, and says so in the chat and in the list", async () => {
    const c = await chat();
    await c.say(FIRST_TREE);
    const { id } = await c.schedule();
    await c.say(OTHER_TREE);
    expect(c.trees()).toBe(2);
    expect(c.live.fireSchedulerEvent!("later")).toEqual([]);
    expect(c.notRun()).toEqual([
      expect.stringContaining(
        `scheduled task ${id} not run: the task tree is not the one it was scheduled for`,
      ),
    ]);
    expect(c.live.listScheduledTasks!()).toEqual([
      expect.objectContaining({ id, status: "fired", notRun: "other-tree" }),
    ]);
    expect(c.drives()).toBe(0);
    // The refused schedule leaves nothing behind for Omega's own prompt, sent when a lane of this chat finishes.
    await c.say(CONTINUE);
    expect(c.drives()).toBe(1);
    expect(c.live.cancelScheduledTask!(id)).toBe(true);
    expect(c.live.listScheduledTasks!().filter(isListedScheduledTask)).toEqual([]);
    expect(c.cards).toEqual([]);
  }, 60_000);

  it("does not run after the permission mode changed", async () => {
    const c = await chat();
    await c.say(FIRST_TREE);
    await c.schedule();
    c.live.setPermissionMode!("auto-edit");
    expect(c.live.fireSchedulerEvent!("later")).toEqual([]);
    expect(c.notRun()).toEqual([
      expect.stringContaining("the permission settings changed after it was scheduled"),
    ]);
    expect(c.live.listScheduledTasks!()[0]?.notRun).toBe("permissions");
    expect(c.drives()).toBe(0);
    expect(c.cards).toEqual([]);
  }, 60_000);

  it("is checked again when its turn starts, because another tree can start while it waits", async () => {
    const c = await chat({ hold: true });
    await c.say(FIRST_TREE);
    await c.schedule();
    c.live.fireSchedulerEvent!("later");
    expect(c.held).toEqual([CONTINUE]);
    await c.say(OTHER_TREE);
    await c.say(c.held[0]!); // settles, so the next queued input can start
    expect(c.notRun()).toHaveLength(1);
    expect(c.live.listScheduledTasks!()[0]?.notRun).toBe("other-tree");
    expect(c.drives()).toBe(0);
    await c.say(CONTINUE); // Omega's own prompt after it, for the tree this chat started
    expect(c.drives()).toBe(1);
    expect(c.cards).toEqual([]);
  }, 60_000);

  it("goes on after the chat was closed and opened again, but not in a copy of the folder", async () => {
    const first = await chat();
    await first.say(FIRST_TREE);
    await first.schedule();
    await first.live.shutdown?.();
    const copy = `${ws}-copy`;
    await cp(ws, copy, { recursive: true });
    trust(copy);
    try {
      const copied = await chat({ workspaceRoot: copy });
      expect(copied.live.fireSchedulerEvent!("later")).toEqual([]);
      expect(copied.notRun()).toEqual([
        expect.stringContaining("it was not scheduled in this folder on this computer"),
      ]);
      expect(copied.drives()).toBe(0);
      expect(copied.cards).toEqual([]);
      await copied.live.shutdown?.();
    } finally {
      await rm(copy, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }

    const later = await chat();
    const before = later.settled();
    expect(later.live.fireSchedulerEvent!("later")).toHaveLength(1);
    await vi.waitFor(() => expect(later.settled()).toBeGreaterThan(before), { timeout: 20_000 });
    expect(later.drives()).toBe(1);
    expect(later.cards).toEqual([]);
    expect(later.notRun()).toEqual([]);
  }, 60_000);
});
