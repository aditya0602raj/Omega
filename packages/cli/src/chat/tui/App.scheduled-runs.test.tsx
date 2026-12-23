/**
 * `/schedule` tasks in the full-screen chat: the App with the real controller and the workspace's own
 * `.omega/scheduled-tasks.json`. A run starts only once it is saved as taken, so a task runs at most once per due time
 * in however many windows, all tasks of one tick are sent, and a run that a killed window left is named by the next one.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { ScheduledTask } from "../scheduler.js";
import { FileScheduledTaskStore, resolveScheduledTaskStorePath } from "../scheduler-store.js";
import { ChatApp } from "./App.js";
import { createTrackedInkRenderer } from "./ink-test-renderer.test-helper.js";
import {
  createGitTestWorkspace,
  createPressureController,
  lastUserText,
  runSettleCleanups,
} from "./settle-fixture.test-helper.js";
import type { TuiStatus } from "./types.js";

vi.mock("../reusable-login.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../reusable-login.js")>()),
  detectReusableLogins: () => [],
  detectReusableLoginEntries: () => [],
}));

const { render, cleanup } = createTrackedInkRenderer();
afterEach(async () => {
  cleanup();
  await runSettleCleanups();
  vi.unstubAllEnvs();
});

const STATUS = {
  model: "fixture",
  branch: "main",
  sandbox: true,
  turn: 0,
  inputTokens: 0,
  outputTokens: 0,
  costUsd: 0,
  busy: false,
  statusLabel: "ready",
} as TuiStatus;
const once = (id: string, extra: Partial<ScheduledTask> = {}): ScheduledTask => ({
  id,
  prompt: `Describe fixture ${id}.`,
  status: "pending",
  fireCount: 0,
  createdAt: 0,
  trigger: { kind: "once", at: 1 },
  ...extra,
});

async function workspaceWith(tasks: readonly ScheduledTask[]) {
  const root = await createGitTestWorkspace("omega-scheduled-runs-");
  const file = resolveScheduledTaskStorePath(root);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(tasks));
  const saved = (id: string): ScheduledTask | undefined =>
    (JSON.parse(readFileSync(file, "utf8")) as ScheduledTask[]).find((task) => task.id === id);
  return { root, file, saved };
}

async function openWindow(root: string) {
  const { controller, provider } = await createPressureController({
    autoFold: false,
    workspaceRoot: root,
    trusted: true,
  });
  controller.setWorkflowMode?.("direct");
  const ink = render(<ChatApp controller={controller} initialStatus={STATUS} columns={200} />);
  return {
    controller,
    provider,
    stdin: ink.stdin,
    sent: () => provider.requests.map(lastUserText),
    screen: () => (ink.lastFrame() ?? "").replace(/\s+/gu, " "),
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const WAIT = { timeout: 20_000 };
const count = (text: string, part: string): number => text.split(part).length - 1;

it("sends every task that is due in the same tick, one after the other, and a chained task after its first", async () => {
  const { root, saved } = await workspaceWith([
    once("one"),
    once("two"),
    once("after", { status: "waiting", trigger: { kind: "event", event: "task:one" } }),
  ]);
  const window = await openWindow(root);
  await vi.waitFor(
    () =>
      expect(window.sent()).toEqual([
        "Describe fixture one.",
        "Describe fixture two.",
        "Describe fixture after.",
      ]),
    WAIT,
  );
  // Every run has ended: the file holds no mark.
  await vi.waitFor(
    () =>
      expect(["one", "two", "after"].map((id) => saved(id)?.takenBy)).toEqual([
        undefined,
        undefined,
        undefined,
      ]),
    WAIT,
  );
  expect(saved("after")).toMatchObject({ status: "fired", fireCount: 1 });
}, 60_000);

it("runs a due task in one window only, however many windows of the project are open", async () => {
  const { root } = await workspaceWith([once("one")]);
  const windows = [await openWindow(root), await openWindow(root), await openWindow(root)];
  const sent = () => windows.flatMap((window) => window.sent());
  await vi.waitFor(() => expect(sent()).toHaveLength(1), WAIT);
  await sleep(4_500); // two more ticks of each window
  expect(sent()).toEqual(["Describe fixture one."]);
}, 60_000);

it("starts nothing it cannot save, says so once, answers the person, and runs the task once it can save again", async () => {
  const { root, file, saved } = await workspaceWith([once("one"), once("two")]);
  mkdirSync(`${file}.lock`); // no process can take the lock, so nothing can be saved
  const saves = vi.spyOn(FileScheduledTaskStore.prototype, "mutate");
  try {
    const window = await openWindow(root);
    const notice =
      "scheduled tasks not started: Omega cannot save .omega/scheduled-tasks.json (EISDIR). They start on their own once it can be saved.";
    await vi.waitFor(() => expect(window.screen()).toContain(notice), WAIT);
    await sleep(4_500);
    expect(saves).toHaveBeenCalledTimes(1); // not again at every tick: a pause of 30 seconds
    expect(count(window.screen(), "scheduled tasks not started")).toBe(1);
    expect(window.sent()).toEqual([]);
    window.controller.submit("A typed question.");
    await vi.waitFor(() => expect(window.sent()).toEqual(["A typed question."]), WAIT);

    expect(() => window.controller.cancelScheduledTask!("one")).toThrow(
      "not cancelled: Omega cannot save",
    );
    await expect(
      window.controller.scheduleTask!({ prompt: "later", trigger: { kind: "once", at: 1 } }),
    ).rejects.toThrow("not scheduled: Omega cannot save");

    rmdirSync(`${file}.lock`);
    const later = Date.now() + 31_000;
    vi.spyOn(Date, "now").mockImplementation(() => later);
    await vi.waitFor(
      () =>
        expect(window.sent()).toEqual([
          "A typed question.",
          "Describe fixture one.",
          "Describe fixture two.",
        ]),
      WAIT,
    );
    expect(saved("one")).toMatchObject({ status: "fired", fireCount: 1 });
  } finally {
    vi.restoreAllMocks();
  }
}, 60_000);

it("names a run whose window was killed, once, and keeps its own mark only while its run goes on", async () => {
  const killed = { pid: spawnSync("true").pid, startedAt: new Date().toISOString() };
  const { root, saved } = await workspaceWith([
    once("lost", { status: "fired", fireCount: 1, takenBy: [killed] }),
    once("one"),
    once("two"),
  ]);
  const window = await openWindow(root);
  const release = window.provider.holdNextTurn();
  await vi.waitFor(() => expect(window.sent()).toEqual(["Describe fixture one."]), WAIT);
  expect(
    count(
      window.screen(),
      "scheduled task lost was cut off: its window closed before the run ended.",
    ),
  ).toBe(1);
  expect(window.screen()).toContain("Its prompt: Describe fixture lost.");
  expect(saved("lost")).not.toHaveProperty("takenBy");
  await sleep(2_500);
  // The running one and the waiting one would be named if this window were killed now.
  expect(saved("one")?.takenBy).toMatchObject([{ pid: process.pid }]);
  expect(saved("two")?.takenBy).toMatchObject([{ pid: process.pid }]);
  release();
  await vi.waitFor(() => expect(window.sent()).toHaveLength(2), WAIT);
  await vi.waitFor(
    () => expect([saved("one")?.takenBy, saved("two")?.takenBy]).toEqual([undefined, undefined]),
    WAIT,
  );
}, 60_000);

it.each([
  ["a signal leaves the mark of the running task", false],
  ["/exit takes it off", true],
] as const)(
  "when the window closes, %s",
  async (_name, person) => {
    const { root, saved } = await workspaceWith([once("one")]);
    const window = await openWindow(root);
    window.provider.holdNextTurn();
    await vi.waitFor(() => expect(window.sent()).toEqual(["Describe fixture one."]), WAIT);
    if (person) {
      window.stdin.write("/exit");
      await vi.waitFor(() => expect(window.screen()).toContain("/exit"), WAIT);
      window.stdin.write("\r");
      await vi.waitFor(() => expect(saved("one")).not.toHaveProperty("takenBy"), WAIT);
    } else {
      window.controller.stop(); // what entry.tsx does on SIGHUP and SIGTERM
      expect(saved("one")?.takenBy).toMatchObject([{ pid: process.pid }]);
    }
  },
  60_000,
);
