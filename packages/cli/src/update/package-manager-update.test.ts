// `omega update` and the launch refresh for Homebrew and npm installs. Homebrew runs are a fake `brew` placed at
// `<temp prefix>/bin/brew` (omega runs the prefix's own brew by absolute path, never one from PATH); npm runs go
// through a runStep seam. No test reaches a real brew, a real npm or the network.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { autoUpdateLockPath } from "./auto-update.js";
import {
  BACKGROUND_STEP_TIMEOUT_MS,
  backgroundUpdateRefusal,
  defaultRunStep,
  homebrewKegOf,
  otherBundleProcesses,
  waitForLauncherExit,
  otherInstallProcesses,
  runPackageManagerUpdate,
  type PackageManagerInstall,
  type PackageManagerSeams,
  type PackageManagerStep,
} from "./package-manager-update.js";
import { writeNpmInstall } from "./npm-install.test-helper.js";
import { OMEGA_DATA_VERSION } from "./data-version.js";
import { keepAsReady, npmPackageDir, READY_DIR, readyCopies } from "./ready-copy.js";
import { cachedUpdateNotice, persistUpdateCheckState, readUpdateCheckState } from "./start-notice.js";
import { defaultProbeVersion } from "./staged-install.js";
import { detectInstallMethod, maybeShowUpdateNotice } from "./update-command.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  vi.unstubAllGlobals();
});

function scratch(): string {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-pm-update-")));
  roots.push(root);
  return root;
}

function capture(env: NodeJS.ProcessEnv): {
  io: { env: NodeJS.ProcessEnv; stdout: { write(value: string): boolean } };
  text: () => string;
} {
  let out = "";
  return {
    io: {
      env,
      stdout: {
        write: (value: string) => {
          out += value;
          return true;
        },
      },
    },
    text: () => out,
  };
}

const MANIFEST = {
  name: "@future-agi/omega",
  version: "1.0.1",
  type: "module",
  bin: { omega: "./omega-launch.cjs" },
  omegaRelease: {
    schemaVersion: 1,
    published: {
      cli: "@future-agi/omega",
      core: "@future-agi/omega-core",
      sdk: "@future-agi/omega-sdk",
    },
  },
};

/** Homebrew's layout for the formula: `<prefix>/Cellar/omega/<version>/libexec/omega-launch.cjs` beside its receipt. */
function homebrewLayout(root: string, version = "1.0.1", receipt = true): string {
  const keg = path.join(root, "Cellar", "omega", version);
  mkdirSync(path.join(keg, "libexec"), { recursive: true });
  if (receipt) writeFileSync(path.join(keg, "INSTALL_RECEIPT.json"), "{}\n");
  writeFileSync(
    path.join(keg, "libexec", "package.json"),
    JSON.stringify({ ...MANIFEST, version }),
  );
  writeFileSync(path.join(keg, "libexec", "omega-launch.cjs"), "// entry\n");
  return path.join(keg, "libexec", "omega-launch.cjs");
}

/**
 * A fake brew at `<prefix>/bin/brew`: logs each call (argv and the two HOMEBREW_* settings) and, on `upgrade`, links
 * `<prefix>/bin/omega` to report NEW_VERSION. FAIL_ON names a subcommand that exits 7.
 */
function fakeBrew(prefix: string): string {
  mkdirSync(path.join(prefix, "bin"), { recursive: true });
  const log = path.join(prefix, "brew.log");
  const brew = path.join(prefix, "bin", "brew");
  writeFileSync(
    brew,
    [
      "#!/bin/sh",
      `printf '%s|%s|%s\\n' "$*" "\${HOMEBREW_NO_AUTO_UPDATE:-}" "\${HOMEBREW_NO_INSTALL_CLEANUP:-}" >> '${log}'`,
      'if [ "$1" = "$FAIL_ON" ]; then echo "Error: simulated" >&2; exit 7; fi',
      'if [ "$1" = "$SLOW_ON" ]; then sleep 1; fi',
      `if [ "$1" = upgrade ]; then printf '#!/bin/sh\\nif [ "$1" = chat ]; then %s fi\\necho %s\\n' "\${CHAT:-:;}" "$NEW_VERSION" > '${prefix}/bin/omega'; chmod +x '${prefix}/bin/omega'; fi`,
      "",
    ].join("\n"),
  );
  chmodSync(brew, 0o755);
  return log;
}

const brewCalls = (log: string): string[] =>
  existsSync(log) ? readFileSync(log, "utf8").trimEnd().split("\n") : [];

