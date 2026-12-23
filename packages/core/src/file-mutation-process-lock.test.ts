/**
 * Two processes that change one file: two chats open in one folder. Each child is a real process that edits its own line
 * with the real edit_file tool, as fast as it can.
 */
import { spawn } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { fileMutationKey, withSandboxFileLock } from "./file-mutation-queue.js";
import { LocalSandbox } from "./sandbox.js";

const SRC = path.dirname(fileURLToPath(import.meta.url));
const TSX = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function fixture(): Promise<string> {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "omega-process-lock-")));
  roots.push(root);
  return root;
}

const ROUNDS = 60;
const CHILD = `
const [name, root] = process.argv.slice(1);
const { createBaselineBashTools } = await import(${JSON.stringify(pathToFileURL(path.join(SRC, "baseline-bash-tools.ts")).href)});
const { LocalSandbox } = await import(${JSON.stringify(pathToFileURL(path.join(SRC, "sandbox.ts")).href)});
const edit = createBaselineBashTools().find((tool) => tool.name === "edit_file");
const sandbox = new LocalSandbox({ root });
process.stdout.write("ready\\n");
await new Promise((resolve) => process.stdin.once("data", resolve));
for (let i = 0; i < ${ROUNDS}; i += 1) {
  const result = await edit.execute({ path: "f.txt", oldString: name + "=" + i + ";", newString: name + "=" + (i + 1) + ";" }, { sandbox });
  if (result.ok !== true) { process.stdout.write(JSON.stringify(result) + "\\n"); process.exit(1); }
}
process.exit(0);
`;

/** Takes the lock of f.txt and never lets go. */
const HOLDER = `
const { withSandboxFileLock } = await import(${JSON.stringify(pathToFileURL(path.join(SRC, "file-mutation-queue.ts")).href)});
const { LocalSandbox } = await import(${JSON.stringify(pathToFileURL(path.join(SRC, "sandbox.ts")).href)});
await withSandboxFileLock(new LocalSandbox({ root: process.argv[1] }), "f.txt", async () => {
  process.stdout.write("held\\n");
  await new Promise((resolve) => setTimeout(resolve, 600_000));
});
`;

describe("file changes from two processes", () => {
  it.skipIf(process.platform === "win32")(
    "no edit is lost when two processes edit one file at the same time",
    async () => {
      const root = await fixture();
      await writeFile(path.join(root, "f.txt"), "a=0;\nb=0;\n");
      const children = ["a", "b"].map((name) => {
        const child = spawn(
          process.execPath,
          ["--import", TSX, "--input-type=module", "-e", CHILD, name, root],
          { cwd: SRC, stdio: ["pipe", "pipe", "pipe"] },
        );
        let output = "";
        child.stderr.on("data", (chunk) => {
          output += String(chunk);
        });
        const ready = new Promise<void>((resolve) =>
          child.stdout.on("data", (chunk) => {
            output += String(chunk);
            resolve();
          }),
        );
        const exit = new Promise<{ code: number | null; output: string }>((resolve) =>
          child.once("close", (code) => resolve({ code, output })),
        );
        return { child, ready: Promise.race([ready, exit]), exit };
      });
      await Promise.all(children.map(({ ready }) => ready));
      for (const { child } of children) child.stdin.write("go\n");
      expect(await Promise.all(children.map(({ exit }) => exit))).toEqual([
        { code: 0, output: "ready\n" },
        { code: 0, output: "ready\n" },
      ]);
      expect(await readFile(path.join(root, "f.txt"), "utf8")).toBe(`a=${ROUNDS};\nb=${ROUNDS};\n`);
    },
    120_000,
  );

  it.skipIf(process.platform === "win32")(
    "an edit goes on at once when the process that held the lock was killed",
    async () => {
      const root = await fixture();
      await writeFile(path.join(root, "f.txt"), "a=0;\nb=0;\n");
      const holder = spawn(
        process.execPath,
        ["--import", TSX, "--input-type=module", "-e", HOLDER, root],
        { cwd: SRC, stdio: ["ignore", "pipe", "inherit"] },
      );
      await new Promise((resolve) => holder.stdout.once("data", resolve));
      const sandbox = new LocalSandbox({ root });
      let done = false;
      const edit = withSandboxFileLock(sandbox, "f.txt", async () => {
        done = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(done).toBe(false);
      const killedAt = Date.now();
      holder.kill("SIGKILL");
      await edit;
      expect(Date.now() - killedAt).toBeLessThan(5_000);
    },
    60_000,
  );

  it("a new file has the same key before and after it is made", async () => {
    const root = await fixture();
    const sandbox = new LocalSandbox({ root });
    const before = await fileMutationKey(sandbox, "new.txt");
    expect(before).toBe(`real:${path.join(root, "new.txt")}`);
    await writeFile(path.join(root, "new.txt"), "x");
    expect(await fileMutationKey(sandbox, "./new.txt")).toBe(before);
    expect(await fileMutationKey(sandbox, "new-folder/new.txt")).toBe(
      "path:local:new-folder/new.txt",
    );
  });
});
