import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { LocalSandbox, type ToolApprovalRequest } from "@omega/core";
import { makeChatApproveTool, outsideWorkspacePathForCommand } from "./approval-gate.js";
import { collectWorkspaceDiffStats, extractChangedFilesFromToolResults } from "./verify-tree.js";
import type { ChatCommandIo, ChatConfirmRequest } from "../chat-command.js";

function makeIo(workspace: string, onConfirm: (req: ChatConfirmRequest) => boolean): ChatCommandIo {
  return {
    stdin: process.stdin,
    stdout: { write: () => true } as unknown as NodeJS.WritableStream,
    workspace,
    confirm: async (req) => onConfirm(req),
  };
}

describe("Shell path candidate tokenizer and filter edge cases", () => {
  it("flags real outside-workspace paths even when numeric args, attached awk -f, or path globs/vars appear", () => {
    const ws = mkdtempSync(path.join(os.tmpdir(), "omega-shell-paths-"));
    try {
      const sandbox = new LocalSandbox({ mode: "local", root: ws });
      const io = { workspace: ws };
      const check = (command: string) =>
        outsideWorkspacePathForCommand(
          { toolName: "shell", arguments: { command } } as unknown as ToolApprovalRequest,
          sandbox as never,
          io as never,
        );
      const mustFlag = [
        "grep 404 /var/log/nginx/access.log",
        "grep -C 2 error /var/log/syslog",
        "grep -m 1 root /etc/passwd",
        "awk 1 /etc/passwd",
        "awk -fprog /etc/passwd",
        "cat /home/$USER/notes.txt",
        "cat /etc/*/passwd",
      ];
      for (const command of mustFlag) {
        expect(check(command), `Expected outside-workspace path hit for: ${command}`).toBeDefined();
      }
      // Real fd redirect still skipped without flagging workspace-local paths
      expect(check("grep -n '/api/v1' app.ts 2>/dev/null")).toBeUndefined();
      // Quoted regexes remain unflagged
      expect(check("sed -n '/^class numeric_range/,/^def /p' test.py")).toBeUndefined();
      expect(check("awk '/def test_/ {print NR}' test.py")).toBeUndefined();
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });
});

describe("Verify-tree array commandLine and non-Git line diff stats", () => {
  it("extracts shell-written paths from array evidence.commandLine produced by bash and personal tools", () => {
    const ws = "/tmp/ws-verify";
    const files = extractChangedFilesFromToolResults(
      [
        {
          id: "t1",
          name: "bash",
          ok: true,
          content: {
            exitCode: 0,
            evidence: {
              commandLine: [
                "bash",
                "-lc",
                "cat <<'EOF' > app.py\nprint(1)\nEOF\necho hi > notes.txt",
              ],
            },
          },
        },
        {
          id: "t2",
          name: "terminal_exec",
          ok: true,
          content: {
            exitCode: 0,
            evidence: {
              commandLine: ["sh", "-c", "printf ok > sub/out.txt"],
            },
          },
        },
      ],
      ws,
    );
    expect(files).toEqual(["app.py", "notes.txt", "sub/out.txt"]);
  });

  it("computes exact before/after line diff counts in a non-Git workspace", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "omega-nongit-diff-"));
    try {
      const target = path.join(dir, "calc.js");
      writeFileSync(target, "line1\nline2-edited\nline3\nline4-added\n", "utf8");
      const beforeMap = new Map<string, string | null>([["calc.js", "line1\nline2-old\nline3\n"]]);
      const stats = await collectWorkspaceDiffStats(dir, ["calc.js"], beforeMap);
      expect(stats).toHaveLength(1);
      expect(stats[0]).toEqual({ path: "calc.js", added: 2, removed: 1, deleted: false });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("MCP read-only server session grant", () => {
  it("reuses a session grant across read-only tools on the same MCP server while still prompting for destructive tools", async () => {
    const ws = mkdtempSync(path.join(os.tmpdir(), "omega-mcp-grant-"));
    try {
      const sandbox = new LocalSandbox({ mode: "local", root: ws });
      let prompts = 0;
      const gate = makeChatApproveTool(
        makeIo(ws, (req) => {
          prompts += 1;
          req.onApprovalScope?.("session");
          return true;
        }),
        true,
        sandbox,
        false,
        () => [],
        undefined,
        undefined,
        undefined,
        undefined,
        () => false,
      );
      const first = await gate({
        id: "apr-1",
        callId: "c-1",
        reason: "mcp read",
        toolName: "mcp__docs__read_page",
        arguments: { slug: "intro" },
        annotations: {
          provenance: { kind: "mcp", source: "docs" },
          readOnly: true,
          openWorld: false,
        } as never,
      });
      expect(first.approved).toBe(true);
      expect(prompts).toBe(1);

      const second = await gate({
        id: "apr-2",
        callId: "c-2",
        reason: "mcp list",
        toolName: "mcp__docs__list_pages",
        arguments: {},
        annotations: {
          provenance: { kind: "mcp", source: "docs" },
          readOnly: true,
          openWorld: false,
        } as never,
      });
      expect(second.approved).toBe(true);
      expect(prompts).toBe(1);

      const destructive = await gate({
        id: "apr-3",
        callId: "c-3",
        reason: "mcp delete",
        toolName: "mcp__docs__delete_page",
        arguments: { slug: "intro" },
        annotations: {
          provenance: { kind: "mcp", source: "docs" },
          readOnly: false,
          destructive: true,
          openWorld: false,
        } as never,
      });
      expect(destructive.approved).toBe(true);
      expect(prompts).toBe(2);
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });
});
