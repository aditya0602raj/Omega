import type { PromotionVerdict } from "@omega/core";
import type { StudioDevStore } from "../store/dev-store.js";

const VERDICT_META_PREFIX = "verdict:";

/** Sanitize a promotion verdict to the strict read-only wire fields (no secrets or extra metadata). */
export function sanitizeStudioVerdict(verdict: PromotionVerdict): PromotionVerdict {
  return {
    verdictId: verdict.verdictId,
    candidateRunId: verdict.candidateRunId,
    baselineRunId: verdict.baselineRunId,
    metric: verdict.metric,
    candidateScore: verdict.candidateScore,
    baselineScore: verdict.baselineScore,
    bar: verdict.bar,
    decision: verdict.decision,
    reason: verdict.reason,
  };
}

/** Persist a promotion verdict in the Studio store so `GET /studio/v1/verdicts/{verdictId}` can serve it. */
export function recordStudioVerdict(
  store: StudioDevStore,
  verdict: PromotionVerdict,
): PromotionVerdict {
  const clean = sanitizeStudioVerdict(verdict);
  store.sqlite
    .prepare("INSERT OR REPLACE INTO studio_meta (key, value) VALUES (?, ?)")
    .run(`${VERDICT_META_PREFIX}${clean.verdictId}`, JSON.stringify(clean));
  return clean;
}

/** Read a stored promotion verdict by id, or undefined when absent or malformed. */
export function readStudioVerdict(
  store: StudioDevStore,
  verdictId: string,
): PromotionVerdict | undefined {
  if (typeof verdictId !== "string" || verdictId.length === 0) return undefined;
  const row = store.sqlite
    .prepare("SELECT value FROM studio_meta WHERE key = ?")
    .get(`${VERDICT_META_PREFIX}${verdictId}`);
  if (
    row === undefined ||
    row === null ||
    typeof row !== "object" ||
    !Object.hasOwn(row, "value")
  ) {
    return undefined;
  }
  const raw = (row as Record<string, unknown>).value;
  if (typeof raw !== "string") return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const obj = parsed as Record<string, unknown>;
    const ownStr = (k: string): string | undefined =>
      Object.hasOwn(obj, k) && typeof obj[k] === "string" ? (obj[k] as string) : undefined;
    const ownNum = (k: string): number | undefined =>
      Object.hasOwn(obj, k) && typeof obj[k] === "number" && Number.isFinite(obj[k] as number)
        ? (obj[k] as number)
        : undefined;
    const id = ownStr("verdictId");
    const candidateRunId = ownStr("candidateRunId");
    const baselineRunId = ownStr("baselineRunId");
    const metric = ownStr("metric");
    const candidateScore = ownNum("candidateScore");
    const baselineScore = ownNum("baselineScore");
    const bar = ownNum("bar");
    const decision = ownStr("decision");
    const reason = ownStr("reason");
    if (
      id === undefined ||
      candidateRunId === undefined ||
      baselineRunId === undefined ||
      metric === undefined ||
      candidateScore === undefined ||
      baselineScore === undefined ||
      bar === undefined ||
      (decision !== "promoted" && decision !== "rejected") ||
      reason === undefined
    ) {
      return undefined;
    }
    return {
      verdictId: id,
      candidateRunId,
      baselineRunId,
      metric,
      candidateScore,
      baselineScore,
      bar,
      decision,
      reason,
    };
  } catch {
    return undefined;
  }
}
