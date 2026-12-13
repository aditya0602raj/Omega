import { describe, expect, it } from "vitest";
import { CassandraMemoryStore, type CassandraCqlClient, type CqlResult } from "./memory-cassandra.js";
import { FalkorDbMemoryStore, falkorDecode } from "./memory-falkordb.js";
import { MemgraphMemoryStore } from "./memory-memgraph.js";
import type { BoltQueryClient, BoltRunResult } from "./memory-memgraph-client.js";
import { MongoDbMemoryStore } from "./memory-mongodb.js";
import type { BsonDocument } from "./memory-mongodb-bson.js";
import type { MongoCommandClient } from "./memory-mongodb-client.js";
import { RedisMemoryStore } from "./memory-redis.js";
import type { RedisCommandClient, RedisReply } from "./memory-redis-client.js";

const TENANTS = 2_000;
const RECORDS_PER_TENANT = 5;

function seedRecords() {
  const out: Array<{ id: string; orgId: string; workspaceId: string; agentId: string; content: string; seq: number }> = [];
  let seq = 0;
  for (let t = 0; t < TENANTS; t += 1) {
    const orgId = `org-${t}`;
    const workspaceId = `ws-${t}`;
    const agentId = `agent-${t}`;
    for (let k = 0; k < RECORDS_PER_TENANT; k += 1) {
      seq += 1;
      out.push({
        id: `rec-${t}-${k}`,
        orgId,
        workspaceId,
        agentId,
        content: `Tenant ${t} secret fact #${k}: alpha-marker-${t}`,
        seq
      });
    }
  }
  return out;
}

