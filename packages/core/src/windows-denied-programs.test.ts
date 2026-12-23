import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { DockerSandbox, LocalSandbox } from "./sandbox.js";
import { shellCommandWriteTargets } from "./shell-file-writes.js";
import { createOmegaWorkerCommandApproval } from "./worker-command-approval.js";

const realPlatform = process.platform;
const on = (platform: NodeJS.Platform) =>
  Object.defineProperty(process, "platform", { value: platform });
let root = "";
beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "omega-windows-names-"));
  await writeFile(path.join(root, "a.txt"), "keep\n");
});
afterEach(() => on(realPlatform));
afterAll(() => rm(root, { recursive: true, force: true }));

const policy = () => ({ commandDenylist: ["rm", "mk*", "shutdown.exe"] });
/** The refusal `run` would throw, or undefined when it would start the program. */
const refusal = async (command: string, args: string[], extra: object = policy()) =>
  (
    await new LocalSandbox({ mode: "local", root, confineShell: "off", ...extra }).inspectCommand({
      command,
      args,
    })
  ).refusal;

const DENIED = [
  "rm.exe",
  "RM.EXE",
  "rm.cmd",
  "rm.bat",
  "Rm.Com",
  "rm.exe.",
  "rm.exe ",
  "C:\\tools\\rm.exe",
  "C:/tools/RM.exe",
  "mkfs.exe",
  "shutdown",
];

