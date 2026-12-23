import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FileMemoryStore } from "./stores/memory.js";

// Windows without Developer Mode or elevation: a symlink is refused with EPERM, a junction is not. The refusals are
// simulated, so this runs on every host; the links themselves are real (on Windows they are real junctions).
const hooks = vi.hoisted(() => ({
  attempts: [] as (string | undefined)[],
  refuseJunctions: 0,
  refuseReads: false,
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const isLease = (file: unknown) => String(file).endsWith(".selection-dispatch.lock");
  const refused = (call: string) =>
    Object.assign(new Error(`EPERM: operation not permitted, ${call}`), { code: "EPERM" });
  return {
    ...actual,
    async symlink(...args: Parameters<typeof actual.symlink>) {
      const [target, link, type] = args;
      if (!isLease(link)) return actual.symlink(...args);
      hooks.attempts.push(type ?? undefined);
      if (type !== "junction") throw refused("symlink");
      if (hooks.refuseJunctions > 0) {
        hooks.refuseJunctions -= 1;
        throw refused("symlink");
      }
      // Node makes a junction's target absolute on Windows and ignores the type elsewhere.
      return actual.symlink(path.resolve(path.dirname(String(link)), String(target)), link, type);
    },
    async readlink(...args: Parameters<typeof actual.readlink>) {
      if (hooks.refuseReads && isLease(args[0])) throw refused("readlink");
      return actual.readlink(...args);
    },
  };
});

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
function onPlatform(value: NodeJS.Platform) {
  Object.defineProperty(process, "platform", { ...platform, value });
}
const FACT = { scope: "workspace" as const, workspaceId: "w", tags: [], importance: 0.5 };

describe("the dispatch lease on Windows without the symlink privilege", () => {
  let directory: string;
  let file: string;
  let lock: string;
  let store: FileMemoryStore;
  beforeEach(async () => {
    directory = await realpath(await mkdtemp(path.join(tmpdir(), "dispatch-lease-windows-")));
    file = path.join(directory, "memory.json");
    lock = `${file}.selection-dispatch.lock`;
    store = new FileMemoryStore(file, { selector: null, embedder: null, encryption: false });
    onPlatform("win32");
  });
  afterEach(async () => {
    Object.defineProperty(process, "platform", platform);
    Object.assign(hooks, { attempts: [], refuseJunctions: 0, refuseReads: false });
    await rm(directory, { recursive: true, force: true });
  });
  /** A lease left by `pid`, as the link type each kind of Windows process makes: a junction holds an absolute target. */
  async function leaveLease(form: "symlink" | "junction", pid: number) {
    const { symlink } =
      await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    const domain = createHash("sha256").update(hostname()).digest("hex").slice(0, 16);
    const owner = `omega-memory-dispatch-v1-${domain}-${pid}-00000000-0000-0000-0000-000000000000`;
    await symlink(form === "junction" ? path.join(directory, owner) : owner, lock, "junction");
  }

  it("puts, updates and deletes, and leaves no lease behind", async () => {
    const record = await store.put({ ...FACT, content: "first" });
    await store.update(record.id, { content: "second" });
    expect((await store.list()).map((row) => row.content)).toEqual(["second"]);
    expect(await store.delete(record.id)).toBe(true);
    expect(hooks.attempts.slice(0, 2)).toEqual([undefined, "junction"]);
    await expect(lstat(lock)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each(["symlink", "junction"] as const)("never steals a live owner's %s", async (form) => {
    const record = await store.put({ ...FACT, content: "kept" });
    await leaveLease(form, process.pid);
    await expect(store.delete(record.id, { lockTimeoutMs: 0 })).rejects.toMatchObject({
      code: "MEMORY_LOCK_TIMEOUT",
    });
    expect((await lstat(lock)).isSymbolicLink()).toBe(true);
    expect(await store.list()).toHaveLength(1);
  });

  it.each(["symlink", "junction"] as const)("reaps a dead owner's %s", async (form) => {
    const record = await store.put({ ...FACT, content: "removed" });
    await leaveLease(form, spawnSync(process.execPath, ["-e", ""]).pid);
    expect(await store.delete(record.id)).toBe(true);
    expect(await readdir(directory)).toEqual(["memory.json"]);
  });

  it("waits, and never steals, while the owner cannot be read", async () => {
    const record = await store.put({ ...FACT, content: "kept" });
    await leaveLease("junction", spawnSync(process.execPath, ["-e", ""]).pid);
    hooks.refuseReads = true;
    await expect(store.delete(record.id, { lockTimeoutMs: 0 })).rejects.toMatchObject({
      code: "MEMORY_LOCK_TIMEOUT",
    });
    expect((await lstat(lock)).isSymbolicLink()).toBe(true);
  });

  it("retries a name another process is just releasing", async () => {
    hooks.refuseJunctions = 2;
    await store.put({ ...FACT, content: "written" });
    expect(hooks.attempts).toEqual([undefined, "junction", "junction", "junction"]);
    expect(await store.list()).toHaveLength(1);
  });

  it("still fails with EPERM, writing nothing, when the directory stays unwritable", async () => {
    hooks.refuseJunctions = Number.POSITIVE_INFINITY;
    await expect(store.put({ ...FACT, content: "lost" })).rejects.toMatchObject({ code: "EPERM" });
    expect(await readdir(directory)).toEqual([]);
  });

  it("does not try a junction on another platform", async () => {
    onPlatform("linux");
    await expect(store.put({ ...FACT, content: "lost" })).rejects.toMatchObject({ code: "EPERM" });
    expect(hooks.attempts).toEqual([undefined]);
  });
});
