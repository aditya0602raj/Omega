/** A turn's text names a file as written only when its write succeeded. */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  InMemoryDurableRunStore,
  InMemoryMemoryStore,
  type ModelProvider,
  type ToolResult,
} from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatCommand } from "../chat-command.js";
import { createLiveTuiController } from "./tui/live-controller.js";
import type { ChatTuiController, TuiEventHandlers } from "./tui/types.js";
import { changedNothing, writtenFilesFromToolResults } from "./written-files.js";

const LONG = "a line of the file as it was before\n".repeat(200);

/** Four file calls that fail in the tool itself, then `ok` (a write that succeeds) when it is given. */
class FileCallsProvider implements ModelProvider {
  readonly id = "fixture";
  readonly supports = ["text"] as const;
  constructor(private readonly ok?: string) {}

  async generate({ messages }: Parameters<ModelProvider["generate"]>[0]) {
    if (messages.some(({ role }) => role === "tool"))
      return { content: "I tried.\n```\nsome code\n```" };
    const edit = { oldString: "a line", newString: "one line", replaceAll: true };
    const missing = { oldString: "not in the file", newString: "x" };
    return {
      content: "",
      toolCalls: [
        { id: "c1", name: "edit_file", arguments: { path: "edit.txt", ...missing } },
        { id: "c2", name: "edit_file", arguments: { path: "batch.txt", edits: [edit, missing] } },
        { id: "c3", name: "file_write", arguments: { path: "short.txt", content: "x\n" } },
        { id: "c4", name: "file_write", arguments: { path: "nul.txt", content: "x\u0000\n" } },
        ...(this.ok === undefined
          ? []
          : [{ id: "c5", name: "file_write", arguments: { path: this.ok, content: "new\n" } }]),
      ],
    };
  }
}

describe("the files a turn reports as written", () => {
  let root: string;
  let controller: ChatTuiController | undefined;
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "omega-written-files-"));
    vi.stubEnv("OMEGA_HOME", path.join(root, ".omega-home"));
    for (const name of ["edit.txt", "batch.txt", "short.txt", "nul.txt"])
      await writeFile(path.join(root, name), LONG);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await controller?.shutdown?.();
    controller = undefined;
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
  });

  async function untouched(): Promise<void> {
    for (const name of ["edit.txt", "batch.txt", "short.txt", "nul.txt"])
      expect(await readFile(path.join(root, name), "utf8"), name).toBe(LONG);
  }

  async function screen(ok?: string): Promise<string> {
    const said: string[] = [];
    const handlers: TuiEventHandlers = {
      onMessage: ({ text }) => said.push(text),
      onStreamDelta: () => {},
      onStreamEnd: () => {},
      onTool: () => {},
      onThinking: () => {},
      onStatus: () => {},
      onApproval: ({ id }) => controller?.resolveApproval(id, "session"),
      onModelOptions: () => {},
      onSocietyTree: () => {},
      onExit: () => {},
    };
    controller = createLiveTuiController({
      io: { provider: new FileCallsProvider(ok), workspace: root },
      args: ["--model", "fixture", "--no-society-auto"],
      workspaceRoot: root,
    });
    await controller.start(handlers);
    controller.setPermissionMode?.("full-access");
    controller.setWorkflowMode?.("direct");
    controller.submit("change the files");
    await vi.waitFor(() => expect(said.join("\n")).toContain("Displayed code is a suggestion."), {
      timeout: 30_000,
    });
    return said.join("\n");
  }

  it("are none in the full screen when every file call failed", async () => {
    const text = await screen();
    await untouched();
    expect(text).not.toContain("Files written and checked");
    expect(text).toContain("No applied edits recorded.");
  }, 60_000);

  it("are only the ones that were written, in the full screen", async () => {
    const text = await screen("good.txt");
    await untouched();
    expect(text.split("\n").filter((line) => line.startsWith("Files written"))).toEqual([
      `Files written and checked: ${path.join(root, "good.txt")}`,
    ]);
    expect(text).toContain("Applied changes recorded in 1 file(s).");
  }, 60_000);

  it.each([undefined, "good.txt"])(
    "are the same in a --json record (%s)",
    async (ok) => {
      const out: string[] = [];
      await chatCommand(
        ["--model", "fixture", "--no-learning", "--dangerously-allow-all-tools", "--json"],
        {
          stdin: (async function* () {
            yield "change the files";
          })(),
          provider: new FileCallsProvider(ok),
          stdout: { write: (value: string) => out.push(value) > 0 },
          workspace: root,
          memory: new InMemoryMemoryStore(),
          sessionStore: new InMemoryDurableRunStore(),
        },
      );
      await untouched();
      const record = JSON.parse(
        out
          .join("")
          .split("\n")
          .find((line) => line.startsWith("{"))!,
      ) as { completionFileCheck?: { written: string[] } };
      expect(record.completionFileCheck?.written).toEqual(
        ok === undefined ? undefined : [path.join(root, ok)],
      );
    },
    60_000,
  );

  const result = (name: string, content: object, ok = true) =>
    ({ id: "r", name, ok, content }) as unknown as ToolResult;
  const command = (line: string, end: object) =>
    result("shell", { ...end, evidence: { commandLine: ["bash", "-lc", line] } });

  it("leave out a call that was denied, and every file of a patch that failed", () => {
    const written = (one: ToolResult) => writtenFilesFromToolResults([one], root, 0);
    expect(
      written(result("file_write", { path: "edit.txt", approval: "rejected" }, false)),
    ).toEqual([]);
    const patch = { committed: ["edit.txt", "batch.txt"] };
    expect(written(result("edit_file", { ok: false, rolledBack: false, ...patch }))).toEqual([]);
    expect(written(result("edit_file", { ok: true, atomic: true, ...patch }))).toEqual([
      "batch.txt",
      "edit.txt",
    ]);
    // Not a file tool: a list of changed files in its answer is not a write of this turn.
    expect(written(result("mcp__git__status", { changedFiles: ["edit.txt"] }))).toEqual([]);
  });

  it("take a file from a command only when the command ended well and the file changed", () => {
    const line = "echo x > edit.txt";
    const since = (startedAt: number, end: object) =>
      writtenFilesFromToolResults([command(line, end)], root, startedAt);
    expect(since(0, { exitCode: 0 })).toEqual(["edit.txt"]);
    expect(since(0, { exitCode: 1 })).toEqual([]);
    expect(since(0, { exitCode: 0, timedOut: true })).toEqual([]);
    expect(since(0, { status: "running" })).toEqual([]);
    // `test -f edit.txt || echo x > edit.txt` ends with 0 and writes nothing.
    expect(since(Date.now() + 60_000, { exitCode: 0 })).toEqual([]);
  });

  it("know an edit that was written before a later step failed", () => {
    expect(changedNothing(result("edit_file", { ok: false, path: "a", error: "no match" }))).toBe(
      true,
    );
    expect(changedNothing(result("edit_file", { ok: false, path: "a", editApplied: true }))).toBe(
      false,
    );
    const verification = { status: "mismatch" };
    expect(changedNothing(result("edit_file", { ok: false, path: "a", verification }))).toBe(false);
    expect(changedNothing(command("echo x > a", { exitCode: 1 }))).toBe(false);
  });
});
