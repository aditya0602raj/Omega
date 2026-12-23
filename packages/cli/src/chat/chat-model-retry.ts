/** What a chat sends again when a model call fails. One place, for every provider and every way to chat. */
import {
  createRetryingModelProvider,
  isModelStreamInterruptedError,
  isRetryingModelProvider,
  markModelTransportFinal,
  modelErrorHttpStatus,
  modelProviderDefaults,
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
 *
 * `waits` says who chooses the waits: `"fixed"` is the caller, for every failure. Otherwise it is the provider the retry
 * goes around, and a closed connection gets the long waits, see {@link isSentAgainByChat}.
 */
export function chatModelRetryOptions(
  options: ModelRetryOptions,
  waits: "fixed" | ModelProvider,
): ModelRetryOptions {
  return withRefusedRetry({
    ...options,
    resendStreamCutBeforeOutput: true,
    resendGatewayErrorStatus: true,
    // `--max-retries` is the count here too; the wrapper's own limit for a lost connection is 3.
    connectionBackoff: { maxResends: Math.max(1, options.maxRetries ?? DEFAULT_CHAT_MAX_RETRIES) },
    isAdditionalReplaySafe:
      waits === "fixed"
        ? isTransientChatError
        : (error) => isSentAgainByChat(error, !runsVendorTools(waits)),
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
    chatModelRetryOptions(
      {
        ...options,
        jitter: "none",
        random: () => 1 - Number.EPSILON,
        maxRetries: maxRetries ?? DEFAULT_CHAT_MAX_RETRIES,
      },
      "fixed",
    ),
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

const CLOSED_CONNECTION_CODES: ReadonlySet<unknown> = new Set([
  "ECONNRESET",
  "EPIPE",
  "ERR_SOCKET_CLOSED",
  "UND_ERR_SOCKET",
]);
/**
 * The failures a chat has sent again on top of those the retry wrapper sends again by itself. A connection the server
 * closed is one of the wrapper's own: it spreads those tries over 6 to 9 s, so that they outlast a server that restarts,
 * but only for an error this does not claim. A claimed one waits a random part of 0.5, 1 and 2 s.
 *
 * `headersToo`: also when the headers had come, but nothing of an answer. The wrapper does not send that one again for a
 * request with the vendor's own tools, so there the chat claims it.
 */
export function isSentAgainByChat(error: unknown, headersToo = false): boolean {
  return isTransientChatError(error) && !isClosedByServer(error, headersToo);
}
/**
 * True when the server closed or reset the connection before any of its answer. Not a refused connection: in the
 * hardened process `omega` runs in, the wrapper does not recognize one and would not send it again. For the same reason
 * not a timeout, an HTTP status, or a stream that broke off after its first event, except on Chat Completions: there the
 * first event only names the role.
 */
function isClosedByServer(error: unknown, headersToo: boolean): boolean {
  if (modelErrorHttpStatus(error) !== undefined) return false;
  let closed = false;
  let entry = error;
  for (let depth = 0; depth < 8 && entry !== null && typeof entry === "object"; depth += 1) {
    const { name, code, message, api, cause } = entry as Record<string, unknown>;
    if (name === "AbortError" || name === "TimeoutError") return false;
    if (isModelStreamInterruptedError(entry) && !(headersToo && api === "chat.completions"))
      return false;
    // undici's word for a body that broke off: the headers had come.
    if (message === "terminated" && !headersToo) return false;
    if (CLOSED_CONNECTION_CODES.has(code)) closed = true;
    entry = cause;
  }
  return closed;
}
/** True when `provider` puts tools the vendor runs itself, such as Anthropic's web search, into a chat's requests. */
function runsVendorTools(provider: ModelProvider): boolean {
  const agent = { id: "chat", name: "Chat", instructions: "Answer.", model: provider.id };
  return (modelProviderDefaults(provider, agent)?.serverTools.length ?? 0) > 0;
}