describe("install-method detection", () => {
  it("a keg under <prefix>/Cellar/omega/<version>/ with Homebrew's receipt is Homebrew's, at that prefix", () => {
    const root = scratch();
    const entry = homebrewLayout(root);
    expect(detectInstallMethod(entry)).toEqual({
      kind: "homebrew",
      formula: "future-agi/tap/omega",
      version: "1.0.1",
      prefix: root,
    });
    expect(
      homebrewKegOf("/home/dev/.linuxbrew/Cellar/omega/1.4.0_1/libexec/omega.mjs", () => true),
    ).toEqual({ prefix: "/home/dev/.linuxbrew", kegVersion: "1.4.0_1" });
  });

  it("a Cellar path with no Homebrew receipt is not Homebrew's (any directory can be named Cellar)", () => {
    const root = scratch();
    const entry = homebrewLayout(root, "1.0.1", false);
    expect(homebrewKegOf(entry)).toBeUndefined();
    expect(detectInstallMethod(entry).kind).not.toBe("homebrew");
  });

  it("a global npm install under Homebrew's prefix is npm's, even with HOMEBREW_PREFIX set", () => {
    const root = scratch();
    const pkg = path.join(root, "lib", "node_modules", "@future-agi", "omega");
    mkdirSync(pkg, { recursive: true });
    writeFileSync(path.join(pkg, "package.json"), JSON.stringify(MANIFEST));
    writeFileSync(path.join(pkg, "omega-launch.cjs"), "// entry\n");
    vi.stubEnv("HOMEBREW_PREFIX", root);
    try {
      expect(detectInstallMethod(path.join(pkg, "omega-launch.cjs"))).toEqual({
        kind: "npm-registry",
        packageName: "@future-agi/omega",
        version: "1.0.1",
        prefix: root,
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("a copy in a project's node_modules is npm's with no global prefix", () => {
    const root = scratch();
    const pkg = path.join(root, "app", "node_modules", "@future-agi", "omega");
    mkdirSync(pkg, { recursive: true });
    writeFileSync(path.join(pkg, "package.json"), JSON.stringify(MANIFEST));
    writeFileSync(path.join(pkg, "omega-launch.cjs"), "// entry\n");
    expect(detectInstallMethod(path.join(pkg, "omega-launch.cjs"))).toEqual({
      kind: "npm-registry",
      packageName: "@future-agi/omega",
      version: "1.0.1",
    });
  });
});

describe("omega update on a Homebrew install", () => {
  function brewInstall(): {
    root: string;
    log: string;
    method: PackageManagerInstall;
    env: NodeJS.ProcessEnv;
  } {
    const root = scratch();
    homebrewLayout(root);
    const log = fakeBrew(root);
    return {
      root,
      log,
      method: { kind: "homebrew", formula: "future-agi/tap/omega", version: "1.0.1", prefix: root },
      env: { OMEGA_HOME: path.join(root, "home"), PATH: "/usr/bin:/bin", NEW_VERSION: "1.4.0" },
    };
  }
  const latest: PackageManagerSeams = { fetchLatestVersion: async () => "1.4.0" };

  it("prints each command, runs the prefix's brew update then upgrade (no auto-update, no cleanup), and reports old → new", async () => {
    const { root, log, method, env } = brewInstall();
    const out = capture(env);
    expect(
      await runPackageManagerUpdate({ args: [], io: out.io, env, method, seams: latest }),
      out.text(),
    ).toBe(0);
    expect(brewCalls(log)).toEqual(["update||", "upgrade future-agi/tap/omega|1|1"]);
    expect(out.text()).toContain(`$ ${root}/bin/brew update\n`);
    expect(out.text()).toContain(
      `$ HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_CLEANUP=1 ${root}/bin/brew upgrade future-agi/tap/omega\n`,
    );
    expect(out.text()).toContain("✓ updated omega 1.0.1 → 1.4.0.");
    expect(out.text()).toContain("brew cleanup omega");
    expect(readUpdateCheckState(env)).toMatchObject({
      latestVersion: "1.4.0",
      updateAvailable: false,
      installedBy: "homebrew",
    });
  });

  it("stops after a failed brew update and leaves the install alone", async () => {
    const { log, method, env } = brewInstall();
    const out = capture({ ...env, FAIL_ON: "update" });
    expect(
      await runPackageManagerUpdate({
        args: [],
        io: out.io,
        env: { ...env, FAIL_ON: "update" },
        method,
        seams: latest,
      }),
    ).toBe(1);
    expect(brewCalls(log)).toEqual(["update||"]);
    expect(out.text()).toContain(
      "failed (exit 7). omega 1.0.1 is still installed; nothing after it ran.",
    );
  });

  it("does not call an upgrade done when the new version's chat does not load", async () => {
    const { method, env } = brewInstall();
    const out = capture(env);
    const bad = { ...env, CHAT: "echo 'resolveFlag is not a function' >&2; exit 1;" };
    expect(
      await runPackageManagerUpdate({ args: [], io: out.io, env: bad, method, seams: latest }),
    ).toBe(1);
    expect(out.text()).toContain(
      "✗ Homebrew installed omega 1.4.0, but its chat does not start (resolveFlag is not a function).",
    );
    expect(out.text()).toContain("brew reinstall future-agi/tap/omega");
    expect(out.text()).not.toContain("✓");
  });
  it("runs no brew when the disk has no room for the new version", async () => {
    const { root, log, method, env } = brewInstall();
    writeFileSync(path.join(root, "Cellar/omega/1.0.1/libexec/chunk"), "x".repeat(2 ** 20));
    const out = capture(env);
    const seams = { ...latest, freeBytes: () => 0 };
    expect(await runPackageManagerUpdate({ args: [], io: out.io, env, method, seams })).toBe(1);
    expect(brewCalls(log)).toEqual([]);
    expect(out.text()).toMatch(/✗ not updated: it needs about \d+ MB free on the disk that holds /u);
    expect(out.text()).toContain("omega 1.0.1 is still installed; nothing ran.");
  });
  it("waits for a running background update instead of running brew beside it", async () => {
    const { log, method, env } = brewInstall();
    mkdirSync(autoUpdateLockPath(env), { recursive: true });
    writeFileSync(
      path.join(autoUpdateLockPath(env), "owner.json"),
      JSON.stringify({ pid: process.pid, createdAt: Date.now() }),
    );
    const out = capture(env);
    expect(
      await runPackageManagerUpdate({ args: [], io: out.io, env, method, seams: latest }),
    ).toBe(1);
    expect(brewCalls(log)).toEqual([]);
    expect(out.text()).toContain("another omega update is running");
    expect(existsSync(autoUpdateLockPath(env))).toBe(true); // the other update's lock is left alone
  });

  it("holds the update lock while brew runs, and releases it after", async () => {
    const { method, env } = brewInstall();
    const held: boolean[] = [];
    const out = capture(env);
    expect(
      await runPackageManagerUpdate({
        args: [],
        io: out.io,
        env,
        method,
        seams: {
          ...latest,
          runStep: (step, output, stepEnv, timeoutMs) => {
            held.push(existsSync(autoUpdateLockPath(env)));
            return defaultRunStep(step, output, stepEnv, timeoutMs);
          },
        },
      }),
      out.text(),
    ).toBe(0);
    expect(held).toEqual([true, true]);
    expect(existsSync(autoUpdateLockPath(env))).toBe(false);
  });

  it("puts no time limit on brew in the foreground; only the background run has one", async () => {
    const { method, env } = brewInstall();
    const limits: Array<number | undefined> = [];
    const out = capture(env);
    await runPackageManagerUpdate({
      args: [],
      io: out.io,
      env,
      method,
      seams: {
        ...latest,
        runStep: (step, output, stepEnv, timeoutMs) => {
          limits.push(timeoutMs);
          return defaultRunStep(step, output, stepEnv, timeoutMs);
        },
      },
    });
    expect(limits).toEqual([undefined, undefined]);
    // The real runner honours the limit it is given, and runs to the end without one.
    const upgrade: PackageManagerStep = {
      tool: "brew",
      brew: path.join(method.prefix!, "bin", "brew"),
      args: ["update"],
      env: {},
    };
    const slow = { ...env, SLOW_ON: "update" };
    const fd = openSync(path.join(method.prefix!, "step.log"), "w");
    try {
      expect(defaultRunStep(upgrade, { fd }, slow, 100).status).toBeNull();
      expect(defaultRunStep(upgrade, { fd }, slow, undefined).status).toBe(0);
    } finally {
      closeSync(fd);
    }
  });

  it("runs nothing when the tap already has this version", async () => {
    const { log, method, env } = brewInstall();
    const out = capture(env);
    expect(
      await runPackageManagerUpdate({
        args: [],
        io: out.io,
        env,
        method,
        seams: { fetchLatestVersion: async () => "1.0.1" },
      }),
    ).toBe(0);
    expect(brewCalls(log)).toEqual([]);
    expect(out.text()).toContain("already up to date (omega 1.0.1)");
  });

  it("never runs sudo: a Cellar the user cannot write gets the commands to run by hand", async () => {
    const { log, method, env } = brewInstall();
    const out = capture(env);
    expect(
      await runPackageManagerUpdate({
        args: [],
        io: out.io,
        env,
        method,
        seams: { ...latest, writable: () => false },
      }),
    ).toBe(1);
    expect(brewCalls(log)).toEqual([]);
    expect(out.text()).toContain("omega never runs sudo");
    expect(out.text()).toContain("brew upgrade future-agi/tap/omega");
  });

  it("the launch refresh only records the new version: the notice names the brew command, and brew never runs", async () => {
    const { log, method, env } = brewInstall();
    const out = capture(env);
    expect(
      await runPackageManagerUpdate({
        args: ["--check", "--background"],
        io: out.io,
        env,
        method,
        seams: latest,
      }),
    ).toBe(0);
    expect(out.text()).toBe("");
    expect(brewCalls(log)).toEqual([]);
    const state = readUpdateCheckState(env);
    expect(state).toMatchObject({
      latestVersion: "1.4.0",
      updateAvailable: true,
      installedBy: "homebrew",
    });
    expect(cachedUpdateNotice(state)).toBe(
      "↑ omega 1.4.0 is available — run `omega update` (it runs `brew upgrade future-agi/tap/omega`)",
    );
  });
});

describe("the launch refresh on a global npm install", () => {
  function npmInstall(): {
    root: string;
    prefix: string;
    method: PackageManagerInstall;
    env: NodeJS.ProcessEnv;
  } {
    const root = scratch();
    const prefix = path.join(root, "prefix");
    writeNpmInstall(prefix, "1.0.1");
    return {
      root,
      prefix,
      method: { kind: "npm-registry", packageName: "@future-agi/omega", version: "1.0.1", prefix },
      env: { OMEGA_HOME: path.join(root, "home") },
    };
  }
  function seams(
    steps: PackageManagerStep[],
    overrides: Partial<PackageManagerSeams> = {},
  ): PackageManagerSeams {
    return {
      fetchLatestVersion: async () => "1.4.0",
      publishedSize: async () => undefined,
      runStep: (step, output) => {
        steps.push(step);
        if (step.tool === "npm") writeNpmInstall(step.prefix, "1.4.0");
        if (typeof output === "object") writeFileSync(output.fd, "added 1 package\n");
        return { status: 0 };
      },
      otherInstallProcesses: () => [],
      titledOmega: () => [],
      platform: "linux",
      ...overrides,
    };
  }

  it("puts the new version beside the running one under the lock, logs npm's output and announces it once", async () => {
    const { prefix, method, env } = npmInstall();
    const live = npmPackageDir(prefix, "@future-agi/omega");
    const files = (): readonly string[] =>
      readdirSync(live).filter((name) => name !== READY_DIR).map((name) => `${name} ${statSync(path.join(live, name)).ino}`);
    const before = files();
    const steps: PackageManagerStep[] = [];
    const s = seams(steps, {
      otherInstallProcesses: () => [4242], // open windows do not hold it up
      runStep: (step, output) => {
        expect(existsSync(autoUpdateLockPath(env))).toBe(true);
        steps.push(step);
        if (step.tool === "npm") writeNpmInstall(step.prefix, "1.4.0");
        if (typeof output === "object") writeFileSync(output.fd, "added 1 package\n");
        return { status: 0 };
      },
    });
    expect(
      await runPackageManagerUpdate({
        args: ["--check", "--background"],
        io: capture(env).io,
        env,
        method,
        seams: s,
      }),
    ).toBe(0);
    const scope = path.join(prefix, "lib", "node_modules", "@future-agi");
    expect(steps).toEqual([
      {
        tool: "npm",
        prefix: expect.stringMatching(/\/\.omega-update-\d+-\w{6}$/u),
        packageName: "@future-agi/omega",
      },
    ]);
    expect(steps.map((step) => step.tool === "npm" && path.dirname(step.prefix))).toEqual([scope]);
    // No file of the running copy changed; the command runs the new one.
    expect(files()).toEqual(before);
    expect(defaultProbeVersion(path.join(live, "omega-launch.cjs"), process.env)).toBe("1.0.1");
    expect(defaultProbeVersion(path.join(prefix, "bin", "omega"), process.env)).toBe("1.4.0");
    expect(readdirSync(scope)).toEqual(["omega"]);
    expect(readFileSync(path.join(env["OMEGA_HOME"]!, "auto-update.log"), "utf8")).toBe(
      "added 1 package\n",
    );
    expect(existsSync(autoUpdateLockPath(env))).toBe(false);
    expect(
      JSON.parse(
        readFileSync(path.join(env["OMEGA_HOME"]!, "registry-install-history.json"), "utf8"),
      ).entries,
    ).toEqual([
      expect.objectContaining({ packageName: "@future-agi/omega", version: "1.0.1", prefix }),
    ]);

    // The next launch shows what changed, once.
    const first = capture(env);
    maybeShowUpdateNotice(first.io, tmpdir(), env, {
      spawn: () => ({ unref: () => undefined }),
      detectMethod: () => method,
      interactive: false,
    });
    expect(first.text()).toBe(
      "✓ omega updated itself 1.0.1 → 1.4.0 with npm; changes: https://github.com/future-agi/omega/releases/tag/v1.4.0 (`omega update rollback --yes` goes back)\n",
    );
    const second = capture(env);
    maybeShowUpdateNotice(second.io, tmpdir(), env, {
      spawn: () => ({ unref: () => undefined }),
      detectMethod: () => method,
      interactive: false,
    });
    expect(second.text()).toBe("");
  });

  it("gives up when the process that started it never exits", async () => {
    vi.useFakeTimers();
    try {
      let ended: boolean | undefined;
      void waitForLauncherExit().then((value) => (ended = value));
      await vi.advanceTimersByTimeAsync(11 * 60 * 60 * 1000);
      expect(ended).toBeUndefined();
      await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
      expect(ended).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives npm the background time limit", async () => {
    const { method, env } = npmInstall();
    const limits: Array<number | undefined> = [];
    const steps: PackageManagerStep[] = [];
    await runPackageManagerUpdate({
      args: ["--check", "--background"],
      io: capture(env).io,
      env,
      method,
      seams: seams(steps, {
        runStep: (_step, _output, _env, timeoutMs) => {
          limits.push(timeoutMs);
          return { status: 0 };
        },
      }),
    });
    expect(limits).toEqual([BACKGROUND_STEP_TIMEOUT_MS]);
  });

  it("asks the registry once a day for each home, however many windows start the check", async () => {
    const { method, env } = npmInstall();
    let asked = 0;
    const s = seams([], { fetchLatestVersion: async () => { asked += 1; return "1.0.1"; } });
    const check = (): Promise<number> =>
      runPackageManagerUpdate({ args: ["--check", "--background"], io: capture(env).io, env, method, seams: s });
    expect(await Promise.all([check(), check(), check()])).toEqual([0, 0, 0]);
    expect(await check()).toBe(0);
    expect(asked).toBe(1);
  });

  it("does not download again a version that did not start here, and says which one", async () => {
    const { method, env } = npmInstall();
    const steps: PackageManagerStep[] = [];
    const s = seams(steps, {
      runStep: (step) => {
        steps.push(step);
        if (step.tool === "npm") writeNpmInstall(step.prefix, "1.4.0", { chat: "echo broken >&2; exit 1" });
        return { status: 0 };
      },
      // Blamed on the version only when every byte of it arrived.
      publishedSize: async () => {
        const step = steps.at(-1)!;
        const dir = step.tool === "npm" ? npmPackageDir(step.prefix, "@future-agi/omega") : "";
        const files = readdirSync(dir).map((name) => statSync(path.join(dir, name)).size);
        return { files: files.length, bytes: files.reduce((sum, size) => sum + size, 0) };
      },
    });
    const nextDay = (): void => {
      const file = path.join(env["OMEGA_HOME"]!, "update-check.json");
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), lastCheck: 0 }));
    };
    const check = (): Promise<number> =>
      runPackageManagerUpdate({ args: ["--check", "--background"], io: capture(env).io, env, method, seams: s });
    await check();
    expect(readUpdateCheckState(env)?.notReady).toEqual({ version: "1.4.0", why: "start" });
    nextDay();
    await check();
    expect(steps.length).toBe(1);
    expect(readUpdateCheckState(env)?.notReady).toEqual({ version: "1.4.0", why: "start" });
  });

  it("leaves a version that stores data in a new way to the user while windows may be open", async () => {
    const { prefix, method, env } = npmInstall();
    const newer = (step: PackageManagerStep): { status: number } => {
      if (step.tool !== "npm") return { status: 0 };
      writeNpmInstall(step.prefix, "1.4.0");
      const manifest = path.join(npmPackageDir(step.prefix, "@future-agi/omega"), "package.json");
      writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, "utf8")), omegaDataVersion: OMEGA_DATA_VERSION + 1 }));
      return { status: 0 };
    };
    await runPackageManagerUpdate({ args: ["--check", "--background"], io: capture(env).io, env, method, seams: seams([], { runStep: newer }) });
    expect(readUpdateCheckState(env)?.notReady).toEqual({ version: "1.4.0", why: "data" });
    expect(defaultProbeVersion(path.join(prefix, "bin", "omega"), process.env)).toBe("1.0.1");
    // Asked for by hand: refused while a window is open, done when none is.
    const update = async (others: readonly number[]): Promise<string> => {
      const out = capture(env);
      await runPackageManagerUpdate({ args: [], io: out.io, env, method, seams: seams([], { runStep: newer, otherInstallProcesses: () => others }) });
      return out.text();
    };
    expect(await update([4242])).toContain("Close all Omega windows and run it again");
    expect(defaultProbeVersion(path.join(prefix, "bin", "omega"), process.env)).toBe("1.0.1");
    expect(await update([])).toContain("✓ updated omega 1.0.1 → 1.4.0.");
  });

  it("puts a copy in use that a stopped update had already kept, at the next check and without npm", async () => {
    const { prefix, method, env } = npmInstall();
    const ran: PackageManagerStep[] = [];
    const next = async (version: string): Promise<void> => {
      const file = path.join(env["OMEGA_HOME"]!, "update-check.json");
      if (existsSync(file)) writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), lastCheck: 0 }));
      await runPackageManagerUpdate({
        args: ["--check", "--background"], io: capture(env).io, env, method,
        seams: seams([], {
          fetchLatestVersion: async () => version,
          runStep: (step) => { ran.push(step); if (step.tool === "npm") writeNpmInstall(step.prefix, version); return { status: 0 }; },
        }),
      });
    };
    await next("1.4.0");
    const staging = path.join(path.dirname(npmPackageDir(prefix, "@future-agi/omega")), ".omega-update-1-abcdef");
    writeNpmInstall(staging, "1.5.0");
    writeFileSync(path.join(staging, "owner"), "omega update staging directory");
    keepAsReady(staging, prefix, "@future-agi/omega", "1.5.0"); // stopped here, before the command moved
    ran.length = 0;
    await next("1.5.0");
    expect(defaultProbeVersion(path.join(prefix, "bin", "omega"), process.env)).toBe("1.5.0");
    expect(ran).toEqual([]);
  });

  it("keeps every copy while an omega window cannot be placed, and at most two ready ones", async () => {
    const { prefix, method, env } = npmInstall();
    let unplaced: readonly number[] = [];
    const next = async (version: string): Promise<void> => {
      const file = path.join(env["OMEGA_HOME"]!, "update-check.json");
      if (existsSync(file)) writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), lastCheck: 0 }));
      await runPackageManagerUpdate({
        args: ["--check", "--background"], io: capture(env).io, env, method,
        seams: seams([], {
          fetchLatestVersion: async () => version,
          titledOmega: () => unplaced,
          runStep: (step) => { if (step.tool === "npm") writeNpmInstall(step.prefix, version); return { status: 0 }; },
        }),
      });
    };
    const versions = (): readonly string[] => readyCopies(prefix, "@future-agi/omega").map((copy) => copy.version).sort();
    await next("1.4.0");
    await next("1.5.0");
    expect(versions()).toEqual(["1.4.0", "1.5.0"]); // 1.4.0 was left a moment ago
    await next("1.6.0");
    expect(versions()).toEqual(["1.4.0", "1.5.0"]);
    expect(readFileSync(path.join(env["OMEGA_HOME"]!, "auto-update.log"), "utf8")).toContain("open Omega windows still use the two versions before it");
    const old = readyCopies(prefix, "@future-agi/omega").find((copy) => copy.version === "1.4.0")!;
    const anHourAgo = new Date(Date.now() - 3_600_000);
    utimesSync(path.join(old.root, "retired"), anHourAgo, anHourAgo);
    // A window that runs from it keeps it …
    const markers = path.join(old.packageDir, ".omega-sessions");
    mkdirSync(markers);
    writeFileSync(path.join(markers, String(process.ppid)), "");
    await next("1.6.0");
    expect(versions()).toEqual(["1.4.0", "1.5.0"]);
    // … so does an omega that could not say where it runs from …
    rmSync(markers, { recursive: true });
    unplaced = [4242];
    await next("1.6.0");
    expect(versions()).toEqual(["1.4.0", "1.5.0"]);
    // … and the next update removes it when they are gone.
    unplaced = [];
    await next("1.6.0");
    expect(versions()).toEqual(["1.5.0", "1.6.0"]);
  });

  it("finds another process running this install by its command line, and never itself", async () => {
    if (process.platform !== "linux" && process.platform !== "darwin") return;
    const { prefix, method } = npmInstall();
    const bin = path.join(prefix, "bin", "omega");
    const other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 10000)", bin, "chat"], {
      stdio: "ignore",
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(otherInstallProcesses(method)).toEqual([other.pid]);
      expect(otherInstallProcesses(method, process.platform, other.pid!)).toEqual([]);
      expect(otherInstallProcesses({ ...method, prefix: path.join(prefix, "elsewhere") })).toEqual(
        [],
      );
    } finally {
      other.kill();
    }
  });

  it("finds a session by the marker its launcher left in the package, when its command line shows no path", () => {
    const { prefix, method } = npmInstall();
    const markers = path.join(prefix, "lib/node_modules/@future-agi/omega/.omega-sessions");
    mkdirSync(markers);
    for (const pid of [process.pid, process.ppid, 2 ** 22 + 1])
      writeFileSync(path.join(markers, String(pid)), "");
    expect(otherInstallProcesses(method)).toEqual([process.ppid]); // not itself, and not a process that is gone
  });
  it("finds another process running the standalone bundle by its launcher or entry path", async () => {
    if (process.platform !== "linux" && process.platform !== "darwin") return;
    const { root } = npmInstall();
    const installDir = path.join(root, "bundle");
    const launcher = path.join(installDir, "omega-launch.cjs");
    mkdirSync(installDir, { recursive: true });
    const other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 10000)", launcher, "chat"], {
      stdio: "ignore",
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 200));
      mkdirSync(path.join(installDir, ".omega-sessions"), { recursive: true });
      writeFileSync(path.join(installDir, ".omega-sessions", String(other.pid)), "");
      expect(otherBundleProcesses(installDir)).toEqual([other.pid]);
      expect(otherBundleProcesses(installDir, "win32")).toEqual([other.pid]);
      expect(otherBundleProcesses(installDir, process.platform, other.pid!)).toEqual([]);
    } finally {
      other.kill();
    }
  });

  it("behind a proxy, waits for the process that started its own launcher, and does not count that launcher", async () => {
    const installDir = path.join(npmInstall().root, "bundle");
    const markers = path.join(installDir, ".omega-sessions");
    mkdirSync(markers, { recursive: true });
    const starter = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], {
      stdio: "ignore",
    });
    const other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], {
      stdio: "ignore",
    });
    try {
      // The launcher waiting above this process, and another session's launcher waiting above its own Omega.
      writeFileSync(path.join(markers, String(process.ppid)), String(starter.pid));
      writeFileSync(path.join(markers, String(other.pid)), String(starter.pid));
      expect(otherBundleProcesses(installDir)).toEqual([other.pid]);

      const soon = (): Promise<string> =>
        Promise.race([
          waitForLauncherExit(installDir).then(() => "done"),
          new Promise<string>((resolve) => setTimeout(() => resolve("waiting"), 300)),
        ]);
      expect(await soon()).toBe("waiting");
      const gone = new Promise((resolve) => starter.once("exit", resolve));
      starter.kill();
      await gone;
      expect(await soon()).toBe("done");

      // An empty marker is a running Omega, such as the chat that started this update: it is waited for and counted.
      writeFileSync(path.join(markers, String(process.ppid)), "");
      expect(await soon()).toBe("waiting");
      expect(otherBundleProcesses(installDir)).toContain(process.ppid);
    } finally {
      starter.kill();
      other.kill();
    }
  });

  it("decides again under the lock: no npm run when the user updated, rolled back or opted out meanwhile", async () => {
    for (const variant of ["updated-by-hand", "rolled-back", "opted-out"] as const) {
      const { prefix, method, env } = npmInstall();
      const steps: PackageManagerStep[] = [];
      const s = seams(steps, {
        fetchLatestVersion: async () => {
          if (variant === "updated-by-hand")
            writeFileSync(
              path.join(prefix, "lib", "node_modules", "@future-agi", "omega", "package.json"),
              JSON.stringify({ name: "@future-agi/omega", version: "1.4.0" }),
            );
          if (variant === "rolled-back")
            writeFileSync(
              path.join(env["OMEGA_HOME"]!, "update-check.json"),
              JSON.stringify({
                lastCheck: Date.now(),
                skippedVersion: "1.4.0",
                installedBy: "npm",
              }),
            );
          if (variant === "opted-out")
            writeFileSync(
              path.join(env["OMEGA_HOME"]!, "config.json"),
              JSON.stringify({ autoUpdate: false }),
            );
          return "1.4.0";
        },
      });
      expect(
        await runPackageManagerUpdate({
          args: ["--check", "--background"],
          io: capture(env).io,
          env,
          method,
          seams: s,
        }),
      ).toBe(0);
      expect(steps, variant).toEqual([]);
      expect(readUpdateCheckState(env)?.autoUpdatedTo, variant).toBeUndefined();
    }
  });

  it("never installs a version the user rolled back from, but a repaired one with a lower number arrives", async () => {
    const { prefix, method, env } = npmInstall();
    const skipped = { skippedVersion: "2.0.0", alsoSkipped: ["1.4.0"] };
    mkdirSync(env["OMEGA_HOME"]!, { recursive: true });
    const day = async (latest: string): Promise<string | undefined> => {
      persistUpdateCheckState({ lastCheck: 1, installedBy: "npm" }, env);
      const s = seams([], {
        fetchLatestVersion: async () => latest,
        runStep: (step) => {
          if (step.tool === "npm") writeNpmInstall(step.prefix, latest);
          return { status: 0 };
        },
      });
      await runPackageManagerUpdate({ args: ["--check", "--background"], io: capture(env).io, env, method, seams: s });
      return defaultProbeVersion(path.join(prefix, "bin", "omega"), process.env);
    };
    persistUpdateCheckState(skipped, env);
    expect(await day("2.0.0")).toBe("1.0.1");
    expect(await day("1.4.0")).toBe("1.0.1"); // 2.0.0 was withdrawn
    expect(await day("1.4.1")).toBe("1.4.1");
    expect(readUpdateCheckState(env)).toMatchObject({ ...skipped, autoUpdatedTo: "1.4.1" });
  });

  it("asks once more under the lock, and once more just before the switch", async () => {
    for (const variant of ["under-the-lock", "before-the-switch"] as const) {
      const { prefix, method, env } = npmInstall();
      const turnOff = (): void =>
        writeFileSync(path.join(env["OMEGA_HOME"]!, "config.json"), JSON.stringify({ autoUpdate: false }));
      const steps: PackageManagerStep[] = [];
      let first = true;
      const s = seams(steps, {
        // The last thing the first question looks at, before the lock is taken.
        writable: (dir) => {
          if (variant === "under-the-lock" && first && dir === path.join(prefix, "bin")) {
            first = false;
            turnOff();
          }
          return true;
        },
        publishedSize: async () => {
          if (variant === "before-the-switch") turnOff();
          return undefined;
        },
      });
      await runPackageManagerUpdate({ args: ["--check", "--background"], io: capture(env).io, env, method, seams: s });
      expect(steps.length, variant).toBe(variant === "under-the-lock" ? 0 : 1);
      expect(defaultProbeVersion(path.join(prefix, "bin", "omega"), process.env), variant).toBe("1.0.1");
      expect(readUpdateCheckState(env)?.autoUpdatedTo, variant).toBeUndefined();
    }
  });

  it("downloads nothing when only the folder of the omega command cannot be written", async () => {
    const { prefix, method, env } = npmInstall();
    const steps: PackageManagerStep[] = [];
    const writable = (dir: string): boolean => dir !== path.join(prefix, "bin");
    await runPackageManagerUpdate({ args: ["--check", "--background"], io: capture(env).io, env, method, seams: seams(steps, { writable }) });
    expect(steps).toEqual([]);
    expect(readUpdateCheckState(env)?.notReady).toBeUndefined();
    // Typed by a person: npm's own place needs no change of the command, a place beside open windows does.
    const update = async (others: readonly number[]): Promise<string> => {
      const out = capture(env);
      await runPackageManagerUpdate({ args: [], io: out.io, env, method, seams: seams([], { writable, otherInstallProcesses: () => others }) });
      return out.text();
    };
    expect(await update([4242])).toContain(
      `1 other Omega process is running, and you cannot write to ${path.join(prefix, "bin")}. Close all Omega windows and run it again`,
    );
    expect(await update([])).toContain("✓ updated omega 1.0.1 → 1.4.0.");
  });

  it("a check a person types does not forget that a version did not start here", async () => {
    const { method, env } = npmInstall();
    mkdirSync(env["OMEGA_HOME"]!, { recursive: true });
    const check = async (notReady: string): Promise<unknown> => {
      writeFileSync(
        path.join(env["OMEGA_HOME"]!, "update-check.json"),
        JSON.stringify({ lastCheck: 1, latestVersion: notReady, installedBy: "npm", notReady: { version: notReady, why: "start" } }),
      );
      await runPackageManagerUpdate({ args: ["--check"], io: capture(env).io, env, method, seams: seams([]) });
      return readUpdateCheckState(env)?.notReady;
    };
    expect(await check("1.4.0")).toEqual({ version: "1.4.0", why: "start" });
    expect(await check("1.3.0")).toBeUndefined();
  });

  it("does not update when another update holds the lock, or when npm fails", async () => {
    for (const variant of ["locked", "npm-fails"] as const) {
      const { method, env } = npmInstall();
      if (variant === "locked") mkdirSync(autoUpdateLockPath(env), { recursive: true });
      if (variant === "locked")
        writeFileSync(
          path.join(autoUpdateLockPath(env), "owner.json"),
          JSON.stringify({ pid: process.pid, createdAt: Date.now() }),
        );
      const steps: PackageManagerStep[] = [];
      const s = seams(steps, {
        ...(variant === "npm-fails"
          ? {
              runStep: (step: PackageManagerStep) => {
                steps.push(step);
                return { status: 1 };
              },
            }
          : {}),
      });
      expect(
        await runPackageManagerUpdate({
          args: ["--check", "--background"],
          io: capture(env).io,
          env,
          method,
          seams: s,
        }),
      ).toBe(0);
      expect(steps.length, variant).toBe(variant === "npm-fails" ? 1 : 0);
      // The one that holds the lock asks the registry; this one leaves the day to it.
      if (variant === "locked") expect(readUpdateCheckState(env)).toBeUndefined();
      else expect(readUpdateCheckState(env)).toMatchObject({ latestVersion: "1.4.0", updateAvailable: true, installedBy: "npm" });
      expect(readUpdateCheckState(env)?.autoUpdatedTo, variant).toBeUndefined();
    }
  });

  it("honours every opt-out, CI, a rolled-back version and an unwritable prefix: notice only", () => {
    const { method } = npmInstall();
    const ok = { platform: "linux" as const, writable: () => true, skipped: false };
    expect(backgroundUpdateRefusal(method, "1.4.0", {}, ok)).toBeUndefined();
    expect(backgroundUpdateRefusal(method, "1.4.0", { OMEGA_NO_AUTO_UPDATE: "1" }, ok)).toBe(
      "automatic updates are turned off",
    );
    expect(backgroundUpdateRefusal(method, "1.4.0", { OMEGA_AUTO_UPDATE: "0" }, ok)).toBe(
      "automatic updates are turned off",
    );
    expect(backgroundUpdateRefusal(method, "1.4.0", { OMEGA_NO_UPDATE_CHECK: "1" }, ok)).toBe(
      "automatic updates are turned off",
    );
    expect(backgroundUpdateRefusal(method, "1.4.0", { OMEGA_OFFLINE: "1" }, ok)).toBe(
      "automatic updates are turned off",
    );
    expect(backgroundUpdateRefusal(method, "1.4.0", { CI: "true" }, ok)).toBe("CI");
    expect(backgroundUpdateRefusal(method, "1.4.0", {}, { ...ok, skipped: true })).toBe(
      "the user rolled back from 1.4.0",
    );
    expect(backgroundUpdateRefusal(method, "1.4.0", {}, { ...ok, writable: () => false })).toBe(
      "the npm prefix is not writable",
    );
    expect(
      backgroundUpdateRefusal(
        { kind: "npm-registry", packageName: "@future-agi/omega", version: "1.0.1" },
        "1.4.0",
        {},
        ok,
      ),
    ).toBe("a project's own copy is the project's");
  });

  it("writes to the log when the npm prefix cannot be written; not for the user's own choice", async () => {
    for (const [overrides, extra, reason] of [
      [{ writable: () => false }, {}, "the npm prefix is not writable"],
      [{}, { OMEGA_NO_AUTO_UPDATE: "1" }, undefined],
    ] as const) {
      const { method, env } = npmInstall();
      const steps: PackageManagerStep[] = [];
      await runPackageManagerUpdate({
        args: ["--check", "--background"],
        io: capture(env).io,
        env: { ...env, ...extra },
        method,
        seams: seams(steps, overrides),
      });
      expect(steps).toEqual([]);
      const log = path.join(env["OMEGA_HOME"]!, "auto-update.log");
      expect(existsSync(log) ? readFileSync(log, "utf8").replace(/^\S+ /u, "") : undefined).toBe(
        reason === undefined
          ? undefined
          : `omega 1.0.1 was not updated to 1.4.0: ${reason}. omega 1.0.1 is still installed.\n`,
      );
    }
  });

  it("autoUpdate:false in ~/.omega/config.json keeps the notice and runs nothing", async () => {
    const { method, env } = npmInstall();
    mkdirSync(env["OMEGA_HOME"]!, { recursive: true });
    writeFileSync(
      path.join(env["OMEGA_HOME"]!, "config.json"),
      JSON.stringify({ autoUpdate: false }),
    );
    const steps: PackageManagerStep[] = [];
    expect(
      await runPackageManagerUpdate({
        args: ["--check", "--background"],
        io: capture(env).io,
        env,
        method,
        seams: seams(steps),
      }),
    ).toBe(0);
    expect(steps).toEqual([]);
    expect(cachedUpdateNotice(readUpdateCheckState(env))).toBe(
      "↑ omega 1.4.0 is available — run `omega update`",
    );
  });
});

