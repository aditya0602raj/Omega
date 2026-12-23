/** What a chat sends again when a model call fails. One place, for every provider and every way to chat. */
import {
  createRetryingModelProvider,
  isRetryingModelProvider,
  markModelTransportFinal,
  type ModelProvider,
  type ModelRequest,
  type ModelRetryOptions,
  withRefusedRetry,
} from "@omega/core";
import { DEFAULT_CHAT_MAX_RETRIES, isTransientChatError } from "./retry-policy.js";
import { contentToText } from "./utils.js";

/**
 * Line mode and `--json` cannot take back text they printed, so a call that fails after its first text is never sent
 * again: the answer would be printed, and charged, twice. The error leaves `leaf` marked final, which every layer above
 * respects: the retry wrapper, the resend after a stalled stream, the runtime's own retry and the turn loop.
 * `leaf` must be a wrapper the chat owns, because its `stream` is replaced.
 */
export function sendOnceAfterText(leaf: ModelProvider): void {
  const stream = leaf.stream;
  if (stream === undefined) return;
  leaf.stream = async function* (request) {
    let printed = false;
    try {
      for await (const event of stream.call(leaf, request)) {
        if (event.kind === "model.stream.delta" && contentToText(event.content).length > 0)
          printed = true;
        yield event;
      }
    } catch (error) {
      throw printed ? markModelTransportFinal(error) : error;
    }
  };
}

/**
 * What the retry around a chat's provider sends again, in full screen, line mode and `--json`, on every provider: a
 * refused request, a 5xx, a dropped connection, a timeout, and an answer that ended before any of it arrived. The
 * wrapper asks this only while nothing of the answer was shown.
 */
export function chatModelRetryOptions(options: ModelRetryOptions): ModelRetryOptions {
  return withRefusedRetry({
    ...options,
    resendStreamCutBeforeOutput: true,
    resendGatewayErrorStatus: true,
    connectionBackoff: {},
    isAdditionalReplaySafe: isTransientChatError,
  });
}

/**
 * `provider` with the retry of a line mode or `--json` chat around it: `--max-retries` is the most one request is sent
 * again. The wrapper counts, and an error it lets through is final to the runtime's own retry and to the turn loop, so
 * no second count runs on top. That is also why it is there with 0: the one request that failed is the last.
 *
 * The waits are the whole 0.5, 1 and 2 s, never a random part: that can be over in a moment, and a script would lose its
 * answer to an outage of a second. (`random` is for a 502, 503, 504 or an early end, which wait a random part whatever
 * `jitter` says.)
 *
 * A provider that brings its own retry (the gateway) keeps its count until the user gives one.
 */
export function withLineModelRetry(
  provider: ModelProvider,
  maxRetries: number | undefined,
  options: Pick<ModelRetryOptions, "sleep" | "onRetry" | "onRetryResume">,
): ModelProvider {
  if (maxRetries === undefined && isRetryingModelProvider(provider)) return provider;
  return createRetryingModelProvider(
    provider,
    chatModelRetryOptions({
      ...options,
      jitter: "none",
      random: () => 1 - Number.EPSILON,
      maxRetries: maxRetries ?? DEFAULT_CHAT_MAX_RETRIES,
    }),
  );
}

/** Told when a request of the current turn waits to be sent again, and when that wait is over. */
export interface TurnResendListener {
  /** `retry` counts from 1 for each request. */
  waiting(retry: number, error: unknown): void;
  resumed(retry: number): void;
}
export interface TurnResends extends Pick<ModelRetryOptions, "onRetry" | "onRetryResume"> {
  /** Listens until the returned function is called. One turn listens at a time. */
  listen(listener: TurnResendListener): () => void;
}
/** Passes the wrapper's retries on to the turn that is running; `ofTurn` tells its requests from a helper agent's. */
export function createTurnResends(ofTurn: (request: ModelRequest) => boolean): TurnResends {
  let current: TurnResendListener | undefined;
  return {
    onRetry: ({ attempt, error, request }) => {
      if (ofTurn(request)) current?.waiting(attempt, error);
    },
    onRetryResume: ({ attempt, request }) => {
      if (ofTurn(request)) current?.resumed(attempt);
    },
    listen(listener) {
      current = listener;
      return () => {
        if (current === listener) current = undefined;
      };
    },
  };
}
