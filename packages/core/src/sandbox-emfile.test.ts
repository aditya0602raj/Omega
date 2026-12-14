import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LocalSandbox } from "./sandbox.js";

describe("LocalSandbox spawn resource exhaustion handling", () => {
  it("rejects with EMFILE without crashing the Node process when file descriptors are exhausted", () => {
    if (process.platform === "win32") return;
    const distEntry = path.resolve(import.meta.dirname, "../dist/index.js");
    if (!fs.existsSync(distEntry)) {
      throw new Error(`Expected built @omega/core dist entry at ${distEntry}`);
    }
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "emfile-reg-script-"));
    const scriptFile = path.join(tmpDir, "repro.mjs");
    fs.writeFileSync(scriptFile, [
      `import fs from "node:fs";`,
      `import os from "node:os";`,
      `import path from "node:path";`,
      `import { LocalSandbox } from ${JSON.stringify(distEntry)};`,
      `const root = fs.mkdtempSync(path.join(os.tmpdir(), "emfile-reg-"));`,
      `const sandbox = new LocalSandbox({ mode: "local", root });`,
      `const fds = [];`,
      `try { while (true) fds.push(fs.openSync("/dev/null", "r")); } catch {}`,
      `for (let i = 0; i < 2 && fds.length > 0; i++) fs.closeSync(fds.pop());`,
      `let caughtCode = "";`,
      `let caughtMessage = "";`,
      `try {`,
      `  await sandbox.run({ command: "bash", args: ["-lc", "echo hi"] });`,
      `  process.exit(2);`,
      `} catch (err) {`,
      `  caughtCode = err && typeof err === "object" && "code" in err ? String(err.code) : "";`,
      `  caughtMessage = err instanceof Error ? err.message : String(err);`,
      `} finally {`,
      `  for (const fd of fds) { try { fs.closeSync(fd); } catch {} }`,
      `  fs.rmSync(root, { recursive: true, force: true });`,
      `}`,
      `await new Promise((r) => setTimeout(r, 150));`,
      `console.log(JSON.stringify({ code: caughtCode, message: caughtMessage, alive: true }));`
    ].join("\n"));
    try {
      const out = execFileSync("bash", ["-c", `ulimit -n 256; exec node "$1"`, "_", scriptFile], {
        encoding: "utf8",
        timeout: 20_000
      }).trim();
      const parsed = JSON.parse(out) as { code: string; message: string; alive: boolean };
      expect(parsed.code).toBe("EMFILE");
      expect(parsed.message).toContain("ulimit -n");
      expect(parsed.alive).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("queues concurrent local sandbox spawns without losing results", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "spawn-queue-"));
    try {
      const sandbox = new LocalSandbox({ mode: "local", root });
      const results = await Promise.all(
        Array.from({ length: 24 }, (_, idx) =>
          sandbox.run({ command: process.execPath, args: ["-e", `process.stdout.write("ok-${idx}")`] })
        )
      );
      expect(results.every((r) => r.exitCode === 0)).toBe(true);
      expect(results.map((r) => r.stdout)).toEqual(Array.from({ length: 24 }, (_, idx) => `ok-${idx}`));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
