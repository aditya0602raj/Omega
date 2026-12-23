/**
 * Tenant-Scoped Content-Addressed Media Artifact Vault (`mmv1`).
 *
 * Stores raw multimodal blobs keyed by SHA-256 under strict tenant partitions
 * (`orgId/workspaceId/ownerId/agentId/sessionId`) so cross-tenant reads ALWAYS
 * fail closed with HTTP 403 (`MM_TENANT_FORBIDDEN`), even when an attacker knows
 * the exact `artifactRef` or `sha256` from another tenant.
 *
 * Ships two complete implementations:
 *  - {@link InMemoryMediaVault}: fast, isolated, zero-filled on erasure.
 *  - {@link FileSystemMediaVault}: atomic `openSync(0o600) + writeSync + fsyncSync + renameSync` inside a held directory,
 *    per-tenant directory partitioning (`0o700`), reference-counted record linkage, and
 *    cryptographic overwrite + fsync + unlink cascading GDPR erasure with zero orphan blobs.
 */

import { createHash, randomBytes } from "node:crypto";
import { closeSync, fstatSync, fsyncSync, mkdirSync, opendirSync, openSync, readdirSync, readFileSync, realpathSync, writeSync, type Stats } from "node:fs";
import path from "node:path";
import { pinEventLogDirectory, usePin } from "../event-log/persistence.js";
import type { MemorySourceModality } from "../ingest/connector-types.js";
import type { MemoryDocumentBinding } from "../ingest/types.js";
import { ownField, regExpTester } from "../internal/own-fields.js";
import { verifiablyDeleteMemory, type MemoryDeletionReceipt, type VerifiableDeleteOptions } from "../memory-deletion.js";
import { HeldStoreDirectory, replaceInHeldDirectorySync, StoreFileRefusedError, type StoreDirectoryPin } from "../store-file-write.js";
import type { MemoryStore } from "../stores/memory.js";
import type { MemoryScope } from "../types.js";
import {
  MultimodalMediaError,
  verifyMediaBytes,
  type MediaFormat
} from "./magic-bytes.js";

/** Protocol version prefix for all content-addressed vault artifact references. */
export const MEDIA_VAULT_REF_PREFIX = "mmv1" as const;

/** Tenant partition identity required for every vault operation. */
export interface MediaVaultTenant {
  readonly scope: MemoryScope;
  readonly orgId?: string;
  readonly workspaceId?: string;
  readonly ownerId?: string;
  readonly agentId?: string;
  readonly sessionId?: string;
}

/** Input to {@link MediaVault.put}. */
export interface MediaVaultPutInput {
  readonly tenant: MediaVaultTenant;
  readonly bytes: Uint8Array;
  readonly filename?: string;
  readonly claimedMediaType?: string;
  readonly maxBytes?: number;
  readonly strictClaimMatch?: boolean;
  /** Optional memory record IDs to immediately bind for reference counting. */
  readonly recordIds?: readonly string[];
  /** Optional ISO-8601 timestamp for deterministic tests. */
  readonly now?: () => string;
}

/** Metadata stored alongside each tenant-scoped content-addressed artifact. */
export interface MediaArtifactMeta {
  readonly artifactRef: string;
  readonly sha256: string;
  readonly tenantKey: string;
  readonly format: MediaFormat;
  readonly mediaType: string;
  readonly modality: MemorySourceModality;
  readonly byteLength: number;
  readonly filename?: string;
  readonly createdAt: string;
  readonly recordIds: readonly string[];
  readonly refCount: number;
}

/** Result returned by {@link MediaVault.get}. */
export interface MediaVaultReadResult {
  readonly meta: MediaArtifactMeta;
  readonly bytes: Uint8Array;
}

/** Result returned by {@link MediaVault.eraseForRecords}. */
export interface MediaVaultCascadeEraseResult {
  readonly detachedRecordIds: readonly string[];
  readonly erasedArtifactRefs: readonly string[];
  readonly retainedArtifactRefs: readonly string[];
}

/** Unified tenant-scoped content-addressed media artifact vault contract. */
export interface MediaVault {
  put(input: MediaVaultPutInput): Promise<MediaArtifactMeta>;
  get(artifactRef: string, tenant: MediaVaultTenant): Promise<MediaVaultReadResult>;
  head(artifactRef: string, tenant: MediaVaultTenant): Promise<MediaArtifactMeta | undefined>;
  attachRecords(artifactRef: string, tenant: MediaVaultTenant, recordIds: readonly string[]): Promise<MediaArtifactMeta>;
  detachRecords(
    artifactRef: string,
    tenant: MediaVaultTenant,
    recordIds: readonly string[]
  ): Promise<{ readonly remainingRefs: number; readonly erased: boolean }>;
  eraseForRecords(recordIds: readonly string[], tenant: MediaVaultTenant): Promise<MediaVaultCascadeEraseResult>;
  eraseArtifact(artifactRef: string, tenant: MediaVaultTenant): Promise<boolean>;
  list(tenant: MediaVaultTenant): Promise<readonly MediaArtifactMeta[]>;
}

