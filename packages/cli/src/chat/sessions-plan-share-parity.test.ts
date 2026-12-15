import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Message, RunOutput } from "@omega/core";
import { afterEach, describe, expect, it } from "vitest";
import { ChatSlashRegistry } from "../chat-slash-registry.js";
import { sessionsCommand } from "../sessions-command.js";
import { ensureChatWorktree } from "./worktree-launch.js";
import { createCdSlashCommand } from "./cd-surface.js";
import { createPlanSlashCommand } from "./plan-surface.js";
import { createShareSlashCommand } from "./share-surface.js";
import { createFeedbackSlashCommand } from "./feedback-surface.js";
import { createChatOperatorState } from "./operator-state.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function capture() {
  const chunks: string[] = [];
  return {
    io: {
      stdout: {
        write: (v: string) => {
          chunks.push(v);
          return true;
        },
      },
    },
    text: () => chunks.join(""),
  };
}

describe("Sessions, planning, worktree, /cd, and /share parity", () => {
  it("imports Claude Code and Codex transcripts via `omega sessions import` and lists them in `omega sessions dashboard`", async () => {
    const cwd = mkdtempSync(path.join(tmpdir(), "omega-sessions-import-"));
    dirs.push(cwd);

    const claudeFile = path.join(cwd, "claude-session.jsonl");
    writeFileSync(
      claudeFile,
      [
        JSON.stringify({
          type: "user",
          sessionId: "cc-101",
          message: { role: "user", content: "Fix the auth middleware" },
        }),
        JSON.stringify({
          type: "assistant",
          sessionId: "cc-101",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "Updated token validation." }],
          },
        }),
      ].join("\n") + "\n",
    );

    const codexFile = path.join(cwd, "codex-rollout.jsonl");
    writeFileSync(
      codexFile,
      [
        JSON.stringify({ type: "session_meta", payload: { id: "cx-202" } }),
        JSON.stringify({
          type: "response_item",
          payload: { role: "user", content: "Add retry jitter" },
        }),
        JSON.stringify({
          type: "response_item",
          payload: { role: "assistant", content: "Added bounded exponential backoff." },
        }),
      ].join("\n") + "\n",
    );

    const out1: string[] = [];
    expect(
      await sessionsCommand(["import", "--from", "claude-code", claudeFile, "--json"], {
        cwd,
        out: (s) => out1.push(s),
      }),
    ).toBe(0);
    expect(JSON.parse(out1.join(""))).toMatchObject({
      from: "claude-code",
      imported: [{ sessionId: "imported-claude-code-cc-101", turns: 2 }],
    });

    const out2: string[] = [];
    expect(
      await sessionsCommand(["import", "--from", "codex", codexFile, "--json"], {
        cwd,
        out: (s) => out2.push(s),
      }),
    ).toBe(0);
    expect(JSON.parse(out2.join(""))).toMatchObject({
      from: "codex",
      imported: [{ sessionId: "imported-codex-cx-202", turns: 2 }],
    });

    const out3: string[] = [];
    expect(await sessionsCommand(["dashboard", "--json"], { cwd, out: (s) => out3.push(s) })).toBe(
      0,
    );
    const dash = JSON.parse(out3.join("")) as {
      sessions: Array<{ sessionId: string; turns: number }>;
    };
    expect(dash.sessions.map((s) => s.sessionId).sort()).toEqual([
      "imported-claude-code-cc-101",
      "imported-codex-cx-202",
    ]);
  });

  it("creates and reuses an isolated git worktree for `omega chat --worktree <name>`", () => {
    const repo = mkdtempSync(path.join(tmpdir(), "omega-wt-"));
    dirs.push(repo);
    execFileSync("git", ["init"], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: repo });
    writeFileSync(path.join(repo, "README.md"), "# demo\n");
    execFileSync("git", ["add", "."], { cwd: repo });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repo, stdio: "ignore" });

    const created = ensureChatWorktree({ name: "feature-login", cwd: repo });
    expect(created.reused).toBe(false);
    expect(created.branch).toBe("omega/worktree/feature-login");
    expect(existsSync(path.join(created.worktreePath, "README.md"))).toBe(true);

    const reused = ensureChatWorktree({ name: "feature-login", cwd: repo });
    expect(reused.reused).toBe(true);
    expect(reused.worktreePath).toBe(created.worktreePath);
  });

  it("/cd switches working directory, re-runs trust check on new folder, and preserves history", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "omega-cd-"));
    dirs.push(root);
    const sub = path.join(root, "subproject");
    mkdirSync(sub);

    let cwd = root;
    const checked: string[] = [];
    const out = capture();
    const reg = new ChatSlashRegistry<undefined>();
    reg.register(
      createCdSlashCommand({
        io: out.io,
        json: true,
        getCwd: () => cwd,
        setCwd: (next) => {
          cwd = next;
        },
        recheckTrust: (dir) => {
          checked.push(dir);
          return { trustState: "ask", prompt: "Trust this new folder?" };
        },
        getHistoryCount: () => 6,
      }),
    );

    await reg.dispatch("/cd subproject", undefined);
    expect(cwd).toBe(sub);
    expect(checked).toEqual([sub]);
    expect(JSON.parse(out.text().trim())).toMatchObject({
      cd: { ok: true, cwd: sub, trustState: "ask", historyPreservedTurns: 6 },
    });
  });

  it("/cd without a session mover changes nothing and says how to start a chat in the target folder", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "omega-cd-fixed-"));
    dirs.push(root);
    const sub = path.join(root, "subproject");
    mkdirSync(sub);
    const checked: string[] = [];
    const out = capture();
    const reg = new ChatSlashRegistry<undefined>();
    reg.register(
      createCdSlashCommand({
        io: out.io,
        json: true,
        getCwd: () => root,
        recheckTrust: (dir) => {
          checked.push(dir);
          return { trustState: "trusted" };
        },
      }),
    );

    await reg.dispatch("/cd subproject", undefined);
    expect(checked).toEqual([sub]);
    expect(JSON.parse(out.text().trim())).toMatchObject({
      cd: {
        ok: false,
        changed: false,
        error: "session_folder_fixed",
        cwd: root,
        target: sub,
        trustState: "trusted",
        hint: `a chat's folder is fixed: start omega chat --workspace ${sub}`,
      },
    });
  });

  it("/plan persists editable .omega/plans/<id>.md, saves full plan in transcript, supports --effort, and edits in $EDITOR before resuming", async () => {
    const ws = mkdtempSync(path.join(tmpdir(), "omega-plan-"));
    dirs.push(ws);
    const history: Message[] = [];
    const promptsSeen: string[] = [];
    const executedSteps: string[] = [];
    const out = capture();

    const reg = new ChatSlashRegistry<undefined>();
    reg.register(
      createPlanSlashCommand({
        io: out.io,
        json: true,
        workspaceRoot: ws,
        getHistory: () => history,
        runModel: async (prompt) => {
          promptsSeen.push(prompt);
          if (prompt.includes("Execute ONLY")) {
            executedSteps.push(prompt);
            return { content: "step executed ok", toolCalls: [] } as unknown as RunOutput;
          }
          return {
            content: JSON.stringify({
              kind: "omega-chat-plan/v0",
              goal: "Update fruit list",
              steps: [
                {
                  id: 1,
                  title: "Add apple",
                  intent: "Write apple to fruit.txt",
                  risk: "low",
                  reversible: true,
                  reversibility: "remove appended line",
                  preview: "echo apple >> fruit.txt",
                },
                {
                  id: 2,
                  title: "Add banana",
                  intent: "Write banana to fruit.txt",
                  risk: "low",
                  reversible: true,
                  reversibility: "remove appended line",
                  preview: "echo banana >> fruit.txt",
                },
              ],
            }),
            toolCalls: [],
          } as unknown as RunOutput;
        },
        confirmStep: async () => "approved",
        persistTranscript: async () => undefined,
        openInEditor: async (filePath) => {
          const before = readFileSync(filePath, "utf8");
          writeFileSync(filePath, before.replace("Add banana", "Add mango"), "utf8");
        },
      }),
    );

    // 1. Draft plan with --effort high (saves .omega/plans/<id>.md + full plan in transcript)
    await reg.dispatch("/plan Update fruit list --effort high --draft --json", undefined);
    expect(promptsSeen[0]).toContain("Planning effort: high");
    const draftLine = JSON.parse(out.text().trim().split("\n")[0]!) as {
      plan: { id: string; file: string };
    };
    expect(draftLine.plan.file).toContain(".omega/plans/");
    expect(existsSync(path.join(ws, draftLine.plan.file))).toBe(true);
    // Full plan (both steps + previews) persisted into transcript!
    expect(
      history.some(
        (m) =>
          typeof m.content === "string" &&
          m.content.includes("Add apple") &&
          m.content.includes("Add banana"),
      ),
    ).toBe(true);

    // 2. Edit in $EDITOR before approving
    await reg.dispatch(`/plan edit ${draftLine.plan.id} --json`, undefined);
    expect(readFileSync(path.join(ws, draftLine.plan.file), "utf8")).toContain("Add mango");

    // 3. Resume runs the edited plan steps!
    await reg.dispatch(`/plan resume ${draftLine.plan.id} --json`, undefined);
    expect(executedSteps.some((s) => s.includes("Add mango"))).toBe(true);
  });

  it("/share creates & revokes a redacted read-only link + HTML page separately from /feedback", async () => {
    const ws = mkdtempSync(path.join(tmpdir(), "omega-share-"));
    dirs.push(ws);
    const history: Message[] = [
      { role: "user", content: `My key is ${"sk-" + "testkey000000000000"}` },
      { role: "assistant", content: "I will never echo that key." },
    ];
    const out = capture();
    const reg = new ChatSlashRegistry<undefined>();
    reg.register(
      createShareSlashCommand({
        io: out.io,
        json: true,
        workspaceRoot: ws,
        getHistory: () => history,
        sessionId: "sess-42",
      }),
    );
    reg.register(
      createFeedbackSlashCommand({
        io: out.io,
        json: true,
        state: createChatOperatorState(undefined),
      }),
    );

    await reg.dispatch("/share --json", undefined);
    const created = JSON.parse(out.text().trim().split("\n")[0]!) as {
      share: {
        record: {
          id: string;
          url: string;
          redactedFields: number;
          htmlFile: string;
          jsonFile: string;
        };
      };
    };
    expect(created.share.record.url).toContain(created.share.record.id);
    expect(created.share.record.redactedFields).toBeGreaterThanOrEqual(1);
    const htmlContent = readFileSync(path.join(ws, created.share.record.htmlFile), "utf8");
    expect(htmlContent).toContain("[REDACTED]");
    expect(htmlContent).not.toContain("sk-" + "testkey000000000000");

    await reg.dispatch(`/share revoke ${created.share.record.id} --json`, undefined);
    expect(existsSync(path.join(ws, created.share.record.jsonFile))).toBe(false);
    expect(existsSync(path.join(ws, created.share.record.htmlFile))).toBe(false);
  });

  it("/share never prints a link nothing serves: the default link is the local page, a base URL is labelled operator-hosted", async () => {
    const ws = mkdtempSync(path.join(tmpdir(), "omega-share-link-"));
    dirs.push(ws);
    const history: Message[] = [{ role: "user", content: "hello" }];
    const local = capture();
    const localReg = new ChatSlashRegistry<undefined>();
    localReg.register(
      createShareSlashCommand({
        io: local.io,
        json: false,
        workspaceRoot: ws,
        getHistory: () => history,
        env: {},
      }),
    );
    await localReg.dispatch("/share", undefined);
    expect(local.text()).not.toContain("omega://share");
    expect(local.text()).toContain("nothing was uploaded");
    const pageUrl = /page: (file:\/\/\S+)/.exec(local.text())?.[1];
    expect(pageUrl).toBeDefined();
    expect(existsSync(fileURLToPath(pageUrl!))).toBe(true);

    const hosted = capture();
    const hostedReg = new ChatSlashRegistry<undefined>();
    hostedReg.register(
      createShareSlashCommand({
        io: hosted.io,
        json: true,
        workspaceRoot: ws,
        getHistory: () => history,
        env: { OMEGA_SHARE_BASE_URL: "https://shares.example.test/" },
      }),
    );
    await hostedReg.dispatch("/share", undefined);
    const record = (
      JSON.parse(hosted.text().trim()) as {
        share: { record: { id: string; url: string; hosted: boolean } };
      }
    ).share.record;
    expect(record).toMatchObject({ hosted: true, url: `https://shares.example.test/${record.id}` });
  });
});
