import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import type { ModelProvider } from "@omega/core";
import { fullHelpText } from "./cli-main.js";
import { formatSocietyRun, type SocietyRunReport } from "./society-run-command.js";
import { runSocietyChatTurn } from "./society/society-turn.js";
import { formatAgentsStatus } from "./chat/status-formatters.js";
import { loadWorkspaceSubagents } from "./chat/workspace-subagents.js";
import { recordDirectoryTrustDecision } from "./chat/directory-trust.js";
import { computeReviewDiff, parseReviewScope } from "./chat/git-diff.js";
import { createWorkspaceTuiController } from "./chat/tui/workspace-controller.js";
import { buildQuickHelp } from "./chat/tui/components/QuickHelp.js";
import { resolveTuiKeymap } from "./chat/tui/keymap.js";
import { createHelpSlashCommand } from "./chat/help-surface.js";
import { allSlashCommandEntries } from "./chat/tui/slash.js";

describe("Hosted command family marking in omega help --all", () => {
  it("clearly marks hosted Future AGI service command families and notes fleet studio local mode", () => {
    const help = fullHelpText();
    expect(help).toContain("[hosted Future AGI service]");
    expect(help).toMatch(/omega realtime [^\n]*\[hosted Future AGI service\]/);
    expect(help).toMatch(/omega subscribe [^\n]*\[hosted Future AGI service\]/);
    expect(help).toMatch(/omega credits [^\n]*\[hosted Future AGI service\]/);
    expect(help).toMatch(/omega hub [^\n]*\[hosted Future AGI service\]/);
    expect(help).toContain("fleet studio mode works locally against omega serve");
  });
});

describe("Society fixed-route wall-clock timeout partial output & failed member reasons", () => {
  it("preserves partial member outputs on fixed-route deadline and formats failed member reasons", async () => {
    const report: SocietyRunReport = {
      route: "fixed",
      goal: "Five-bullet plan",
      model: "fixture:slow",
      members: [
        { id: "m1", role: "Researcher", nodeId: "root", status: "done" },
        {
          id: "m2",
          role: "Writer",
          nodeId: "root",
          status: "failed",
          reason: "maxWallClockMs:18000",
        },
      ],
      roles: ["Researcher", "Writer"],
      result:
        "I stopped before completing the answer: the fixed society reached its total wall-clock limit (maxWallClockMs:18000).\n\nPartial results completed before the time limit:\n- Researcher (m1): Bullet 1 and 2 drafted.",
      deliverable: false,
      usage: { inputTokens: 100, outputTokens: 50 },
      terminatedBy: "time limit (18 s)",
    };
    const formatted = formatSocietyRun(report);
    expect(formatted).toContain("failed (maxWallClockMs:18000)");
    expect(formatted).toContain("Partial results completed before the time limit");
    expect(formatted).toContain("Bullet 1 and 2 drafted");

    // Live runSocietyChatTurn deadline capture test: member 1 finishes quickly, synthesis hangs past wall clock
    let calls = 0;
    const provider: ModelProvider = {
      id: "fixture-timeout",
      supports: ["text"],
      async generate(req) {
        calls += 1;
        const prompt = req.messages.map((m) => String(m.content)).join(" ");
        if (calls === 1 && /plan|team|lane/i.test(prompt)) {
          return {
            content: JSON.stringify({ lanes: [{ role: "Analyst", task: "Draft bullet 1" }] }),
            usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
          };
        }
        if (calls <= 2) {
          return {
            content: "Completed partial draft from Analyst.",
            usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
          };
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
        return { content: "too late", usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } };
      },
    };
    const res = await runSocietyChatTurn({
      text: "Summarize release readiness",
      provider,
      maxWallClockMs: 120,
    });
    expect(res.deliverable).toBe(false);
    expect(res.text).toContain("maxWallClockMs:120");
  });
});

