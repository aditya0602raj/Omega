/**
 * Lean coordination primitives for {@link runSociety}: delta-only handoff compression,
 * lazy artifact references, recalled-memory/mesh deduplication, roster-derived role
 * formation, redundant integrator-rewrite skipping, and bounded call budgets.
 *
 * All primitives are general, deterministic, and scenario-agnostic.
 *
 * @module society-lean-coordination
 */

import { createHash } from "node:crypto";
import type { SocietyCandidate, SocietyRole } from "./society-emergence.js";

/** Default total character budget for delta-compressed dependency handoffs per subtask. */
export const DEFAULT_LEAN_HANDOFF_BUDGET_CHARS = 3_600;
/** Minimum per-dependency character share under lean handoff compression. */
export const MIN_LEAN_HANDOFF_SHARE_CHARS = 1_000;
/** Default character cap for deduplicated shared-memory recall injected into a subtask. */
export const DEFAULT_COMPACT_RECALL_BUDGET_CHARS = 1_200;
/** Maximum total artifact characters where a clean single-pass merge skips an extra LLM rewrite call. */
export const DEFAULT_SKIP_REWRITE_MAX_CHARS = 3_200;
/** Minimum candidate capability description length required to derive roles directly from the roster. */
const MIN_ROSTER_CAPABILITY_CHARS = 32;

/** Result of compressing one upstream artifact into a delta handoff with optional lazy reference. */
export interface DeltaHandoffResult {
  /** Compact delta text safe to inject into downstream prompts. */
  readonly text: string;
  /** True when the upstream artifact was shortened or deduplicated. */
  readonly compressed: boolean;
  /** Original character count before compression. */
  readonly originalChars: number;
  /** Short deterministic SHA-256 prefix for lazy artifact lookup. */
  readonly artifactSha8: string;
  /** Compact lazy reference token when compressed, else undefined. */
  readonly lazyRef?: string;
}

/** Options for {@link compressDeltaHandoff}. */
export interface CompressDeltaHandoffOptions {
  /** Identifier of the upstream subtask or artifact. */
  readonly depId: string;
  /** Maximum characters to emit for this handoff (excluding the lazy ref footer). */
  readonly maxChars: number;
  /** Normalized line hashes already delivered in the goal or earlier handoffs (mutated in place). */
  readonly seenLineHashes?: Set<string>;
}

/** Deterministic 8-hex SHA-256 fingerprint of a string. */
export function shortArtifactHash(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex").slice(0, 8);
}

function normalizeLineForDedup(line: string): string {
  return line.trim().toLowerCase().replace(/\s+/g, " ");
}

