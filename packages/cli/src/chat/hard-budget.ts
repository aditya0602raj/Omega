import type { ModelProvider } from "@omega/core";
import type { ModelCallRecord } from "./model-call-account.js";
import { createModelCallMeter, type ModelCallContext, type ModelCallPricing } from "./model-call-meter.js";
import { priceChatTurn, type TurnUsageTokens } from "./turn-cost.js";

/** Dedicated non-zero exit code when `--max-budget-usd` stops a chat session (matches society run budget exit). */
export const CHAT_HARD_BUDGET_EXIT_CODE = 3;

export function formatBudgetUsd(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return "$0.00";
  if (amount >= 0.01) return `$${amount.toFixed(2)}`;
  return `$${Number(amount.toPrecision(2))}`;
}

export class ChatHardBudgetExceededError extends Error {
  readonly code = "OMEGA_CHAT_BUDGET_EXCEEDED";
  readonly budgetUsd: number;
  readonly spentUsd: number;
  readonly replaySafe = false;
  readonly retry = "no-retry" as const;

  constructor(budgetUsd: number, spentUsd: number, message?: string) {
    super(
      message ??
        `Hard spend cap reached (${formatBudgetUsd(spentUsd)} of ${formatBudgetUsd(budgetUsd)} used via --max-budget-usd); stopped without further billable model calls.`,
    );
    this.name = "ChatHardBudgetExceededError";
    this.budgetUsd = budgetUsd;
    this.spentUsd = spentUsd;
  }
}

export function findChatHardBudgetExceededError(
  error: unknown,
): ChatHardBudgetExceededError | undefined {
  let cursor: unknown = error;
  const seen = new Set<unknown>();
  while (cursor !== undefined && cursor !== null && !seen.has(cursor)) {
    seen.add(cursor);
    if (cursor instanceof ChatHardBudgetExceededError) return cursor;
    if (
      typeof cursor === "object" &&
      Object.hasOwn(cursor, "code") &&
      (cursor as { readonly code?: unknown }).code === "OMEGA_CHAT_BUDGET_EXCEEDED"
    ) {
      const budget =
        Object.hasOwn(cursor, "budgetUsd") &&
        typeof (cursor as { budgetUsd?: unknown }).budgetUsd === "number"
          ? (cursor as { budgetUsd: number }).budgetUsd
          : 0;
      const spent =
        Object.hasOwn(cursor, "spentUsd") &&
        typeof (cursor as { spentUsd?: unknown }).spentUsd === "number"
          ? (cursor as { spentUsd: number }).spentUsd
          : budget;
      return new ChatHardBudgetExceededError(budget, spent);
    }
    cursor =
      typeof cursor === "object" && Object.hasOwn(cursor, "cause")
        ? (cursor as { readonly cause?: unknown }).cause
        : undefined;
  }
  return undefined;
}

export function parseMaxBudgetUsdFlag(args: readonly string[]): {
  readonly present: boolean;
  readonly budgetUsd?: number;
  readonly error?: string;
} {
  let raw: string | undefined;
  let present = false;
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i]!;
    if (token === "--max-budget-usd") {
      present = true;
      raw = args[i + 1];
      if (raw !== undefined && !raw.startsWith("--")) i += 1;
      else raw = undefined;
    } else if (token.startsWith("--max-budget-usd=")) {
      present = true;
      raw = token.slice("--max-budget-usd=".length);
    }
  }
  if (!present) return { present: false };
  if (raw === undefined || raw.trim().length === 0) {
    return {
      present: true,
      error: "omega chat did not start: --max-budget-usd requires a positive number in USD.",
    };
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return {
      present: true,
      error: `omega chat did not start: --max-budget-usd must be a positive number in USD (received ${JSON.stringify(raw)}).`,
    };
  }
  return { present: true, budgetUsd: parsed };
}

