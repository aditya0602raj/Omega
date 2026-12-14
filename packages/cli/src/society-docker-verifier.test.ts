import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DockerSandbox } from "@omega/core";
import { createDockerVerifierSandbox } from "./society-run-command.js";
import { createExecutionVerifier } from "./society/execution-verifier.js";

const tmpDirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tmpDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("createDockerVerifierSandbox default image routing", () => {
  it("forwards inspectCommand to node:22-slim for JS and python:3.12-slim for Python and passes verification", async () => {
    const scratch = mkdtempSync(path.join(tmpdir(), "omega-docker-verifier-"));
    tmpDirs.push(scratch);

    const sandbox = createDockerVerifierSandbox(scratch, "python:3.12-slim");
    expect(typeof sandbox.inspectCommand).toBe("function");

    const nodeInspection = await sandbox.inspectCommand!({ command: "node", args: ["verify.mjs"], cwd: "." });
    expect(nodeInspection.refusal).toBeUndefined();
    expect(nodeInspection.unresolved).toEqual([]);

    const pyInspection = await sandbox.inspectCommand!({ command: "python3", args: ["verify.py"], cwd: "." });
    expect(pyInspection.refusal).toBeUndefined();
    expect(pyInspection.unresolved).toEqual([]);

    const seenCommands: string[] = [];
    vi.spyOn(DockerSandbox.prototype, "run").mockImplementation(async (cmd) => {
      seenCommands.push(cmd.command);
      return { exitCode: 0, stdout: "4\n", stderr: "", timedOut: false, durationMs: 5 };
    });

    // Simulate a host where the local node runner cannot confine reads/network so JS falls back to the Docker sandbox.
    const verify = createExecutionVerifier(sandbox, {
      nodeSandbox: () => ({
        async confinement() {
          return { reads: "unconfined", writes: "unconfined", network: "unconfined", driver: "none" } as unknown as Awaited<ReturnType<ReturnType<typeof import("./society/share-tools-sandbox.js").societyShareToolsSandbox>["confinement"]>>;
        },
        async run() {
          throw new Error("should not execute unconfined host node runner");
        }
      })
    });

    const jsVerdict = await verify({
      goal: "print 2 + 2 in js",
      artifact: "```javascript\nconsole.log(2 + 2);\n```",
      nodeId: "n1",
      depthRemaining: 0
    });
    expect(jsVerdict.ok).toBe(true);
    expect(jsVerdict.verified).not.toBe(false);
    expect(jsVerdict.reason).toContain("execution passed");

    const pyVerdict = await verify({
      goal: "print 2 + 2 in python",
      artifact: "```python\nprint(2 + 2)\n```",
      nodeId: "n2",
      depthRemaining: 0
    });
    expect(pyVerdict.ok).toBe(true);
    expect(pyVerdict.verified).not.toBe(false);
    expect(pyVerdict.reason).toContain("execution passed");

    expect(seenCommands).toEqual(["node", "python3"]);
  });
});