const isSafeTenantSegment = regExpTester(/^[A-Za-z0-9._:@-]+$/);
const isSha256Hex = regExpTester(/^[a-f0-9]{64}$/);
const isTenantHashHex = regExpTester(/^[a-f0-9]{24}$/);

function cleanTenantId(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new MultimodalMediaError("MM_INVALID_TENANT", `Tenant field "${label}" must be a string.`);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new MultimodalMediaError("MM_INVALID_TENANT", `Tenant field "${label}" must not be blank.`);
  }
  if (trimmed.includes("..") || trimmed.includes("/") || trimmed.includes("\\") || trimmed.includes("\0") || !isSafeTenantSegment(trimmed)) {
    throw new MultimodalMediaError("MM_INVALID_TENANT", `Tenant field "${label}" contains forbidden characters.`);
  }
  return trimmed;
}

/** Normalize a `MemoryDocumentBinding` or `MediaVaultTenant` into a strict canonical tenant partition key & hash. */
export function normalizeMediaVaultTenant(tenant: MediaVaultTenant | MemoryDocumentBinding): {
  readonly tenantKey: string;
  readonly tenantHash: string;
  readonly orgPartition: string;
  readonly workspacePartition: string;
} {
  if (tenant === null || typeof tenant !== "object") {
    throw new MultimodalMediaError("MM_INVALID_TENANT", "MediaVault operation requires an explicit tenant binding.");
  }
  const scope = ownField(tenant, "scope");
  if (
    scope !== "global" &&
    scope !== "org" &&
    scope !== "workspace" &&
    scope !== "agent" &&
    scope !== "user" &&
    scope !== "session"
  ) {
    throw new MultimodalMediaError("MM_INVALID_TENANT", `Invalid media vault tenant scope "${String(scope)}".`);
  }

  const orgId = cleanTenantId(ownField(tenant, "orgId"), "orgId");
  const workspaceId = cleanTenantId(ownField(tenant, "workspaceId"), "workspaceId");
  const ownerId = cleanTenantId(ownField(tenant, "ownerId"), "ownerId");
  const agentId = cleanTenantId(ownField(tenant, "agentId"), "agentId");
  const sessionId = cleanTenantId(ownField(tenant, "sessionId"), "sessionId");

  if (scope === "org" && orgId === undefined) {
    throw new MultimodalMediaError("MM_INVALID_TENANT", 'Tenant scope "org" requires `orgId`.');
  }
  if (scope === "workspace" && workspaceId === undefined) {
    throw new MultimodalMediaError("MM_INVALID_TENANT", 'Tenant scope "workspace" requires `workspaceId`.');
  }
  if (scope === "user" && ownerId === undefined) {
    throw new MultimodalMediaError("MM_INVALID_TENANT", 'Tenant scope "user" requires `ownerId`.');
  }
  if (scope === "agent" && agentId === undefined) {
    throw new MultimodalMediaError("MM_INVALID_TENANT", 'Tenant scope "agent" requires `agentId`.');
  }
  if (scope === "session" && sessionId === undefined) {
    throw new MultimodalMediaError("MM_INVALID_TENANT", 'Tenant scope "session" requires `sessionId`.');
  }

  const orgPartition = orgId ?? "_no_org";
  const workspacePartition = workspaceId ?? "_no_ws";
  const tenantKey = [
    `scope=${scope}`,
    `org=${orgPartition}`,
    `ws=${workspacePartition}`,
    `owner=${ownerId ?? "_"}`,
    `agent=${agentId ?? "_"}`,
    `session=${sessionId ?? "_"}`
  ].join("/");
  const tenantHash = createHash("sha256").update(tenantKey, "utf8").digest("hex").slice(0, 24);
  return { tenantKey, tenantHash, orgPartition, workspacePartition };
}

