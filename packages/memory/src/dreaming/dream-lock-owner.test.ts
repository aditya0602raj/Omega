import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileMemoryStore } from "../stores/memory.js";
import { type DreamLockHost, dreamLockHost, removeLockOfGoneProcess } from "./dream-lock-owner.js";
import { DreamingEngine } from "./engine.js";

const dirs: string[] = [];
const children: ChildProcess[] = [];
afterEach(async () => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function memoryFile(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "omega-dream-lock-"));
  dirs.push(dir);
  const file = path.join(dir, ".omega", "memory.json");
  await mkdir(path.dirname(file));
  const store = open(file);
  for (const content of ["Deploys go to eu-west-3", "Deploys go to eu-west-3"])
    await store.put({ kind: "semantic", scope: "workspace", workspaceId: "w", content, importance: 0.5, tags: ["deploy"] });
  return file;
}
const open = (file: string): FileMemoryStore => new FileMemoryStore(file, { encryption: { key: Buffer.alloc(32, 7) } });

/** A process that ended, or one that still runs. */
async function processId(runs: boolean): Promise<number> {
  const child = spawn(process.execPath, ["-e", runs ? "setInterval(() => {}, 1000)" : ""], { stdio: "ignore" });
  children.push(child);
  if (!runs) await once(child, "exit");
  else await once(child, "spawn");
  return child.pid!;
}
async function lockText(holder: { readonly pid: number; readonly at?: number; readonly host?: DreamLockHost | null }): Promise<string> {
  const host = holder.host === null ? undefined : (holder.host ?? (await dreamLockHost()));
  return JSON.stringify({ dreamId: "dream_held", pid: holder.pid, acquiredAt: new Date(holder.at ?? Date.now()).toISOString(), ...host });
}
const dreamOver = async (file: string, lock: string): Promise<unknown> => {
  await writeFile(`${file}.dream.lock`, lock);
  return new DreamingEngine({ store: open(file) }).runDreamCycle({}).then(
    (receipt) => receipt.status,
    (error: { readonly code?: string }) => error.code,
  );
};

describe("the lock of a dream", () => {
  it("is taken over at once when its process is gone on this machine", async () => {
    const file = await memoryFile();
    expect(await dreamOver(file, await lockText({ pid: await processId(false) }))).toBe("applied");
    expect((await readdir(path.dirname(file))).filter((name) => name.includes(".dream.lock"))).toEqual([]);
  });

  it("is waited for while its process id is in use, by whichever process", async () => {
    const file = await memoryFile();
    for (const pid of [await processId(true), process.pid]) expect(await dreamOver(file, await lockText({ pid }))).toBe("DREAM_LOCKED");
  });

  it("is waited for when it was made elsewhere, or does not say where", async () => {
    const file = await memoryFile();
    const pid = await processId(false);
    const here = (await dreamLockHost())!;
    const others: Array<DreamLockHost | null> = [{ ...here, host: "another machine" }, null];
    if (here.bootedAt !== undefined) others.push({ ...here, bootedAt: here.bootedAt - 60 }, { host: here.host });
    for (const host of others) expect(await dreamOver(file, await lockText({ pid, host }))).toBe("DREAM_LOCKED");
  });

  it("still gives way when it is old, wherever it was made", async () => {
    const file = await memoryFile();
    const lock = await lockText({ pid: process.pid, host: null, at: Date.now() - 6 * 60_000 });
    expect(await dreamOver(file, lock)).toBe("applied");
  });

  it.each(["", "{", "null", "[]", '"text"', "7", '{"pid":1}', '{"pid":"1"}', '{"pid":-1}'])("is waited for when it cannot be read (%s)", async (lock) => {
    expect(await dreamOver(await memoryFile(), lock)).toBe("DREAM_LOCKED");
  });

  it("is removed by one of many that find it, and never when it has changed since", async () => {
    const file = `${await memoryFile()}.dream.lock`;
    const gone = await lockText({ pid: await processId(false) });
    for (let round = 0; round < 20; round += 1) {
      await writeFile(file, gone);
      const removed = await Promise.all(Array.from({ length: 8 }, () => removeLockOfGoneProcess(file, gone)));
      expect(removed.filter(Boolean)).toHaveLength(1);
    }
    await writeFile(file, "a newer lock");
    expect(await removeLockOfGoneProcess(file, gone)).toBe(false);
    expect(await readFile(file, "utf8")).toBe("a newer lock");
  });
});