describe("TUI/CLI UX polish regressions (roster tools, unborn HEAD diff, remote probe)", () => {
  it("shows real tools for read-only custom agents in /agents roster instead of all tools", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "omega-custom-agent-"));
    try {
      const agentsDir = path.join(dir, ".omega", "agents");
      mkdirSync(agentsDir, { recursive: true });
      writeFileSync(
        path.join(agentsDir, "reader.json"),
        JSON.stringify({
          id: "reader",
          name: "Code Reader",
          model: "echo",
          instructions: "Read files",
          tools: ["file_read", "grep"],
        }),
        "utf8",
      );
      const omegaHome = mkdtempSync(path.join(os.tmpdir(), "omega-home-trust-"));
      const testEnv = { ...process.env, OMEGA_HOME: omegaHome };
      recordDirectoryTrustDecision({
        workspaceRoot: dir,
        decision: "trusted",
        sessionId: "test-trusted",
        env: testEnv,
      });
      const custom = loadWorkspaceSubagents(dir, { env: testEnv });
      rmSync(omegaHome, { recursive: true, force: true });
      expect(custom).toHaveLength(1);
      expect(custom[0]?.scope).toBe("read-only");
      expect(custom[0]?.toolNames).toEqual(["file_read", "grep"]);

      const textOut = formatAgentsStatus({
        json: false,
        mainAgentId: "omega-chat",
        model: "echo",
        delegateToolEnabled: true,
        manualSubagents: custom,
        backgroundTasks: [],
      });
      expect(textOut).toContain("tools: file_read, grep");
      expect(textOut).not.toMatch(/reader\s+all\b/);

      const jsonOut = JSON.parse(
        formatAgentsStatus({
          json: true,
          mainAgentId: "omega-chat",
          model: "echo",
          delegateToolEnabled: true,
          manualSubagents: custom,
          backgroundTasks: [],
        }),
      ) as { agents: { roster: Array<{ id: string; scope: string; tools?: string[] }> } };
      expect(jsonOut.agents.roster[0]?.scope).toBe("read-only");
      expect(jsonOut.agents.roster[0]?.tools).toEqual(["file_read", "grep"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("computes a working diff in a newly initialized Git repo with unborn HEAD and preserves scope with --json", async () => {
    const scope = parseReviewScope("--staged --json focus");
    expect(scope.mode).toBe("staged");
    expect(scope.rest).toBe("focus");

    const dir = mkdtempSync(path.join(os.tmpdir(), "omega-unborn-head-"));
    try {
      execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" });
      writeFileSync(path.join(dir, "hello.txt"), "hello world\n", "utf8");
      execFileSync("git", ["add", "hello.txt"], { cwd: dir, stdio: "ignore" });
      const res = await computeReviewDiff(dir, { mode: "uncommitted", rest: "" });
      expect(res.ok).toBe(true);
      expect(res.diff).toContain("hello world");
      expect(res.stat?.files).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("probes remote session list before reporting remote workspace ready and reports unavailable on failure", async () => {
    const statuses: string[] = [];
    const errors: string[] = [];
    const controller = createWorkspaceTuiController({
      baseUrl: "http://127.0.0.1:1",
      token: "test-token",
      fetch: (async () => new Response("server down", { status: 503 })) as typeof fetch,
    } as never);
    controller.start({
      onStatus: (s: { statusLabel?: string }) => {
        if (s.statusLabel) statuses.push(s.statusLabel);
      },
      onMessage: (m: { role: string; text: string }) => {
        if (m.role === "system" || m.role === "error") errors.push(m.text);
      },
      onStreamDelta: () => {},
      onStreamEnd: () => {},
      onToolStart: () => {},
      onToolEnd: () => {},
    } as never);
    await new Promise((r) => setTimeout(r, 30));
    controller.stop();
    expect(statuses).not.toContain("remote workspace ready");
    expect(statuses).toContain("remote workspace unavailable");
    expect(errors.length).toBeGreaterThan(0);
  });
});

describe("Help consistency: QuickHelp keymap rebind, /help image, and slash registry parity", () => {
  it("reflects rebound keys in QuickHelp when keymap overrides palette and history-search", () => {
    const km = resolveTuiKeymap({ palette: "alt+p", "history-search": "alt+r" });
    expect(km.ok).toBe(true);
    if (!km.ok) return;
    const sheet = buildQuickHelp({
      mode: "idle",
      history: [],
      commands: [{ name: "/compact", summary: "compact context" }],
      keymap: km.keymap,
    });
    const keyStrings = sheet.keys.map((k) => k.keys).join(" | ");
    expect(keyStrings).toMatch(/P/i);
    expect(keyStrings).toMatch(/R/i);
    expect(keyStrings).not.toContain("⌃P");
  });

  it("answers /help image with @<path> and Ctrl+V guidance", () => {
    let out = "";
    const helpCmd = createHelpSlashCommand({
      io: {
        stdout: {
          write: (s: string) => {
            out += s;
            return true;
          },
        } as unknown as NodeJS.WritableStream,
        stdin: process.stdin,
      },
      json: false,
      getPalette: () => [
        { name: "/help", aliases: [], summary: "show help", acceptsArgs: true, source: "builtin" },
      ],
    });
    helpCmd.run("/help image", undefined as never);
    expect(out).toContain("@<path>");
    expect(out).toContain("Ctrl+V");
  });

  it("includes every registered TUI slash command in allSlashCommandEntries without empty summaries", async () => {
    const entries = await allSlashCommandEntries();
    expect(entries.length).toBeGreaterThan(20);
    const names = new Set(entries.map((e) => e.name));
    for (const coreCmd of [
      "/help",
      "/clear",
      "/compact",
      "/model",
      "/theme",
      "/diff",
      "/undo",
      "/rewind",
      "/agents",
      "/keymap",
    ]) {
      expect(names.has(coreCmd), `Expected ${coreCmd} in TUI slash registry`).toBe(true);
    }
    for (const entry of entries) {
      expect(entry.name.trim().length).toBeGreaterThan(0);
      expect(entry.summary.trim().length).toBeGreaterThan(0);
    }
  });
});
