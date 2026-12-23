/**
 * "It did not run" may only come from what Omega itself knows. Each result here comes from the code that produces it:
 * the runtime with the approval gate, a workspace hook, the sandbox inside Omega's own tools, and an MCP server.
 */
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createBaselineBashTools,
  createCorePersonalTools,
  LocalSandbox,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  type JsonObject,
  type ModelProvider,
  type ToolDefinition,
  type ToolResult,
} from "@omega/core";
import { afterEach, describe, expect, it } from "vitest";
import { createChatLifecycleHooksMiddleware } from "../lifecycle-hooks.js";
import { answerEvidence } from "./answer-evidence.js";
import { previewToolResult } from "./tool-output-preview.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function workspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "omega-stopped-call-"));
  roots.push(root);
  await mkdir(join(root, ".git"));
  await writeFile(join(root, ".git", "HEAD"), "ref: refs/heads/main\n");
  // The line check cannot see the protected path in here; only the check after the command can.
  await writeFile(join(root, "run.sh"), "echo made > made.txt\necho changed > .git/HEAD\n");
  return root;
}

/** One turn that calls `name` with `args`, through the runtime. */
async function call(
  root: string,
  name: string,
  args: JsonObject,
  options: {
    readonly extra?: readonly ToolDefinition[];
    readonly reject?: string;
    /** The turn has no tool call left. */
    readonly noCallLeft?: boolean;
    /** A path the sandbox puts back, in place of the protected `.git`. */
    readonly readOnlyPath?: string;
  } = {},
): Promise<ToolResult> {
  const provider: ModelProvider = {
    id: "one-call",
    supports: ["text"],
    async generate({ messages }) {
      return messages.some(({ role }) => role === "tool")
        ? { content: "done" }
        : { content: "", toolCalls: [{ id: "c1", name, arguments: args }] };
    },
  };
  const tools = new ToolRegistry();
  const shell = createBaselineBashTools().filter((tool) => tool.name === "shell");
  const read = createCorePersonalTools().filter((tool) => tool.name === "file_read");
  for (const tool of [...shell, ...read, ...(options.extra ?? [])]) tools.register(tool);
  const { reject } = options;
  const output = await new OmegaRuntime({
    providers: new ProviderRegistry().register(provider),
    tools,
    sandboxFactory: () =>
      new LocalSandbox({
        mode: "local",
        root,
        confineShell: "off",
        antiLeak:
          options.readOnlyPath === undefined
            ? { forbiddenPaths: [".git"] }
            : { readOnlyPaths: [options.readOnlyPath] },
      }),
    middleware: [
      createChatLifecycleHooksMiddleware({
        workspaceRoot: root,
        trusted: true,
        env: { ...process.env },
      }),
    ],
    approveTool: () =>
      reject === undefined ? { approved: true } : { approved: false, reason: reject },
    maxTurns: 3,
  }).run(
    {
      id: "a",
      name: "A",
      instructions: "x",
      model: provider.id,
      tools: tools.list().map((tool) => tool.name),
      sandbox: { mode: "local" },
    },
    { input: "go" },
    options.noCallLeft === true
      ? { toolCallBudget: { claim: () => ({ admitted: 0, remaining: 0 }) } }
      : {},
  );
  expect(output.toolResults).toHaveLength(1);
  expect(output.toolResults[0]!.ok).toBe(false);
  return output.toolResults[0]!;
}

const note = (result: ToolResult): string =>
  answerEvidence(`use the ${result.name} tool`, "answer", [result], []);
const RAN = "Tool ran but failed · no tool result";

describe("a command that ran before the sandbox objected", () => {
  it("is reported as having run, and its changes as staying", async () => {
    const root = await workspace();
    const result = await call(root, "shell", { command: "sh run.sh" });
    expect(await readFile(join(root, "made.txt"), "utf8")).toBe("made\n");
    const { output } = previewToolResult(result);
    expect(output).toContain(
      "Tool shell ran, and the sandbox then reported a protected path. [TUI-TOOL-014]",
    );
    expect(output).toContain("What the command changed stays.");
    expect(output).not.toMatch(/did not run|not run|nothing was changed|Nothing failed/iu);
    expect(note(result)).toBe(RAN);
  });

  it("says so too when the path was put back", async () => {
    const root = await workspace();
    await writeFile(join(root, "kept.txt"), "before\n");
    await writeFile(join(root, "run.sh"), "echo made > made.txt\necho changed > kept.txt\n");
    const result = await call(
      root,
      "shell",
      { command: "sh run.sh" },
      {
        readOnlyPath: "kept.txt",
      },
    );
    expect(await readFile(join(root, "kept.txt"), "utf8")).toBe("before\n");
    expect(existsSync(join(root, "made.txt"))).toBe(true);
    const { output } = previewToolResult(result);
    expect(output).toContain("[TUI-TOOL-014]");
    expect(output).toContain("That path was put back. Everything else the command changed stays.");
    expect(note(result)).toBe(RAN);
  });
});
