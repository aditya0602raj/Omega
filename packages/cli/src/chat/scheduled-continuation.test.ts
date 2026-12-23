import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createScheduledContinuations,
  scheduledContinuationsStorePath,
  type ScheduledContinuationScope,
} from "./scheduled-continuation.js";
import type { ScheduledTask } from "./scheduler.js";
import { taskTreeBackgroundContinuationPrompt } from "./task-tree-continuation-hint.js";

const prompt = taskTreeBackgroundContinuationPrompt();
const task = (id: string, text = prompt): ScheduledTask => ({
  id,
  prompt: text,
  trigger: { kind: "event", event: "later" },
  status: "waiting",
  createdAt: 0,
  fireCount: 0,
});
const tree = (id: string, step = "read a.txt") => ({
  id,
  receipt: { task: "compare", nodes: [{ id: "n1", step }] },
});
const STARTED_HERE = new Set(["started-here"]);

describe("a scheduled continuation counts for what was there when it was scheduled", () => {
  let base: string;
  let env: NodeJS.ProcessEnv;
  beforeEach(() => {
    base = mkdtempSync(path.join(tmpdir(), "omega-scheduled-yes-"));
    env = { OMEGA_HOME: path.join(base, "home") };
  });
  afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  /** One chat in `folder`. Another call is another chat, with the same Omega home. */
  function chat(
    start: Partial<ScheduledContinuationScope> = {},
    workspaceRoot = path.join(base, "project"),
    home = env,
  ) {
    let scope: ScheduledContinuationScope = {
      tree: tree("t1"),
      permissions: "default",
      unasked: false,
      ...start,
    };
    return {
      yes: createScheduledContinuations({ workspaceRoot, env: home, now: () => scope }),
      change: (next: Partial<ScheduledContinuationScope>) => {
        scope = { ...scope, ...next };
      },
    };
  }

  it("runs while the tree and the permission settings are the same, each time it fires", () => {
    const { yes } = chat();
    const scheduled = yes.allow(task("a"));
    for (const _fire of [1, 2]) {
      expect(yes.refusal(scheduled)).toBeUndefined();
      yes.handOver(scheduled);
      expect(yes.startTurn(prompt, true)).toBeUndefined();
      expect([...yes.drivableTrees(STARTED_HERE)]).toEqual(["t1"]);
    }
  });

  it.each([
    ["another tree", { tree: tree("t2") }, "other-tree"],
    ["other steps under the same id", { tree: tree("t1", "delete a.txt") }, "other-tree"],
    ["no tree any more", { tree: undefined }, "other-tree"],
    ["other permission settings", { permissions: "auto-edit" }, "permissions"],
  ] as const)("does not run with %s", (_what, next, reason) => {
    const { yes, change } = chat();
    const scheduled = yes.allow(task("a"));
    change(next);
    expect(yes.refusal(scheduled)).toBe(reason);
  });

  it("does not run with a first tree that started after the yes", () => {
    const { yes, change } = chat({ tree: undefined });
    const scheduled = yes.allow(task("a"));
    expect(yes.refusal(scheduled)).toBeUndefined();
    change({ tree: tree("t1") });
    expect(yes.refusal(scheduled)).toBe("other-tree");
  });

  it("holds in a later chat of the same person in the same folder", () => {
    const scheduled = chat().yes.allow(task("a"));
    const later = chat();
    expect(later.yes.refusal(scheduled)).toBeUndefined();
    later.yes.handOver(scheduled);
    expect(later.yes.startTurn(prompt, true)).toBeUndefined();
    expect([...later.yes.drivableTrees(new Set())]).toEqual(["t1"]);
    expect(chat({ tree: tree("t1", "delete a.txt") }).yes.refusal(scheduled)).toBe("other-tree");
    expect(chat({ permissions: "auto-edit" }).yes.refusal(scheduled)).toBe("permissions");
  });

  it("does not hold in a copy of the folder, for another person, or for a task nobody allowed", () => {
    const project = mkdtempSync(path.join(base, "project-"));
    const scheduled = chat({}, project).yes.allow(task("a"));
    const copy = path.join(base, "copy");
    cpSync(project, copy, { recursive: true });
    expect(chat({}, project).yes.refusal(scheduled)).toBeUndefined();
    expect(chat({}, copy).yes.refusal(scheduled)).toBe("not-allowed");
    expect(
      chat({}, project, { OMEGA_HOME: path.join(base, "other-home") }).yes.refusal(scheduled),
    ).toBe("not-allowed");
    expect(chat({}, project).yes.refusal(task("from-the-file"))).toBe("not-allowed");
    // The task file lies in the folder, so its text can be edited under the same id.
    expect(
      chat({}, project).yes.refusal(
        task("a", taskTreeBackgroundContinuationPrompt({ maxSteps: 6 })),
      ),
    ).toBe("not-allowed");
  });

  it("allows nothing when the list cannot be read, keeps what the list holds, and stays short", () => {
    const { yes } = chat();
    yes.allow(task("a"));
    yes.allow(task("b", "summarize the readme"));
    const file = scheduledContinuationsStorePath(env);
    const saved = JSON.parse(readFileSync(file, "utf8")) as { allowed: { id: string }[] };
    expect(saved.allowed.map((entry) => entry.id)).toEqual(["a"]);
    for (let n = 0; n < 201; n += 1) yes.allow(task(`n${n}`));
    expect((JSON.parse(readFileSync(file, "utf8")) as { allowed: unknown[] }).allowed).toHaveLength(
      200,
    );
    writeFileSync(file, "{ not json");
    expect(chat().yes.refusal(task("n200"))).toBe("not-allowed");
    expect(yes.refusal(task("a"))).toBeUndefined(); // this chat still knows it
  });

  it("runs where no task tree is asked about, whatever has changed", () => {
    const { yes, change } = chat();
    const scheduled = yes.allow(task("a"));
    change({ tree: tree("t2"), permissions: "full-access", unasked: true });
    expect(yes.refusal(scheduled)).toBeUndefined();
    expect(yes.refusal(task("from-the-file"))).toBeUndefined();
    expect(yes.startTurn(prompt, true)).toBeUndefined();
  });

  it("checks again when a prompt that had to wait starts its turn, and once more while the turn runs", () => {
    const { yes, change } = chat();
    const scheduled = yes.allow(task("a"));
    yes.handOver(scheduled);
    change({ tree: tree("t2") });
    expect(yes.startTurn(prompt, true)).toEqual({ id: "a", reason: "other-tree" });

    change({ tree: tree("t1") });
    yes.handOver(scheduled);
    expect(yes.startTurn(prompt, true)).toBeUndefined();
    change({ permissions: "auto-edit" });
    expect([...yes.drivableTrees(new Set(["t1"]))]).toEqual([]);
  });

  it("does not limit the person's own turn, or a scheduled prompt of any other text", () => {
    const { yes, change } = chat();
    yes.allow(task("a"));
    change({ tree: tree("t2") });
    expect(yes.startTurn(prompt, false)).toBeUndefined();
    expect(yes.drivableTrees(STARTED_HERE)).toBe(STARTED_HERE);
    expect(yes.refusal(task("b", "summarize the readme"))).toBeUndefined();
    expect(yes.startTurn("summarize the readme", true)).toBeUndefined();
    expect(yes.drivableTrees(STARTED_HERE)).toBe(STARTED_HERE);
  });
});
