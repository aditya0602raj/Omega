import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { scriptedModel } from "@omega/core/testing";
import { createOmegaAgent } from "./create.js";

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });

// The CLI's denial summary (cli.ts deniedActions) counts these trace events; keep the run result carrying them.
it("a run without an approval handler records the refused write as an unapproved tool.approval.resolved trace event", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "omega-agents-deny-")); dirs.push(root);
  const model = scriptedModel({ turns: [
    { toolCalls: [{ id: "w1", name: "file_write", arguments: { path: "notes.md", content: "- tests matter\n" } }] },
    "The write was denied."
  ] });
  const handle = await createOmegaAgent({ provider: model, workspaceRoot: root, persistence: "ephemeral", browser: false, memory: false });
  try {
    const result = await handle.run("Create notes.md");
    expect(result.status).toBe("completed");
    const resolved = result.traceEvents.filter((event) => event.kind === "tool.approval.resolved");
    expect(resolved.map((event) => [event.data.toolName, event.data.approved])).toEqual([["file_write", false]]);
    expect(await readdir(root)).not.toContain("notes.md");
  } finally { await handle.close(); }
});