function isBoilerplateLine(trimmed: string): boolean {
  if (trimmed.length === 0) return true;
  if (/^[-=*_#]{3,}$/.test(trimmed)) return true;
  return false;
}

function lineSignalScore(trimmed: string): number {
  let score = 1;
  if (/^(#|##|###|-\s|\*\s|\d+\.\s)/.test(trimmed)) score += 2;
  if (
    /\b(decided|decision|agreed|offer|counter|accept|reject|solution|implemented|verified|error|failed|result|conclusion|summary|metric|kpi|file|def |class |return )\b/i.test(
      trimmed,
    )
  ) {
    score += 3;
  }
  if (/[\d$%]/.test(trimmed)) score += 1;
  if (trimmed.length > 260) score -= 1;
  return score;
}

/**
 * Seed a deduplication hash set from baseline context (such as the overall goal)
 * so upstream handoffs do not echo sentences already present in the prompt.
 */
export function createSeenLineHashes(baselineText: string): Set<string> {
  const seen = new Set<string>();
  for (const raw of baselineText.split(/\r?\n/)) {
    const norm = normalizeLineForDedup(raw);
    if (norm.length >= 24) seen.add(norm);
  }
  return seen;
}

/**
 * Compress an upstream artifact into a delta-only handoff bounded to `maxChars`.
 * Lines already seen in `seenLineHashes` are skipped; when text is elided, high-signal
 * lines are prioritized and a compact lazy artifact pointer is appended.
 */
export function compressDeltaHandoff(
  artifact: string,
  options: CompressDeltaHandoffOptions,
): DeltaHandoffResult {
  const trimmedArtifact = artifact.trim();
  const originalChars = trimmedArtifact.length;
  const sha8 = shortArtifactHash(trimmedArtifact);
  const limit = Math.max(200, Math.floor(options.maxChars));
  const seen = options.seenLineHashes;

  const uniqueLines: Array<{
    readonly idx: number;
    readonly text: string;
    readonly score: number;
  }> = [];
  let droppedDuplicates = 0;

  const rawLines = trimmedArtifact.split(/\r?\n/);
  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i] ?? "";
    const t = line.trim();
    if (isBoilerplateLine(t)) continue;
    const norm = normalizeLineForDedup(t);
    if (seen !== undefined && norm.length >= 24 && seen.has(norm)) {
      droppedDuplicates += 1;
      continue;
    }
    if (seen !== undefined && norm.length >= 24) {
      seen.add(norm);
    }
    uniqueLines.push({ idx: i, text: t, score: lineSignalScore(t) });
  }

  const dedupedJoined = uniqueLines.map((l) => l.text).join("\n");
  if (dedupedJoined.length <= limit && droppedDuplicates === 0) {
    return { text: dedupedJoined, compressed: false, originalChars, artifactSha8: sha8 };
  }

  let selectedText: string;
  if (dedupedJoined.length <= limit) {
    selectedText = dedupedJoined;
  } else {
    // Select highest-signal lines while preserving original chronological order.
    const ranked = [...uniqueLines].sort((a, b) => b.score - a.score || a.idx - b.idx);
    const chosenIndices = new Set<number>();
    let budgetUsed = 0;
    for (const item of ranked) {
      const pieceLen = item.text.length + 1;
      if (budgetUsed + pieceLen <= limit) {
        chosenIndices.add(item.idx);
        budgetUsed += pieceLen;
      } else if (chosenIndices.size === 0) {
        // Always include at least one truncated lead slice if every line exceeds limit.
        const headBudget = Math.max(120, Math.floor(limit * 0.65));
        const tailBudget = Math.max(60, limit - headBudget - 10);
        selectedText = `${dedupedJoined.slice(0, headBudget)}\n...\n${dedupedJoined.slice(dedupedJoined.length - tailBudget)}`;
        const lazyRef = `[artifact-ref:${options.depId} chars=${originalChars} sha=${sha8}]`;
        return {
          text: `${selectedText}\n${lazyRef}`,
          compressed: true,
          originalChars,
          artifactSha8: sha8,
          lazyRef,
        };
      }
    }
    selectedText = uniqueLines
      .filter((item) => chosenIndices.has(item.idx))
      .map((item) => item.text)
      .join("\n");
  }

  const lazyRef = `[artifact-ref:${options.depId} chars=${originalChars} sha=${sha8}]`;
  return {
    text: selectedText.length > 0 ? `${selectedText}\n${lazyRef}` : lazyRef,
    compressed: true,
    originalChars,
    artifactSha8: sha8,
    lazyRef,
  };
}

/**
 * Compact recalled shared-memory text to `maxChars`, dropping lines already present
 * in `seenLineHashes` so shared memory never echoes handoffs or balloons prompts.
 */
export function compactRecalledMemory(
  recalled: string,
  seenLineHashes?: Set<string>,
  maxChars: number = DEFAULT_COMPACT_RECALL_BUDGET_CHARS,
): string {
  const trimmed = recalled.trim();
  if (trimmed.length === 0) return "";
  const result = compressDeltaHandoff(trimmed, {
    depId: "shared-memory",
    maxChars,
    ...(seenLineHashes !== undefined ? { seenLineHashes } : {}),
  });
  return result.text;
}

/**
 * Deduplicate repeated peer messages inside a rendered mesh inbox block while
 * preserving first-seen order.
 */
export function deduplicateMeshInbox(inboxBlock: string): string {
  const trimmed = inboxBlock.trim();
  if (trimmed.length === 0) return "";
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const line of trimmed.split(/\r?\n/)) {
    const norm = normalizeLineForDedup(line);
    if (norm.length === 0) continue;
    if (norm.length >= 20 && seen.has(norm)) continue;
    if (norm.length >= 20) seen.add(norm);
    kept.push(line);
  }
  return kept.join("\n");
}

/**
 * True when candidates already carry distinct, substantive capability profiles so
 * roles can be derived directly from the roster with zero formation/bidding LLM calls.
 */
export function shouldUseRosterDerivedRoles(candidates: readonly SocietyCandidate[]): boolean {
  if (candidates.length < 2) return false;
  const distinctCaps = new Set<string>();
  for (const candidate of candidates) {
    const cap = candidate.capabilities.trim();
    if (cap.length < MIN_ROSTER_CAPABILITY_CHARS) return false;
    distinctCaps.add(normalizeLineForDedup(cap));
  }
  return distinctCaps.size >= 2;
}

/**
 * Derive one {@link SocietyRole} per candidate directly from the candidate roster.
 * Naming each role after its candidate's own name/id guarantees deterministic local
 * capability seating (`scoreCapabilityFit >= 60`) with zero LLM bidding calls.
 */
export function deriveRosterRolesFromCandidates(
  candidates: readonly SocietyCandidate[],
): readonly SocietyRole[] {
  return candidates.map((candidate) => {
    const trimmedCap = candidate.capabilities.replace(/\s+/g, " ").trim();
    const shortDesc = trimmedCap.length > 220 ? `${trimmedCap.slice(0, 217)}...` : trimmedCap;
    const roleName = (candidate.name?.trim() || candidate.id).slice(0, 64);
    return {
      name: roleName,
      description: shortDesc,
      required: false,
    };
  });
}

/** Minimal part descriptor for deciding whether an extra LLM integrator rewrite is redundant. */
export interface IntegratorSkipCandidatePart {
  readonly subtaskId: string;
  readonly role: string;
  readonly assignee: string;
  readonly state: string;
  readonly artifact?: string;
}

/**
 * True when a model integrator rewrite call is redundant: zero unfinished subtasks,
 * zero work-directory conflicts, and either only 1 non-empty completed part or a concise
 * set of parts under `maxDirectChars`.
 */
export function shouldSkipRedundantIntegratorRewrite(
  parts: readonly IntegratorSkipCandidatePart[],
  unfinishedCount: number,
  conflictsCount: number,
  maxDirectChars: number = DEFAULT_SKIP_REWRITE_MAX_CHARS,
): boolean {
  if (unfinishedCount > 0 || conflictsCount > 0) return false;
  const completedWithArtifacts = parts.filter(
    (p) => p.state === "done" && p.artifact !== undefined && p.artifact.trim().length > 0,
  );
  if (completedWithArtifacts.length === 0) return false;
  if (completedWithArtifacts.length === 1) return true;
  const totalChars = completedWithArtifacts.reduce(
    (acc, p) => acc + (p.artifact?.trim().length ?? 0),
    0,
  );
  return totalChars <= maxDirectChars;
}

/**
 * Build a clean, deterministic structured merge of completed parts when skipping a
 * redundant LLM rewrite call.
 */
export function buildStructuredWaveMerge(parts: readonly IntegratorSkipCandidatePart[]): string {
  const nonEmpty: Array<IntegratorSkipCandidatePart & { readonly artifact: string }> = [];
  for (const part of parts) {
    if (part.artifact !== undefined && part.artifact.trim().length > 0) {
      nonEmpty.push({ ...part, artifact: part.artifact.trim() });
    }
  }
  const first = nonEmpty[0];
  if (first === undefined) return "";
  if (nonEmpty.length === 1) return first.artifact;
  return nonEmpty
    .map((p) => `[${p.assignee} | ${p.subtaskId} (${p.role})]\n${p.artifact}`)
    .join("\n\n---\n\n");
}

/** Bounded LLM call counter companion to {@link SocietyTokenBudget}. */
export interface SocietyCallBudget {
  readonly limit: number;
  used(): number;
  remaining(): number;
  exhausted(): boolean;
  record(calls?: number): void;
}

/** Create a deterministic bounded call-count guard for a society run. */
export function createSocietyCallBudget(limit: number): SocietyCallBudget {
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new RangeError(
      `SocietyCallBudget limit must be a positive integer, got ${String(limit)}.`,
    );
  }
  let used = 0;
  return {
    limit,
    used: () => used,
    remaining: () => Math.max(0, limit - used),
    exhausted: () => used >= limit,
    record: (calls = 1) => {
      if (Number.isFinite(calls) && calls > 0) used += Math.floor(calls);
    },
  };
}
