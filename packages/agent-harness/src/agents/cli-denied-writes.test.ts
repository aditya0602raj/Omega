import { describe, it, expect, vi } from "vitest";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import * as createMod from "./create.js";
import { runOmegaAgentsCli } from "./cli.js";

describe("omega agents run default --approval deny visibility", () => {
  it("visibly reports denied file writes and exits non-zero instead of silent completed + exit 0", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "omega-agents-deny-"));
    let stderrOut = "";
    let stdoutOut = "";
    const errSpy = vi.spyOn(process.stderr, "write").mockImplementation(((chunk: unknown) => {
      stderrOut += String(chunk);
      return true;
    }) as never);
    const outSpy = vi.spyOn(process.stdout, "write").mockImplementation(((chunk: unknown) => {
      stdoutOut += String(chunk);
      return true;
    }) as never);
    const createSpy = vi.spyOn(createMod, "createOmegaAgent").mockImplementation(async (opts) => {
      return {
        sessionId: "sess-deny",
        async run() {
          const decision = await opts.approval?.(
            {
              id: "req-1",
              callId: "call-1",
              toolName: "file_write",
              arguments: { path: "hello.txt", content: "hi" },
              reason: "write file",
            } as never,
            { sessionId: "sess-deny", depth: 0 } as never,
          );
          expect(decision).toBe(false);
          return {
            status: "completed",
            output: "I could not write hello.txt because the tool call was denied.",
            capabilities: [],
            traceEvents: [],
          } as never;
        },
        async *stream() {},
        async close() {},
      } as never;
    });
    try {
      const code = await runOmegaAgentsCli([
        "run",
        "create hello.txt",
        "--model",
        "echo",
        "--workspace",
        dir,
      ]);
      expect(code).toBe(1);
      expect(existsSync(path.join(dir, "hello.txt"))).toBe(false);
      expect(stderrOut).toContain("omega-agents: denied");
      expect(stderrOut).toContain("file_write(hello.txt)");
      expect(stderrOut).toContain("--approval prompt");
      expect(stdoutOut.length).toBeGreaterThan(0);
    } finally {
      createSpy.mockRestore();
      errSpy.mockRestore();
      outSpy.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
