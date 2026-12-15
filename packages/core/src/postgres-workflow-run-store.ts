import { applyCheckpointAppendToRecord, type WorkflowRunCheckpointAppend } from "./workflow-runs.js";
import { compressWorkflowCheckpoints } from "./workflow-checkpoint-delta.js";
import { createHash } from "node:crypto";
import { nowIso } from "./id.js";
import { assertSerializableWorkflowReducers } from "./workflow-validation.js";
import { checkedWorkflowThreadId, workflowThreadQuery } from "./workflow-thread-index.js";
import type { AgentWorkflowRunStatus } from "./workflow.js";
import {
  isWorkflowRunRecord, listWorkflowRunsOrdered, normalizeWorkflowRunRecord, prunedWorkflowRunRecord, workflowRunRecord,
  workflowThreadPruneKeep,
  type WorkflowRunCandidate, type WorkflowRunCreate, type WorkflowRunListQuery,
  type WorkflowRunRecord, type WorkflowRunStore, type WorkflowThreadDeletion, type WorkflowThreadPruneQuery
} from "./workflow-runs.js";
import type { WorkflowRunExpiryCandidate, WorkflowRunMetadataIndexKey } from "./workflow-runs.js";

/** Minimal asynchronous query interface supported by node-postgres and PGlite. */
export interface PostgresQueryable {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}
type Operation = "initialize" | "save" | "get" | "list" | "saveIf" | "saveIfOwned" | "listByThread" | "deleteByThread" | "pruneThread";

/**
 * Matches the runs of one thread (parameter $1). Only a string `metadata.threadId` of at most 256 characters names a thread,
 * as in the other run stores; the first two terms are the thread index's predicate, which keeps an oversized or non-string
 * value out of the index so saving such a run still works.
 */
const THREAD_ID_TEXT = "record->'metadata'->>'threadId'";
const THREAD_INDEXED = `jsonb_typeof(record->'metadata'->'threadId') = 'string' AND length(${THREAD_ID_TEXT}) <= 256`;
const THREAD_MATCH = `${THREAD_INDEXED} AND ${THREAD_ID_TEXT} = $1::text`;

/** A database failure with no driver diagnostics or cause; only a validated SQLSTATE is retained. */
export class PostgresWorkflowRunStoreError extends Error {
  readonly code = "database_error";
  readonly sqlState?: string;
  constructor(operation: Operation, error: unknown) {
    super(`Workflow run store ${operation} failed.`);
    this.name = "PostgresWorkflowRunStoreError";
    let code: unknown;
    try { code = error !== null && (typeof error === "object" || typeof error === "function") ? Object.getOwnPropertyDescriptor(error, "code")?.value : undefined; } catch { /* Ignore inaccessible diagnostics. */ }
    if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) this.sqlState = code;
  }
}
async function database<T>(operation: Operation, run: () => T | Promise<T>): Promise<T> {
  try { return await run(); } catch (error) { throw new PostgresWorkflowRunStoreError(operation, error); }
}

/** Durable workflow runs in PostgreSQL. Supply connect for pools; otherwise use a dedicated client. */
export class PostgresWorkflowRunStore implements WorkflowRunStore {
  private readonly table: string;
  private readonly schemaName: string;
  private readonly tableName: string;
  private readonly checkpointsTable: string;
  private readonly index: string;
  private readonly threadIndex: string;
  private readonly resumedCheckpointIndex: string;
  private readonly invocationIndex: string;
  private readonly conversationIndex: string;
  private ready: Promise<void> | undefined;
  private threadReady: Promise<void> | undefined;
  private tail: Promise<unknown> = Promise.resolve();

