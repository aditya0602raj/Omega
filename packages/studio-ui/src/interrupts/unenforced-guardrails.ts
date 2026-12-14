// An approval step's output can carry `guardrails`: the run's guardrail results. A guardrail the agent declares but that no
// check enforces is reported there with `action: "unenforced"` (packages/core/src/types.ts, GuardrailResult). On the
// approval card that diagnostic is not part of what is being approved, so it is taken out of the approved output and
// shown as its own item. Enforced results (blocked, redacted, flagged, passed) stay in the output as they were. Pure.

/** Where a check is attached to a declared guardrail: the public guardrails page. */
export const GUARDRAIL_DOCS_URL = "https://github.com/future-agi/omega/blob/main/docs/public-docs/production/security-guardrails.md#guardrails";
export const GUARDRAIL_DOCS_LABEL = "How to attach a check";

/** One declared guardrail that nothing enforces, with the raw result it came from. */
export interface UnenforcedGuardrail {
  readonly id: string;
  readonly reason: string;
  readonly raw: unknown;
}

export interface SplitGuardrails {
  /** The output to show as what is being approved, without the unenforced results. */
  readonly output: unknown;
  readonly unenforced: readonly UnenforcedGuardrail[];
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isUnenforced = (entry: unknown): entry is Record<string, unknown> => isRecord(entry) && entry.action === "unenforced";

/** Splits the unenforced guardrail results out of a recorded output. An output without them is returned as it is. */
export function splitUnenforcedGuardrails(output: unknown): SplitGuardrails {
  if (!isRecord(output) || !Array.isArray(output.guardrails)) return { output, unenforced: [] };
  const entries: readonly unknown[] = output.guardrails;
  const unenforced = entries.filter(isUnenforced).map((entry) => ({
    id: typeof entry.guardrailId === "string" && entry.guardrailId !== "" ? entry.guardrailId : "(unnamed rule)",
    reason: typeof entry.reason === "string" ? entry.reason : "",
    raw: entry
  }));
  if (unenforced.length === 0) return { output, unenforced };
  const kept = entries.filter((entry) => !isUnenforced(entry));
  const { guardrails: _dropped, ...rest } = output;
  return { output: kept.length > 0 ? { ...rest, guardrails: kept } : rest, unenforced };
}