/** Parse and validate a `mmv1:<tenantHash>:<sha256>` artifact reference. */
export function parseMediaArtifactRef(artifactRef: string): { readonly tenantHash: string; readonly sha256: string } {
  if (typeof artifactRef !== "string") {
    throw new MultimodalMediaError("MM_INVALID_REFERENCE", "Artifact reference must be a string.");
  }
  const parts = artifactRef.split(":");
  if (parts.length !== 3 || parts[0] !== MEDIA_VAULT_REF_PREFIX) {
    throw new MultimodalMediaError("MM_INVALID_REFERENCE", `Malformed artifactRef "${artifactRef}".`);
  }
  const tenantHash = parts[1] ?? "";
  const sha256 = parts[2] ?? "";
  if (!isTenantHashHex(tenantHash) || !isSha256Hex(sha256)) {
    throw new MultimodalMediaError("MM_INVALID_REFERENCE", `Invalid hash segments in artifactRef "${artifactRef}".`);
  }
  return { tenantHash, sha256 };
}

function buildArtifactRef(tenantHash: string, sha256: string): string {
  return `${MEDIA_VAULT_REF_PREFIX}:${tenantHash}:${sha256}`;
}

function assertRefMatchesTenant(artifactRef: string, tenant: MediaVaultTenant): {
  readonly tenantKey: string;
  readonly tenantHash: string;
  readonly orgPartition: string;
  readonly workspacePartition: string;
  readonly sha256: string;
} {
  const normalized = normalizeMediaVaultTenant(tenant);
  const parsed = parseMediaArtifactRef(artifactRef);
  if (parsed.tenantHash !== normalized.tenantHash) {
    throw new MultimodalMediaError(
      "MM_TENANT_FORBIDDEN",
      `Cross-tenant media artifact access denied for "${artifactRef}" (403 Forbidden).`,
      { httpStatus: 403, details: { artifactRef } }
    );
  }
  return { ...normalized, sha256: parsed.sha256 };
}

function uniqueNonEmptyStrings(values: readonly string[] | undefined): string[] {
  if (values === undefined) return [];
  const seen = new Set<string>();
  for (const v of values) {
    if (typeof v === "string" && v.trim().length > 0) {
      seen.add(v.trim());
    }
  }
  return [...seen].sort();
}

function mergeRecordIds(existing: readonly string[], added: readonly string[] | undefined): string[] {
  const merged = new Set<string>(existing);
  for (const id of uniqueNonEmptyStrings(added)) {
    merged.add(id);
  }
  return [...merged].sort();
}

function cloneMeta(info: MediaArtifactMeta): MediaArtifactMeta {
  return {
    ...info,
    recordIds: [...info.recordIds],
    refCount: info.recordIds.length
  };
}

interface InMemoryVaultEntry {
  info: MediaArtifactMeta;
  bytes: Uint8Array;
}

/**
 * In-memory tenant-scoped content-addressed media artifact vault.
 * Copies blobs on write and read, enforces strict 403 tenant isolation,
 * and cryptographically zero-fills buffers on erasure.
 */
export class InMemoryMediaVault implements MediaVault {
  private readonly entries = new Map<string, InMemoryVaultEntry>();

  async put(input: MediaVaultPutInput): Promise<MediaArtifactMeta> {
    const normalized = normalizeMediaVaultTenant(input.tenant);
    const detected = verifyMediaBytes(input.bytes, {
      ...(input.filename !== undefined ? { filename: input.filename } : {}),
      ...(input.claimedMediaType !== undefined ? { claimedMediaType: input.claimedMediaType } : {}),
      ...(input.maxBytes !== undefined ? { maxBytes: input.maxBytes } : {}),
      ...(input.strictClaimMatch !== undefined ? { strictClaimMatch: input.strictClaimMatch } : {})
    });

    const sha256 = createHash("sha256").update(input.bytes).digest("hex");
    const artifactRef = buildArtifactRef(normalized.tenantHash, sha256);
    const existing = this.entries.get(artifactRef);

    if (existing !== undefined) {
      const mergedIds = mergeRecordIds(existing.info.recordIds, input.recordIds);
      existing.info = {
        ...existing.info,
        recordIds: mergedIds,
        refCount: mergedIds.length
      };
      return cloneMeta(existing.info);
    }

    const recordIds = uniqueNonEmptyStrings(input.recordIds);
    const info: MediaArtifactMeta = {
      artifactRef,
      sha256,
      tenantKey: normalized.tenantKey,
      format: detected.format,
      mediaType: detected.mediaType,
      modality: detected.modality,
      byteLength: input.bytes.byteLength,
      ...(input.filename !== undefined ? { filename: input.filename } : {}),
      createdAt: (input.now ?? (() => new Date().toISOString()))(),
      recordIds,
      refCount: recordIds.length
    };
    this.entries.set(artifactRef, {
      info,
      bytes: new Uint8Array(input.bytes)
    });
    return cloneMeta(info);
  }

