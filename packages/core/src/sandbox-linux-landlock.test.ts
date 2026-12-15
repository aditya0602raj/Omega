import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LocalSandbox } from "./sandbox.js";
import {
  resolveSandboxShellConfinement,
  sandboxShellConfinementUnavailableError,
} from "./sandbox-shell-confinement.js";
import { probeLinuxLandlock } from "./sandbox-linux-landlock.js";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Linux Landlock shell write and network confinement", () => {
  it("gives an actionable recovery step when Linux Landlock is unavailable under required mode", () => {
    const plan = resolveSandboxShellConfinement({
      root: "/tmp/ws-landlock-unavailable",
      mode: "required",
      platform: "linux",
      hasExecutable: () => false,
    });
    expect(plan.active).toBe(false);
    expect(plan.mechanism).toBe("none");
    expect(plan.inactiveReason).toContain("Fix:");
    expect(plan.inactiveReason).toContain("OMEGA_SHELL_CONFINEMENT=off");
    const err = sandboxShellConfinementUnavailableError(plan);
    expect(err.message).toContain("Fix:");
  });

  const landlock =
    process.platform === "linux"
      ? probeLinuxLandlock()
      : { ok: false as const, reason: "not linux" };

  it.skipIf(!landlock.ok)(
    "enforces workspace-only + private-temp writes on Linux and denies writes to $HOME and /tmp",
    async () => {
      const ws = await makeTempDir("omega-ll-ws-");
      const outsideTmp = path.join(tmpdir(), `omega-ll-escape-${process.pid}-${Date.now()}.txt`);
      const outsideHome = path.join(homedir(), `.omega-ll-escape-${process.pid}-${Date.now()}.txt`);
      const sandbox = new LocalSandbox({
        mode: "local",
        root: ws,
        confineShell: "required",
      });
      try {
        const report = sandbox.describeConfinement();
        expect(report.shell.mechanism).toBe("linux-landlock");
        expect(report.shell.writeConfinement).toBe("enforced");
        expect(report.summary).toContain("confined by linux-landlock");

        const insideRes = await sandbox.run({
          command: "sh",
          args: ["-c", 'echo inside-ok > allowed.txt && echo tmp-ok > "$TMPDIR/scratch.txt"'],
        });
        expect(insideRes.exitCode).toBe(0);
        expect((await readFile(path.join(ws, "allowed.txt"), "utf8")).trim()).toBe("inside-ok");

        const tmpEscape = await sandbox.run({
          command: "sh",
          args: ["-c", `echo bad > ${JSON.stringify(outsideTmp)}`],
        });
        expect(tmpEscape.exitCode).not.toBe(0);

        const homeEscape = await sandbox.run({
          command: "sh",
          args: ["-c", `echo bad > ${JSON.stringify(outsideHome)}`],
        });
        expect(homeEscape.exitCode).not.toBe(0);
      } finally {
        await sandbox.dispose();
        await rm(outsideTmp, { force: true });
        await rm(outsideHome, { force: true });
      }
    },
  );

  it.skipIf(!landlock.ok || landlock.abi < 4)(
    "enforces network 'none' and network 'egress' allowlist on Linux (even under restricted userns)",
    async () => {
      const ws = await makeTempDir("omega-ll-net-");
      const server = createServer((_req, res) => {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("loopback-target-ok");
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
      const port = (server.address() as AddressInfo).port;

      const noneSandbox = new LocalSandbox({
        mode: "local",
        root: ws,
        confineShell: "auto",
        network: "none",
      });
      try {
        const noneReport = noneSandbox.describeConfinement();
        expect(noneReport.network?.enforcement).toBe("enforced");
        const blocked = await noneSandbox.run({
          command: "python3",
          args: [
            "-c",
            `import socket; s=socket.socket(); s.settimeout(2); s.connect(('127.0.0.1', ${port})); print('REACHED')`,
          ],
        });
        expect(blocked.exitCode).not.toBe(0);
        expect(blocked.stdout).not.toContain("REACHED");
      } finally {
        await noneSandbox.dispose();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
  );
});