describe("a denied program under its Windows names", () => {
  it.each(DENIED)("refuses %s on Windows, started directly or in a shell line", async (program) => {
    on("win32");
    expect(await refusal(program, ["a.txt"])).toContain("Sandbox command is denied by policy");
    expect(await refusal("bash", ["-lc", `'${program}' a.txt`])).toContain(
      "Sandbox command is denied by policy",
    );
    expect(await refusal("bash.exe", ["-lc", `env '${program}' a.txt`])).toContain(
      "Sandbox command is denied by policy",
    );
  });

  it("refuses it for a container too", async () => {
    on("win32");
    // The Docker executable is node itself, which is never asked to run a container.
    const docker = new DockerSandbox({
      mode: "docker",
      image: "unused:test",
      root,
      dockerExecutable: process.execPath,
      ...policy(),
    });
    const { refusal: refused } = await docker.inspectCommand({
      command: "sh",
      args: ["-c", "rm.exe a.txt"],
    });
    expect(refused).toContain("Sandbox command is denied by policy");
  });

  it("leaves other programs alone, and needs an allow rule for the name as written", async () => {
    on("win32");
    for (const program of ["cat.exe", "rmx.exe", "rm.txt", "rm.exe.config"])
      expect(await refusal(program, ["a.txt"])).toBeUndefined();
    expect(await refusal("cat.cmd", ["a.txt"], { commandAllowlist: ["cat"] })).toContain(
      "not in commandAllowlist",
    );
  });

  it("reads a rule with a folder as that one path, on Windows too", async () => {
    on("win32");
    const rule = { commandDenylist: ["C:\\Python27\\python.exe"] };
    expect(await refusal("C:\\Python27\\python.exe", ["a.py"], rule)).toContain("denied by policy");
    for (const program of ["python", "python.exe", "C:\\Python312\\python.exe"])
      expect(await refusal(program, ["a.py"], rule), program).toBeUndefined();
  });

  it("reads the name only as written on Linux", async () => {
    on("linux");
    for (const program of ["rm.exe", "rm.cmd", "shutdown"])
      expect(await refusal(program, ["a.txt"])).toBeUndefined();
  });

  it("applies a deny or ask rule for a command to its Windows spelling, and an allow rule only as written", () => {
    on("win32");
    const command = "git.exe push origin main";
    expect(
      createOmegaWorkerCommandApproval({ command, policy: { deny: ["git push"] } }).decision,
    ).toBe("denied");
    expect(
      createOmegaWorkerCommandApproval({
        command: "git.exe status",
        policy: { requireApprovalFor: ["git status"] },
      }).decision,
    ).toBe("requires_approval");
    expect(
      createOmegaWorkerCommandApproval({
        command: "git.exe status",
        policy: { allow: ["git status"] },
      }).decision,
    ).toBe("denied");
  });

  const decision = (command: string, policy: object) =>
    createOmegaWorkerCommandApproval({ command, policy: { defaultDecision: "allowed", ...policy } })
      .decision;
  const COVERED = [
    ["rm", "rm.exe x"],
    ["rm", "RM.CMD x"],
    ["rm *", "RM.EXE x"],
    ["rm", "C:\\tools\\rm.exe x"],
    ["rm", "C:/tools/rm.exe x"],
    ["rm", "/c/tools/rm.exe x"],
    ["rm", "'C:\\tools\\rm.exe' x"],
    ["rm", "echo a && RM.EXE x"],
    ["rm", 'env.exe RM.EXE "x"'],
    ["rm.exe", "rm x"],
    ["rm.exe", "rm"],
    ["RM.EXE", "C:\\tools\\rm.cmd x"],
    ["git push", "GIT.EXE push origin"],
    ["git push", "Git.exe push"],
    ["git push", "C:\\Git\\bin\\git.exe push"],
    ["git push", '"C:\\Program Files\\Git\\bin\\git.exe" push'],
    ["git push", '"C:\\Program Files (x86)\\Git\\bin\\git.exe" push'],
    ["git push", 'BASH.EXE -lc "git push"'],
    ["git push", "C:\\Git\\bin\\bash.exe -c 'git status; GIT push'"],
    ["Git.exe push", "git push"],
    ["git push", "winpty git push"],
    ["git push", "start /wait GIT.EXE push"],
    ["npm publish", "NPM.CMD publish"],
    ["npm *", "C:\\t\\npm.cmd i"],
    ["docker", "Docker.exe run x"],
    ["re:^git push", "C:\\Git\\bin\\GIT.exe push"],
  ] as const;

  it.each(COVERED)("applies the deny or ask rule %s to %s on Windows", (rule, command) => {
    on("win32");
    expect(decision(command, { deny: [rule] })).toBe("denied");
    expect(decision(command, { requireApprovalFor: [rule] })).toBe("requires_approval");
  });

  it.each([
    ["rm.exe", "rmdir x"],
    ["rm.exe", "rmdir.exe x"],
    ["rm", "cat C:\\tools\\rm.exe"],
    ["git push", "git.exe status"],
    ["C:\\Python27\\python.exe", "python a.py"],
    ["re:\\.exe\\b", "git status"],
  ])("does not apply the rule %s to %s", (rule, command) => {
    on("win32");
    expect(decision(command, { deny: [rule], requireApprovalFor: [rule] })).toBe("allowed");
  });

  it("does not widen an allow rule to another spelling, nor through a shell written another way", () => {
    on("win32");
    for (const command of [
      "GIT status",
      "git.exe status",
      "C:\\Git\\bin\\git.exe status",
      "bash.exe -c 'git status'",
      "BASH -c 'git status'",
    ])
      expect(
        createOmegaWorkerCommandApproval({ command, policy: { allow: ["git status"] } }).decision,
        command,
      ).toBe("denied");
  });

  it("reads the rules only as written on Linux", () => {
    on("linux");
    for (const [rule, command] of [
      ["rm", "RM.CMD x"],
      ["rm", "C:/tools/rm.exe x"],
      ["rm.exe", "rm x"],
      ["git push", 'BASH.EXE -lc "git push"'],
    ] as const)
      expect(decision(command, { deny: [rule], requireApprovalFor: [rule] }), command).toBe(
        "allowed",
      );
  });

  it("knows the file a writer named with .exe writes", () => {
    on("win32");
    expect(shellCommandWriteTargets("echo a | tee.exe out.txt")).toEqual(["out.txt"]);
    expect(shellCommandWriteTargets("C:\\tools\\tee.EXE", { args: ["out.txt"] })).toEqual([
      "out.txt",
    ]);
  });

  it("follows the folder a program named with .exe moves to", async () => {
    on("win32");
    const keys = {
      antiLeak: { forbiddenPaths: ["config/master.key"], forbiddenCommandTokens: [] },
    };
    for (const git of ["git", "git.exe"]) {
      expect(
        await refusal("bash", ["-lc", `${git} -C config show master.key`], keys),
        git,
      ).toBeDefined();
    }
  });
});
