/**
 * How long a request whose answer does not begin stays open when it may not be sent again.
 *
 * Such a request is normally sent a second time, so its answer has two periods of the limit to begin. Some requests
 * are not sent again: the retry is off or used up, or the request could act twice (a provider's own tools). Those keep
 * the one request open for the second period instead, so a slow start still gets its answer and nothing is paid twice.
 * An answer that has begun and goes silent has no second period.
 */
import { AsyncLocalStorage } from "node:async_hooks";

type NotSentAgain = () => boolean;
interface StallWait {
  readonly notSentAgain: NotSentAgain;
  /** Told by a provider whose retry is off; undefined inside a retry wrapper, which has its own count. */
  readonly sendsOnce?: (() => void) | undefined;
}
const rule = new AsyncLocalStorage<StallWait>();

/** @internal Runs `send` with `notSentAgain`, asked when a limit of the request passes in silence. */
export function withModelStallWait<T>(notSentAgain: NotSentAgain, send: () => T): T {
  return rule.run({ notSentAgain }, send);
}

/** @internal {@link withModelStallWait} for a stream, which does its work while it is read. */
export function iterateWithModelStallWait<T>(
  notSentAgain: NotSentAgain,
  open: () => AsyncIterable<T>,
  sendsOnce?: () => void,
): AsyncIterable<T> {
  const wait: StallWait = { notSentAgain, sendsOnce };
  const run = <R>(work: () => R): R => rule.run(wait, work);
  return {
    [Symbol.asyncIterator]() {
      const iterator = run(() => open()[Symbol.asyncIterator]());
      return {
        next: () => run(() => iterator.next()),
        return: () =>
          run(
            () => iterator.return?.() ?? Promise.resolve({ done: true as const, value: undefined }),
          ),
      };
    },
  };
}

/** @internal The rule of the model call in progress; undefined when nothing around it sends a silent request again. */
export function modelStallWaitRule(): NotSentAgain | undefined {
  return rule.getStore()?.notSentAgain;
}

/** @internal Said by a provider with its retry off when it is asked, so that it counts under any layer around it. */
export function noteSendsOnce(): void {
  rule.getStore()?.sendsOnce?.();
}