  async get(artifactRef: string, tenant: MediaVaultTenant): Promise<MediaVaultReadResult> {
    assertRefMatchesTenant(artifactRef, tenant);
    const entry = this.entries.get(artifactRef);
    if (entry === undefined) {
      throw new MultimodalMediaError("MM_ARTIFACT_NOT_FOUND", `Media artifact "${artifactRef}" not found.`, {
        httpStatus: 404,
        details: { artifactRef }
      });
    }
    return {
      meta: cloneMeta(entry.info),
      bytes: new Uint8Array(entry.bytes)
    };
  }

  async head(artifactRef: string, tenant: MediaVaultTenant): Promise<MediaArtifactMeta | undefined> {
    assertRefMatchesTenant(artifactRef, tenant);
    const entry = this.entries.get(artifactRef);
    return entry !== undefined ? cloneMeta(entry.info) : undefined;
  }

  async attachRecords(artifactRef: string, tenant: MediaVaultTenant, recordIds: readonly string[]): Promise<MediaArtifactMeta> {
    assertRefMatchesTenant(artifactRef, tenant);
    const entry = this.entries.get(artifactRef);
    if (entry === undefined) {
      throw new MultimodalMediaError("MM_ARTIFACT_NOT_FOUND", `Media artifact "${artifactRef}" not found.`, {
        httpStatus: 404,
        details: { artifactRef }
      });
    }
    const merged = mergeRecordIds(entry.info.recordIds, recordIds);
    entry.info = { ...entry.info, recordIds: merged, refCount: merged.length };
    return cloneMeta(entry.info);
  }

  async detachRecords(
    artifactRef: string,
    tenant: MediaVaultTenant,
    recordIds: readonly string[]
  ): Promise<{ readonly remainingRefs: number; readonly erased: boolean }> {
    assertRefMatchesTenant(artifactRef, tenant);
    const entry = this.entries.get(artifactRef);
    if (entry === undefined) {
      return { remainingRefs: 0, erased: false };
    }
    const removeSet = new Set(uniqueNonEmptyStrings(recordIds));
    const remaining = entry.info.recordIds.filter((id) => !removeSet.has(id));
    if (remaining.length === 0) {
      entry.bytes.fill(0);
      this.entries.delete(artifactRef);
      return { remainingRefs: 0, erased: true };
    }
    entry.info = { ...entry.info, recordIds: remaining, refCount: remaining.length };
    return { remainingRefs: remaining.length, erased: false };
  }

  async eraseForRecords(recordIds: readonly string[], tenant: MediaVaultTenant): Promise<MediaVaultCascadeEraseResult> {
    const normalized = normalizeMediaVaultTenant(tenant);
    const removeSet = new Set(uniqueNonEmptyStrings(recordIds));
    const erasedArtifactRefs: string[] = [];
    const retainedArtifactRefs: string[] = [];

    for (const [ref, entry] of [...this.entries.entries()]) {
      if (entry.info.tenantKey !== normalized.tenantKey) {
        continue;
      }
      if (!entry.info.recordIds.some((id) => removeSet.has(id))) {
        continue;
      }
      const remaining = entry.info.recordIds.filter((id) => !removeSet.has(id));
      if (remaining.length === 0) {
        entry.bytes.fill(0);
        this.entries.delete(ref);
        erasedArtifactRefs.push(ref);
      } else {
        entry.info = { ...entry.info, recordIds: remaining, refCount: remaining.length };
        retainedArtifactRefs.push(ref);
      }
    }

    return {
      detachedRecordIds: [...removeSet].sort(),
      erasedArtifactRefs: erasedArtifactRefs.sort(),
      retainedArtifactRefs: retainedArtifactRefs.sort()
    };
  }

  async eraseArtifact(artifactRef: string, tenant: MediaVaultTenant): Promise<boolean> {
    assertRefMatchesTenant(artifactRef, tenant);
    const entry = this.entries.get(artifactRef);
    if (entry === undefined) {
      return false;
    }
    entry.bytes.fill(0);
    this.entries.delete(artifactRef);
    return true;
  }

  async list(tenant: MediaVaultTenant): Promise<readonly MediaArtifactMeta[]> {
    const normalized = normalizeMediaVaultTenant(tenant);
    const out: MediaArtifactMeta[] = [];
    for (const entry of this.entries.values()) {
      if (entry.info.tenantKey === normalized.tenantKey) {
        out.push(cloneMeta(entry.info));
      }
    }
    return out.sort((a, b) => a.artifactRef.localeCompare(b.artifactRef));
  }
}

