import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { LocalSandbox } from "@omega/core";
import {
  makeChatApproveTool,
  sandboxEnforcesMountConfinement,
  sandboxEnforcesShellConfinement,
} from "./approval-gate.js";
import { asBuiltInCall } from "./built-in-request.test-helper.js";
import { createEditHistorySlashCommands } from "./edit-history-surface.js";

function fakeLinuxSandbox(shell: {
  readonly requested: "auto" | "required" | "off";
  readonly writeConfinement: "enforced" | "unenforced";
  readonly mountEnforced?: boolean;
}): LocalSandbox {
  return {
    root: "/tmp/fake-ws",
    describeConfinement: () => ({
      protocol: "omega-sandbox-confinement/v1",
      sandboxMode: "local",
      root: "/tmp/fake-ws",
      fileTools: {
        pathConfinement: "enforced",
        writableRoots: ["/tmp/fake-ws"],
        readRoots: ["/tmp/fake-ws"],
      },
      shell: {
        requested: shell.requested,
        mechanism: shell.writeConfinement === "enforced" ? "linux-landlock" : "none",
        writeConfinement: shell.writeConfinement,
        writableRoots: shell.writeConfinement === "enforced" ? ["/tmp/fake-ws"] : [],
        readConfinement: "unenforced",
        policyEnforcement:
          shell.writeConfinement === "enforced" ? "kernel-and-text-guard" : "text-guard-only",
        ...(shell.mountEnforced !== undefined
          ? {
              mountNamespace: {
                enforced: shell.mountEnforced,
                readOnlyPaths: [],
                hiddenPaths: [],
                skipped: [],
              },
            }
          : {}),
        warnings: [],
      },
      network: {
        requested: "full",
        mechanism: "none",
        enforcement: "unrestricted",
        summary: "network: full",
      },
      summary: "test",
    }),
    inspectCommand: async () => ({ refusal: undefined, unresolved: [] }),
  } as unknown as LocalSandbox;
}

describe("shell confinement auto-approval gate and /redo rewind restore", () => {
  const dirs: string[] = [];
  afterEach(() => {
    while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
  });

  it("withholds unprompted auto-run when Linux shell confinement is unenforceable and escalates scripts when mount confinement is off", async () => {
    const unconfined = fakeLinuxSandbox({
      requested: "auto",
      writeConfinement: "unenforced",
      mountEnforced: false,
    });
    const landlockOnly = fakeLinuxSandbox({
      requested: "auto",
      writeConfinement: "enforced",
      mountEnforced: false,
    });
    const fullyConfined = fakeLinuxSandbox({
      requested: "auto",
      writeConfinement: "enforced",
      mountEnforced: true,
    });

    if (process.platform === "linux") {
      expect(sandboxEnforcesShellConfinement(unconfined)).toBe(false);
      expect(sandboxEnforcesShellConfinement(landlockOnly)).toBe(true);
      expect(sandboxEnforcesMountConfinement(landlockOnly)).toBe(false);
      expect(sandboxEnforcesMountConfinement(fullyConfined)).toBe(true);
    }

    const prompts: string[] = [];
    const makeGate = (sb: LocalSandbox) =>
      makeChatApproveTool(
        {
          stdout: { write: () => true },
          confirm: async (req) => {
            prompts.push(`${req.command}:${req.factor ?? ""}`);
            return false;
          },
        },
        true,
        sb,
        false,
        () => [],
        undefined,
        undefined,
        () => "default",
        () => [],
        () => true,
      );

    if (process.platform === "linux") {
      // 1. Completely unconfined Linux: even benign "cat lane.txt" prompts
      prompts.length = 0;
      const r1 = await makeGate(unconfined)(
        asBuiltInCall({
          id: "approval-terminal_exec",
          callId: "call-terminal_exec",
          toolName: "terminal_exec" as never,
          arguments: { command: "cat", args: ["lane.txt"] },
          reason: "test approval",
        }),
      );
      expect(r1.approved).toBe(false);
      expect(prompts.length).toBe(1);

      // 2. Stock Ubuntu 24.04 (Landlock enforced, mountNamespace unavailable): "python3 check.py" MUST prompt!
      prompts.length = 0;
      const r2 = await makeGate(landlockOnly)(
        asBuiltInCall({
          id: "approval-terminal_exec",
          callId: "call-terminal_exec",
          toolName: "terminal_exec" as never,
          arguments: { command: "python3", args: ["check.py"] },
          reason: "test approval",
        }),
      );
      expect(r2.approved).toBe(false);
      expect(prompts[0]).toContain("unconfined_script_execution");

      // 3. Fully confined Linux (Landlock + mountNamespace): low-risk "python3 check.py" auto-runs in trusted dir
      prompts.length = 0;
      const r3 = await makeGate(fullyConfined)(
        asBuiltInCall({
          id: "approval-terminal_exec",
          callId: "call-terminal_exec",
          toolName: "terminal_exec" as never,
          arguments: { command: "python3", args: ["check.py"] },
          reason: "test approval",
        }),
      );
      expect(r3.approved).toBe(true);
      expect(prompts.length).toBe(0);
    }
  });

  it("invokes redoRewindRestore from /redo when the edit redo stack is empty", async () => {
    const out: string[] = [];
    let called = 0;
    const cmds = createEditHistorySlashCommands({
      io: { stdout: { write: (s: string) => (out.push(s), true) } },
      json: false,
      sandbox: {
        writeFile: async () => undefined,
        deleteFile: async () => undefined,
      },
      undoStack: [],
      redoStack: [],
      redoRewindRestore: async () => {
        called += 1;
        return { restored: true, summary: "palette.txt" };
      },
    });
    const redo = cmds.find((c) => c.name === "/redo")!;
    await redo.run("/redo", {} as never);
    expect(called).toBe(1);
    expect(out.join("")).toContain("palette.txt");
  });
});
