export type AutoModelTier = "fast" | "standard" | "reasoning";

export interface AutoModelTierMap {
  readonly fast?: string;
  readonly standard?: string;
  readonly reasoning?: string;
}

export interface AutoModelSelectionOptions {
  readonly backend: string;
  readonly currentModel: string;
  readonly availableModels?: readonly string[];
  readonly tiers?: AutoModelTierMap;
}

export interface AutoModelSelectionResult {
  readonly model: string;
  readonly tier: AutoModelTier;
  readonly reason: string;
  readonly switched: boolean;
  readonly receiptLine: string;
}

const DEFAULT_VENDOR_TIERS: Readonly<Record<string, Required<AutoModelTierMap>>> = {
  openai: { fast: "gpt-4o-mini", standard: "gpt-4o", reasoning: "o3" },
  anthropic: {
    fast: "claude-haiku-4-5-20251001",
    standard: "claude-sonnet-4-6",
    reasoning: "claude-opus-4-6",
  },
  google: { fast: "gemini-2.5-flash", standard: "gemini-2.5-pro", reasoning: "gemini-2.5-pro" },
  openrouter: { fast: "openai/gpt-4o-mini", standard: "openai/gpt-4o", reasoning: "openai/o3" },
  xai: { fast: "grok-3-mini", standard: "grok-4", reasoning: "grok-4" },
  deepseek: { fast: "deepseek-chat", standard: "deepseek-chat", reasoning: "deepseek-reasoner" },
};

const FAST_PROMPT_RE =
  /^(?:hi|hello|hey|thanks|thank you|ok|okay|yes|no|ping|what is|define|format|convert|summarize in one line)\b/iu;
const REASONING_PROMPT_RE =
  /\b(?:architect|architecture|debug|root cause|race condition|deadlock|prove|proof|security audit|threat model|refactor|migration plan|trade-?offs?|compare .* and|step-by-step analysis|design doc|optimize)\b/iu;

/**
 * Pure, side-effect-free prompt classifier for opt-in automatic model selection.
 * Never makes network calls or mutates external state; returns the chosen model and a human-readable
 * per-turn receipt naming the selected model and the exact reason.
 */
export function selectAutoModel(
  prompt: string,
  options: AutoModelSelectionOptions,
): AutoModelSelectionResult {
  const trimmed = prompt.trim();
  const lines = trimmed.split("\n").length;
  let tier: AutoModelTier = "standard";
  let reason = "general coding or Q&A turn";

  if (trimmed.length >= 420 || lines >= 10 || REASONING_PROMPT_RE.test(trimmed)) {
    tier = "reasoning";
    reason = REASONING_PROMPT_RE.test(trimmed)
      ? "complex architecture, debugging, or analysis prompt"
      : "long multi-part prompt";
  } else if (trimmed.length <= 90 && lines <= 2 && FAST_PROMPT_RE.test(trimmed)) {
    tier = "fast";
    reason = "short lightweight prompt";
  }

  const backendKey = options.backend.toLowerCase();
  const vendorDefaults = Object.hasOwn(DEFAULT_VENDOR_TIERS, backendKey)
    ? DEFAULT_VENDOR_TIERS[backendKey]
    : undefined;

  let candidate = options.tiers?.[tier] ?? vendorDefaults?.[tier] ?? options.currentModel;
  if (
    options.availableModels &&
    options.availableModels.length > 0 &&
    !options.availableModels.includes(candidate)
  ) {
    const tierHint =
      tier === "fast"
        ? /mini|flash|haiku|small/i
        : tier === "reasoning"
          ? /opus|o3|o4|pro|reasoner|r1/i
          : /sonnet|gpt-4o|gpt-5|pro|chat/i;
    candidate = options.availableModels.find((id) => tierHint.test(id)) ?? options.currentModel;
  }

  const switched = candidate !== options.currentModel;
  const receiptLine = `[auto-model] ${candidate} (${tier} tier — ${reason})`;
  return { model: candidate, tier, reason, switched, receiptLine };
}