/**
 * Run `attempt` again while it is refused although `held` is still in place. By path a name must show the file that was opened, and another process
 * that saves or erases the same file in between changes that. A refusal that comes after an unlink is never tried again.
 */
function whileInPlace<T>(held: HeldStoreDirectory, attempt: () => T): T {
  for (let left = 5; ; left -= 1) {
    try { return attempt(); } catch (error) {
      if (left === 0 || !(error instanceof StoreFileRefusedError) || error.operation === "erase") throw error;
      held.refuseMovedReadSync();
    }
  }
}

/** Open `name` in the held directory, before a byte is read or overwritten; undefined when it is not there. */
function openHeld(held: HeldStoreDirectory, name: string, flags: "r" | "r+"): { readonly fd: number; readonly stats: Stats } | undefined {
  return whileInPlace(held, () => openHeldOnce(held, name, flags));
}

function openHeldOnce(held: HeldStoreDirectory, name: string, flags: "r" | "r+"): { readonly fd: number; readonly stats: Stats } | undefined {
  let fd: number | undefined;
  try { fd = openSync(held.entry(name), flags); } catch (error) { if (!isMissing(error)) throw error; }
  try {
    const stats = fd === undefined ? undefined : fstatSync(fd);
    held.refuseOpenedElsewhereSync(name, stats);
    return fd === undefined || stats === undefined ? undefined : { fd, stats };
  } catch (error) {
    if (fd !== undefined) closeSync(fd);
    throw error;
  }
}

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

function readHeld(held: HeldStoreDirectory, name: string): Buffer | undefined {
  const file = openHeld(held, name, "r");
  if (file === undefined) return undefined;
  try { return readFileSync(file.fd); } finally { closeSync(file.fd); }
}

function readMeta(held: HeldStoreDirectory, name: string): MediaArtifactMeta | undefined {
  const raw = readHeld(held, name);
  return raw === undefined ? undefined : cloneMeta(JSON.parse(raw.toString("utf8")) as MediaArtifactMeta);
}

function writeMeta(held: HeldStoreDirectory, sha256: string, meta: MediaArtifactMeta): void {
  replaceInHeldDirectorySync(held, metaName(sha256), JSON.stringify(meta, null, 2));
}

function overwriteAndUnlink(held: HeldStoreDirectory, name: string): boolean {
  return whileInPlace(held, () => overwriteAndUnlinkOnce(held, name));
}

function overwriteAndUnlinkOnce(held: HeldStoreDirectory, name: string): boolean {
  const file = openHeldOnce(held, name, "r+");
  if (file === undefined) return false;
  const { fd, stats } = file, { size } = stats;
  try {
    const chunkSize = Math.min(size, 64 * 1024);
    for (const pass of size > 0 ? [randomBytes(chunkSize), new Uint8Array(chunkSize)] : []) {
      let written = 0;
      while (written < size) {
        const len = Math.min(chunkSize, size - written);
        writeSync(fd, pass, 0, len, written);
        written += len;
      }
      fsyncSync(fd);
    }
  } finally { closeSync(fd); }
  held.unlinkSync(name, stats);
  return true;
}

/** The tenant folder `folder` of `root`, held; undefined when it is not there, unless it has to be. Tried again only when it was missing: another process may just have made it. */
function openFolder(root: HeldStoreDirectory, folder: string, required: boolean): HeldStoreDirectory | undefined {
  return whileInPlace(root, () => {
    try { return HeldStoreDirectory.openSync(`${root.entry(folder)}${path.sep}.`, null); } catch (error) { if (required || !isMissing(error)) throw error; } // `/.`: it may be a link to another volume
    root.refuseOpenedElsewhereSync(folder, undefined);
    return undefined;
  });
}

/** Whether the first readable record in the directory names another tenant (an empty directory names none). */
function belongsToOtherTenant(held: HeldStoreDirectory, tenantKey: string): boolean {
  let entries;
  try { entries = opendirSync(held.entry(".")); } catch { return false; } // may not be listed
  try {
    for (let entry = entries.readSync(); entry !== null; entry = entries.readSync()) {
      if (!entry.name.endsWith(META_SUFFIX)) continue;
      let owner: unknown;
      try { owner = readMeta(held, entry.name)?.tenantKey; } catch (error) {
        if (error instanceof StoreFileRefusedError) throw error;
        continue; // a damaged record says nothing
      }
      if (typeof owner === "string") return owner !== tenantKey;
    }
    return false;
  } finally { entries.closeSync(); }
}

