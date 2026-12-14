import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DockerSandbox } from "@omega/core";
import { createDockerVerifierSandbox } from "../society-run-command.js";
import { createExecutionVerifier } from "./execution-verifier.js";

const dirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  while (dirs.length > 0) {
    rmSync(dirs.pop()!, { recursive: true, force: true });
  }
});

describe("default multi-image Docker verifier sandbox", () => {
  it("exposes inspectCommand and verifies both python and node blocks without explicit --docker-image", async () => {
    const scratch = mkdtempSync(path.join(os.tmpdir(), "omega-docker-verifier-"));
    dirs.push(scratch);

    const sandbox = createDockerVerifierSandbox(scratch, "python:3.12-slim");
    expect(typeof sandbox.inspectCommand).toBe("function");

    const seenCommands: string[] = [];
    vi.spyOn(DockerSandbox.prototype, "run").mockImplementation(async (cmd) => {
      seenCommands.push(cmd.command);
      return { exitCode: 0, stdout: "ok\n", stderr: "", timedOut: false, durationMs: 1 };
    });

    const verifier = createExecutionVerifier(sandbox, {
      nodeSandbox: () => ({
        confinement: () => ({ active: false, mode: "off", reason: "test forces isolated docker sandbox" } as never),
        run: async () => { throw new Error("should not run locally"); }
      })
    });

    const pyVerdict = await verifier({
      goal: "Implement add(a, b) in Python",
      artifact: "```python\ndef add(a, b): return a + b\nassert add(2, 3) == 5\n```",
      nodeId: "n1",
      depthRemaining: 1
    });
    expect(pyVerdict.verified).not.toBe(false);
    expect(pyVerdict.ok).toBe(true);
    expect(pyVerdict.reason ?? "").not.toContain("sandbox cannot be inspected");

    const nodeVerdict = await verifier({
      goal: "Implement add(a, b) in Node",
      artifact: "```javascript\nconst add = (a, b) => a + b;\nif (add(2, 3) !== 5) throw new Error('bad');\n```",
      nodeId: "n2",
      depthRemaining: 1
    });
    expect(nodeVerdict.verified, JSON.stringify(nodeVerdict)).not.toBe(false);
    expect(nodeVerdict.ok).toBe(true);
    expect(nodeVerdict.reason ?? "").not.toContain("sandbox cannot be inspected");

    expect(seenCommands).toContain("python3");
    expect(seenCommands).toContain("node");
  });
});
