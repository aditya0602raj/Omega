import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AgentEndpoint, AgentReference } from "./agent-communication.js";
import type {
  AgentMailboxClaimOptions,
  AgentMailboxDelivery,
  AgentMailboxDeliveryFilter,
  AgentMailboxSession,
} from "./agent-mailbox.js";
import { appendJsonl } from "./harness-os/runtime/jsonl-append-async.js";
import { createId } from "./id.js";
import { ownField } from "./own-fields.js";

/**
 * Compact JSON on the primary file keeps small mailboxes (`<= 32` deliveries) directly readable as a single
 * JSON payload without a sidecar. Larger mailboxes append O(1) JSONL mutation records to `<file>.wal.jsonl`
 * and compact back into `<file>` periodically using `walEpoch` tags so crashes never replay folded WAL lines.
 */
const INLINE_JSON_DELIVERY_LIMIT = 32;
const WAL_COMPACT_MIN_ENTRIES = 1000;

export interface MailboxStatStamp {
  readonly ino: bigint;
  readonly size: bigint;
  readonly mtimeNs: bigint;
  readonly ctimeNs: bigint;
}

export interface MailboxFileState {
  readonly sessions: Map<string, AgentMailboxSession>;
  readonly deliveries: Map<string, AgentMailboxDelivery>;
  readonly sessionDeliveries: Map<string, Map<string, AgentMailboxDelivery>>;
  readonly sessionMaxSeq: Map<string, number>;
  readonly activeIds: Set<string>;
  readonly sessionActiveIds: Map<string, Set<string>>;
  readonly supersededIds: Set<string>;
  baseWalEpoch: string | undefined;
  activeWalEpoch: string | undefined;
  walEntryCount: number;
  walParsedOffset: number;
  walHasCorruptRecord: boolean;
  walHasTornTail: boolean;
  baseStat: MailboxStatStamp | undefined;
  walStat: MailboxStatStamp | undefined;
  mutationVersion: number;
  writeInFlight: boolean;
}

export interface MailboxStoreSnapshotPayload {
  readonly version: 1;
  readonly walEpoch?: string;
  readonly sessions: readonly AgentMailboxSession[];
  readonly deliveries: readonly AgentMailboxDelivery[];
}

export interface MailboxCodec {
  readonly isSession: (value: unknown) => value is AgentMailboxSession;
  readonly isDelivery: (value: unknown) => value is AgentMailboxDelivery;
  readonly normalizeSession: (input: AgentMailboxSession) => AgentMailboxSession;
  readonly normalizeDelivery: (input: AgentMailboxDelivery) => AgentMailboxDelivery;
  readonly assertSessionIdentity: (current: AgentMailboxSession, next: AgentMailboxSession) => void;
  readonly assertDeliveryIdentity: (
    current: AgentMailboxDelivery,
    next: AgentMailboxDelivery,
  ) => void;
  readonly sessionToJson: (session: AgentMailboxSession) => AgentMailboxSession;
  readonly deliveryToJson: (delivery: AgentMailboxDelivery) => AgentMailboxDelivery;
  readonly encodeSnapshot: (
    sessions: readonly AgentMailboxSession[],
    deliveries: readonly AgentMailboxDelivery[],
    walEpoch?: string,
  ) => MailboxStoreSnapshotPayload;
  readonly filterDeliveries: (
    deliveries: readonly AgentMailboxDelivery[],
    filter: AgentMailboxDeliveryFilter,
  ) => AgentMailboxDelivery[];
  readonly isClaimable: (delivery: AgentMailboxDelivery, now: string) => boolean;
  readonly claimDelivery: (
    delivery: AgentMailboxDelivery,
    claimer: AgentReference | AgentEndpoint,
    options: AgentMailboxClaimOptions,
  ) => AgentMailboxDelivery;
  readonly claimOptionsWithPolicy: (
    session: AgentMailboxSession | undefined,
    options: AgentMailboxClaimOptions,
  ) => AgentMailboxClaimOptions;
  readonly isAttemptsExhausted: (
    session: AgentMailboxSession | undefined,
    delivery: AgentMailboxDelivery,
  ) => boolean;
  readonly deadLetterDelivery: (
    delivery: AgentMailboxDelivery,
    maxDeliveryAttempts: number,
    now: string,
  ) => AgentMailboxDelivery;
}

