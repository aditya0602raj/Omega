import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createPsqlBridge } from "./memory-pgvector-client.js";

/**
 * A stand-in for `psql`, run as `node fake-psql.mjs <stateDir> <mode> -X -q ... <connection>`. Each process
 * marks itself active in the state directory, so the tests see how many really ran at once.
 */
const FAKE_PSQL = `
import { appendFileSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [dir, mode] = process.argv.slice(2);
appendFileSync(join(dir, "calls"), "x");
const calls = readFileSync(join(dir, "calls"), "utf8").length;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
if (mode === "track" || mode.startsWith("sleep:")) {
  const mine = join(dir, "active-" + process.pid);
  writeFileSync(mine, "");
  appendFileSync(join(dir, "peaks"), readdirSync(dir).filter((name) => name.startsWith("active-")).length + "\\n");
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  // "sleep:stdin" takes the duration from the statement, so bridges with one command line can differ.
  await sleep(mode === "track" ? 40 : mode === "sleep:stdin" ? Number(input.replace(/\\D/g, "")) : Number(mode.slice(6)));
  unlinkSync(mine);
  process.stdout.write("[1]\\n");
} else if (mode.startsWith("refuse:")) {
  if (calls <= Number(mode.slice(7))) {
    process.stderr.write('psql: error: connection to server at "127.0.0.1", port 5432 failed: FATAL:  sorry, too many clients already\\n');
    process.exit(2);
  }
  process.stdout.write("[1]\\n");
} else if (mode === "syntax") {
  process.stderr.write('ERROR:  syntax error at or near "SELEC"\\n');
  process.exit(3);
}
`;

let dir: string;
let script: string;
let target = 0;

let savedCap: string | undefined;

beforeEach(() => {
  savedCap = process.env.OMEGA_PGVECTOR_MAX_CONNECTIONS;
  delete process.env.OMEGA_PGVECTOR_MAX_CONNECTIONS;
  dir = mkdtempSync(join(tmpdir(), "omega-fake-psql-"));
  script = join(dir, "fake-psql.mjs");
  writeFileSync(script, FAKE_PSQL);
  target += 1;
});

afterEach(() => {
  if (savedCap === undefined) {
    delete process.env.OMEGA_PGVECTOR_MAX_CONNECTIONS;
  } else {
    process.env.OMEGA_PGVECTOR_MAX_CONNECTIONS = savedCap;
  }
  rmSync(dir, { recursive: true, force: true });
});

/** A bridge to the fake psql. Each test gets its own connection string, so its own connection cap. */
function bridge(mode: string, options: { readonly maxConnections?: number; readonly timeoutMs?: number; readonly connection?: string } = {}) {
  return createPsqlBridge({
    command: process.execPath,
    commandArgs: [script, dir, mode],
    connectionString: options.connection ?? `postgresql://127.0.0.1:5432/limits${target}`,
    ...(options.maxConnections !== undefined ? { maxConnections: options.maxConnections } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {})
  });
}

function peak(): number {
  return Math.max(...readFileSync(join(dir, "peaks"), "utf8").trim().split("\n").map(Number));
}

function calls(): number {
  return readFileSync(join(dir, "calls"), "utf8").length;
}

describe("the psql bridge's connection cap", () => {
  it("serves waiters in arrival order, so a bridge with a lower cap is not starved by one with a higher cap", async () => {
    const connection = `postgresql://127.0.0.1:5432/fifo${target}`;
    const low = bridge("sleep:stdin", { maxConnections: 1, connection });
    const high = bridge("sleep:stdin", { maxConnections: 3, connection });
    const order: string[] = [];
    const highs = Array.from({ length: 3 }, (_, i) => high.query("SELECT 100").then(() => order.push(`high${i}`)));
    const lowDone = low.query("SELECT 10").then(() => order.push("low"));
    const later = Array.from({ length: 6 }, (_, i) => high.query("SELECT 600").then(() => order.push(`later${i}`)));
    await Promise.all([...highs, lowDone, ...later]);
    // The low-cap statement queued before the later ones, so it gets the next free connection and its 10 ms
    // statement ends long before any 600 ms later one. Letting later ones overtake it would run it last.
    expect(order.indexOf("low")).toBeLessThan(order.findIndex((name) => name.startsWith("later")));
  });

  it("runs at most the default number of psql processes at once and queues the rest", async () => {
    const client = bridge("track");
    const results = await Promise.all(Array.from({ length: 20 }, () => client.query("SELECT 1")));
    expect(results).toEqual(Array.from({ length: 20 }, () => [1]));
    expect(calls()).toBe(20);
    expect(peak()).toBeLessThanOrEqual(4); // the default cap
    expect(peak()).toBeGreaterThan(1);
  });

  it("shares one cap among every bridge in the process that targets the same server", async () => {
    const stores = Array.from({ length: 5 }, () => bridge("track", { maxConnections: 2 }));
    await Promise.all(stores.flatMap((client) => Array.from({ length: 4 }, () => client.query("SELECT 1"))));
    expect(calls()).toBe(20);
    expect(peak()).toBeLessThanOrEqual(2);
  });

  it("starts the statement timeout only once the statement has a connection", async () => {
    const client = bridge("sleep:300", { maxConnections: 1, timeoutMs: 2_000 });
    // Eight 300 ms statements through one connection take well over 2 s in all, but none runs anywhere near 2 s.
    await expect(Promise.all(Array.from({ length: 8 }, () => client.query("SELECT 1")))).resolves.toHaveLength(8);
    expect(peak()).toBe(1);
  });

  it("reads OMEGA_PGVECTOR_MAX_CONNECTIONS and rejects a value that is not a usable cap", async () => {
    const saved = process.env.OMEGA_PGVECTOR_MAX_CONNECTIONS;
    try {
      process.env.OMEGA_PGVECTOR_MAX_CONNECTIONS = "1";
      const client = bridge("track");
      await Promise.all(Array.from({ length: 6 }, () => client.query("SELECT 1")));
      expect(peak()).toBe(1);
      for (const bad of ["0", "-3", "2.5", "lots", "129"]) {
        process.env.OMEGA_PGVECTOR_MAX_CONNECTIONS = bad;
        expect(() => bridge("track")).toThrow(/OMEGA_PGVECTOR_MAX_CONNECTIONS must be an integer from 1 to 128/);
      }
      expect(() => bridge("track", { maxConnections: 0 })).toThrow(/psql\.maxConnections must be an integer from 1 to 128/);
    } finally {
      if (saved === undefined) {
        delete process.env.OMEGA_PGVECTOR_MAX_CONNECTIONS;
      } else {
        process.env.OMEGA_PGVECTOR_MAX_CONNECTIONS = saved;
      }
    }
  });
});

describe("the psql bridge when the server is full", () => {
  it("retries a connection Postgres refused with 'too many clients' and returns the result", async () => {
    await expect(bridge("refuse:3").query("SELECT 1")).resolves.toEqual([1]);
    expect(calls()).toBe(4);
  });

  it("reports the refusal once the timeout has passed", async () => {
    await expect(bridge("refuse:1000", { timeoutMs: 2_000 }).query("SELECT 1")).rejects.toThrow(
      /psql exited 2: .*too many clients already/
    );
    expect(calls()).toBeGreaterThan(1);
  });

  it("does not retry a statement that failed after it reached the server", async () => {
    await expect(bridge("syntax").query("SELEC 1")).rejects.toThrow(/psql exited 3: ERROR:  syntax error/);
    expect(calls()).toBe(1);
  });
});
