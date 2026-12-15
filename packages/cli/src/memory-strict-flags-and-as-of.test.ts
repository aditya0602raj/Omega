import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBitemporalEnvelope, FileMemoryStore, withBitemporalEnvelope } from "@omega/core";
import { memoryCommand } from "./memory-command.js";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.useRealTimers();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

function capture() {
  let out = "";
  let err = "";
  return {
    io: {
      stdout: {
        write: (s: string) => {
          out += s;
          return true;
        },
      },
      stderr: {
        write: (s: string) => {
          err += s;
          return true;
        },
      },
      stdin: process.stdin,
    },
    out: () => out,
    err: () => err,
  };
}

describe("omega memory strict flag rejection across every verb and --as-of point-in-time search", () => {
  const STRICT_EXIT2_VERBS = [
    "put",
    "list",
    "search",
    "block",
    "link",
    "conflicts",
    "operations",
    "project",
    "snapshot",
    "consolidation",
    "rest-cycle",
    "event-log",
    "lessons",
    "export",
    "import",
    "team",
    "dream",
    "multimodal",
    "ingest",
    "brief",
    "doctor",
    "mcp",
    "proxy",
    "evolve",
    "audit-global",
    "key",
    "quarantine",
    "status",
    "repair-tenant-ids",
    "erase",
  ] as const;

  it.each(STRICT_EXIT2_VERBS)(
    "omega memory %s rejects unknown flag --bogus-flag-xyz with exit 2",
    async (verb) => {
      const dir = await makeTempDir(`omega-mem-strict-${verb}-`);
      const storeFile = path.join(dir, "memory.json");
      const cap = capture();
      const code = await memoryCommand(
        [verb, "--store", storeFile, "--bogus-flag-xyz", "1", "--json"],
        cap.io,
      );
      expect(code, `verb ${verb} must exit 2 on unknown flag`).toBe(2);
      const combined = `${cap.out()}\n${cap.err()}`;
      expect(combined).toContain("--bogus-flag-xyz");
    },
  );

  it("omega memory delete strictly rejects unknown flag --bogus-flag-xyz before opening the store", async () => {
    const dir = await makeTempDir("omega-mem-strict-delete-");
    const storeFile = path.join(dir, "memory.json");
    const cap = capture();
    await expect(
      memoryCommand(
        ["delete", "mem_1", "--store", storeFile, "--bogus-flag-xyz", "1", "--json"],
        cap.io,
      ),
    ).rejects.toThrow(/does not take --bogus-flag-xyz/);
  });

  it("reproduces the full search --as-of, --as-of=, --asof typo, --bogus, and put --valid-from suite", async () => {
    const dir = await makeTempDir("omega-mem-asof-full-");
    const storeFile = path.join(dir, "memory.json");

    const putCap = capture();
    const putCode = await memoryCommand(
      [
        "put",
        "--store",
        storeFile,
        "--content",
        "skylab-mint-planet",
        "--importance",
        "0.87",
        "--workspace-id",
        "memoryProbe",
        "--json",
      ],
      putCap.io,
    );
    expect(putCode).toBe(0);

    const s1 = capture();
    const rc1 = await memoryCommand(
      [
        "search",
        "--store",
        storeFile,
        "--project",
        "memoryProbe",
        "--query",
        "skylab-mint-planet",
        "--as-of",
        "2000-01-01",
        "--json",
      ],
      s1.io,
    );
    expect(rc1).toBe(0);
    expect((JSON.parse(s1.out()) as { count: number }).count).toBe(0);

    const s2 = capture();
    const rc2 = await memoryCommand(
      [
        "search",
        "--store",
        storeFile,
        "--project",
        "memoryProbe",
        "--query",
        "skylab-mint-planet",
        "--as-of=2000-01-01",
        "--json",
      ],
      s2.io,
    );
    expect(rc2).toBe(0);
    expect((JSON.parse(s2.out()) as { count: number }).count).toBe(0);

    const s3 = capture();
    const rc3 = await memoryCommand(
      [
        "search",
        "--store",
        storeFile,
        "--project",
        "memoryProbe",
        "--query",
        "skylab-mint-planet",
        "--bogus",
        "x",
        "--json",
      ],
      s3.io,
    );
    expect(rc3).toBe(2);
    expect(s3.out()).toContain("--bogus");

    const s4 = capture();
    const rc4 = await memoryCommand(
      [
        "search",
        "--store",
        storeFile,
        "--project",
        "memoryProbe",
        "--query",
        "skylab-mint-planet",
        "--asof",
        "2000-01-01",
        "--json",
      ],
      s4.io,
    );
    expect(rc4).toBe(2);
    expect(s4.out()).toContain("--asof");
    expect(s4.out()).toContain("--as-of");

    const badPut = capture();
    const badPutRc = await memoryCommand(
      [
        "put",
        "--store",
        storeFile,
        "--content",
        "should-not-write",
        "--importance",
        "0.5",
        "--workspace-id",
        "memoryProbe",
        "--valid-from",
        "2000-01-01",
      ],
      badPut.io,
    );
    expect(badPutRc).toBe(2);
    expect(badPut.err()).toContain("--valid-from");
    expect(badPut.out()).toBe("");
    const records = await new FileMemoryStore(storeFile).list();
    expect(records.some((r) => r.content === "should-not-write")).toBe(false);
  });

  it("writes invalid --as-of errors to stderr in text mode, applies --as-of before --limit, and respects bitemporal invalidation", async () => {
    const dir = await makeTempDir("omega-mem-asof-edge-");
    const storeFile = path.join(dir, "memory.json");
    const store = new FileMemoryStore(storeFile);

    const badText = capture();
    const badTextRc = await memoryCommand(
      [
        "search",
        "--store",
        storeFile,
        "--workspace-id",
        "ws_edge",
        "--query",
        "beacon",
        "--as-of",
        "not-a-date",
      ],
      badText.io,
    );
    expect(badTextRc).toBe(2);
    expect(badText.out()).toBe("");
    expect(badText.err()).toContain("Invalid --as-of date");

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2024-01-01T00:00:00.000Z"));
    const oldRec = await store.put({
      scope: "workspace",
      workspaceId: "ws_edge",
      kind: "semantic",
      content: "beacon historical record alpha",
      tags: ["hist"],
      importance: 0.4,
      metadata: withBitemporalEnvelope(
        undefined,
        createBitemporalEnvelope({
          validFrom: "2024-01-01T00:00:00.000Z",
          recordedAt: "2024-01-01T00:00:00.000Z",
        }),
      ),
    });
    await store.put({
      scope: "workspace",
      workspaceId: "ws_edge",
      kind: "semantic",
      content: "beacon expired record beta",
      tags: ["hist"],
      importance: 0.9,
      metadata: withBitemporalEnvelope(
        undefined,
        createBitemporalEnvelope({
          validFrom: "2024-01-01T00:00:00.000Z",
          recordedAt: "2024-01-01T00:00:00.000Z",
          validTo: "2025-01-01T00:00:00.000Z",
          invalidatedAt: "2025-01-01T00:00:00.000Z",
        }),
      ),
    });
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    await store.put({
      scope: "workspace",
      workspaceId: "ws_edge",
      kind: "semantic",
      content: "beacon newer record gamma",
      tags: ["hist"],
      importance: 0.99,
      metadata: withBitemporalEnvelope(
        undefined,
        createBitemporalEnvelope({
          validFrom: "2026-01-01T00:00:00.000Z",
          recordedAt: "2026-01-01T00:00:00.000Z",
        }),
      ),
    });
    vi.useRealTimers();

    const cap = capture();
    const rc = await memoryCommand(
      [
        "search",
        "--store",
        storeFile,
        "--workspace-id",
        "ws_edge",
        "--query",
        "beacon",
        "--as-of",
        "2025-06-01T00:00:00.000Z",
        "--limit",
        "1",
        "--json",
      ],
      cap.io,
    );
    expect(rc).toBe(0);
    const parsed = JSON.parse(cap.out()) as {
      count: number;
      results: Array<{ record: { id: string } }>;
    };
    expect(parsed.count).toBe(1);
    expect(parsed.results[0]!.record.id).toBe(oldRec.id);
  });
});