/**
 * The tenant folders the vaults of this process remember, by vault and tenant, least recently used first. Each is held open: a file system may give a folder
 * nobody holds another number (a network mount, some overlays), or its number to a new folder, and a call would then be refused or let through wrongly.
 * One bound for the process, as a vault is never closed.
 */
const knownFolders = new Map<string, HeldStoreDirectory>();
const KNOWN_FOLDERS = 64;

/** Remember `held` as the folder of `key`, or forget the one there when undefined. A folder past the bound is forgotten, so its next use is a first one again. */
function rememberFolder(key: string, held: HeldStoreDirectory | undefined): void {
  const known = knownFolders.get(key);
  if (known !== held) known?.closeSync();
  knownFolders.delete(key);
  if (held === undefined) return;
  knownFolders.set(key, held);
  if (knownFolders.size > KNOWN_FOLDERS) rememberFolder(knownFolders.keys().next().value as string, undefined);
}

let vaults = 0;

const META_SUFFIX = ".meta.json";
const blobName = (sha256: string): string => `${sha256}.blob`;
const metaName = (sha256: string): string => `${sha256}${META_SUFFIX}`;

/**
 * Durable, atomic filesystem media artifact vault.
 *
 * Partition layout: `<rootDir>/<orgPartition>/<workspacePartition>/<tenantHash>/<sha256>.blob`
 * and `<sha256>.meta.json`, all written atomically with `openSync(0o600) + fsyncSync + renameSync`.
 * Cryptographic erasure overwrites blobs with random + zero bytes + fsync before unlinking.
 *
 * The vault stays in the root directory it was opened in, and in each tenant folder it remembers (the 64 used last in the process, when they can be
 * listed): when another directory takes the place of one of them, calls are refused (`MEM_STORE_FILE_REFUSED`) instead of reading, writing or erasing
 * there. Each call holds its folder open. Where Node cannot look a name up in a held directory (macOS, Windows, a Linux host without `/proc/self/fd`),
 * an exchange inside one file system call can still reach the other directory; an erase that finds its file still here, or the directory moved, is then
 * an error and not a `true`.
 */
export class FileSystemMediaVault implements MediaVault {
  readonly rootDir: string;
  /** The root with links resolved, and the pin of it taken when the vault was opened. */
  private readonly root: string;
  private pin: StoreDirectoryPin | undefined;
  /** This vault's part of the keys in `knownFolders`. */
  private readonly id = (vaults += 1);

  constructor(rootDir: string) {
    if (typeof rootDir !== "string" || rootDir.trim().length === 0) {
      throw new MultimodalMediaError("MM_INVALID_REFERENCE", "FileSystemMediaVault requires a non-empty root directory path.");
    }
    this.rootDir = path.resolve(rootDir);
    mkdirSync(this.rootDir, { recursive: true, mode: 0o700 });
    this.root = realpathSync.native(this.rootDir);
    this.pin = pinEventLogDirectory(path.join(this.root, "vault"));
  }

  /** Run `work` in the tenant's folder, held for the whole call. Undefined when there is none; `create` makes it. */
  private inFolder<T>(tenant: ReturnType<typeof normalizeMediaVaultTenant>, work: (held: HeldStoreDirectory) => T, create = false): T | undefined {
    if (create && mkdirSync(this.root, { recursive: true, mode: 0o700 }) !== undefined) this.pin = pinEventLogDirectory(path.join(this.root, "vault")); // it had been removed
    const folder = path.join(tenant.orgPartition, tenant.workspacePartition, tenant.tenantHash), key = `${this.id}/${tenant.tenantHash}`;
    let root: HeldStoreDirectory | undefined, held: HeldStoreDirectory | undefined;
    try {
      root = HeldStoreDirectory.openSync(this.root, this.pin === undefined ? null : usePin(this.pin));
      const dir = root.entry(folder);
      const created = create && mkdirSync(dir, { recursive: true, mode: 0o700 }) !== undefined;
      held = openFolder(root, folder, create);
      if (held === undefined) return undefined;
      root.refuseOpenedElsewhereSync(folder, held.identity);
      if (created) rememberFolder(key, undefined);
      const known = knownFolders.get(key);
      held.refuseOtherThan(known?.identity);
      if (known === undefined && belongsToOtherTenant(held, tenant.tenantKey)) throw new StoreFileRefusedError("outside_store_root"); // also when it was just made
      held.refuseMovedReadSync(); // the records just read are this folder's
      if (known !== undefined || held.descriptor !== undefined) rememberFolder(key, known ?? held);
      return work(held);
    } catch (error) {
      if (!create && root === undefined && isMissing(error)) return undefined;
      throw root === undefined ? error : root.namedByPath(held === undefined ? error : held.namedByPath(error));
    } finally {
      held?.keepNumber(); // a remembered folder stays open, a file in it does not
      if (held !== knownFolders.get(key)) held?.closeSync();
      root?.closeSync();
    }
  }