describe("Multi-tenant DB-layer indexing across Redis, MongoDB, FalkorDB, Memgraph, and Cassandra", () => {
  it("RedisMemoryStore pushes workspace bucket lookup to SMEMBERS + HMGET without HGETALL", async () => {
    const recordsHash = new Map<string, string>();
    const seqHash = new Map<string, string>();
    const bucketsHash = new Map<string, string>();
    const bucketSets = new Map<string, Set<string>>();
    const searchCalls: string[][] = [];
    let tracking = false;

    const client: RedisCommandClient = {
      async send(...args: readonly string[]): Promise<RedisReply> {
        if (tracking) searchCalls.push([...args]);
        const [cmd, key, ...rest] = args;
        if (cmd === "HSET") {
          const field = rest[0]!;
          const val = rest[1]!;
          if (key?.endsWith(":records")) recordsHash.set(field, val);
          else if (key?.endsWith(":seq")) seqHash.set(field, val);
          else if (key?.endsWith(":buckets")) bucketsHash.set(field, val);
          return 1;
        }
        if (cmd === "HGET") {
          if (key?.endsWith(":buckets")) return bucketsHash.get(rest[0]!) ?? null;
          return recordsHash.get(rest[0]!) ?? null;
        }
        if (cmd === "SADD") {
          let set = bucketSets.get(key!);
          if (!set) { set = new Set(); bucketSets.set(key!, set); }
          set.add(rest[0]!);
          return 1;
        }
        if (cmd === "SMEMBERS") {
          return [...(bucketSets.get(key!) ?? [])];
        }
        if (cmd === "HMGET") {
          return rest.map((id) => recordsHash.get(id) ?? null);
        }
        if (cmd === "HGETALL") {
          if (key?.endsWith(":seq")) {
            const flat: string[] = [];
            for (const [k, v] of seqHash) flat.push(k, v);
            return flat;
          }
          const flat: string[] = [];
          for (const [k, v] of recordsHash) flat.push(k, v);
          return flat;
        }
        return 1;
      }
    };

    const store = await RedisMemoryStore.open({ client, embedder: null, lexical: null, graph: false });
    for (const item of seedRecords()) {
      await store.putExact({
        id: item.id,
        scope: "workspace",
        orgId: item.orgId,
        workspaceId: item.workspaceId,
        agentId: item.agentId,
        content: item.content,
        tags: ["fact"],
        importance: 0.7,
        createdAt: "2026-12-13T00:00:00.000Z",
        updatedAt: "2026-12-13T00:00:00.000Z"
      });
    }

    tracking = true;
    const t0 = performance.now();
    const hits = await store.search({
      text: "alpha-marker-1234",
      scopes: ["workspace"],
      orgId: "org-1234",
      workspaceId: "ws-1234",
      limit: 5
    });
    const elapsedMs = performance.now() - t0;

    expect(hits.length).toBe(5);
    expect(hits.every((h) => h.record.workspaceId === "ws-1234")).toBe(true);
    expect(searchCalls.some((c) => c[0] === "HGETALL")).toBe(false);
    expect(searchCalls.some((c) => c[0] === "SMEMBERS" && c[1]?.endsWith(":idx:workspace:ws-1234"))).toBe(true);
    const hmget = searchCalls.find((c) => c[0] === "HMGET");
    expect(hmget?.slice(2).length).toBe(5);
    expect(elapsedMs).toBeLessThan(100);
  });

  it("MongoDbMemoryStore filters by indexed bucket field and reads only the caller tenant", async () => {
    const byBucket = new Map<string, BsonDocument[]>();
    const searchFilters: Record<string, unknown>[] = [];
    let tracking = false;

    const client: MongoCommandClient = {
      async command(_db, command): Promise<BsonDocument> {
        if ("createIndexes" in command) return { ok: 1 };
        if ("update" in command) {
          const updates = command.updates as Array<{ u: BsonDocument }>;
          for (const upd of updates) {
            const bucket = String(upd.u.bucket ?? "");
            let list = byBucket.get(bucket);
            if (!list) { list = []; byBucket.set(bucket, list); }
            list.push(upd.u);
          }
          return { ok: 1, n: 1 };
        }
        if ("find" in command) {
          const filter = (command.filter ?? {}) as Record<string, unknown>;
          if (tracking) searchFilters.push(filter);
          const bucket = typeof filter.bucket === "string" ? filter.bucket : undefined;
          const docs = bucket !== undefined ? (byBucket.get(bucket) ?? []) : [];
          return { cursor: { firstBatch: docs, id: 0n, ns: "db.c" }, ok: 1 };
        }
        return { ok: 1 };
      }
    };

    const store = await MongoDbMemoryStore.open({ client, embedder: null, lexical: null, graph: false });
    for (const item of seedRecords()) {
      await store.putExact({
        id: item.id,
        scope: "workspace",
        orgId: item.orgId,
        workspaceId: item.workspaceId,
        agentId: item.agentId,
        content: item.content,
        tags: ["fact"],
        importance: 0.7,
        createdAt: "2026-12-13T00:00:00.000Z",
        updatedAt: "2026-12-13T00:00:00.000Z"
      });
    }

    tracking = true;
    const t0 = performance.now();
    const hits = await store.search({
      text: "alpha-marker-1234",
      scopes: ["workspace"],
      orgId: "org-1234",
      workspaceId: "ws-1234",
      limit: 5
    });
    const elapsedMs = performance.now() - t0;

    expect(hits.length).toBe(5);
    expect(hits.every((h) => h.record.workspaceId === "ws-1234")).toBe(true);
    expect(searchFilters).toEqual([{ bucket: "workspace:ws-1234" }]);
    expect(elapsedMs).toBeLessThan(100);
  });

  it("FalkorDbMemoryStore queries indexed r.bucket instead of scanning all Record nodes", async () => {
    const byBucket = new Map<string, string[]>();
    const searchQueries: string[] = [];
    let tracking = false;

    const client: RedisCommandClient = {
      async send(...args: readonly string[]): Promise<RedisReply> {
        if (args[0] === "GRAPH.CONFIG") return ["RESULTSET_SIZE", -1];
        const q = args[2] ?? "";
        if (tracking) searchQueries.push(q);
        if (q.includes("MERGE (r:Record")) {
          const recMatch = /rec='([^']*)'/.exec(q);
          const bucketMatch = /bucket='([^']*)'/.exec(q);
          if (recMatch && bucketMatch) {
            const bucket = falkorDecode(bucketMatch[1]!);
            let list = byBucket.get(bucket);
            if (!list) { list = []; byBucket.set(bucket, list); }
            list.push(recMatch[1]!);
          }
          return [[], [], []];
        }
        if (q.includes("MATCH (r:Record {bucket:$bucket})")) {
          const bucketMatch = /bucket='([^']*)'/.exec(q);
          const bucket = bucketMatch ? falkorDecode(bucketMatch[1]!) : "";
          const rows = (byBucket.get(bucket) ?? []).map((encoded) => [encoded]);
          return [["r.rec"], rows, []];
        }
        return [[], [], []];
      }
    };

    const store = await FalkorDbMemoryStore.open({ client, embedder: null, lexical: null, graph: false });
    for (const item of seedRecords()) {
      await store.putExact({
        id: item.id,
        scope: "workspace",
        orgId: item.orgId,
        workspaceId: item.workspaceId,
        agentId: item.agentId,
        content: item.content,
        tags: ["fact"],
        importance: 0.7,
        createdAt: "2026-12-13T00:00:00.000Z",
        updatedAt: "2026-12-13T00:00:00.000Z"
      });
    }

    tracking = true;
    const t0 = performance.now();
    const hits = await store.search({
      text: "alpha-marker-1234",
      scopes: ["workspace"],
      orgId: "org-1234",
      workspaceId: "ws-1234",
      limit: 5
    });
    const elapsedMs = performance.now() - t0;

    expect(hits.length).toBe(5);
    expect(hits.every((h) => h.record.workspaceId === "ws-1234")).toBe(true);
    expect(searchQueries.every((q) => q.includes("{bucket:$bucket}"))).toBe(true);
    expect(elapsedMs).toBeLessThan(100);
  });

  it("MemgraphMemoryStore queries indexed r.bucket instead of scanning all OmegaRecord nodes", async () => {
    const byBucket = new Map<string, string[]>();
    const searchStatements: Array<{ statement: string; parameters: Readonly<Record<string, unknown>> }> = [];
    let tracking = false;

    const client: BoltQueryClient = {
      async run(statement, parameters = {}): Promise<BoltRunResult> {
        if (tracking) searchStatements.push({ statement, parameters });
        if (statement.startsWith("MERGE (r:OmegaRecord")) {
          const bucket = String(parameters.bucket ?? "");
          const rec = String(parameters.rec ?? "");
          let list = byBucket.get(bucket);
          if (!list) { list = []; byBucket.set(bucket, list); }
          list.push(rec);
          return { fields: [], values: [] };
        }
        if (statement.includes("MATCH (r:OmegaRecord {bucket:$bucket})")) {
          const bucket = String(parameters.bucket ?? "");
          return { fields: ["rec"], values: (byBucket.get(bucket) ?? []).map((r) => [r]) };
        }
        return { fields: [], values: [] };
      }
    };

    const store = await MemgraphMemoryStore.open({ client, embedder: null, lexical: null, graph: false });
    for (const item of seedRecords()) {
      await store.putExact({
        id: item.id,
        scope: "workspace",
        orgId: item.orgId,
        workspaceId: item.workspaceId,
        agentId: item.agentId,
        content: item.content,
        tags: ["fact"],
        importance: 0.7,
        createdAt: "2026-12-13T00:00:00.000Z",
        updatedAt: "2026-12-13T00:00:00.000Z"
      });
    }

    tracking = true;
    const t0 = performance.now();
    const hits = await store.search({
      text: "alpha-marker-1234",
      scopes: ["workspace"],
      orgId: "org-1234",
      workspaceId: "ws-1234",
      limit: 5
    });
    const elapsedMs = performance.now() - t0;

    expect(hits.length).toBe(5);
    expect(hits.every((h) => h.record.workspaceId === "ws-1234")).toBe(true);
    expect(searchStatements.length).toBe(1);
    expect(searchStatements[0]?.parameters.bucket).toBe("workspace:ws-1234");
    expect(elapsedMs).toBeLessThan(100);
  });

  it("CassandraMemoryStore reads only the partitioned omega_bucket_records rows for the caller tenant", async () => {
    const byBucket = new Map<string, Array<[string, string]>>();
    const searchQueries: Array<{ query: string; params: readonly (string | null)[] }> = [];
    let tracking = false;

    const client: CassandraCqlClient = {
      async execute(query, params = []): Promise<CqlResult> {
        if (tracking) searchQueries.push({ query, params });
        if (query.startsWith("INSERT INTO omega_memory.omega_bucket_records")) {
          const bucket = params[1] ?? "";
          const id = params[2] ?? "";
          const rec = params[3] ?? "";
          let list = byBucket.get(bucket);
          if (!list) { list = []; byBucket.set(bucket, list); }
          list.push([id, rec]);
          return { kind: "void" };
        }
        if (query.startsWith("SELECT id, record FROM omega_memory.omega_bucket_records")) {
          const bucket = params[1] ?? "";
          return { kind: "rows", columns: ["id", "record"], rows: byBucket.get(bucket) ?? [] };
        }
        if (query.startsWith("SELECT")) return { kind: "rows", columns: [], rows: [] };
        return { kind: "void" };
      }
    };

    const store = await CassandraMemoryStore.open({ client, embedder: null, lexical: null, graph: false });
    for (const item of seedRecords()) {
      await store.putExact({
        id: item.id,
        scope: "workspace",
        orgId: item.orgId,
        workspaceId: item.workspaceId,
        agentId: item.agentId,
        content: item.content,
        tags: ["fact"],
        importance: 0.7,
        createdAt: "2026-12-13T00:00:00.000Z",
        updatedAt: "2026-12-13T00:00:00.000Z"
      });
    }

    tracking = true;
    const t0 = performance.now();
    const hits = await store.search({
      text: "alpha-marker-1234",
      scopes: ["workspace"],
      orgId: "org-1234",
      workspaceId: "ws-1234",
      limit: 5
    });
    const elapsedMs = performance.now() - t0;

    expect(hits.length).toBe(5);
    expect(hits.every((h) => h.record.workspaceId === "ws-1234")).toBe(true);
    expect(searchQueries.length).toBe(1);
    expect(searchQueries[0]?.query).toContain("omega_bucket_records");
    expect(searchQueries[0]?.params).toEqual(["omega_memory", "workspace:ws-1234"]);
    expect(elapsedMs).toBeLessThan(100);
  });
});
