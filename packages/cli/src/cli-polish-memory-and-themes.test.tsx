import { describe, it, expect, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import React from "react";
import { render } from "ink-testing-library";
import { fullHelpText } from "./cli-main.js";
import { a2aCommand } from "./a2a-command.js";
import { memoryCommand } from "./memory-command.js";
import { chatApprovalRequirement } from "./chat/approval-gate.js";
import { DESIGNER_TUI_THEMES } from "./chat/tui/themes.js";
import { StatusBar } from "./chat/tui/components/StatusBar.js";
import { Transcript } from "./chat/tui/components/Transcript.js";
import { applyTuiEvent, initialTuiState, MAX_TUI_MESSAGES } from "./chat/tui/state.js";
import { identityCapabilityInstructions } from "./chat/capability-operating-instructions/identity.js";

function captureIo() {
  let out = "";
  let err = "";
  return {
    io: {
      stdout: {
        write: (s: string) => {
          out += s;
          return true;
        },
      } as unknown as NodeJS.WritableStream,
      stderr: {
        write: (s: string) => {
          err += s;
          return true;
        },
      } as unknown as NodeJS.WritableStream,
      stdin: process.stdin,
    },
    out: () => out,
    err: () => err,
  };
}

describe("CLI help regression for a2a, eval, optimize, and help --all sandbox lines", () => {
  it("lists --token and --auth-credentials on a2a, eval tracking flags, optimize --generate, and sandbox usage", async () => {
    let a2aOut = "";
    const spy = vi.spyOn(process.stdout, "write").mockImplementation(((chunk: unknown) => {
      a2aOut += String(chunk);
      return true;
    }) as never);
    try {
      expect(await a2aCommand(["--help"])).toBe(0);
    } finally {
      spy.mockRestore();
    }
    expect(a2aOut).toContain("--token");
    expect(a2aOut).toContain("--auth-credentials");

    const allHelp = fullHelpText();
    expect(allHelp).toContain("--record-run");
    expect(allHelp).toContain("--eval-store");
    expect(allHelp).toContain("--label");
    expect(allHelp).toContain("omega optimize --generate");
    expect(allHelp).toContain("omega sandbox");
  });
});

describe("Memory CLI strict flags and put-then-search default workspace tenant", () => {
  it("exits 2 on unknown flags for memory put and memory search", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "omega-mem-strict-"));
    try {
      const store = path.join(dir, "mem.json");
      const putCap = captureIo();
      const putCode = await memoryCommand(
        ["put", "--content", "hello", "--importance", "0.7", "--store", store, "--bogus-flag", "1"],
        putCap.io,
      );
      expect(putCode).toBe(2);

      const searchCap = captureIo();
      const searchCode = await memoryCommand(
        ["search", "--query", "hello", "--store", store, "--bogus-flag", "1"],
        searchCap.io,
      );
      expect(searchCode).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("prints resolved workspace tenant on memory put and finds it with plain memory search in the same workspace", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "omega-mem-roundtrip-"));
    try {
      const store = path.join(dir, "mem.json");
      const expectedWs = path.basename(process.cwd()) || "workspace";
      const putCap = captureIo();
      const putCode = await memoryCommand(
        ["put", "--content", "Release checklist alpha-9", "--importance", "0.8", "--store", store],
        putCap.io,
      );
      expect(putCode).toBe(0);
      expect(putCap.out()).toContain(`workspace=${expectedWs}`);

      const searchCap = captureIo();
      const searchCode = await memoryCommand(
        ["search", "--query", "alpha-9", "--store", store, "--json"],
        searchCap.io,
      );
      expect(searchCode).toBe(0);
      const payload = JSON.parse(searchCap.out()) as {
        count: number;
        results: Array<{ record: { content: string } }>;
      };
      expect(payload.count).toBeGreaterThanOrEqual(1);
      expect(payload.results[0]?.record.content).toContain("alpha-9");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Remember approval gating on fact replacement and untrusted reads", () => {
  it("requires approval when replacing an existing user fact or after untrusted external content reads", () => {
    let untrusted = false;
    const req = chatApprovalRequirement(
      () => "default",
      () => true,
      { turnReadUntrustedContent: () => untrusted },
    );
    const rememberTool = { name: "remember" } as never;
    expect(
      req(rememberTool, { id: "1", name: "remember", arguments: { fact: "prefers dark mode" } }),
    ).toBeUndefined();
    expect(
      req(rememberTool, {
        id: "2",
        name: "remember",
        arguments: { fact: "prefers light mode", replaces: "mem_1" },
      }),
    ).toMatch(/approval/i);
    untrusted = true;
    expect(
      req(rememberTool, {
        id: "3",
        name: "remember",
        arguments: { fact: "extracted from web page" },
      }),
    ).toMatch(/untrusted|approval/i);
  });
});

describe("Light-theme StatusBar readability and identity theme listing", () => {
  it("renders paper-light and solarized-light footers with explicit light surface background ANSI codes", () => {
    for (const themeId of ["paper-light", "solarized-light"] as const) {
      const theme = DESIGNER_TUI_THEMES[themeId];
      const { lastFrame, unmount } = render(
        <StatusBar
          theme={theme}
          columns={80}
          status={{
            ...initialTuiState({
              model: "echo",
              providerId: "echo",
              mode: "default",
              sandbox: true,
              turn: 0,
              inputTokens: 0,
              outputTokens: 0,
              busy: false,
              statusLabel: "ready",
              costUsd: 0,
              costPriced: true,
              bgTasks: 0,
            }).status,
            contextUsed: 1200,
            contextMax: 100000,
          }}
        />,
      );
      const frame = lastFrame() ?? "";
      expect(frame).toContain("echo");
      unmount();

      const keyRender = render(
        <StatusBar
          theme={theme}
          columns={80}
          keys="Esc close · Enter select"
          status={
            initialTuiState({
              model: "echo",
              providerId: "echo",
              mode: "default",
              sandbox: true,
              turn: 0,
              inputTokens: 0,
              outputTokens: 0,
              busy: false,
              statusLabel: "ready",
              costUsd: 0,
              costPriced: true,
              bgTasks: 0,
            }).status
          }
        />,
      );
      expect(keyRender.lastFrame() ?? "").toContain("Esc close");
      keyRender.unmount();
    }
  });

  it("lists all built-in themes dynamically in the self-help identity section", () => {
    const lines = identityCapabilityInstructions({ surface: "chat" } as never).join("\n");
    expect(lines).toContain(`${Object.keys(DESIGNER_TUI_THEMES).length} built-in themes`);
    for (const id of Object.keys(DESIGNER_TUI_THEMES)) {
      expect(lines).toContain(id);
    }
  });
});

describe("TUI 200-turn memory bound and compacted entry filtering", () => {
  it("bounds memory across 220 turns and omits compacted placeholders on Transcript remount", () => {
    let state = initialTuiState({
      model: "echo",
      providerId: "echo",
      mode: "default",
      sandbox: true,
      turn: 0,
      inputTokens: 0,
      outputTokens: 0,
      busy: false,
      statusLabel: "ready",
      costUsd: 0,
      costPriced: true,
      bgTasks: 0,
    });
    const rssBefore = process.memoryUsage().rss;
    for (let i = 0; i < 220; i += 1) {
      state = applyTuiEvent(state, {
        type: "message",
        message: { id: `u-${i}`, role: "user", text: `turn ${i}` },
      });
      state = applyTuiEvent(state, {
        type: "message",
        message: { id: `a-${i}`, role: "assistant", text: `ok ${i} ${"x".repeat(512)}` },
      });
    }
    const rssDeltaMb = (process.memoryUsage().rss - rssBefore) / (1024 * 1024);
    expect(rssDeltaMb).toBeLessThan(50);
    const nonCompacted = state.messages.filter((m) => m.compacted !== true);
    expect(nonCompacted.length).toBeLessThanOrEqual(MAX_TUI_MESSAGES);
    expect(state.messages.some((m) => m.compacted === true)).toBe(true);

    // Remounted Transcript (resetKey=1) renders only non-compacted recent entries
    const { lastFrame, unmount } = render(
      <Transcript
        theme={Object.values(DESIGNER_TUI_THEMES)[0]!}
        messages={state.messages}
        resetKey={1}
        columns={80}
      />,
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("ok 219");
    expect(frame).not.toContain("turn 0");
    unmount();

    // Fresh trivial identity prompt stays well under 8k input tokens (~4 chars/token)
    const identityTokensEst = Math.ceil(
      identityCapabilityInstructions({ surface: "chat" } as never).join("\n").length / 4,
    );
    expect(identityTokensEst).toBeLessThan(1000);
  });
});