export function checkHardBudgetRoutePricing(input: {
  readonly budgetUsd: number;
  readonly providerId: string;
  readonly model: string;
  readonly route?: ModelProvider["route"];
  readonly overlayVendor?: string | undefined;
}):
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string; readonly message: string } {
  const probe = priceChatTurn({
    providerId: input.providerId,
    model: input.model,
    ...(input.route !== undefined ? { route: input.route } : {}),
    overlayVendor: input.overlayVendor,
    usage: { inputTokens: 1, outputTokens: 0 },
  });
  if (probe !== undefined && probe.usd !== undefined && Number.isFinite(probe.usd)) {
    return { ok: true };
  }
  const reason = probe?.unpricedReason ?? "price unknown for this model";
  return {
    ok: false,
    reason,
    message:
      `omega chat did not start: --max-budget-usd ${input.budgetUsd} cannot enforce a hard USD cap on ` +
      `${input.model} (${reason}). Use a priced model route, or drop --max-budget-usd and use --token-budget.`,
  };
}

export interface ChatHardBudgetController {
  readonly budgetUsd: number;
  readonly spentUsd: () => number;
  readonly callCount: () => number;
  readonly isExceeded: () => boolean;
  readonly exceededError: () => ChatHardBudgetExceededError | undefined;
  readonly assertCanSpend: () => void;
  readonly recordUsage: (
    usage: TurnUsageTokens | undefined,
    routeOverride?: ModelProvider["route"],
  ) => void;
  /** Refuses a call, before any spend, once the cap is reached or on a route the cap cannot price. */
  readonly beforeCall: (pricing: ModelCallPricing) => void;
  /** Adds one finished call to the total. An answered call the cap cannot price stops further calls. */
  readonly recordCall: (call: ModelCallRecord | undefined, pricing: ModelCallPricing) => void;
  /** `inner` metered for this cap alone. A chat meters its calls once and hands them to `beforeCall` and `recordCall`. */
  readonly wrapProvider: (inner: ModelProvider) => ModelProvider;
}

export function createChatHardBudgetController(input: {
  readonly budgetUsd: number;
  readonly getContext: () => ModelCallContext;
}): ChatHardBudgetController {
  let totalSpentUsd = 0;
  let calls = 0;
  let stop: { readonly spentUsd: number; readonly message?: string } | undefined;

  const latch = (message?: string): void => {
    stop ??= { spentUsd: totalSpentUsd, ...(message !== undefined ? { message } : {}) };
  };
  // A new error for every refusal: a run writes its own usage onto the error it fails with, and a stored error would
  // carry the first run's total into every later one.
  const stopError = (): ChatHardBudgetExceededError | undefined => {
    if (stop === undefined && totalSpentUsd >= input.budgetUsd) latch();
    return stop === undefined
      ? undefined
      : new ChatHardBudgetExceededError(input.budgetUsd, stop.spentUsd, stop.message);
  };

  const assertCanSpend = (): void => {
    const error = stopError();
    if (error !== undefined) throw error;
  };

  /** Refuses, before any spend, a call on a route the cap cannot price (a `/model` switch or a delegate on an unpriced route). */
  const assertPriced = (pricing: ModelCallPricing): void => {
    const check = checkHardBudgetRoutePricing({ budgetUsd: input.budgetUsd, ...pricing });
    if (!check.ok) {
      throw new ChatHardBudgetExceededError(
        input.budgetUsd,
        totalSpentUsd,
        `Hard spend cap (--max-budget-usd) cannot price a call on ${pricing.model} (${check.reason}); ` +
          "refused it without a billable model call. Use a priced model route, or drop --max-budget-usd and use --token-budget.",
      );
    }
  };

  const addSpend = (usd: number): void => {
    if (!(usd > 0)) return;
    totalSpentUsd += usd;
    if (totalSpentUsd >= input.budgetUsd) latch();
  };

  const beforeCall = (pricing: ModelCallPricing): void => {
    assertCanSpend();
    assertPriced(pricing);
    calls += 1;
  };

  const recordCall = (call: ModelCallRecord | undefined, pricing: ModelCallPricing): void => {
    if (call === undefined) {
      latch(
        `Hard spend cap (--max-budget-usd) cannot meter a call on ${pricing.model}: the provider reported no token usage; ` +
          "stopped without further billable model calls.",
      );
      return;
    }
    const priced = priceChatTurn({ ...pricing, usage: call.usage });
    if (priced?.usd === undefined || !Number.isFinite(priced.usd)) {
      latch(
        `Hard spend cap (--max-budget-usd) cannot price a call on ${pricing.model} (${priced?.unpricedReason ?? "price unknown for this model"}); ` +
          "stopped without further billable model calls.",
      );
      return;
    }
    addSpend(priced.usd);
  };

  const recordUsage = (
    usage: TurnUsageTokens | undefined,
    routeOverride?: ModelProvider["route"],
  ): void => {
    if (usage === undefined) return;
    const ctx = input.getContext();
    const route = routeOverride ?? ctx.route;
    const priced = priceChatTurn({
      providerId: ctx.providerId,
      model: ctx.model,
      ...(route !== undefined ? { route } : {}),
      overlayVendor: ctx.overlayVendor,
      usage,
    });
    if (priced?.usd !== undefined && Number.isFinite(priced.usd)) addSpend(priced.usd);
  };

  return {
    budgetUsd: input.budgetUsd,
    spentUsd: () => totalSpentUsd,
    callCount: () => calls,
    isExceeded: () => stop !== undefined || totalSpentUsd >= input.budgetUsd,
    exceededError: stopError,
    assertCanSpend,
    recordUsage,
    beforeCall,
    recordCall,
    wrapProvider: createModelCallMeter({ getContext: input.getContext, beforeCall, onCall: recordCall }).wrapProvider,
  };
}

