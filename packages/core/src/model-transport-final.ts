/**
 * The mark of an error that must not be sent again by a layer further out. `markModelTransportFinal` and
 * `isModelTransportFinal` (model-retry.ts) are its public side. This file imports nothing, so that `streamModelResponse`
 * can set the mark without importing the retry wrapper and everything behind it.
 */

/** @internal */
export const TRANSPORT_FINAL_KEY = "transportRetryFinal" as const;

/** @internal Errors that could not take the mark, for example frozen ones. */
export const immutableTransportFinal = new WeakSet<object>();

/** @internal Marks `error` in place, or notes it when it cannot be changed. */
export function markTransportFinal(error: object): void {
  try {
    Object.defineProperty(error, TRANSPORT_FINAL_KEY, {
      value: true,
      enumerable: false,
      configurable: true,
    });
  } catch {
    immutableTransportFinal.add(error);
  }
}
