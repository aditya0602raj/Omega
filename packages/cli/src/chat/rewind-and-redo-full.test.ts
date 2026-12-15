import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createEditHistorySlashCommands } from "./edit-history-surface.js";
import { createRewindCheckpointStore } from "./rewind-checkpoints.js";
import { createRewindSlashCommand } from "./rewind-surface.js";

const dirs: string[] = [];
function makeWorkspace(initGit = false): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "omega-rewind-redo-"));
  dirs.push(dir);
  writeFileSync(path.join(dir, "palette.txt"), "teal\n", "utf8");
  writeFileSync(path.join(dir, "todo.txt"), "buy milk\n", "utf8");
  if (initGit) {
    execFileSync("git", ["init", "-q"], { cwd: dir });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
    execFileSync("git", ["config", "user.name", "Test User"], { cwd: dir });
    execFileSync("git", ["add", "."], { cwd: dir });
    execFileSync("git", ["commit", "-q", "-m", "seed"], { cwd: dir });
  }
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("rewind safety and real /redo against checkpoint store", () => {
  for (const initGit of [false, true]) {
    it(`bare /rewind 1 preserves user edits and /rewind 1 --both + confirm + /redo works (git=${initGit})`, async () => {
      const ws = makeWorkspace(initGit);
      const store = createRewindCheckpointStore({ workspaceRoot: ws });
      const history: { role: "user" | "assistant"; content: string }[] = [];

      // Turn 1: agent changes palette.txt -> coral and creates a shell-written file generated.txt
      store.beginTurn(1);
      await store.ensureCheckpointForActiveTurn();
      history.push({ role: "user", content: "change palette to coral and generate generated.txt" });
      writeFileSync(path.join(ws, "palette.txt"), "coral\n", "utf8");
      store.trackManagedPath(path.join(ws, "palette.txt"));
      writeFileSync(path.join(ws, "generated.txt"), "shell-created\n", "utf8");
      store.trackManagedPath(path.join(ws, "generated.txt"));
      history.push({ role: "assistant", content: "Done." });

      // Outside Omega: user edits todo.txt and creates notes.txt
      writeFileSync(path.join(ws, "todo.txt"), "buy milk\ncall mom\n", "utf8");
      writeFileSync(path.join(ws, "notes.txt"), "private user notes\n", "utf8");

      const confirmCalls: { command: string; detail?: string }[] = [];
      let confirmAnswer = true;
      const out: string[] = [];
      const io = {
        stdout: { write: (s: string) => (out.push(s), true) },
        confirm: async (req: { command: string; detail?: string }) => {
          confirmCalls.push(req);
          return confirmAnswer;
        },
      };

      const rewindCmd = createRewindSlashCommand({
        io,
        json: false,
        workspaceRoot: ws,
        checkpointStore: store,
        getHistory: () => history,
        afterRewind: async () => {},
      });
      const editCmds = createEditHistorySlashCommands({
        io,
        json: false,
        sandbox: { writeFile: async () => undefined, deleteFile: async () => undefined },
        undoStack: [],
        redoStack: [],
        redoRewindRestore: async () => {
          const redone = await store.redoLastRestore!();
          if (!redone.applied) return { restored: false };
          const count = redone.diff?.entries.length ?? 0;
          return {
            restored: true,
            summary: count === 1 ? redone.diff!.entries[0]!.path : `${count} file(s)`,
          };
        },
      });
      const redoCmd = editCmds.find((c) => c.name === "/redo")!;

      // 1. Bare /rewind 1 --dry-run defaults to conversation-only (consistent with bare /rewind 1)
      out.length = 0;
      await rewindCmd.run("/rewind 1 --dry-run", {} as never);
      expect(out.join("")).toContain("conversation");
      expect(readFileSync(path.join(ws, "palette.txt"), "utf8")).toBe("coral\n");
      expect(readFileSync(path.join(ws, "todo.txt"), "utf8")).toContain("call mom");
      expect(existsSync(path.join(ws, "notes.txt"))).toBe(true);

      // 2. Bare /rewind 1 mutates conversation ONLY — leaves palette.txt, generated.txt, todo.txt, notes.txt untouched
      out.length = 0;
      await rewindCmd.run("/rewind 1", {} as never);
      expect(history.length).toBe(0);
      expect(readFileSync(path.join(ws, "palette.txt"), "utf8")).toBe("coral\n");
      expect(readFileSync(path.join(ws, "todo.txt"), "utf8")).toContain("call mom");
      expect(existsSync(path.join(ws, "notes.txt"))).toBe(true);
      expect(existsSync(path.join(ws, "generated.txt"))).toBe(true);

      // Re-seed turn 2 for --both test (also simulate user editing palette.txt AFTER agent write!)
      const store2 = createRewindCheckpointStore({ workspaceRoot: ws });
      const history2: { role: "user" | "assistant"; content: string }[] = [];
      writeFileSync(path.join(ws, "palette.txt"), "teal\n", "utf8");
      rmSync(path.join(ws, "generated.txt"), { force: true });
      store2.beginTurn(1);
      await store2.ensureCheckpointForActiveTurn();
      history2.push({ role: "user", content: "update palette" });
      writeFileSync(path.join(ws, "palette.txt"), "coral\n", "utf8");
      store2.trackManagedPath(path.join(ws, "palette.txt"));
      writeFileSync(path.join(ws, "generated.txt"), "from-shell\n", "utf8");
      store2.trackManagedPath(path.join(ws, "generated.txt"));
      history2.push({ role: "assistant", content: "Updated." });
      // User edits palette.txt after agent wrote it
      writeFileSync(path.join(ws, "palette.txt"), "coral-user-tweak\n", "utf8");

      const rewindCmd2 = createRewindSlashCommand({
        io,
        json: false,
        workspaceRoot: ws,
        checkpointStore: store2,
        getHistory: () => history2,
        afterRewind: async () => {},
      });
      const redoCmd2 = createEditHistorySlashCommands({
        io,
        json: false,
        sandbox: { writeFile: async () => undefined, deleteFile: async () => undefined },
        undoStack: [],
        redoStack: [],
        redoRewindRestore: async () => {
          const redone = await store2.redoLastRestore!();
          if (!redone.applied) return { restored: false };
          const count = redone.diff?.entries.length ?? 0;
          return {
            restored: true,
            summary: count === 1 ? redone.diff!.entries[0]!.path : `${count} file(s)`,
          };
        },
      }).find((c) => c.name === "/redo")!;

      // 3. Cancel on confirm leaves workspace unchanged, AND preview warns about user-modified agent file
      confirmCalls.length = 0;
      confirmAnswer = false;
      await rewindCmd2.run("/rewind 1 --both", {} as never);
      expect(confirmCalls.length).toBe(1);
      expect(confirmCalls[0]?.detail).toContain("Warning: modified after agent write: palette.txt");
      expect(readFileSync(path.join(ws, "palette.txt"), "utf8")).toBe("coral-user-tweak\n");

      // 4. Confirm /rewind 1 --both restores agent-managed palette.txt & removes generated.txt while leaving todo.txt & notes.txt untouched
      confirmAnswer = true;
      await rewindCmd2.run("/rewind 1 --both", {} as never);
      expect(readFileSync(path.join(ws, "palette.txt"), "utf8")).toBe("teal\n");
      expect(existsSync(path.join(ws, "generated.txt"))).toBe(false);
      expect(readFileSync(path.join(ws, "todo.txt"), "utf8")).toContain("call mom");
      expect(existsSync(path.join(ws, "notes.txt"))).toBe(true);

      // 5. /redo re-applies the pre-rewind backup against the real checkpoint store!
      out.length = 0;
      await redoCmd2.run("/redo", {} as never);
      expect(readFileSync(path.join(ws, "palette.txt"), "utf8")).toBe("coral-user-tweak\n");
      expect(existsSync(path.join(ws, "generated.txt"))).toBe(true);
      expect(readFileSync(path.join(ws, "todo.txt"), "utf8")).toContain("call mom");
      expect(existsSync(path.join(ws, "notes.txt"))).toBe(true);
    });
  }
});