describe("an update that cannot be completed on a global npm install", () => {
  function install(): { prefix: string; method: PackageManagerInstall; env: NodeJS.ProcessEnv } {
    const root = scratch();
    const prefix = path.join(root, "prefix");
    writeNpmInstall(prefix, "1.0.1");
    writeFileSync(path.join(prefix, "lib/node_modules/@future-agi/omega/chunk"), "x".repeat(2 ** 20));
    return {
      prefix,
      method: { kind: "npm-registry", packageName: "@future-agi/omega", version: "1.0.1", prefix },
      env: { OMEGA_HOME: path.join(root, "home"), PATH: process.env["PATH"] },
    };
  }
  const cases: readonly { name: string; chat?: string; seams: PackageManagerSeams; reason: RegExp }[] = [
    {
      name: "a nearly full disk",
      seams: { freeBytes: () => 0 },
      reason: /it needs about \d+ MB free on the disk that holds .*, and 0 MB is free/u,
    },
    {
      name: "a new version whose chat does not load",
      chat: "echo 'resolveFlag is not a function' >&2; exit 1",
      seams: {},
      reason: /the new copy starts, but its chat does not start \(resolveFlag is not a function\)/u,
    },
    {
      name: "a failing npm",
      seams: { runStep: () => ({ status: 228 }) },
      reason: /npm failed \(exit 228\)/u,
    },
  ];
  it.each(cases)("$name: omega update says why, exits 1, and the old command works", async (c) => {
    const { prefix, method, env } = install();
    const out = capture(env);
    const code = await runPackageManagerUpdate({ args: ["--yes"], io: out.io, env, method, seams: seamsOf(c) });
    expect(code).toBe(1);
    expect(out.text()).toMatch(new RegExp(`✗ not updated: ${c.reason.source}\\.\\n`, "u"));
    expect(out.text()).toContain("omega 1.0.1 is still installed; nothing about it changed.");
    expect(out.text()).not.toContain("✓");
    expect(defaultProbeVersion(path.join(prefix, "bin", "omega"), env)).toBe("1.0.1");
  });
  it.each(cases)("$name: the background update writes why to auto-update.log", async (c) => {
    const { prefix, method, env } = install();
    const out = capture(env);
    const code = await runPackageManagerUpdate({
      args: ["--check", "--background"],
      io: out.io,
      env,
      method,
      seams: { ...seamsOf(c), otherInstallProcesses: () => [] },
    });
    expect([code, out.text()]).toEqual([0, ""]);
    expect(readFileSync(path.join(env["OMEGA_HOME"]!, "auto-update.log"), "utf8")).toMatch(
      new RegExp(`^\\S+Z omega 1\\.0\\.1 was not updated to 1\\.4\\.0: ${c.reason.source}\\. omega 1\\.0\\.1 is still installed\\.\\n$`, "u"),
    );
    expect(readUpdateCheckState(env)).toMatchObject({ updateAvailable: true }); // the notice stays
    expect(readUpdateCheckState(env)?.autoUpdatedTo).toBeUndefined();
    expect(defaultProbeVersion(path.join(prefix, "bin", "omega"), env)).toBe("1.0.1");
  });
  function seamsOf(c: (typeof cases)[number]): PackageManagerSeams {
    return {
      fetchLatestVersion: async () => "1.4.0",
      publishedSize: async () => undefined,
      platform: "linux",
      runStep: (step) => {
        if (step.tool === "npm")
          writeNpmInstall(step.prefix, "1.4.0", c.chat === undefined ? {} : { chat: c.chat });
        return { status: 0 };
      },
      ...c.seams,
    };
  }
});
describe("the chat-launch refresh for package-manager installs", () => {
  const brew: PackageManagerInstall = {
    kind: "homebrew",
    formula: "future-agi/tap/omega",
    version: "1.0.1",
    prefix: "/opt/homebrew",
  };
  const npmGlobal: PackageManagerInstall = {
    kind: "npm-registry",
    packageName: "@future-agi/omega",
    version: "1.0.1",
    prefix: "/usr/local",
  };

  it("starts only for a person at a terminal, never in CI or a script", () => {
    for (const method of [brew, npmGlobal]) {
      for (const [interactive, extra, expected] of [
        [true, {}, 1],
        [false, {}, 0],
        [true, { CI: "1" }, 0],
        [true, { GITHUB_ACTIONS: "true" }, 0],
        [true, { OMEGA_OFFLINE: "1" }, 0],
      ] as const) {
        const env = { OMEGA_HOME: scratch(), ...extra };
        const spawn = vi.fn(
          (
            _command: string,
            _args: readonly string[],
            _options: { readonly cwd: string; readonly env: NodeJS.ProcessEnv },
          ) => ({ unref: () => undefined }),
        );
        maybeShowUpdateNotice(capture(env).io, tmpdir(), env, {
          spawn,
          detectMethod: () => method,
          interactive,
        });
        expect(
          spawn,
          `${method.kind} interactive=${interactive} ${JSON.stringify(extra)}`,
        ).toHaveBeenCalledTimes(expected);
        if (expected === 1)
          expect(spawn.mock.calls[0]![1]).toEqual(
            expect.arrayContaining(["update", "--check", "--background"]),
          );
      }
    }
  });
});
