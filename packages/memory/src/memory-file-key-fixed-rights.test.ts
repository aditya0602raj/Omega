/** A key file on a disk that gives every file the same rights: the message names a way that works there. */
import type * as FsPromises from "node:fs/promises";
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FileMemoryStore } from "./stores/memory.js";

/** What chmod does: "works", or nothing ("silent"), or it is refused with this code. */
const at = vi.hoisted(() => ({ chmod: "works" }));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof FsPromises>();
  return {
    ...real,
    open: async (...args: Parameters<typeof real.open>) => {
      const handle = await real.open(...args);
      if (at.chmod !== "works")
        handle.chmod = async () => {
          if (at.chmod !== "silent") throw Object.assign(new Error(at.chmod), { code: at.chmod });
        };
      return handle;
    },
  };
});

const note = {
  ...{ kind: "note" as const, scope: "workspace" as const, workspaceId: "ws" },
  ...{ tags: [], importance: 0.5, content: "x" },
};
let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "omega-key-rights-"));
  file = path.join(dir, "memory.json");
});
afterEach(() => {
  at.chmod = "works";
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});
const refusal = async (encryption?: { keyFile: string }): Promise<Error> =>
  await new FileMemoryStore(file, encryption && { encryption }).list().then(
    () => new Error("not refused"),
    (error: Error) => error,
  );

describe.skipIf(process.platform === "win32")("a key file that other users can read", () => {
  it.each(["silent", "EPERM"])(
    "on a disk where chmod changes nothing (%s), the way that is named opens the memory",
    async (how) => {
      await new FileMemoryStore(file).put(note);
      chmodSync(`${file}.key`, 0o755);
      at.chmod = how;
      const error = await refusal();
      expect(error).toMatchObject({ name: "MemoryFileKeyError", code: "key_invalid" });
      expect(error.message).toContain("Nothing is lost");
      expect(error.message).toContain('OMEGA_MEMORY_FILE_KEY="$(cat <key file>)"');
      expect(error.message).not.toContain("Run chmod 600 on it");
      expect(error.message).not.toContain(dir);
      vi.stubEnv("OMEGA_MEMORY_FILE_KEY", readFileSync(`${file}.key`, "utf8").trim());
      expect((await new FileMemoryStore(file).list()).map(({ content }) => content)).toEqual(["x"]);
    },
  );

  it("on such a disk, a configured key file gets the same text", async () => {
    const keyFile = path.join(dir, "store.key");
    await new FileMemoryStore(file, { encryption: { keyFile } }).put(note);
    chmodSync(keyFile, 0o644);
    at.chmod = "silent";
    expect((await refusal({ keyFile })).message).toContain("Nothing is lost");
  });

  it("on an ordinary disk the text and the rights of the file stay as they were", async () => {
    await new FileMemoryStore(file).put(note);
    chmodSync(`${file}.key`, 0o644);
    expect((await refusal()).message).toBe(
      "The memory key file is readable by other users or is owned by another user. Run chmod 600 on it (as its owner) before it is used.",
    );
    expect(statSync(`${file}.key`).mode & 0o777).toBe(0o644);
  });

  it("of another owner, the text stays as it was on such a disk too", async () => {
    await new FileMemoryStore(file).put(note);
    at.chmod = "silent";
    vi.spyOn(process, "getuid").mockReturnValue(process.getuid!() + 1);
    expect((await refusal()).message).toContain("Run chmod 600 on it (as its owner)");
  });
});
