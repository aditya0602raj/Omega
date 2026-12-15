import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const spawnMock = vi.fn();

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawn: (...args: unknown[]) => spawnMock(...args),
  };
});

import { LocalSandbox } from "./sandbox.js";

function makePipelessChild(code: "ENFILE" | "EAGAIN" | "EMFILE"): EventEmitter {
  const child = new EventEmitter() as EventEmitter & {
    stdout: undefined;
    stderr: undefined;
    stdin: undefined;
    stdio: undefined[];
    pid: undefined;
    kill: () => boolean;
  };
  child.stdout = undefined;
  child.stderr = undefined;
  child.stdin = undefined;
  child.stdio = [undefined, undefined, undefined, undefined];
  child.pid = undefined;
  child.kill = () => false;
  queueMicrotask(() => {
    const err = Object.assign(new Error(`spawn bash ${code}`), {
      code,
      errno: -23,
      syscall: "spawn bash",
    });
    child.emit("error", err);
  });
  return child;
}

describe("LocalSandbox ENFILE and EAGAIN spawn resource exhaustion handling", () => {
  afterEach(() => {
    spawnMock.mockReset();
  });

  for (const code of ["ENFILE", "EAGAIN", "EMFILE"] as const) {
    it(`isolates async pipeless child ${code} error without TypeError or unhandled error crash`, async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), `sandbox-${code.toLowerCase()}-`));
      try {
        spawnMock.mockImplementationOnce(() => makePipelessChild(code));
        const sandbox = new LocalSandbox({ mode: "local", root });
        let caught: unknown;
        try {
          await sandbox.run({ command: "bash", args: ["-lc", "echo hi"] });
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(Error);
        const err = caught as NodeJS.ErrnoException;
        expect(err.code).toBe(code);
        expect(err.message).toContain(code);
        expect(err.message).toContain("ulimit -n");
        await new Promise((r) => setTimeout(r, 50));
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });

    it(`isolates synchronous spawn ${code} throw without crashing the process`, async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), `sandbox-sync-${code.toLowerCase()}-`));
      try {
        spawnMock.mockImplementationOnce(() => {
          throw Object.assign(new Error(`spawn bash ${code}`), {
            code,
            errno: -11,
            syscall: "spawn bash",
          });
        });
        const sandbox = new LocalSandbox({ mode: "local", root });
        let caught: unknown;
        try {
          await sandbox.run({ command: "bash", args: ["-lc", "echo hi"] });
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(Error);
        const err = caught as NodeJS.ErrnoException;
        expect(err.code).toBe(code);
        expect(err.message).toContain(code);
        expect(err.message).toContain("ulimit -n");
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });
  }
});
