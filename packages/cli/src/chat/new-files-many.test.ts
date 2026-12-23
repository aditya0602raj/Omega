/**
 * New files git does not track are read with one git process each. A folder with thousands of them started all of those
 * at once, and a file whose process failed was missing from the diff without a word.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const git = vi.hoisted(() => ({
  started: 0,
  running: 0,
  most: 0,
  fails: (_args: readonly string[]): boolean => false,
}));
vi.mock("./git-exec.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("./git-exec.js")>();
  return {
    ...real,
    execGit: async (...call: Parameters<typeof real.execGit>) => {
      if (!call[0].includes("--no-index")) return real.execGit(...call);
      git.started += 1;
      git.running += 1;
      git.most = Math.max(git.most, git.running);
      try {
        if (git.fails(call[0])) throw new Error("git failed");
        return await real.execGit(...call);
      } finally {
        git.running -= 1;
      }
    },
  };
});

const {
  exportBackgroundWorktreePatch,
  prepareBackgroundWorktree,
  sweepStaleBackgroundWorktrees,
} = await import("./background-worktrees.js");
const { computeReviewDiff, parseReviewScope } = await import("./git-diff.js");
const { createPromptWorkflowSlashCommands } = await import("./prompt-workflow-surface.js");

let repo: string;
const writeNew = (folder: string, count: number): void => {
  for (let index = 1; index <= count; index += 1)
    writeFileSync(
      path.join(folder, `new-${String(index).padStart(4, "0")}.txt`),
      `line of ${index}\n`,
    );
};
const uncommitted = () => computeReviewDiff(repo, parseReviewScope("--uncommitted"));

beforeEach(() => {
  Object.assign(git, { started: 0, running: 0, most: 0, fails: () => false });
  repo = mkdtempSync(path.join(tmpdir(), "omega-new-files-"));
  const run = (...args: string[]) =>
    execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      stdio: "ignore",
    });
  run("init", "-q");
  writeFileSync(path.join(repo, "a.txt"), "before\n");
  run("add", ".");
  run("commit", "-qm", "init");
});
afterEach(async () => {
  await sweepStaleBackgroundWorktrees({ workspaceRoot: repo, maxAgeMs: -1 });
  rmSync(repo, { recursive: true, force: true });
});

describe("a diff with many new files", () => {
  it("reads at most 200 of 300, eight at a time, and says how many are missing", async () => {
    writeNew(repo, 300);
    const result = await uncommitted();
    expect(git.started).toBe(200);
    expect(git.most).toBe(8);
    expect(result.stat?.files).toBe(200);
    expect(result.leftOut).toBe("100 new files left out: 100 over the limit of 200 files or 8 MB.");
  });

  it("keeps the order of the files and says nothing when all are there", async () => {
    writeNew(repo, 200);
    const result = await uncommitted();
    const numbers = [...(result.diff ?? "").matchAll(/^\+line of (\d+)$/gmu)].map((line) => +line[1]!);
    expect(numbers).toEqual(Array.from({ length: 200 }, (_, index) => index + 1));
    expect(result.leftOut).toBeUndefined();
  });

  it("counts a file that is too large and one git cannot read", async () => {
    writeNew(repo, 3);
    truncateSync(path.join(repo, "new-0002.txt"), 9 * 1024 * 1024);
    git.fails = (args) => args.includes("new-0003.txt");
    const result = await uncommitted();
    expect(result.stat?.files).toBe(1);
    expect(result.leftOut).toBe(
      "2 new files left out: 1 over the limit of 200 files or 8 MB, 1 that git could not read.",
    );
  });

  it("says so when git cannot list the new files", async () => {
    const result = await computeReviewDiff(repo, parseReviewScope("--uncommitted"), (args) => {
      if (args[0] === "ls-files") throw new Error("git failed");
      return "";
    });
    expect(result).toMatchObject({
      ok: true,
      leftOut: "New files left out: git could not list them.",
    });
  });

  it("tells the person and the reviewer, on the screen or in the receipt", async () => {
    writeNew(repo, 201);
    mkdirSync(path.join(repo, "secrets"));
    writeFileSync(path.join(repo, "secrets", "key.txt"), "not for the model\n");
    writeFileSync(path.join(repo, ".env"), "not for the model\n");
    const line = "1 new file left out: 1 over the limit of 200 files or 8 MB.";
    for (const json of [false, true]) {
      const written: string[] = [];
      const ctx: { pendingTurnInput: string | undefined } = { pendingTurnInput: undefined };
      const review = createPromptWorkflowSlashCommands<typeof ctx>({
        io: { stdout: { write: (text: string) => written.push(text) > 0 }, workspace: repo },
        json,
      }).find((command) => command.name === "/review")!;
      await review.run("/review --uncommitted", ctx);
      expect(written.join("")).toContain(line);
      expect(ctx.pendingTurnInput).toContain(line);
      expect(ctx.pendingTurnInput).not.toContain("not for the model");
    }
  });
});

describe("the recovery patch of a lane with many new files", () => {
  const lane = async () => {
    const prepared = await prepareBackgroundWorktree({
      workspaceRoot: repo,
      sessionId: "s",
      taskId: "bg-many",
    });
    if (!prepared.ok) throw new Error(prepared.reason);
    writeNew(prepared.worktree.path, 300);
    return () =>
      exportBackgroundWorktreePatch({
        workspaceRoot: repo,
        taskId: "bg-many",
        worktree: prepared.worktree,
      });
  };

  it("holds all 300, read eight at a time", async () => {
    const patch = await (await lane())();
    expect(git.started).toBe(300);
    expect(git.most).toBe(8);
    expect(patch?.files).toBe(300);
    expect(readFileSync(patch!.path, "utf8").match(/^\+line of \d+$/gmu)).toHaveLength(300);
  });

  it("is not made when one file cannot be read, and the rest is not started", async () => {
    git.fails = (args) => args.includes("new-0020.txt");
    expect(await (await lane())()).toBeUndefined();
    expect(git.started).toBeLessThan(40);
  });
});
