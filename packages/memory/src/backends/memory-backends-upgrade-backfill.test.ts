// Records written before the tenant-bucket index existed carry no bucket. search() reads only the
// bucket index, so each server backend must backfill it on open, and a second open must write nothing.
import { describe, expect, it } from "vitest";
import type { MemoryRecord } from "../types.js";
import { CassandraMemoryStore, type CassandraCqlClient, type CqlResult } from "./memory-cassandra.js";
import { FalkorDbMemoryStore, falkorEncode } from "./memory-falkordb.js";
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

const OPEN = { embedder: null, lexical: null, graph: false } as const;

/** Every backend must answer the same three tenant-scoped searches from the backfilled index. */
async function expectLegacyRecall(store: { search: MongoDbMemoryStore["search"] }): Promise<void> {
  const hitsA = await store.search({ text: "invoice policy 9901", scopes: ["workspace"], orgId: "org-a", workspaceId: "ws-a" });
  expect(hitsA.map((h) => h.record.id)).toEqual(["legacy-a-1"]);
  const hitsB = await store.search({ text: "beta secret policy 9902", scopes: ["workspace"], orgId: "org-b", workspaceId: "ws-b" });
  expect(hitsB.map((h) => h.record.id)).toEqual(["legacy-b-1"]);
  const hitsUser = await store.search({ text: "dark mode 9903", scopes: ["user"], orgId: "org-a", workspaceId: "ws-a", ownerId: "user-alice" });
  expect(hitsUser.map((h) => h.record.id)).toEqual(["legacy-user-1"]);
}