export type MailboxSessionTouch = readonly [id: string, updatedAt: string];

export interface MailboxMutations {
  readonly sessions?: readonly AgentMailboxSession[];
  readonly sessionTouches?: readonly MailboxSessionTouch[];
  readonly deliveries?: readonly AgentMailboxDelivery[];
}

const stateCache = new Map<string, MailboxFileState>();

function createEmptyState(): MailboxFileState {
  return {
    sessions: new Map(),
    deliveries: new Map(),
    sessionDeliveries: new Map(),
    sessionMaxSeq: new Map(),
    activeIds: new Set(),
    sessionActiveIds: new Map(),
    supersededIds: new Set(),
    baseWalEpoch: undefined,
    activeWalEpoch: undefined,
    walEntryCount: 0,
    walParsedOffset: 0,
    walHasCorruptRecord: false,
    walHasTornTail: false,
    baseStat: undefined,
    walStat: undefined,
    mutationVersion: 0,
    writeInFlight: false,
  };
}

function resetState(state: MailboxFileState): void {
  state.sessions.clear();
  state.deliveries.clear();
  state.sessionDeliveries.clear();
  state.sessionMaxSeq.clear();
  state.activeIds.clear();
  state.sessionActiveIds.clear();
  state.supersededIds.clear();
  state.baseWalEpoch = undefined;
  state.activeWalEpoch = undefined;
  state.walEntryCount = 0;
  state.walParsedOffset = 0;
  state.walHasCorruptRecord = false;
  state.walHasTornTail = false;
  state.baseStat = undefined;
  state.walStat = undefined;
}

export function getMailboxCacheState(filePath: string): MailboxFileState {
  const resolved = path.resolve(filePath);
  let state = stateCache.get(resolved);
  if (state === undefined) {
    state = createEmptyState();
    stateCache.set(resolved, state);
  }
  return state;
}

function walFilePath(resolvedPath: string): string {
  return `${resolvedPath}.wal.jsonl`;
}

function isActiveDeliveryStatus(status: AgentMailboxDelivery["status"]): boolean {
  return status === "queued" || status === "claimed";
}

function upsertSessionInState(state: MailboxFileState, session: AgentMailboxSession): void {
  state.sessions.set(session.id, session);
}

function upsertDeliveryInState(state: MailboxFileState, delivery: AgentMailboxDelivery): void {
  state.deliveries.set(delivery.id, delivery);
  let bySession = state.sessionDeliveries.get(delivery.sessionId);
  if (bySession === undefined) {
    bySession = new Map();
    state.sessionDeliveries.set(delivery.sessionId, bySession);
  }
  bySession.set(delivery.id, delivery);

  const prevSeq = state.sessionMaxSeq.get(delivery.sessionId) ?? 0;
  if (delivery.sequence > prevSeq) {
    state.sessionMaxSeq.set(delivery.sessionId, delivery.sequence);
  }

  let sessionActive = state.sessionActiveIds.get(delivery.sessionId);
  if (isActiveDeliveryStatus(delivery.status)) {
    state.activeIds.add(delivery.id);
    if (sessionActive === undefined) {
      sessionActive = new Set();
      state.sessionActiveIds.set(delivery.sessionId, sessionActive);
    }
    sessionActive.add(delivery.id);
  } else {
    state.activeIds.delete(delivery.id);
    sessionActive?.delete(delivery.id);
  }

  const from =
    delivery.metadata !== undefined
      ? ownField(delivery.metadata, "recoveryRedeliveredFrom")
      : undefined;
  if (typeof from === "string" && delivery.parentDeliveryId === from) {
    state.supersededIds.add(from);
  }
}

