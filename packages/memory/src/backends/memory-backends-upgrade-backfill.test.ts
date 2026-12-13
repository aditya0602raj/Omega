import { describe, expect, it } from "vitest";
import type { MemoryRecord } from "../types.js";
import { CassandraMemoryStore, type CassandraCqlClient, type CqlResult } from "./memory-cassandra.js";
import { FalkorDbMemoryStore, falkorDecode, falkorEncode } from "./memory-falkordb.js";
import { MemgraphMemoryStore } from "./memory-memgraph.js";
import type { BoltQueryClient, BoltRunResult } from "./memory-memgraph-client.js";
import { MongoDbMemoryStore } from "./memory-mongodb.js";
import type { BsonDocument } from "./memory-mongodb-bson.js";
import type { MongoCommandClient } from "./memory-mongodb-client.js";
import { RedisMemoryStore } from "./memory-redis.js";
import type { RedisCommandClient, RedisReply } from "./memory-redis-client.js";

const LEGACY_RECORDS: readonly MemoryRecord[] = [
  {
    id: "legacy-a-1",
    scope: "workspace",
    orgId: "org-a",
    workspaceId: "ws-a",
    agentId: "agent-a",
    content: "Legacy workspace alpha invoice policy 9901",
    tags: ["policy"],
    importance: 0.8,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z"
  },
  {
    id: "legacy-b-1",
    scope: "workspace",
    orgId: "org-b",
    workspaceId: "ws-b",
    agentId: "agent-b",
    content: "Legacy workspace beta secret policy 9902",
    tags: ["policy"],
    importance: 0.8,
    createdAt: "2026-12-01T00:00:01.000Z",
    updatedAt: "2026-12-01T00:00:01.000Z"
  },
  {
    id: "legacy-user-1",
    scope: "user",
    orgId: "org-a",
    workspaceId: "ws-a",
    ownerId: "user-alice",
    content: "Legacy user preference dark mode 9903",
    tags: ["pref"],
    importance: 0.7,
    createdAt: "2026-12-01T00:00:02.000Z",
    updatedAt: "2026-12-01T00:00:02.000Z"
  }
];