  async put(input: MediaVaultPutInput): Promise<MediaArtifactMeta> {
    const normalized = normalizeMediaVaultTenant(input.tenant);
    const detected = verifyMediaBytes(input.bytes, {
      ...(input.filename !== undefined ? { filename: input.filename } : {}),
      ...(input.claimedMediaType !== undefined ? { claimedMediaType: input.claimedMediaType } : {}),
      ...(input.maxBytes !== undefined ? { maxBytes: input.maxBytes } : {}),
      ...(input.strictClaimMatch !== undefined ? { strictClaimMatch: input.strictClaimMatch } : {})
    });

    const sha256 = createHash("sha256").update(input.bytes).digest("hex");
    return this.inFolder(normalized, (held) => {
      const existing = readMeta(held, metaName(sha256));
      const present = existing !== undefined && held.hasSync(blobName(sha256));
      const recordIds = present ? mergeRecordIds(existing.recordIds, input.recordIds) : uniqueNonEmptyStrings(input.recordIds);
      const meta: MediaArtifactMeta = present ? { ...existing, recordIds, refCount: recordIds.length } : {
        artifactRef: buildArtifactRef(normalized.tenantHash, sha256),
        sha256,
        tenantKey: normalized.tenantKey,
        format: detected.format,
        mediaType: detected.mediaType,
        modality: detected.modality,
        byteLength: input.bytes.byteLength,
        ...(input.filename !== undefined ? { filename: input.filename } : {}),
        createdAt: (input.now ?? (() => new Date().toISOString()))(),
        recordIds,
        refCount: recordIds.length
      };
      if (!present) replaceInHeldDirectorySync(held, blobName(sha256), input.bytes);
      writeMeta(held, sha256, meta);
      return cloneMeta(meta);
    }, true)!;
  }