describe("Server-backed memory stores backfill the tenant-bucket index for records written before it existed", () => {
  it("RedisMemoryStore indexes legacy records on open and writes nothing on reopen", async () => {
    const hashes = new Map<string, Map<string, string>>();
    const sets = new Map<string, Set<string>>();
    const hash = (key: string) => hashes.get(key) ?? hashes.set(key, new Map()).get(key)!;
    // Old layout: records and seq only, no buckets hash and no idx:* sets.
    LEGACY_RECORDS.forEach((rec, i) => {
      hash("omega_memory:records").set(rec.id, JSON.stringify(rec));
      hash("omega_memory:seq").set(rec.id, String(i + 1));
    });
    const writes: string[][] = [];
    const client: RedisCommandClient = {
      async send(...args: readonly string[]): Promise<RedisReply> {
        const [cmd, key = "", ...rest] = args;
        if (cmd === "HGETALL") return [...hash(key)].flat();
        if (cmd === "HGET") return hash(key).get(rest[0]!) ?? null;
        if (cmd === "HMGET") return rest.map((id) => hash(key).get(id) ?? null);
        if (cmd === "SMEMBERS") return [...(sets.get(key) ?? [])];
        if (cmd === "SUNION") return [...new Set([key, ...rest].flatMap((k) => [...(sets.get(k) ?? [])]))];
        if (cmd === "HSET" || cmd === "SADD") {
          writes.push([...args]);
          if (cmd === "HSET") hash(key).set(rest[0]!, rest[1]!);
          else (sets.get(key) ?? sets.set(key, new Set()).get(key)!).add(rest[0]!);
          return 1;
        }
        return 1;
      }
    };

    await expectLegacyRecall(await RedisMemoryStore.open({ client, ...OPEN }));
    expect(writes.length).toBeGreaterThan(0);

    writes.length = 0;
    await expectLegacyRecall(await RedisMemoryStore.open({ client, ...OPEN }));
    expect(writes).toEqual([]);
  });

  it("MongoDbMemoryStore sets the bucket on legacy documents on open and updates nothing on reopen", async () => {
    const docs = new Map<string, BsonDocument>();
    // Old layout: no `bucket` field.
    LEGACY_RECORDS.forEach((rec, i) => docs.set(rec.id, { _id: rec.id, record: JSON.stringify(rec), seq: i + 1 }));
    const matches = (doc: BsonDocument, filter: Record<string, unknown>): boolean => {
      const bucket = filter.bucket as string | { $in?: string[]; $exists?: boolean } | undefined;
      if (bucket === undefined) return true;
      if (typeof bucket === "string") return doc.bucket === bucket;
      if (bucket.$exists === false) return doc.bucket === undefined;
      if (bucket.$exists === true) return doc.bucket !== undefined;
      return Array.isArray(bucket.$in) && bucket.$in.includes(String(doc.bucket));
    };
    const updates: BsonDocument[] = [];
    const client: MongoCommandClient = {
      async command(_db: string, cmd: BsonDocument): Promise<BsonDocument> {
        if (typeof cmd.find === "string") {
          const filter = (cmd.filter ?? {}) as Record<string, unknown>;
          const batch = typeof cmd.find === "string" && cmd.find.endsWith("records") ? [...docs.values()].filter((d) => matches(d, filter)) : [];
          return { ok: 1, cursor: { id: 0n, firstBatch: batch.map((d) => ({ ...d })) } };
        }
        if (typeof cmd.update === "string") {
          updates.push(cmd);
          for (const u of cmd.updates as Array<{ q: { _id: string }; u: BsonDocument }>) {
            const set = u.u.$set as BsonDocument | undefined;
            docs.set(u.q._id, set ? { ...docs.get(u.q._id), ...set } : { ...u.u });
          }
          return { ok: 1, n: 1 };
        }
        return { ok: 1 };
      }
    };

    await expectLegacyRecall(await MongoDbMemoryStore.open({ client, ...OPEN }));
    expect(updates.length).toBeGreaterThan(0);

    updates.length = 0;
    await expectLegacyRecall(await MongoDbMemoryStore.open({ client, ...OPEN }));
    expect(updates).toEqual([]);
  });

  it("FalkorDbMemoryStore sets r.bucket on legacy nodes on open and writes nothing on reopen", async () => {
    // FalkorDB keeps each property exactly as the query literal carried it, i.e. encoded.
    const nodes = LEGACY_RECORDS.map((rec, i) => ({ rid: falkorEncode(rec.id), rec: falkorEncode(JSON.stringify(rec)), seq: i + 1, bucket: undefined as string | undefined }));
    const literal = (q: string, name: string) => new RegExp(`${name}='([^']*)'`).exec(q)?.[1];
    const writes: string[] = [];
    const client: RedisCommandClient = {
      async send(...args: readonly string[]): Promise<RedisReply> {
        if (args[0] === "GRAPH.CONFIG") return ["RESULTSET_SIZE", -1];
        const q = args[2] ?? "";
        const done: RedisReply = [[]];
        if (q.includes("CREATE INDEX")) return done;
        if (q.endsWith("MATCH (r:Record) RETURN r.rid, r.seq")) return [["r.rid", "r.seq"], nodes.map((n) => [n.rid, n.seq]), []];
        if (q.endsWith("MATCH (r:Record) WHERE r.bucket IS NULL RETURN r.rid, r.rec")) {
          return [["r.rid", "r.rec"], nodes.filter((n) => n.bucket === undefined).map((n) => [n.rid, n.rec]), []];
        }
        if (q.endsWith("MATCH (r:Record {rid:$rid}) SET r.bucket = $bucket")) {
          writes.push(q);
          for (const n of nodes) if (n.rid === literal(q, "rid")) n.bucket = literal(q, "bucket");
          return done;
        }
        if (q.endsWith("MATCH (r:Record {bucket:$bucket}) RETURN r.rec ORDER BY r.seq")) {
          return [["r.rec"], nodes.filter((n) => n.bucket !== undefined && n.bucket === literal(q, "bucket")).map((n) => [n.rec]), []];
        }
        if (q.endsWith("MATCH (r:Record) WHERE r.bucket IN $buckets RETURN r.rec ORDER BY r.seq")) {
          const list = /buckets=\[([^\]]*)\]/.exec(q)?.[1]?.split(",").map((b) => b.replace(/^'|'$/g, "")) ?? [];
          return [["r.rec"], nodes.filter((n) => n.bucket !== undefined && list.includes(n.bucket)).map((n) => [n.rec]), []];
        }
        return done;
      }
    };

    await expectLegacyRecall(await FalkorDbMemoryStore.open({ client, ...OPEN }));
    expect(writes).toHaveLength(LEGACY_RECORDS.length);

    writes.length = 0;
    await expectLegacyRecall(await FalkorDbMemoryStore.open({ client, ...OPEN }));
    expect(writes).toEqual([]);
  });

  it("MemgraphMemoryStore sets r.bucket on legacy nodes on open and writes nothing on reopen", async () => {
    const nodes = LEGACY_RECORDS.map((rec, i) => ({ prefix: "omega_memory", rid: rec.id, rec: JSON.stringify(rec), seq: i + 1, bucket: undefined as string | undefined }));
    const writes: string[] = [];
    const client: BoltQueryClient = {
      async run(statement: string, params: Readonly<Record<string, unknown>> = {}): Promise<BoltRunResult> {
        const own = nodes.filter((n) => n.prefix === params.prefix);
        if (statement === "MATCH (r:OmegaRecord {prefix:$prefix}) RETURN r.rid AS rid, r.seq AS seq") {
          return { fields: ["rid", "seq"], values: own.map((n) => [n.rid, n.seq]) };
        }
        if (statement === "MATCH (r:OmegaRecord {prefix:$prefix}) WHERE r.bucket IS NULL RETURN r.rid AS rid, r.rec AS rec") {
          return { fields: ["rid", "rec"], values: own.filter((n) => n.bucket === undefined).map((n) => [n.rid, n.rec]) };
        }
        if (statement === "MATCH (r:OmegaRecord {prefix:$prefix, rid:$rid}) SET r.bucket = $bucket") {
          writes.push(statement);
          for (const n of own) if (n.rid === params.rid) n.bucket = String(params.bucket);
          return { fields: [], values: [] };
        }
        if (statement.startsWith("MATCH (r:OmegaRecord {bucket:$bucket})")) {
          return { fields: ["rec"], values: own.filter((n) => n.bucket === params.bucket).map((n) => [n.rec]) };
        }
        if (statement.startsWith("MATCH (r:OmegaRecord) WHERE r.bucket IN $buckets")) {
          const list = params.buckets as readonly string[];
          return { fields: ["rec"], values: own.filter((n) => n.bucket !== undefined && list.includes(n.bucket)).map((n) => [n.rec]) };
        }
        return { fields: [], values: [] };
      }
    };

    await expectLegacyRecall(await MemgraphMemoryStore.open({ client, ...OPEN }));
    expect(writes).toHaveLength(LEGACY_RECORDS.length);

    writes.length = 0;
    await expectLegacyRecall(await MemgraphMemoryStore.open({ client, ...OPEN }));
    expect(writes).toEqual([]);
  });

  it("CassandraMemoryStore fills omega_bucket_records on open, inserts nothing on reopen, and still moves a record whose scope changes", async () => {
    const legacy = new Map(LEGACY_RECORDS.map((rec, i) => [rec.id, { record: JSON.stringify(rec), seq: String(i + 1) }]));
    const buckets = new Map<string, Map<string, string>>();
    const bucketRows = (bucket: string) => buckets.get(bucket) ?? buckets.set(bucket, new Map()).get(bucket)!;
    const bucketInserts: string[] = [];
    const client: CassandraCqlClient = {
      async execute(query: string, params: readonly (string | null)[] = []): Promise<CqlResult> {
        if (query.startsWith("SELECT id, seq FROM") && query.includes(".omega_records ")) {
          return { kind: "rows", columns: ["id", "seq"], rows: [...legacy].map(([id, v]) => [id, v.seq]) };
        }
        if (query.startsWith("SELECT id, record FROM") && query.includes(".omega_records ") && !query.includes("AND id = ?")) {
          return { kind: "rows", columns: ["id", "record"], rows: [...legacy].map(([id, v]) => [id, v.record]) };
        }
        if (query.startsWith("SELECT id FROM") && query.includes(".omega_bucket_records ")) {
          return { kind: "rows", columns: ["id"], rows: [...bucketRows(String(params[1]))].map(([id]) => [id]) };
        }
        if (query.startsWith("SELECT id, record FROM") && query.includes(".omega_bucket_records ")) {
          return { kind: "rows", columns: ["id", "record"], rows: [...bucketRows(String(params[1]))] };
        }
        if (query.startsWith("INSERT INTO") && query.includes(".omega_bucket_records ")) {
          bucketInserts.push(String(params[2]));
          bucketRows(String(params[1])).set(String(params[2]), String(params[3]));
          return { kind: "void" };
        }
        if (query.startsWith("INSERT INTO") && query.includes(".omega_records ")) {
          legacy.set(String(params[1]), { record: String(params[2]), seq: String(params[3]) });
          return { kind: "void" };
        }
        if (query.startsWith("DELETE FROM") && query.includes(".omega_bucket_records ")) {
          bucketRows(String(params[1])).delete(String(params[2]));
          return { kind: "void" };
        }
        return { kind: "void" };
      }
    };

    await expectLegacyRecall(await CassandraMemoryStore.open({ client, ...OPEN }));
    expect([...bucketInserts].sort()).toEqual(LEGACY_RECORDS.map((r) => r.id).sort());

    bucketInserts.length = 0;
    const reopened = await CassandraMemoryStore.open({ client, ...OPEN });
    await expectLegacyRecall(reopened);
    expect(bucketInserts).toEqual([]);

    // After a restart, moving a record to another tenant must not leave a copy readable by the old one.
    await reopened.putExact({ ...LEGACY_RECORDS[0]!, orgId: "org-b", workspaceId: "ws-b", content: "Moved alpha invoice policy 9901" });
    const oldTenant = await reopened.search({ text: "invoice policy 9901", scopes: ["workspace"], orgId: "org-a", workspaceId: "ws-a" });
    expect(oldTenant).toEqual([]);
  });
});