describe("Upgrade backfill of pre-bucket records on open across all five server-backed memory stores", () => {
  it("RedisMemoryStore backfills pre-bucket records on open and is idempotent on reopen", async () => {
    const recordsHash = new Map<string, string>();
    const seqHash = new Map<string, string>();
    const bucketsHash = new Map<string, string>();
    const bucketSets = new Map<string, Set<string>>();
    // Seed pre-PR schema: records + seq only, NO buckets hash and NO idx:* sets.
    LEGACY_RECORDS.forEach((rec, idx) => {
      recordsHash.set(rec.id, JSON.stringify(rec));
      seqHash.set(rec.id, String(idx + 1));
    });

    const recorded: string[][] = [];
    const client: RedisCommandClient = {
      async send(...args: readonly string[]): Promise<RedisReply> {
        recorded.push([...args]);
        const [cmd, key, ...rest] = args;
        if (cmd === "HGETALL") {
          const map = key?.endsWith(":seq") ? seqHash : key?.endsWith(":buckets") ? bucketsHash : recordsHash;
          const flat: string[] = [];
          for (const [k, v] of map) flat.push(k, v);
          return flat;
        }
        if (cmd === "HMGET") return rest.map((id) => recordsHash.get(id) ?? null);
        if (cmd === "HGET") return (key?.endsWith(":buckets") ? bucketsHash : recordsHash).get(rest[0]!) ?? null;
        if (cmd === "HSET") {
          if (key?.endsWith(":records")) recordsHash.set(rest[0]!, rest[1]!);
          else if (key?.endsWith(":seq")) seqHash.set(rest[0]!, rest[1]!);
          else if (key?.endsWith(":buckets")) bucketsHash.set(rest[0]!, rest[1]!);
          return 1;
        }
        if (cmd === "SADD") {
          let set = bucketSets.get(key!);
          if (!set) { set = new Set(); bucketSets.set(key!, set); }
          set.add(rest[0]!);
          return 1;
        }
        if (cmd === "SMEMBERS") return [...(bucketSets.get(key!) ?? [])];
        if (cmd === "SUNION") {
          const out = new Set<string>();
          for (const k of [key!, ...rest]) for (const id of bucketSets.get(k) ?? []) out.add(id);
          return [...out];
        }
        return 1;
      }
    };

    const store = await RedisMemoryStore.open({ client, embedder: null, lexical: null, graph: false });
    recorded.length = 0;

    const hitsA = await store.search({ text: "invoice policy 9901", scopes: ["workspace"], orgId: "org-a", workspaceId: "ws-a" });
    expect(hitsA.map((h) => h.record.id)).toEqual(["legacy-a-1"]);
    expect(recorded.some((c) => c[0] === "HGETALL")).toBe(false);

    const hitsB = await store.search({ text: "beta secret policy 9902", scopes: ["workspace"], orgId: "org-b", workspaceId: "ws-b" });
    expect(hitsB.map((h) => h.record.id)).toEqual(["legacy-b-1"]);

    const hitsUser = await store.search({ text: "dark mode 9903", scopes: ["user"], orgId: "org-a", workspaceId: "ws-a", ownerId: "user-alice" });
    expect(hitsUser.map((h) => h.record.id)).toEqual(["legacy-user-1"]);

    // Reopen must perform zero backfill writes.
    recorded.length = 0;
    await RedisMemoryStore.open({ client, embedder: null, lexical: null, graph: false });
    expect(recorded.some((c) => c[0] === "SADD" || c[0] === "HSET" || c[0] === "HMGET")).toBe(false);
  });

  it("MongoDbMemoryStore backfills pre-bucket documents on open and is idempotent on reopen", async () => {
    const docs = new Map<string, BsonDocument>();
    // Seed pre-PR documents without a `bucket` property.
    LEGACY_RECORDS.forEach((rec, idx) => {
      docs.set(rec.id, { _id: rec.id, record: JSON.stringify(rec), seq: idx + 1 });
    });

    const recorded: BsonDocument[] = [];
    const client: MongoCommandClient = {
      async command(_db: string, cmd: BsonDocument): Promise<BsonDocument> {
        recorded.push(cmd);
        if (typeof cmd.createIndexes === "string") return { ok: 1 };
        if (typeof cmd.find === "string") {
          const filter = (cmd.filter ?? {}) as Record<string, unknown>;
          const matched: BsonDocument[] = [];
          for (const doc of docs.values()) {
            const idFilter = filter._id as { $in?: string[] } | string | undefined;
            const bucketFilter = filter.bucket as { $in?: string[] } | string | undefined;
            if (typeof idFilter === "string" && doc._id !== idFilter) continue;
            if (idFilter && typeof idFilter === "object" && Array.isArray(idFilter.$in) && !idFilter.$in.includes(String(doc._id))) continue;
            if (typeof bucketFilter === "string" && doc.bucket !== bucketFilter) continue;
            if (bucketFilter && typeof bucketFilter === "object" && Array.isArray(bucketFilter.$in) && !bucketFilter.$in.includes(String(doc.bucket))) continue;
            matched.push({ ...doc });
          }
          return { ok: 1, cursor: { id: 0n, firstBatch: matched } };
        }
        if (typeof cmd.update === "string") {
          for (const u of (cmd.updates as Array<{ q: { _id: string }; u: BsonDocument }>)) {
            docs.set(u.q._id, { ...u.u });
          }
          return { ok: 1, n: 1 };
        }
        return { ok: 1 };
      }
    };

    const store = await MongoDbMemoryStore.open({ client, embedder: null, lexical: null, graph: false });
    recorded.length = 0;

    const hitsA = await store.search({ text: "invoice policy 9901", scopes: ["workspace"], orgId: "org-a", workspaceId: "ws-a" });
    expect(hitsA.map((h) => h.record.id)).toEqual(["legacy-a-1"]);
    expect(recorded.every((c) => c.find !== undefined && Object.keys((c.filter ?? {}) as object).length > 0)).toBe(true);

    const hitsB = await store.search({ text: "beta secret policy 9902", scopes: ["workspace"], orgId: "org-b", workspaceId: "ws-b" });
    expect(hitsB.map((h) => h.record.id)).toEqual(["legacy-b-1"]);

    recorded.length = 0;
    await MongoDbMemoryStore.open({ client, embedder: null, lexical: null, graph: false });
    expect(recorded.some((c) => c.update !== undefined)).toBe(false);
  });

  it("FalkorDbMemoryStore backfills pre-bucket nodes on open and is idempotent on reopen", async () => {
    const nodes = new Map<string, { rid: string; rec: string; seq: number; bucket?: string }>();
    LEGACY_RECORDS.forEach((rec, idx) => {
      nodes.set(rec.id, { rid: falkorEncode(rec.id), rec: falkorEncode(JSON.stringify(rec)), seq: idx + 1 });
    });

    const recorded: string[] = [];
    const client: RedisCommandClient = {
      async send(...args: readonly string[]): Promise<RedisReply> {
        const [cmd, , queryText = ""] = args;
        if (cmd === "GRAPH.CONFIG") return ["RESULTSET_SIZE", 0];
        recorded.push(queryText);
        if (queryText.includes("CREATE INDEX")) return [[], [], []];
        if (queryText.includes("RETURN r.rid, r.seq, r.bucket")) {
          const rows = [...nodes.values()].map((n) => [n.rid, n.seq, n.bucket ?? null]);
          return [["r.rid", "r.seq", "r.bucket"], rows, []];
        }
        if (queryText.includes("MERGE (r:Record")) {
          const headerEnd = queryText.indexOf(" MERGE ");
          const paramsPart = queryText.slice("CYPHER ".length, headerEnd);
          const rid = /rid='([^']*)'/.exec(paramsPart)?.[1] ?? "";
          const seq = Number(/seq=(\d+)/.exec(paramsPart)?.[1] ?? 0);
          const bucket = /bucket='([^']*)'/.exec(paramsPart)?.[1] ?? "";
          const existing = nodes.get(falkorDecode(rid));
          if (existing) {
            existing.seq = seq;
            existing.bucket = falkorDecode(bucket);
          }
          return [[], [], []];
        }
        if (queryText.includes("MATCH (r:Record {bucket:$bucket})")) {
          const bucket = falkorDecode(/bucket='([^']*)'/.exec(queryText)?.[1] ?? "");
          const rows = [...nodes.values()].filter((n) => n.bucket === bucket).sort((a, b) => a.seq - b.seq).map((n) => [n.rec]);
          return [["r.rec"], rows, []];
        }
        if (queryText.includes("MATCH (r:Record) RETURN r.rec ORDER BY r.seq")) {
          const rows = [...nodes.values()].sort((a, b) => a.seq - b.seq).map((n) => [n.rec]);
          return [["r.rec"], rows, []];
        }
        return [[], [], []];
      }
    };

    const store = await FalkorDbMemoryStore.open({ client, embedder: null, lexical: null, graph: false });
    recorded.length = 0;

    const hitsA = await store.search({ text: "invoice policy 9901", scopes: ["workspace"], orgId: "org-a", workspaceId: "ws-a" });
    expect(hitsA.map((h) => h.record.id)).toEqual(["legacy-a-1"]);
    expect(recorded.every((q) => q.includes("bucket"))).toBe(true);

    const hitsUser = await store.search({ text: "dark mode 9903", scopes: ["user"], orgId: "org-a", workspaceId: "ws-a", ownerId: "user-alice" });
    expect(hitsUser.map((h) => h.record.id)).toEqual(["legacy-user-1"]);

    recorded.length = 0;
    await FalkorDbMemoryStore.open({ client, embedder: null, lexical: null, graph: false });
    expect(recorded.some((q) => q.includes("MERGE (r:Record"))).toBe(false);
  });

  it("MemgraphMemoryStore backfills pre-bucket nodes on open and is idempotent on reopen", async () => {
    const nodes = new Map<string, { prefix: string; rid: string; rec: string; seq: number; bucket?: string }>();
    LEGACY_RECORDS.forEach((rec, idx) => {
      nodes.set(rec.id, { prefix: "omega_memory", rid: rec.id, rec: JSON.stringify(rec), seq: idx + 1 });
    });

    const recorded: string[] = [];
    const client: BoltQueryClient = {
      async run(statement: string, params: Readonly<Record<string, unknown>> = {}): Promise<BoltRunResult> {
        recorded.push(statement);
        if (statement.startsWith("CREATE INDEX")) return { fields: [], values: [] };
        if (statement.includes("RETURN r.rid AS rid, r.seq AS seq, r.bucket AS bucket")) {
          const vals = [...nodes.values()].filter((n) => n.prefix === params.prefix).map((n) => [n.rid, n.seq, n.bucket ?? null]);
          return { fields: ["rid", "seq", "bucket"], values: vals };
        }
        if (statement.includes("MERGE (r:OmegaRecord")) {
          const rid = String(params.rid);
          const existing = nodes.get(rid);
          if (existing) {
            existing.rec = String(params.rec);
            existing.seq = Number(params.seq);
            existing.bucket = String(params.bucket);
          }
          return { fields: [], values: [] };
        }
        if (statement.includes("MATCH (r:OmegaRecord {bucket:$bucket})")) {
          const vals = [...nodes.values()]
            .filter((n) => n.prefix === params.prefix && n.bucket === params.bucket)
            .sort((a, b) => a.seq - b.seq)
            .map((n) => [n.rec]);
          return { fields: ["rec"], values: vals };
        }
        if (statement.includes("MATCH (r:OmegaRecord {prefix:$prefix}) RETURN r.rec AS rec ORDER BY r.seq")) {
          const vals = [...nodes.values()]
            .filter((n) => n.prefix === params.prefix)
            .sort((a, b) => a.seq - b.seq)
            .map((n) => [n.rec]);
          return { fields: ["rec"], values: vals };
        }
        return { fields: [], values: [] };
      }
    };

    const store = await MemgraphMemoryStore.open({ client, embedder: null, lexical: null, graph: false });
    recorded.length = 0;

    const hitsA = await store.search({ text: "invoice policy 9901", scopes: ["workspace"], orgId: "org-a", workspaceId: "ws-a" });
    expect(hitsA.map((h) => h.record.id)).toEqual(["legacy-a-1"]);
    expect(recorded.every((q) => q.includes("bucket"))).toBe(true);

    const hitsB = await store.search({ text: "beta secret policy 9902", scopes: ["workspace"], orgId: "org-b", workspaceId: "ws-b" });
    expect(hitsB.map((h) => h.record.id)).toEqual(["legacy-b-1"]);

    recorded.length = 0;
    await MemgraphMemoryStore.open({ client, embedder: null, lexical: null, graph: false });
    expect(recorded.some((q) => q.includes("MERGE (r:OmegaRecord"))).toBe(false);
  });

  it("CassandraMemoryStore backfills omega_bucket_records on open and is idempotent on reopen", async () => {
    const legacyTable = new Map<string, { record: string; seq: string }>();
    const bucketTable = new Map<string, Map<string, string>>();
    LEGACY_RECORDS.forEach((rec, idx) => {
      legacyTable.set(rec.id, { record: JSON.stringify(rec), seq: String(idx + 1) });
    });

    const recorded: string[] = [];
    const client: CassandraCqlClient = {
      async execute(query: string, params: readonly (string | null)[] = []): Promise<CqlResult> {
        recorded.push(query);
        if (query.startsWith("CREATE ")) return { kind: "void" };
        if (query.startsWith("SELECT id, seq FROM") && query.includes("omega_records")) {
          return { kind: "rows", columns: ["id", "seq"], rows: [...legacyTable.entries()].map(([id, v]) => [id, v.seq]) };
        }
        if (query.startsWith("SELECT id, record FROM") && query.includes("omega_records")) {
          return { kind: "rows", columns: ["id", "record"], rows: [...legacyTable.entries()].map(([id, v]) => [id, v.record]) };
        }
        if (query.startsWith("SELECT id FROM") && query.includes("omega_bucket_records")) {
          const bucket = String(params[1] ?? "");
          const rows = [...(bucketTable.get(bucket)?.keys() ?? [])].map((id) => [id]);
          return { kind: "rows", columns: ["id"], rows };
        }
        if (query.startsWith("SELECT id, record FROM") && query.includes("omega_bucket_records")) {
          const bucket = String(params[1] ?? "");
          const rows = [...(bucketTable.get(bucket)?.entries() ?? [])].map(([id, rec]) => [id, rec]);
          return { kind: "rows", columns: ["id", "record"], rows };
        }
        if (query.startsWith("INSERT INTO") && query.includes("omega_bucket_records")) {
          const bucket = String(params[1] ?? "");
          const id = String(params[2] ?? "");
          const rec = String(params[3] ?? "");
          let map = bucketTable.get(bucket);
          if (!map) { map = new Map(); bucketTable.set(bucket, map); }
          map.set(id, rec);
          return { kind: "void" };
        }
        return { kind: "void" };
      }
    };

    const store = await CassandraMemoryStore.open({ client, embedder: null, lexical: null, graph: false });
    recorded.length = 0;

    const hitsA = await store.search({ text: "invoice policy 9901", scopes: ["workspace"], orgId: "org-a", workspaceId: "ws-a" });
    expect(hitsA.map((h) => h.record.id)).toEqual(["legacy-a-1"]);
    expect(recorded.some((q) => q.includes("omega_records"))).toBe(false);

    const hitsB = await store.search({ text: "beta secret policy 9902", scopes: ["workspace"], orgId: "org-b", workspaceId: "ws-b" });
    expect(hitsB.map((h) => h.record.id)).toEqual(["legacy-b-1"]);

    recorded.length = 0;
    await CassandraMemoryStore.open({ client, embedder: null, lexical: null, graph: false });
    expect(recorded.some((q) => q.startsWith("INSERT INTO") && q.includes("omega_bucket_records"))).toBe(false);
  });
});
