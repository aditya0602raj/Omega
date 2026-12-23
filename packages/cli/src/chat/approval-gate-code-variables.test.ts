/** Chat's gate asks about, and the web gate refuses, a line that looks harmless and starts something else by a variable; both read the real sandbox and the real rating. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { LocalSandbox, type ToolApprovalRequest } from "@omega/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createWebApprovalHandler } from "../web-approval-gate.js";
import { inspectBeforeApproval, makeChatApproveTool } from "./approval-gate.js";
import { asBuiltInCall } from "./built-in-request.test-helper.js";
import { chatSandboxPolicy } from "./sandbox-policy.js";
import type { ChatCommandIo, ChatConfirmRequest } from "./types.js";

let root: string;
let sandbox: LocalSandbox;
beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), "omega-gate-variables-"));
  sandbox = new LocalSandbox(chatSandboxPolicy(root));
  // whether this machine can confine the shell is not the question here
  Object.defineProperty(sandbox, "describeConfinement", { value: undefined });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const call = (toolName: string, args: ToolApprovalRequest["arguments"]): ToolApprovalRequest =>
  asBuiltInCall({
    id: "approval",
    callId: "call",
    toolName,
    reason: "on-risk",
    risk: "high",
    arguments: args,
  });

async function decide(request: ToolApprovalRequest) {
  const cards: ChatConfirmRequest[] = [];
  const io = {
    confirm: async (card: ChatConfirmRequest) => {
      cards.push(card);
      return false;
    },
    stdout: { write: () => true },
    env: {},
  } as unknown as ChatCommandIo;
  const trusted = () => true;
  const chat = makeChatApproveTool(
    io,
    true,
    sandbox,
    false,
    () => [],
    undefined,
    undefined,
    () => "default",
    undefined,
    trusted,
  );
  const web = createWebApprovalHandler({
    workspaceRoot: root,
    trustAllowsAutoApprovals: trusted,
    inspect: (each) => inspectBeforeApproval(sandbox, each),
  });
  return {
    chat: (await chat(request)).approved,
    asked: cards.length,
    web: (await web(request)).approved,
  };
}

describe("a line with a variable that decides what starts", () => {
  it.each([
    "PATH=.:$PATH git status",
    "git status; env PATH=. git status",
    "HOME=x git status",
    "export PATH=.:$PATH; git status",
    "export PATH=.:$PATH; npm test && git status",
    "export PATH=.:$PATH; npm test",
    "PATH=.:$PATH npm test",
  ])("is asked about in chat and refused in web: %s", async (command) => {
    expect(await decide(call("shell", { command }))).toEqual({ chat: false, asked: 1, web: false });
  });

  it("is asked about when the words of the command are given one by one", async () => {
    const request = call("terminal_exec", { command: "env", args: ["PATH=.", "git", "status"] });
    expect(await decide(request)).toEqual({ chat: false, asked: 1, web: false });
  });

  it.each([
    "git status",
    "PATH=$PATH:/usr/sbin git status",
    "HOME=x ls",
    "PATH=node_modules/.bin:$PATH eslint .",
    "HOME=x npm test",
    "NODE_PATH=src node app.js",
    "cd . && PYTHONPATH=. python3 -m pytest",
    "NO_COLOR=1 LANG=C git status",
  ])("runs without a question as before: %s", async (command) => {
    expect(await decide(call("shell", { command }))).toEqual({ chat: true, asked: 0, web: true });
  });
});
