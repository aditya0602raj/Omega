/**
 * `--max-retries` over every vendor a message is sent to.
 *
 * Each vendor has a retry layer of its own, which would count from the start after the chat changed vendor. This counts
 * the requests of the running call below those layers, where they are really sent. Once the number is used up, the error
 * is final for each of them. Without a number nothing is counted or changed.
 */
import {
  inModelCallResends,
  isModelTransportRetriesExhausted,
  markModelTransportFinal,
  type ModelProvider,
  type ModelRequest,
} from "@omega/core";
import { readWithin } from "../model-call-account.js";

export interface TypedRetryCount {
  /** A new count, for a call that nobody was sent yet. */
  beginCall(): void;
  /** A pass of the turn begins, and with it a new count, unless {@link TypedRetryCount.goOn} was called for it. */
  beginPass(): void;
  /** The next pass sends the same call to another vendor, or back to the first one. */
  goOn(): void;
  /** How many requests the call may still take. */
  left(): number;
  /**
   * Counts what `provider` sends; its methods are replaced. `ownRetry`: it may send a request again itself, which is not
   * seen here. It is told how many are left. When it gives up after such a resend, the number counts as used up.
   */
  count(provider: ModelProvider, ownRetry: boolean): void;
}

export function createTypedRetryCount(options: {
  /** The number the person gave. */
  readonly most: () => number | undefined;
  /** Whether a request belongs to the running turn itself. */
  readonly isForeground: (request: ModelRequest) => boolean;
  /** Whether the last request that is left goes to another vendor after `error`, the failure of request `sent`. */
  readonly keepsLast: (error: unknown, sent: number) => boolean;
}): TypedRetryCount {
  let sent = 0;
  let goesOn = false;
  const judge = (error: unknown, most: number, ownRetry: boolean): unknown => {
    if (ownRetry && isModelTransportRetriesExhausted(error)) sent = most + 1;
    const last = sent > most || (sent === most && options.keepsLast(error, sent));
    return last ? markModelTransportFinal(error, sent > 1) : error;
  };
  return {
    beginCall() {
      sent = 0;
      goesOn = false;
    },
    beginPass() {
      if (!goesOn) sent = 0;
      goesOn = false;
    },
    goOn() {
      goesOn = true;
    },
    left() {
      const most = options.most();
      return most === undefined ? Number.POSITIVE_INFINITY : Math.max(0, most + 1 - sent);
    },
    count(provider, ownRetry) {
      const { generate, stream } = provider;
      provider.generate = async (request) => {
        const most = options.most();
        if (most === undefined || !options.isForeground(request))
          return generate.call(provider, request);
        const before = sent;
        sent += 1;
        try {
          const response = await inModelCallResends(before, () => generate.call(provider, request));
          sent = 0;
          return response;
        } catch (error) {
          throw judge(error, most, ownRetry);
        }
      };
      if (stream === undefined) return;
      provider.stream = async function* (request) {
        const most = options.most();
        if (most === undefined || !options.isForeground(request)) {
          yield* stream.call(provider, request);
          return;
        }
        const before = sent;
        sent += 1;
        try {
          yield* readWithin(
            (step) => inModelCallResends(before, step),
            () => stream.call(provider, request),
          );
          sent = 0;
        } catch (error) {
          throw judge(error, most, ownRetry);
        }
      };
    },
  };
}