function isMissingError(error: unknown): boolean {
  return (
    error instanceof Error && "code" in error && (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}

async function statStamp(targetPath: string): Promise<MailboxStatStamp | undefined> {
  try {
    const st = await stat(targetPath, { bigint: true });
    return { ino: st.ino, size: st.size, mtimeNs: st.mtimeNs, ctimeNs: st.ctimeNs };
  } catch (error) {
    if (isMissingError(error)) return undefined;
    throw error;
  }
}

function sameStat(a: MailboxStatStamp | undefined, b: MailboxStatStamp | undefined): boolean {
  if (a === undefined && b === undefined) return true;
  if (a === undefined || b === undefined) return false;
  return a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function applyWalSession(
  state: MailboxFileState,
  rawSession: unknown,
  codec: MailboxCodec,
): boolean {
  if (!codec.isSession(rawSession)) return false;
  const session = codec.normalizeSession(rawSession);
  const current = state.sessions.get(session.id);
  if (current !== undefined) {
    codec.assertSessionIdentity(current, session);
  }
  upsertSessionInState(state, session);
  return true;
}

function applyWalDelivery(
  state: MailboxFileState,
  rawDelivery: unknown,
  codec: MailboxCodec,
): boolean {
  if (!codec.isDelivery(rawDelivery)) return false;
  const delivery = codec.normalizeDelivery(rawDelivery);
  const current = state.deliveries.get(delivery.id);
  if (current !== undefined) {
    codec.assertDeliveryIdentity(current, delivery);
  }
  upsertDeliveryInState(state, delivery);
  return true;
}

function applyWalLine(state: MailboxFileState, line: string, codec: MailboxCodec): boolean {
  const trimmed = line.trim();
  if (trimmed.length === 0) return true;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed) as unknown;
  } catch {
    return false;
  }
  if (!isPlainRecord(parsed)) return false;
  const kind = ownField(parsed, "kind");
  const epoch = ownField(parsed, "epoch");
  if (typeof epoch !== "string") return false;
  if (state.baseWalEpoch !== undefined && epoch === state.baseWalEpoch) {
    return true;
  }
  state.activeWalEpoch = epoch;
  state.walEntryCount += 1;

  if (kind === "mutation") {
    const rawSessions = ownField(parsed, "sessions");
    const rawTouches = ownField(parsed, "touches");
    const rawDeliveries = ownField(parsed, "deliveries");
    if (Array.isArray(rawSessions)) {
      for (const s of rawSessions) {
        if (!applyWalSession(state, s, codec)) return false;
      }
    }
    if (Array.isArray(rawTouches)) {
      for (const touch of rawTouches) {
        if (
          !Array.isArray(touch) ||
          touch.length !== 2 ||
          typeof touch[0] !== "string" ||
          typeof touch[1] !== "string"
        ) {
          return false;
        }
        const current = state.sessions.get(touch[0]);
        if (current === undefined) return false;
        upsertSessionInState(state, { ...current, updatedAt: touch[1] });
      }
    }
    if (Array.isArray(rawDeliveries)) {
      for (const d of rawDeliveries) {
        if (!applyWalDelivery(state, d, codec)) return false;
      }
    }
    return true;
  }
  if (kind === "session") {
    return applyWalSession(state, ownField(parsed, "session"), codec);
  }
  if (kind === "delivery") {
    return applyWalDelivery(state, ownField(parsed, "delivery"), codec);
  }
  return false;
}

async function readWalBytes(walPath: string, offset: number, totalSize: number): Promise<Buffer> {
  const len = totalSize - offset;
  if (len <= 0) return Buffer.alloc(0);
  const fh = await open(walPath, "r");
  try {
    const buf = Buffer.allocUnsafe(len);
    let readTotal = 0;
    while (readTotal < len) {
      const { bytesRead } = await fh.read(buf, readTotal, len - readTotal, offset + readTotal);
      if (bytesRead === 0) break;
      readTotal += bytesRead;
    }
    return buf.subarray(0, readTotal);
  } finally {
    await fh.close();
  }
}

function applyTailBuffer(state: MailboxFileState, tail: Buffer, codec: MailboxCodec): void {
  if (tail.length === 0) return;
  const lastNl = tail.lastIndexOf(0x0a);
  if (lastNl >= 0) {
    const text = tail.subarray(0, lastNl + 1).toString("utf8");
    for (const line of text.split("\n")) {
      if (!applyWalLine(state, line, codec)) {
        state.walHasCorruptRecord = true;
      }
    }
    state.walParsedOffset += lastNl + 1;
    state.walHasTornTail = state.walHasCorruptRecord || lastNl + 1 < tail.length;
  } else {
    state.walHasTornTail = true;
  }
}

async function loadIntoState(
  state: MailboxFileState,
  resolvedPath: string,
  walPath: string,
  baseSt: MailboxStatStamp | undefined,
  walSt: MailboxStatStamp | undefined,
  codec: MailboxCodec,
): Promise<void> {
  resetState(state);
  try {
    if (baseSt !== undefined) {
      let rawText: string;
      try {
        rawText = await readFile(resolvedPath, "utf8");
      } catch (error) {
        if (!isMissingError(error)) throw error;
        rawText = "";
      }
      const trimmed = rawText.trim();
      if (trimmed.length > 0) {
        const raw = JSON.parse(rawText) as unknown;
        if (isPlainRecord(raw)) {
          const walEpoch = ownField(raw, "walEpoch");
          state.baseWalEpoch = typeof walEpoch === "string" ? walEpoch : undefined;
          const sessionsRaw = ownField(raw, "sessions");
          const deliveriesRaw = ownField(raw, "deliveries");
          const sessions = Array.isArray(sessionsRaw) ? sessionsRaw : [];
          const deliveries = Array.isArray(deliveriesRaw) ? deliveriesRaw : [];
          for (const item of sessions) {
            if (!codec.isSession(item)) continue;
            const session = codec.normalizeSession(item);
            const current = state.sessions.get(session.id);
            if (current !== undefined) {
              codec.assertSessionIdentity(current, session);
              continue;
            }
            upsertSessionInState(state, session);
          }
          for (const item of deliveries) {
            if (!codec.isDelivery(item)) continue;
            const delivery = codec.normalizeDelivery(item);
            const current = state.deliveries.get(delivery.id);
            if (current !== undefined) {
              codec.assertDeliveryIdentity(current, delivery);
              continue;
            }
            upsertDeliveryInState(state, delivery);
          }
        }
      }
      state.baseStat = baseSt;
    }

    if (baseSt !== undefined && walSt !== undefined && Number(walSt.size) > 0) {
      const bytes = await readWalBytes(walPath, 0, Number(walSt.size));
      applyTailBuffer(state, bytes, codec);
      state.walStat = walSt;
    } else if (walSt !== undefined) {
      state.walStat = walSt;
    }
  } catch (error) {
    resetState(state);
    throw error;
  }
}

function canTailAppend(
  state: MailboxFileState,
  baseSt: MailboxStatStamp | undefined,
  walSt: MailboxStatStamp | undefined,
): walSt is MailboxStatStamp {
  return (
    baseSt !== undefined &&
    sameStat(baseSt, state.baseStat) &&
    walSt !== undefined &&
    state.walStat !== undefined &&
    walSt.ino === state.walStat.ino &&
    Number(walSt.size) >= state.walParsedOffset
  );
}

export async function syncMailboxForWrite(
  filePath: string,
  codec: MailboxCodec,
): Promise<MailboxFileState> {
  const resolvedPath = path.resolve(filePath);
  const walPath = walFilePath(resolvedPath);
  const state = getMailboxCacheState(resolvedPath);
  const [baseSt, walSt] = await Promise.all([statStamp(resolvedPath), statStamp(walPath)]);

  if (sameStat(baseSt, state.baseStat) && sameStat(walSt, state.walStat)) {
    return state;
  }

  if (canTailAppend(state, baseSt, walSt)) {
    const tail = await readWalBytes(walPath, state.walParsedOffset, Number(walSt.size));
    applyTailBuffer(state, tail, codec);
    state.walStat = walSt;
    state.mutationVersion += 1;
    return state;
  }

  await loadIntoState(state, resolvedPath, walPath, baseSt, walSt, codec);
  state.mutationVersion += 1;
  return state;
}

export async function syncMailboxForRead(
  filePath: string,
  codec: MailboxCodec,
): Promise<MailboxFileState> {
  const resolvedPath = path.resolve(filePath);
  const walPath = walFilePath(resolvedPath);
  const state = getMailboxCacheState(resolvedPath);
  const startVer = state.mutationVersion;
  const [baseSt, walSt] = await Promise.all([statStamp(resolvedPath), statStamp(walPath)]);

  if (sameStat(baseSt, state.baseStat) && sameStat(walSt, state.walStat)) {
    return state;
  }

  if (!state.writeInFlight && state.mutationVersion === startVer) {
    if (canTailAppend(state, baseSt, walSt)) {
      const tail = await readWalBytes(walPath, state.walParsedOffset, Number(walSt.size));
      if (
        !state.writeInFlight &&
        state.mutationVersion === startVer &&
        sameStat(baseSt, state.baseStat)
      ) {
        applyTailBuffer(state, tail, codec);
        state.walStat = walSt;
        state.mutationVersion += 1;
        return state;
      }
    }

    if (
      !state.writeInFlight &&
      sameStat(baseSt, state.baseStat) &&
      sameStat(walSt, state.walStat)
    ) {
      return state;
    }

    const scratch = createEmptyState();
    await loadIntoState(scratch, resolvedPath, walPath, baseSt, walSt, codec);
    if (!state.writeInFlight && state.mutationVersion === startVer) {
      copyStateInto(scratch, state);
      state.mutationVersion += 1;
      return state;
    }
  }

  if (!state.writeInFlight && sameStat(baseSt, state.baseStat) && sameStat(walSt, state.walStat)) {
    return state;
  }

  const isolated = createEmptyState();
  await loadIntoState(isolated, resolvedPath, walPath, baseSt, walSt, codec);
  return isolated;
}

function copyStateInto(src: MailboxFileState, dst: MailboxFileState): void {
  dst.sessions.clear();
  for (const [k, v] of src.sessions) dst.sessions.set(k, v);
  dst.deliveries.clear();
  for (const [k, v] of src.deliveries) dst.deliveries.set(k, v);
  dst.sessionDeliveries.clear();
  for (const [k, v] of src.sessionDeliveries) dst.sessionDeliveries.set(k, v);
  dst.sessionMaxSeq.clear();
  for (const [k, v] of src.sessionMaxSeq) dst.sessionMaxSeq.set(k, v);
  dst.activeIds.clear();
  for (const k of src.activeIds) dst.activeIds.add(k);
  dst.sessionActiveIds.clear();
  for (const [k, v] of src.sessionActiveIds) dst.sessionActiveIds.set(k, v);
  dst.supersededIds.clear();
  for (const k of src.supersededIds) dst.supersededIds.add(k);
  dst.baseWalEpoch = src.baseWalEpoch;
  dst.activeWalEpoch = src.activeWalEpoch;
  dst.walEntryCount = src.walEntryCount;
  dst.walParsedOffset = src.walParsedOffset;
  dst.walHasCorruptRecord = src.walHasCorruptRecord;
  dst.walHasTornTail = src.walHasTornTail;
  dst.baseStat = src.baseStat;
  dst.walStat = src.walStat;
}

async function writeBaseJsonAtomic(
  resolvedPath: string,
  sessions: Iterable<AgentMailboxSession>,
  deliveries: Iterable<AgentMailboxDelivery>,
  walEpoch: string | undefined,
  codec: MailboxCodec,
): Promise<MailboxStatStamp | undefined> {
  await mkdir(path.dirname(resolvedPath), { recursive: true });
  const tmpPath = `${resolvedPath}.${process.pid}.${createId("agent_mailbox_store_tmp")}.tmp`;
  const payload = codec.encodeSnapshot(Array.from(sessions), Array.from(deliveries), walEpoch);
  await writeFile(tmpPath, `${JSON.stringify(payload)}\n`, "utf8");
  await rename(tmpPath, resolvedPath);
  return statStamp(resolvedPath);
}

function mergeSessionsForSnapshot(
  state: MailboxFileState,
  mutatedSessions: readonly AgentMailboxSession[],
  sessionTouches: readonly MailboxSessionTouch[],
): Map<string, AgentMailboxSession> {
  const merged = new Map(state.sessions);
  for (const s of mutatedSessions) merged.set(s.id, s);
  for (const [id, updatedAt] of sessionTouches) {
    const current = merged.get(id);
    if (current !== undefined) merged.set(id, { ...current, updatedAt });
  }
  return merged;
}

function applyMutationsToState(
  state: MailboxFileState,
  mutatedSessions: readonly AgentMailboxSession[],
  sessionTouches: readonly MailboxSessionTouch[],
  mutatedDeliveries: readonly AgentMailboxDelivery[],
): void {
  for (const s of mutatedSessions) upsertSessionInState(state, s);
  for (const [id, updatedAt] of sessionTouches) {
    const current = state.sessions.get(id);
    if (current !== undefined) upsertSessionInState(state, { ...current, updatedAt });
  }
  for (const d of mutatedDeliveries) upsertDeliveryInState(state, d);
}

export async function persistMailboxMutations(
  filePath: string,
  state: MailboxFileState,
  mutations: MailboxMutations,
  codec: MailboxCodec,
): Promise<void> {
  const resolvedPath = path.resolve(filePath);
  const walPath = walFilePath(resolvedPath);
  const mutatedSessions = mutations.sessions ?? [];
  const sessionTouches = mutations.sessionTouches ?? [];
  const mutatedDeliveries = mutations.deliveries ?? [];

  let projectedDeliveries = state.deliveries.size;
  for (const d of mutatedDeliveries) {
    if (!state.deliveries.has(d.id)) projectedDeliveries += 1;
  }

  try {
    // Clean up an orphaned WAL whose records were already compacted into baseWalEpoch before a crash removed the sidecar.
    if (
      state.walStat !== undefined &&
      !state.walHasTornTail &&
      state.walEntryCount === 0 &&
      state.activeWalEpoch === undefined
    ) {
      await rm(walPath, { force: true });
      state.walStat = undefined;
      state.walParsedOffset = 0;
    }

    const useInlineBase =
      projectedDeliveries <= INLINE_JSON_DELIVERY_LIMIT &&
      state.walStat === undefined &&
      !state.walHasTornTail;
    if (useInlineBase) {
      const mergedSessions = mergeSessionsForSnapshot(state, mutatedSessions, sessionTouches);
      const mergedDeliveries = new Map(state.deliveries);
      for (const d of mutatedDeliveries) mergedDeliveries.set(d.id, d);
      const nextBaseStat = await writeBaseJsonAtomic(
        resolvedPath,
        mergedSessions.values(),
        mergedDeliveries.values(),
        undefined,
        codec,
      );
      applyMutationsToState(state, mutatedSessions, sessionTouches, mutatedDeliveries);
      state.baseWalEpoch = undefined;
      state.baseStat = nextBaseStat;
      state.mutationVersion += 1;
      return;
    }

    const compactThreshold = Math.max(WAL_COMPACT_MIN_ENTRIES, projectedDeliveries * 2);
    if (state.walHasTornTail || state.walEntryCount >= compactThreshold) {
      const mergedSessions = mergeSessionsForSnapshot(state, mutatedSessions, sessionTouches);
      const mergedDeliveries = new Map(state.deliveries);
      for (const d of mutatedDeliveries) mergedDeliveries.set(d.id, d);
      const compactedEpoch = state.activeWalEpoch ?? randomUUID();
      const nextBaseStat = await writeBaseJsonAtomic(
        resolvedPath,
        mergedSessions.values(),
        mergedDeliveries.values(),
        compactedEpoch,
        codec,
      );
      await rm(walPath, { force: true });
      applyMutationsToState(state, mutatedSessions, sessionTouches, mutatedDeliveries);
      state.baseWalEpoch = compactedEpoch;
      state.baseStat = nextBaseStat;
      state.activeWalEpoch = undefined;
      state.walEntryCount = 0;
      state.walParsedOffset = 0;
      state.walHasCorruptRecord = false;
      state.walHasTornTail = false;
      state.walStat = undefined;
      state.mutationVersion += 1;
      return;
    }

    if (state.baseStat === undefined) {
      const nextBaseStat = await writeBaseJsonAtomic(resolvedPath, [], [], undefined, codec);
      state.baseWalEpoch = undefined;
      state.baseStat = nextBaseStat;
    } else {
      await mkdir(path.dirname(resolvedPath), { recursive: true });
    }

    const epoch =
      state.activeWalEpoch !== undefined && state.activeWalEpoch !== state.baseWalEpoch
        ? state.activeWalEpoch
        : randomUUID();
    await appendJsonl(walPath, {
      kind: "mutation",
      epoch,
      ...(mutatedSessions.length > 0 ? { sessions: mutatedSessions.map(codec.sessionToJson) } : {}),
      ...(sessionTouches.length > 0 ? { touches: sessionTouches } : {}),
      ...(mutatedDeliveries.length > 0
        ? { deliveries: mutatedDeliveries.map(codec.deliveryToJson) }
        : {}),
    });

    applyMutationsToState(state, mutatedSessions, sessionTouches, mutatedDeliveries);
    state.activeWalEpoch = epoch;
    state.walEntryCount += 1;
    const walSt = await statStamp(walPath);
    state.walStat = walSt;
    state.walParsedOffset = Number(walSt?.size ?? state.walParsedOffset);
    state.mutationVersion += 1;
  } catch (error) {
    state.baseStat = undefined;
    state.walStat = undefined;
    throw error;
  }
}

export function sessionDeliveriesFromState(
  state: MailboxFileState,
  sessionId: string,
): AgentMailboxDelivery[] {
  const bySession = state.sessionDeliveries.get(sessionId);
  return bySession === undefined ? [] : Array.from(bySession.values());
}

export function sessionActiveDeliveriesFromState(
  state: MailboxFileState,
  sessionId: string,
): AgentMailboxDelivery[] {
  const activeSet = state.sessionActiveIds.get(sessionId);
  if (activeSet === undefined || activeSet.size === 0) return [];
  const out: AgentMailboxDelivery[] = [];
  for (const id of activeSet) {
    const delivery = state.deliveries.get(id);
    if (delivery !== undefined) out.push(delivery);
  }
  return out;
}

function compareDeliveryOrder(left: AgentMailboxDelivery, right: AgentMailboxDelivery): number {
  if (left.sessionId !== right.sessionId) return left.sessionId.localeCompare(right.sessionId);
  if (left.sequence !== right.sequence) return left.sequence - right.sequence;
  if (left.createdAt !== right.createdAt) return left.createdAt.localeCompare(right.createdAt);
  return left.id.localeCompare(right.id);
}

export function claimNextFromMailboxState(
  state: MailboxFileState,
  filter: AgentMailboxDeliveryFilter,
  claimer: AgentReference | AgentEndpoint,
  options: AgentMailboxClaimOptions,
  codec: MailboxCodec,
): {
  readonly claimed: AgentMailboxDelivery | undefined;
  readonly changed: readonly AgentMailboxDelivery[];
} {
  const sessionIdFilter = ownField(filter, "sessionId");
  const activePoolIds =
    sessionIdFilter !== undefined ? state.sessionActiveIds.get(sessionIdFilter) : state.activeIds;
  if (activePoolIds === undefined || activePoolIds.size === 0) {
    return { claimed: undefined, changed: [] };
  }

  const now = ownField(options, "now") ?? new Date().toISOString();
  const statusSingle = ownField(filter, "status");
  const statusList = ownField(filter, "statuses");
  const fromIdFilter = ownField(filter, "fromId");
  const toIdFilter = ownField(filter, "toId");
  const participantIdFilter = ownField(filter, "participantId");
  const claimedByIdFilter = ownField(filter, "claimedById");
  const intentFilter = ownField(filter, "intent");
  const taskIdFilter = ownField(filter, "taskId");
  const conversationIdFilter = ownField(filter, "conversationId");
  const threadIdFilter = ownField(filter, "threadId");
  const limitFilter = ownField(filter, "limit");

  const activeItems: AgentMailboxDelivery[] = [];
  let best: AgentMailboxDelivery | undefined;

  for (const id of activePoolIds) {
    if (state.supersededIds.has(id)) continue;
    const delivery = state.deliveries.get(id);
    if (delivery === undefined) continue;
    if (sessionIdFilter !== undefined && delivery.sessionId !== sessionIdFilter) continue;
    if (fromIdFilter !== undefined && delivery.message.from.id !== fromIdFilter) continue;
    if (toIdFilter !== undefined && delivery.message.to.id !== toIdFilter) continue;
    if (
      participantIdFilter !== undefined &&
      delivery.message.from.id !== participantIdFilter &&
      delivery.message.to.id !== participantIdFilter
    ) {
      continue;
    }
    if (claimedByIdFilter !== undefined && delivery.claimedBy?.id !== claimedByIdFilter) continue;
    if (intentFilter !== undefined && delivery.message.intent !== intentFilter) continue;
    if (taskIdFilter !== undefined && delivery.message.taskId !== taskIdFilter) continue;
    if (
      conversationIdFilter !== undefined &&
      delivery.message.conversationId !== conversationIdFilter
    )
      continue;
    if (threadIdFilter !== undefined && delivery.threadId !== threadIdFilter) continue;
    if (statusSingle !== undefined && statusList === undefined && delivery.status !== statusSingle)
      continue;
    if (!codec.isClaimable(delivery, now)) continue;
    activeItems.push(delivery);
    if (
      statusList === undefined &&
      limitFilter === undefined &&
      (best === undefined || compareDeliveryOrder(delivery, best) < 0)
    ) {
      best = delivery;
    }
  }

  if (activeItems.length === 0) {
    return { claimed: undefined, changed: [] };
  }

  // Fast path: avoid O(N log N) sorting and filter copies when the earliest matching delivery can be claimed directly.
  if (best !== undefined && limitFilter === undefined && statusList === undefined) {
    const bestSession = state.sessions.get(best.sessionId);
    if (!codec.isAttemptsExhausted(bestSession, best)) {
      const claimed = codec.claimDelivery(
        best,
        claimer,
        codec.claimOptionsWithPolicy(bestSession, { ...options, now }),
      );
      return { claimed, changed: [claimed] };
    }
  }

  const candidates = codec.filterDeliveries(activeItems, { ...filter, now, availableOnly: true });
  const changed: AgentMailboxDelivery[] = [];
  for (const candidate of candidates) {
    const session = state.sessions.get(candidate.sessionId);
    if (codec.isAttemptsExhausted(session, candidate)) {
      changed.push(codec.deadLetterDelivery(candidate, session!.policy!.maxDeliveryAttempts!, now));
      continue;
    }
    const claimed = codec.claimDelivery(
      candidate,
      claimer,
      codec.claimOptionsWithPolicy(session, { ...options, now }),
    );
    changed.push(claimed);
    return { claimed, changed };
  }
  return { claimed: undefined, changed };
}