  async get(artifactRef: string, tenant: MediaVaultTenant): Promise<MediaVaultReadResult> {
    const resolved = assertRefMatchesTenant(artifactRef, tenant);
    const found = this.inFolder(resolved, (held) => {
      const meta = readMeta(held, metaName(resolved.sha256));
      const buf = meta === undefined ? undefined : readHeld(held, blobName(resolved.sha256));
      return meta === undefined || buf === undefined ? undefined : { meta, bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) };
    });
    if (found === undefined) throw artifactNotFound(artifactRef);
    return found;
  }

  async head(artifactRef: string, tenant: MediaVaultTenant): Promise<MediaArtifactMeta | undefined> {
    const resolved = assertRefMatchesTenant(artifactRef, tenant);
    return this.inFolder(resolved, (held) => held.hasSync(blobName(resolved.sha256)) ? readMeta(held, metaName(resolved.sha256)) : undefined);
  }

  async attachRecords(artifactRef: string, tenant: MediaVaultTenant, recordIds: readonly string[]): Promise<MediaArtifactMeta> {
    const resolved = assertRefMatchesTenant(artifactRef, tenant);
    const updated = this.inFolder(resolved, (held) => {
      const existing = readMeta(held, metaName(resolved.sha256));
      if (existing === undefined || !held.hasSync(blobName(resolved.sha256))) return undefined;
      const merged = mergeRecordIds(existing.recordIds, recordIds);
      const meta: MediaArtifactMeta = { ...existing, recordIds: merged, refCount: merged.length };
      writeMeta(held, resolved.sha256, meta);
      return cloneMeta(meta);
    });
    if (updated === undefined) throw artifactNotFound(artifactRef);
    return updated;
  }

  async detachRecords(
    artifactRef: string,
    tenant: MediaVaultTenant,
    recordIds: readonly string[]
  ): Promise<{ readonly remainingRefs: number; readonly erased: boolean }> {
    const resolved = assertRefMatchesTenant(artifactRef, tenant);
    const removeSet = new Set(uniqueNonEmptyStrings(recordIds));
    return this.inFolder(resolved, (held) => {
      const existing = readMeta(held, metaName(resolved.sha256));
      if (existing === undefined) return undefined;
      const remainingRefs = this.detach(held, resolved.sha256, existing, removeSet);
      return { remainingRefs, erased: remainingRefs === 0 };
    }) ?? { remainingRefs: 0, erased: false };
  }

  /** Take `removed` from the artifact's records and erase it when none is left. Returns how many are left. */
  private detach(held: HeldStoreDirectory, sha256: string, info: MediaArtifactMeta, removed: ReadonlySet<string>): number {
    const remaining = info.recordIds.filter((id) => !removed.has(id));
    if (remaining.length === 0) {
      overwriteAndUnlink(held, blobName(sha256));
      overwriteAndUnlink(held, metaName(sha256));
    } else writeMeta(held, sha256, { ...info, recordIds: remaining, refCount: remaining.length });
    return remaining.length;
  }

  async eraseForRecords(recordIds: readonly string[], tenant: MediaVaultTenant): Promise<MediaVaultCascadeEraseResult> {
    const normalized = normalizeMediaVaultTenant(tenant);
    const removeSet = new Set(uniqueNonEmptyStrings(recordIds));
    const erasedArtifactRefs: string[] = [];
    const retainedArtifactRefs: string[] = [];

    this.inFolder(normalized, (held) => {
      for (const [sha256, info] of listMeta(held)) {
        if (!info.recordIds.some((id) => removeSet.has(id))) continue;
        (this.detach(held, sha256, info, removeSet) === 0 ? erasedArtifactRefs : retainedArtifactRefs).push(info.artifactRef);
      }
    });

    return {
      detachedRecordIds: [...removeSet].sort(),
      erasedArtifactRefs: erasedArtifactRefs.sort(),
      retainedArtifactRefs: retainedArtifactRefs.sort()
    };
  }

  async eraseArtifact(artifactRef: string, tenant: MediaVaultTenant): Promise<boolean> {
    const resolved = assertRefMatchesTenant(artifactRef, tenant);
    return this.inFolder(resolved, (held) => {
      const blobRemoved = overwriteAndUnlink(held, blobName(resolved.sha256));
      const metaRemoved = overwriteAndUnlink(held, metaName(resolved.sha256));
      return blobRemoved || metaRemoved;
    }) ?? false;
  }

  async list(tenant: MediaVaultTenant): Promise<readonly MediaArtifactMeta[]> {
    const normalized = normalizeMediaVaultTenant(tenant);
    const out = this.inFolder(normalized, (held) => Array.from(listMeta(held), ([, meta]) => meta)) ?? [];
    return out.sort((a, b) => a.artifactRef.localeCompare(b.artifactRef));
  }
}

/** The records of the held folder with the hash their files are named by, read one by one. */
function* listMeta(held: HeldStoreDirectory): Generator<readonly [string, MediaArtifactMeta]> {
  const names = readdirSync(held.entry("."));
  held.refuseMovedReadSync();
  for (const name of names) {
    const meta = name.endsWith(META_SUFFIX) ? readMeta(held, name) : undefined;
    if (meta !== undefined) yield [name.slice(0, -META_SUFFIX.length), meta];
  }
}

function artifactNotFound(artifactRef: string): MultimodalMediaError {
  return new MultimodalMediaError("MM_ARTIFACT_NOT_FOUND", `Media artifact "${artifactRef}" not found.`, {
    httpStatus: 404,
    details: { artifactRef }
  });
}

/** Combined proof receipt for cascading memory + media-vault cryptographic erasure. */
export interface MultimodalErasureReceipt {
  readonly deletionReceipts: readonly MemoryDeletionReceipt[];
  readonly vaultErasure: MediaVaultCascadeEraseResult;
  readonly allVerified: boolean;
}

/**
 * Verifiably erase one or more multimodal memory records from `store` AND cascade-erase
 * any tenant-scoped media blobs in `vault` whose reference count reaches zero.
 */
export async function verifiablyEraseMultimodalMemory(
  store: MemoryStore,
  vault: MediaVault,
  tenant: MediaVaultTenant,
  recordIds: readonly string[],
  options?: VerifiableDeleteOptions
): Promise<MultimodalErasureReceipt> {
  // Validate tenant upfront so invalid tenants fail before mutating the store.
  normalizeMediaVaultTenant(tenant);
  const deletionReceipts: MemoryDeletionReceipt[] = [];
  for (const recordId of recordIds) {
    deletionReceipts.push(await verifiablyDeleteMemory(store, recordId, options));
  }
  const vaultErasure = await vault.eraseForRecords(recordIds, tenant);
  return {
    deletionReceipts,
    vaultErasure,
    allVerified: deletionReceipts.every((r) => r.verified)
  };
}
