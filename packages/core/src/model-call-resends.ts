/**
 * The one count of how often a model call is sent again, kept between the two layers that may do it.
 *
 * The runtime's own retry (`model-transient-retry.ts`) is above, `createRetryingModelProvider` is below. The wrapper
 * starts afresh for each of the runtime's attempts, so it takes off its `maxRetries` what was sent again before. In the
 * other direction the wrapper's final error says how many it sent again and how many are left, so the runtime, which
 * alone may ask again for an answer that was cut after some of it arrived, goes on with the same count.
 *
 * A second answer is paid again. The runtime's `modelRetry` with `resendStreamCutAfterOutput` limits how often that may
 * happen once an answer has begun, and hands the limit down. A request the vendor refused costs nothing and is not
 * under that limit, only under the count.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { inheritedThroughPlainLayers } from "./model-provider-physical-map.js";
import { noteSendsOnce } from "./model-stall-wait.js";
import { noteAddedStream, replacesStream } from "./provider-generate-layer.js";
import type { ModelProvider, ModelRequest, ModelStreamEvent } from "./types.js";

/** What the layer above did with the current model call before this attempt. */
interface CallResends {
  readonly count: number;
  readonly begun: boolean;
  readonly paidLeft: number;
  /**
   * The one resend of a silent request for a provider without a retry wrapper (`streaming.ts`). `asked`: the caller
   * turned the run's own retry on, which then counts for a provider built with its retry off too.
   */
  readonly silent: { readonly allowed: boolean; sent: boolean; readonly asked?: boolean };
}
const NONE: CallResends = {
  count: 0,
  begun: false,
  paidLeft: Number.POSITIVE_INFINITY,
  silent: { allowed: true, sent: false },
};
const callResends = new AsyncLocalStorage<CallResends>();

/** @internal Runs one attempt of a model call that was already sent again `count` times. */
export function inModelCallResends<T>(
  count: number,
  attempt: () => T,
  rest: Partial<Omit<CallResends, "count">> = {},
): T {
  return callResends.run(
    { ...NONE, silent: { allowed: true, sent: false }, ...rest, count },
    attempt,
  );
}

/** @internal The retries left of `maxRetries` for the current model call. */
export function modelCallRetriesLeft(maxRetries: number): number {
  return Math.max(0, maxRetries - (callResends.getStore()?.count ?? 0));
}

/** @internal Whether an answer had begun before this attempt, and how many paid resends may follow. */
export function modelCallPaidResends(): Pick<CallResends, "begun" | "paidLeft"> {
  return callResends.getStore() ?? NONE;
}

/** @internal The silent-request resend the runtime allows a provider without a wrapper; undefined outside a run. */
export function modelCallSilentResend(): CallResends["silent"] | undefined {
  return callResends.getStore()?.silent;
}

/** What the wrapper did with a call it gives up: resends sent, resends left, and how many of them were paid. */
export interface ModelCallResendsSpent {
  readonly sent: number;
  readonly left: number;
  readonly paid: number;
}
const spentOf = new WeakMap<object, ModelCallResendsSpent>();

/** @internal Notes on the wrapper's final `error` what it spent, on top of what a wrapper inside it noted. */
export function noteModelCallResends(error: unknown, spent: ModelCallResendsSpent): void {
  if (error === null || typeof error !== "object") return;
  const inner = spentOf.get(error) ?? { sent: 0, left: Number.POSITIVE_INFINITY, paid: 0 };
  spentOf.set(error, {
    sent: inner.sent + spent.sent,
    left: Math.min(inner.left, spent.left - inner.sent),
    paid: inner.paid + spent.paid,
  });
}

/** @internal What the wrapper under this layer spent before it gave up with `error`, if there was one. */
export function modelCallResendsSpent(error: unknown): ModelCallResendsSpent | undefined {
  return error !== null && typeof error === "object" ? spentOf.get(error) : undefined;
}

const SENDS_ONCE = Symbol.for("omega.model-retry.off");
/**
 * @internal Notes that `provider` was built with its retry off, so a silent request is not sent again for it either.
 * Its `stream` says so too when it is read, which reaches `streamModelResponse` through any layer (`withCallBudget`, a
 * meter). Changes `provider` in place and returns it. A retry wrapper put around it later still counts for itself.
 */
export function markSendsOnce<T extends ModelProvider>(provider: T): T {
  if (!Object.isExtensible(provider)) return provider;
  Object.defineProperty(provider, SENDS_ONCE, { value: true, configurable: true });
  const own = Object.getOwnPropertyDescriptor(provider, "stream");
  const { stream } = provider;
  // An own `stream` beside an own `generate` would hide a layer that replaces `generate` only (overridesOnlyGenerate).
  if (stream === undefined || own?.configurable === false) return provider;
  const replaced = replacesStream(provider);
  if (!replaced && (own !== undefined || Object.hasOwn(provider, "generate"))) return provider;
  const noted = function (this: ModelProvider, request: ModelRequest) {
    const events = stream.call(this, request);
    return {
      [Symbol.asyncIterator](): AsyncIterator<ModelStreamEvent> {
        noteSendsOnce();
        return events[Symbol.asyncIterator]();
      },
    };
  };
  Object.defineProperty(provider, "stream", {
    configurable: true,
    writable: true,
    enumerable: own?.enumerable ?? false,
    // A `generate` that a program puts on the provider later still counts as the only one it replaced.
    value: replaced ? noted : noteAddedStream(noted),
  });
  return provider;
}
/** @internal True for a provider built with its retry off, also under layers that change neither `generate` nor `stream`. */
export function sendsOnce(provider: ModelProvider): boolean {
  return inheritedThroughPlainLayers<boolean>(provider, SENDS_ONCE) === true;
}