  /**
   * Lazily creates the table and index unless createTable is false; the schema must already exist. The thread methods
   * (listByThread, deleteByThread, pruneThread) also add a `seq bigserial` column, which orders runs created in the same
   * millisecond, and an index on the thread id and creation time. Both steps are additive and idempotent. With
   * createTable false, add that column and index yourself before calling the thread methods.
   */
  constructor(private readonly options: {
    client: PostgresQueryable;
    connect?: () => Promise<PostgresQueryable & { release(): void }>;
    schema?: string;
    table?: string;
    createTable?: boolean;
    /**
     * Ownership check for saveIfOwned, run on the save's own connection inside its transaction before the run's record is
     * read or locked. It must throw to refuse and resolve to undefined to allow; it is the asynchronous twin of the SQLite
     * store's workflowRunOwnershipGuard.
     */
    workflowRunOwnershipGuard?: (client: PostgresQueryable, id: string, expectedOwner: unknown) => Promise<void>;
  }) {
    const schema = options.schema ?? "public", table = options.table ?? "omega_workflow_runs";
    this.schemaName = schema;
    this.tableName = table;
    if (![schema, table].every((name) => /^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(name))) {
      throw new RangeError("Invalid PostgreSQL schema or table name");
    }
    this.table = `"${schema}"."${table}"`;
    this.checkpointsTable = `"${schema}"."${table}_checkpoints"`;
    // Keep index identifiers bounded without truncating away a long table name's distinguishing suffix.
    const suffix = `${table.slice(0, 20)}_${createHash("sha256").update(table).digest("hex").slice(0, 16)}`;
    this.index = `"${suffix}_status_created_idx"`;
    this.threadIndex = `"${suffix}_thread_created_idx"`;
    this.resumedCheckpointIndex = `"${suffix}_resumed_cp_idx"`;
    this.invocationIndex = `"${suffix}_invocation_idx"`;
    this.conversationIndex = `"${suffix}_conversation_idx"`;
  }
  private queries(operation: Operation, client = this.options.client): PostgresQueryable {
    return { query: (text, values) => database(operation, () => client.query(text, values)) };
  }
  private checkpointsReady: Promise<void> | undefined;
  private graphIndexesReady: Promise<void> | undefined;
  private initialize(): Promise<void> {
    if (this.options.createTable === false) return Promise.resolve();
    if (!this.ready) {
      this.ready = (async () => {
        const client = this.queries("initialize");
        await client.query(`CREATE TABLE IF NOT EXISTS ${this.table} (id text PRIMARY KEY, status text NOT NULL, created_at text NOT NULL, record jsonb NOT NULL)`);
        await client.query(`CREATE INDEX IF NOT EXISTS ${this.index} ON ${this.table} (status, created_at)`);
      })().catch((error: unknown) => { this.ready = undefined; throw error; });
    }
    return this.ready;
  }
  private initializeCheckpoints(): Promise<void> {
    if (this.options.createTable === false) return Promise.resolve();
    if (!this.checkpointsReady) {
      this.checkpointsReady = (async () => {
        await this.initialize();
        const client = this.queries("initialize");
        await client.query(`CREATE TABLE IF NOT EXISTS ${this.checkpointsTable} (run_id text NOT NULL, seq integer NOT NULL, checkpoint_id text NOT NULL, payload jsonb NOT NULL, PRIMARY KEY (run_id, seq))`);
      })().catch((error: unknown) => { this.checkpointsReady = undefined; throw error; });
    }
    return this.checkpointsReady;
  }
  private initializeGraphIndexes(): Promise<void> {
    if (this.options.createTable === false) return Promise.resolve();
    if (!this.graphIndexesReady) {
      this.graphIndexesReady = (async () => {
        await this.initialize();
        const client = this.queries("initialize");
        await client.query(`CREATE INDEX IF NOT EXISTS ${this.resumedCheckpointIndex} ON ${this.table} ((record->'metadata'->>'resumedFromCheckpointId')) WHERE record->'metadata'->>'resumedFromCheckpointId' IS NOT NULL`);
        await client.query(`CREATE INDEX IF NOT EXISTS ${this.invocationIndex} ON ${this.table} ((record->'metadata'->>'adapterInvocationId')) WHERE record->'metadata'->>'adapterInvocationId' IS NOT NULL`);
        await client.query(`CREATE INDEX IF NOT EXISTS ${this.conversationIndex} ON ${this.table} ((record->'metadata'->>'conversationId')) WHERE record->'metadata'->>'conversationId' IS NOT NULL`);
      })().catch((error: unknown) => { this.graphIndexesReady = undefined; throw error; });
    }
    return this.graphIndexesReady;
  }
  /** Adds what the thread methods read on top of initialize(): the `seq` column and the thread index. */
  private initializeThread(): Promise<void> {
    if (this.options.createTable === false) return Promise.resolve();
    if (!this.threadReady) {
      this.threadReady = (async () => {
        await this.initialize();
        const client = this.queries("initialize");
        // Existing rows get a sequence number in physical order; an upsert keeps its row's number, like a SQLite rowid.
        const { rows } = await client.query(
          "SELECT 1 FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 AND column_name = 'seq'",
          [this.schemaName, this.tableName]
        );
        if (rows.length === 0) await client.query(`ALTER TABLE ${this.table} ADD COLUMN IF NOT EXISTS seq bigserial`);
        await client.query(
          `CREATE INDEX IF NOT EXISTS ${this.threadIndex} ON ${this.table} ((${THREAD_ID_TEXT}), created_at COLLATE "C" DESC, seq DESC) WHERE ${THREAD_INDEXED}`
        );
      })().catch((error: unknown) => { this.threadReady = undefined; throw error; });
    }
    return this.threadReady;
  }
  private execute<T>(name: Operation, operation: (client: PostgresQueryable) => Promise<T>, thread = false): Promise<T> {
    const run = async () => {
      await this.initialize();
      if (thread) await this.initializeThread();
      return operation(this.queries(name));
    };
    if (this.options.connect) return run();
    // A single connection cannot host overlapping transactions, even for different run ids.
    const result = this.tail.then(run);
    this.tail = result.catch(() => undefined);
    return result;
  }
  private transaction<T>(
    name: "save" | "saveIf" | "saveIfOwned", id: string, operation: (client: PostgresQueryable) => Promise<T>,
    beforeLock?: (client: PostgresQueryable) => Promise<void>
  ): Promise<T> {
    return this.inTransaction(name, false, async (client) => {
      // An ownership check takes its own locks first, ahead of this run's per-id lock.
      await beforeLock?.(client);
      await this.lockRun(client, id);
      return operation(client);
    });
  }
  private lockRun(client: PostgresQueryable, id: string): Promise<unknown> {
    return client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`omega:workflow-run:${id}`]);
  }
  /** Runs body between BEGIN and COMMIT on one connection (the pool's, when connect is set). */
  private inTransaction<T>(name: Operation, thread: boolean, body: (client: PostgresQueryable) => Promise<T>): Promise<T> {
    return this.execute(name, async (baseClient) => {
      const connection = await database(name, () => this.options.connect?.());
      const client = connection ? this.queries(name, connection) : baseClient;
      let failed = false;
      try {
        await client.query("BEGIN");
        const result = await body(client);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        failed = true;
        try { await client.query("ROLLBACK"); } catch { /* Preserve the primary failure, including build exceptions. */ }
        throw error;
      } finally {
        try { await database(name, () => connection?.release()); } catch (error) { if (!failed) throw error; }
      }
    }, thread);
  }
  /** Takes the per-run lock of every run in the thread, in id order, so saves of those runs wait for the caller. */
  private async lockThread(client: PostgresQueryable, threadId: string): Promise<void> {
    const { rows } = await client.query(`SELECT id FROM ${this.table} WHERE ${THREAD_MATCH} ORDER BY id`, [threadId]);
    for (const { id } of rows) if (typeof id === "string") await this.lockRun(client, id);
  }
  private async hydrateRecord(client: PostgresQueryable, rawRecord: unknown): Promise<WorkflowRunRecord | undefined> {
    if (!isWorkflowRunRecord(rawRecord)) return undefined;
    const hasDeltaMarker = typeof rawRecord === "object" && rawRecord !== null && Object.hasOwn(rawRecord, "__omegaDeltaCheckpoints") && (rawRecord as unknown as Record<string, unknown>).__omegaDeltaCheckpoints === true;
    const record = normalizeWorkflowRunRecord(rawRecord);
    if (!hasDeltaMarker) return record;
    const { rows } = await client.query(
      `SELECT payload FROM ${this.checkpointsTable} WHERE run_id = $1 ORDER BY seq ASC`,
      [record.id]
    );
    if (rows.length === 0) return record;
    let acc: WorkflowRunRecord = record;
    for (const row of rows) {
      const payload = row.payload as Omit<WorkflowRunCheckpointAppend, "workflow" | "input"> | undefined;
      if (payload === undefined || payload === null) continue;
      acc = applyCheckpointAppendToRecord(acc, {
        ...payload,
        workflow: acc.workflow,
        input: acc.input
      });
    }
    return acc;
  }
  private async read(client: PostgresQueryable, id: string): Promise<WorkflowRunRecord | undefined> {
    const { rows } = await client.query(`SELECT record FROM ${this.table} WHERE id = $1`, [id]);
    return this.hydrateRecord(client, rows[0]?.record);
  }
  private async write(client: PostgresQueryable, input: WorkflowRunCreate): Promise<WorkflowRunRecord> {
    const record = workflowRunRecord(input);
    assertSerializableWorkflowReducers(record.workflow);
    if (this.checkpointsReady !== undefined) {
      await client.query(`DELETE FROM ${this.checkpointsTable} WHERE run_id = $1`, [record.id]);
    }
    await client.query(
      `INSERT INTO ${this.table} (id, status, created_at, record) VALUES ($1, $2, $3, $4::jsonb) ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, created_at = EXCLUDED.created_at, record = EXCLUDED.record`,
      [record.id, record.status, record.createdAt, JSON.stringify(record)]
    );
    return record;
  }

  async appendCheckpoint(entry: WorkflowRunCheckpointAppend): Promise<WorkflowRunRecord> {
    assertSerializableWorkflowReducers(entry.workflow);
    await this.initializeCheckpoints();
    return this.transaction("save", entry.runId, async (client) => {
      const createdAt = entry.createdAt ?? nowIso();
      if (entry.isFirst) {
        const headerRecord = workflowRunRecord({
          workflow: entry.workflow,
          input: entry.input,
          run: {
            id: entry.runId,
            workflowId: entry.workflowId,
            traceId: entry.traceId,
            status: entry.status,
            startedAt: entry.startedAt,
            endedAt: entry.endedAt,
            supersteps: entry.supersteps,
            output: null,
            steps: [],
            checkpoints: [],
            ...(entry.state !== undefined ? { state: entry.state } : {})
          },
          createdAt,
          ...(entry.metadata !== undefined ? { metadata: entry.metadata } : {})
        });
        await client.query(`DELETE FROM ${this.checkpointsTable} WHERE run_id = $1`, [entry.runId]);
        await client.query(
          `INSERT INTO ${this.table} (id, status, created_at, record) VALUES ($1, $2, $3, $4::jsonb) ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, created_at = EXCLUDED.created_at, record = EXCLUDED.record`,
          [headerRecord.id, headerRecord.status, headerRecord.createdAt, JSON.stringify({ ...headerRecord, __omegaDeltaCheckpoints: true })]
        );
      } else {
        await client.query(
          `UPDATE ${this.table} SET status = $2 WHERE id = $1`,
          [entry.runId, entry.status]
        );
      }
      const { rows: seqRows } = await client.query(
        `SELECT COALESCE(MAX(seq), 0) AS max_seq FROM ${this.checkpointsTable} WHERE run_id = $1`,
        [entry.runId]
      );
      const nextSeq = Number(seqRows[0]?.max_seq ?? 0) + 1;
      const cpPayload = {
        runId: entry.runId,
        workflowId: entry.workflowId,
        traceId: entry.traceId,
        status: entry.status,
        startedAt: entry.startedAt,
        endedAt: entry.endedAt,
        supersteps: entry.supersteps,
        createdAt,
        ...(entry.state !== undefined ? { state: entry.state } : {}),
        ...(entry.metadata !== undefined ? { metadata: entry.metadata } : {}),
        ...(entry.maxCheckpoints !== undefined ? { maxCheckpoints: entry.maxCheckpoints } : {}),
        checkpoint: entry.checkpoint
      };
      await client.query(
        `INSERT INTO ${this.checkpointsTable} (run_id, seq, checkpoint_id, payload) VALUES ($1, $2, $3, $4::jsonb) ON CONFLICT (run_id, seq) DO UPDATE SET checkpoint_id = EXCLUDED.checkpoint_id, payload = EXCLUDED.payload`,
        [entry.runId, nextSeq, entry.checkpoint.id, JSON.stringify(cpPayload)]
      );
      const hydrated = await this.read(client, entry.runId);
      if (hydrated === undefined) {
        return applyCheckpointAppendToRecord(undefined, { ...entry, createdAt });
      }
      return hydrated;
    });
  }

  async save(input: WorkflowRunCreate): Promise<WorkflowRunRecord> {
    assertSerializableWorkflowReducers(input.workflow);
    return this.transaction("save", input.run.id, (client) => this.write(client, input));
  }
  async get(id: string): Promise<WorkflowRunRecord | undefined> {
    return this.execute("get", (client) => this.read(client, id));
  }
  async list(status?: AgentWorkflowRunStatus): Promise<WorkflowRunRecord[]> {
    return this.execute("list", async (client) => {
      const { rows } = await client.query(
        `SELECT record FROM ${this.table}${status === undefined ? "" : " WHERE status = $1"} ORDER BY created_at, id`,
        status === undefined ? [] : [status]
      );
      const out: WorkflowRunRecord[] = [];
      for (const row of rows) {
        const rec = await this.hydrateRecord(client, row.record);
        if (rec !== undefined) out.push(rec);
      }
      return out;
    });
  }

  async findByMetadata(
    key: WorkflowRunMetadataIndexKey,
    value: string,
    options?: { readonly limit?: number }
  ): Promise<WorkflowRunRecord[]> {
    if (key !== "resumedFromCheckpointId" && key !== "adapterInvocationId" && key !== "conversationId") {
      throw new RangeError(`Unsupported metadata index key: ${String(key)}`);
    }
    const limit = options?.limit !== undefined && Number.isSafeInteger(options.limit) && options.limit > 0
      ? options.limit
      : 100;
    await this.initializeGraphIndexes();
    return this.execute("list", async (client) => {
      const { rows } = await client.query(
        `SELECT record FROM ${this.table} WHERE record->'metadata'->>'${key}' = $1 ORDER BY created_at DESC, id DESC LIMIT $2`,
        [value, limit]
      );
      const out: WorkflowRunRecord[] = [];
      for (const row of rows) {
        const rec = await this.hydrateRecord(client, row.record);
        if (rec !== undefined) out.push(rec);
      }
      return out;
    });
  }

  async listWaitingExpiryCandidates(options?: {
    readonly limit?: number;
    readonly offset?: number;
  }): Promise<readonly WorkflowRunExpiryCandidate[]> {
    const limit = options?.limit !== undefined && Number.isSafeInteger(options.limit) && options.limit > 0
      ? options.limit
      : 200;
    const offset = options?.offset !== undefined && Number.isSafeInteger(options.offset) && options.offset >= 0
      ? options.offset
      : 0;
    return this.execute("list", async (client) => {
      const { rows } = await client.query(
        `SELECT id FROM ${this.table} WHERE status = 'waiting' ORDER BY created_at, id LIMIT $1 OFFSET $2`,
        [limit, offset]
      );
      return rows
        .map((row) => row.id)
        .filter((id): id is string => typeof id === "string")
        .map((id) => ({ id }));
    });
  }
  /**
   * The runs whose `metadata.threadId` is threadId, newest first by `createdAt` (code-unit order); among runs created in the
   * same millisecond, the one saved first later comes first. At most limit (1 to 100, default 100).
   */
  async listByThread(threadId: string, options?: { readonly limit?: number }): Promise<WorkflowRunRecord[]> {
    const query = workflowThreadQuery(threadId, options);
    return this.execute("listByThread", async (client) => {
      const { rows } = await client.query(
        `SELECT record FROM ${this.table} WHERE ${THREAD_MATCH} ORDER BY created_at COLLATE "C" DESC, seq DESC LIMIT $2`,
        [query.threadId, query.limit]
      );
      const out: WorkflowRunRecord[] = [];
      for (const row of rows) {
        const rec = await this.hydrateRecord(client, row.record);
        if (rec !== undefined) out.push(rec);
      }
      return out;
    }, true);
  }
  /** Removes every run of the thread in one transaction (no 100-run cap) and counts the runs and checkpoints removed. */
  async deleteByThread(threadId: string): Promise<WorkflowThreadDeletion> {
    const checked = checkedWorkflowThreadId(threadId);
    return this.inTransaction("deleteByThread", true, async (client) => {
      await this.lockThread(client, checked);
      const { rows } = await client.query(`DELETE FROM ${this.table} WHERE ${THREAD_MATCH} RETURNING record`, [checked]);
      const records: WorkflowRunRecord[] = [];
      for (const row of rows) {
        const rec = await this.hydrateRecord(client, row.record);
        if (rec !== undefined) {
          records.push(rec);
          if (this.checkpointsReady !== undefined) {
            await client.query(`DELETE FROM ${this.checkpointsTable} WHERE run_id = $1`, [rec.id]);
          }
        }
      }
      return { runs: rows.length, checkpoints: records.reduce((sum, record) => sum + record.run.checkpoints.length, 0) };
    });
  }
  /** Trims each run of the thread to its newest keep checkpoints, as the other run stores do; returns how many went. */
  async pruneThread(threadId: string, options: WorkflowThreadPruneQuery): Promise<number> {
    const checked = checkedWorkflowThreadId(threadId);
    const keep = workflowThreadPruneKeep(options);
    return this.inTransaction("pruneThread", true, async (client) => {
      await this.lockThread(client, checked);
      const { rows } = await client.query(`SELECT record FROM ${this.table} WHERE ${THREAD_MATCH} ORDER BY id`, [checked]);
      let removed = 0;
      for (const row of rows) {
        if (!isWorkflowRunRecord(row.record)) continue;
        const record = await this.hydrateRecord(client, row.record);
        if (record === undefined) continue;
        const pruned = prunedWorkflowRunRecord(record, keep);
        if (pruned === undefined) continue;
        if (this.checkpointsReady !== undefined) {
          await client.query(`DELETE FROM ${this.checkpointsTable} WHERE run_id = $1`, [record.id]);
        }
        await client.query(`UPDATE ${this.table} SET record = $2::jsonb WHERE id = $1`, [record.id, JSON.stringify(pruned)]);
        removed += record.run.checkpoints.length - pruned.run.checkpoints.length;
      }
      return removed;
    });
  }
  async listOrdered(query: WorkflowRunListQuery): Promise<WorkflowRunCandidate[]> {
    return listWorkflowRunsOrdered(this, query);
  }
  /** Holds the per-id lock until build resolves, including asynchronous builders. */
  async saveIf(id: string, build: (current: WorkflowRunRecord | undefined) => WorkflowRunCreate | undefined | Promise<WorkflowRunCreate | undefined>): Promise<WorkflowRunRecord | undefined> {
    return this.transaction("saveIf", id, async (client) => {
      const input = await build(await this.read(client, id));
      if (input !== undefined && input.run.id !== id) {
        throw new Error(`saveIf for run ${id} was given a record for run ${input.run.id}.`);
      }
      return input === undefined ? undefined : this.write(client, input);
    });
  }

  /**
   * saveIf that first checks, in the same transaction and before the run's record is read, that expectedOwner still owns
   * the run: the configured workflowRunOwnershipGuard throws to refuse, and then nothing is read, built or written.
   */
  async saveIfOwned(
    id: string,
    expectedOwner: unknown,
    build: (current: WorkflowRunRecord | undefined) => WorkflowRunCreate | undefined | Promise<WorkflowRunCreate | undefined>
  ): Promise<WorkflowRunRecord | undefined> {
    const guard = this.options.workflowRunOwnershipGuard;
    return this.transaction("saveIfOwned", id, async (client) => {
      const input = await build(await this.read(client, id));
      if (input !== undefined && input.run.id !== id) {
        throw new Error(`saveIf for run ${id} was given a record for run ${input.run.id}.`);
      }
      return input === undefined ? undefined : this.write(client, input);
    }, async (client) => {
      if (guard === undefined) throw new Error("Workflow run ownership guard is not configured");
      await guard(client, id, expectedOwner);
    });
  }
}