/** The full-screen terminal's first lines for a turn `--max-budget-usd` stopped (`turn-failure-headlines.ts`). */
export const HARD_BUDGET_STOPPED_HEADLINE = "Message stopped: this session's spending limit is reached.";
export const HARD_BUDGET_UNPRICED_HEADLINE = "Message stopped: this session's spending limit cannot price this model.";

/** What the full-screen terminal says once, when the cap stops a session that has scheduled tasks. */
export const HARD_BUDGET_SCHEDULES_PAUSED =
  "⏰ scheduled tasks are paused: the --max-budget-usd limit has stopped this session, so none of them runs in it. /schedule list shows them.";

/**
 * Whether the full-screen terminal's due schedules must wait: once the cap stops the session no turn can run, so due
 * tasks stay as they are instead of failing one by one. It says so once, when a task is waiting and `handlers` can show it.
 */
export function createSchedulesPausedAtCap(
  budget: () => Pick<ChatHardBudgetController, "isExceeded"> | undefined,
  tasks: () => readonly { readonly status: string }[],
  handlers: () => { onMessage(message: { id: string; role: "system"; text: string }): void } | undefined
): () => boolean {
  let noted = false;
  return () => {
    if (budget()?.isExceeded() !== true) return false;
    const shown = handlers();
    if (!noted && shown !== undefined && tasks().some((task) => task.status !== "fired" && task.status !== "cancelled")) {
      noted = true;
      shown.onMessage({ id: "sched-paused-at-cap", role: "system", text: HARD_BUDGET_SCHEDULES_PAUSED });
    }
    return true;
  };
}

/**
 * The full-screen terminal's lines for a turn the cap stopped, or `undefined` for any other failure. Line mode exits at
 * this point; the terminal stays open, so the lines say that the session makes no more model calls and what does.
 */
export function hardBudgetTurnFailureLines(error: unknown): readonly string[] | undefined {
  const stopped = findChatHardBudgetExceededError(error);
  if (stopped === undefined) return undefined;
  // One call refused on a model with no price leaves the session open; every other stop is for good.
  return stopped.message.includes("without further billable model calls")
    ? [HARD_BUDGET_STOPPED_HEADLINE, stopped.message, "Fix: /exit, then start omega chat again with a higher --max-budget-usd. Another model does not lift the limit."]
    : [HARD_BUDGET_UNPRICED_HEADLINE, stopped.message, "Fix: type /model to pick a model with a price."];
}
