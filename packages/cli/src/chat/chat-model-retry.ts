/** What a chat sends again when a model call fails. One place, for every provider and every way to chat. */
import { AsyncLocalStorage } from "node:async_hooks";
import {
  countModelResends,
  createRetryingModelProvider,
  defaultModelRetries,
  isModelStreamStalledError,
  isRetryingModelProvider,
  MODEL_STREAM_STALL_RETRY_STATUS,
  MODEL_STREAM_STALLED_ERROR_CODE,
  markModelTransportFinal,
  modelStreamStalledEnvelopeOf,
  namedModelRetries,
  type ModelProvider,
  type ModelRequest,
  type ModelRetryOptions,
  type ModelStreamEvent,
  withRefusedRetry,
} from "@omega/core";
import { readWithin } from "./model-call-account.js";
import { DEFAULT_CHAT_MAX_RETRIES, isTransientChatError, retryDelayMs } from "./retry-policy.js";
import { contentToText } from "./utils.js";

/** One model call of a line chat, or of a script: `-p`, a question as an argument, piped input or `--json`. */
interface LineCall {
  /** Whether it is a script's, whose output is read after it ended. Text printed at a terminal cannot be taken back. */
  readonly script: boolean;
  /** The most this call is sent again, for whatever reason. */
  readonly most: number;
  /** Whether the user gave that number. If not, the resend after one silence comes on top of it. */
  readonly given: boolean;
  readonly signal: AbortSignal | undefined;
  /** How often each provider was sent the call; a fallback has more than one. */
  readonly sent: Map<ModelProvider, number>;
  /** How often the provider asked last was sent the call, less what comes on top of `most`. */
  sends: number;
  /** The providers whose last request went silent. Such an answer may be charged, so two in a row end the call. */
  readonly silent: Set<ModelProvider>;
  /** Whether a request went silent under the present retry wrapper. It sends the call again for that only once. */
  stalled: boolean;
  /**
   * Set when that provider's answer broke off part-way and the call may still be sent again. `silent` is for one that
   * showed nothing and went silent after the wrapper had sent the call again for an earlier silence.
   */
  cut: { readonly error: unknown; readonly silent: boolean } | undefined;
  /** Whether an answer was cut under the present retry wrapper. It then ends the call at the next refused request. */
  wasCut: boolean;
}

const lineCall = new AsyncLocalStorage<LineCall>();

/** What the model requests of one run were sent again, for a turn that may ask its question a second time. */
export interface RunResends {
  /** How often they may still be sent again, all together. */
  left: number;
  /** How often the last request was sent. The caller sets it back to 0 when a request begins. */
  sent: number;
}
const runResends = new AsyncLocalStorage<RunResends>();

/** `run`, whose model requests are counted in `resends` and sent again `resends.left` times in all at the most. */
export function withResendLimit<T>(resends: RunResends, run: () => T): T {
  return runResends.run(resends, run);
}

const isAnswerText = (event: ModelStreamEvent): boolean =>
  event.kind === "model.stream.delta" && contentToText(event.content).length > 0;

/** Part of a tool call is a part of the answer too. It is not printed. */
const isToolCallPart = (event: ModelStreamEvent): boolean =>
  event.kind === "model.stream.tool_call" || event.kind === "model.stream.tool_call_delta";

/**
 * Ends a call whose answer broke off after its first text: `error` leaves `leaf` marked final, which every layer above
 * respects (the retry wrapper, the resend after a stalled stream, the runtime's own retry and the turn loop). A line
 * chat at a terminal stops there, because printed text cannot be taken back.
 *
 * For a call of {@link resendCutAnswers} it also counts what is really sent, below every retry: once a call was sent
 * `most` times again, its error is final whatever it was, so all reasons to send again share one count. A provider that
 * goes silent twice in a row ends it too. Without a number from the user a silence is not in the count, so a call that
 * goes silent, fails for another reason and goes silent again still has its other tries. An answer that was cut while
 * the model was still thinking, and a later silence, are noted as cut as well: the retry wrapper does not send those
 * again as often. `leaf` must be a wrapper the chat owns, because its `stream` is replaced.
 */
export function sendOnceAfterText(leaf: ModelProvider): void {
  const stream = leaf.stream;
  if (stream === undefined) return;
  leaf.stream = async function* (request) {
    const call = lineCall.getStore();
    const ofRun = runResends.getStore();
    if (ofRun !== undefined) ofRun.sent += 1;
    if (call !== undefined) {
      call.sends = (call.sent.get(leaf) ?? 0) + 1;
      call.sent.set(leaf, call.sends);
      call.cut = undefined;
    }
    // A request that the provider mended after a refusal and sent again itself is one of the resends too.
    const mended = {
      left: () =>
        Math.min(
          call === undefined ? Number.POSITIVE_INFINITY : call.most + 1 - call.sends,
          ofRun?.left ?? Number.POSITIVE_INFINITY,
        ),
      take: () => {
        if (call !== undefined) {
          call.sends += 1;
          call.sent.set(leaf, call.sends);
        }
        if (ofRun !== undefined) {
          ofRun.sent += 1;
          ofRun.left -= 1;
        }
      },
    };
    let text = false;
    let begun = false;
    let arrived = false;
    let whole = false;
    try {
      for await (const event of countModelResends(mended, () => stream.call(leaf, request))) {
        if (event.kind === "model.stream.completed") whole = true;
        if (event.kind !== "model.stream.started") arrived = true;
        if (isAnswerText(event)) text = true;
        if (text || (call !== undefined && isToolCallPart(event))) begun = true;
        yield event;
      }
    } catch (error) {
      const silent = call !== undefined && modelStreamStalledEnvelopeOf(error) !== undefined;
      const silentTwice = silent && call.silent.has(leaf);
      const silentLater = silent && call.stalled;
      if (silent) {
        call.silent.add(leaf);
        call.stalled = true;
        if (!call.given) call.sends -= 1;
        call.sent.set(leaf, call.sends);
      } else call?.silent.delete(leaf);
      const spent =
        (call !== undefined && (silentTwice || call.sends > call.most)) ||
        (ofRun !== undefined && ofRun.left <= 0);
      if (ofRun !== undefined) ofRun.left -= 1;
      // Before the answer began, the wrapper alone decides on its first silent request.
      const partial = begun || silentLater || (!silent && (arrived || call?.wasCut === true));
      const canAsk = call !== undefined && (call.script || !text);
      if (canAsk && partial && !whole && !spent && isTransientChatError(error)) {
        call.cut = { error, silent: silent && !begun };
        call.wasCut = true;
      }
      throw begun || spent ? markModelTransportFinal(error, (call?.sends ?? 1) > 1) : error;
    }
  };
}

const pause = (ms: number, signal: AbortSignal | undefined): Promise<void> =>
  new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
    if (signal?.aborted === true) done();
  });

/**
 * A script's output is read after it ended, so an answer that broke off part-way is worth asking for again: `provider`
 * sends the call once more, up to `most` times with every other reason to do so, and withdraws the part that came. A
 * line chat at a terminal does so only while no text of the answer was printed.
 * `provider` must be a wrapper the chat owns, because its methods are replaced. `withLeft` builds the same wrapper for
 * the resends that are left: one that knows its last request gives a slow answer to it the time of a resend.
 */
function resendCutAnswers(
  provider: ModelProvider,
  { most, given, script }: Pick<LineCall, "most" | "given" | "script">,
  withLeft: (left: number) => ModelProvider,
  options: Pick<ModelRetryOptions, "sleep" | "onRetry" | "onRetryResume">,
): ModelProvider {
  const { generate, stream } = provider;
  const open = (signal: AbortSignal | undefined): LineCall => ({
    most,
    given,
    script,
    signal,
    sent: new Map(),
    silent: new Set(),
    stalled: false,
    sends: 0,
    cut: undefined,
    wasCut: false,
  });
  provider.generate = (request) =>
    lineCall.run(open(request.signal), () => generate.call(provider, request));
  if (stream === undefined) return provider;
  provider.stream = async function* (request) {
    const call = open(request.signal);
    let ask = () => stream.call(provider, request);
    for (;;) {
      try {
        yield* readWithin((step) => lineCall.run(call, step), ask);
        return;
      } catch (error) {
        const { metadata } = request;
        const onlyOnce =
          metadata !== undefined &&
          Object.hasOwn(metadata, "idempotent") &&
          metadata.idempotent === false;
        if (call.cut === undefined || onlyOnce || request.signal?.aborted === true) throw error;
        const { error: cause, silent } = call.cut;
        const retry = Math.max(1, call.sends);
        const delayMs = retryDelayMs(retry);
        // A silence is told as the wrapper tells its own: the event with its status line comes before the wait.
        if (silent) yield silenceWithdrawn(provider, cause);
        else options.onRetry?.({ attempt: retry, delayMs, error: cause, request });
        await (options.sleep?.(delayMs) ?? pause(delayMs, request.signal));
        if (request.signal?.aborted) throw error;
        if (!silent) options.onRetryResume?.({ attempt: retry, request });
        const next = withLeft(Math.max(0, most - call.sends));
        call.wasCut = false;
        call.stalled = false;
        ask = () => next.stream!(request);
        if (silent) continue;
        yield {
          kind: "model.stream.retracted",
          metadata: {
            reason: STREAM_CUT_AFTER_OUTPUT_REASON,
            resent_after_output_cut: true,
            providerId: provider.id,
            retry,
            maxRetries: most,
          },
        };
      }
    }
  };
  return provider;
}

/** The event of a silent request that is sent again, as the retry wrapper gives it. */
function silenceWithdrawn(provider: ModelProvider, error: unknown): ModelStreamEvent {
  const { phase, afterMs, providerId } = isModelStreamStalledError(error)
    ? error
    : { phase: undefined, afterMs: undefined, providerId: undefined };
  return {
    kind: "model.stream.retracted",
    metadata: {
      reason: modelStreamStalledEnvelopeOf(error)?.cause ?? "",
      status: MODEL_STREAM_STALL_RETRY_STATUS,
      code: MODEL_STREAM_STALLED_ERROR_CODE,
      providerId: providerId ?? provider.id,
      ...(phase === undefined ? {} : { phase, afterMs }),
      retry: 1,
      maxRetries: 1,
    },
  };
}

/** True for the event that withdraws the part of an answer that broke off, before the call is sent again. */
export function isCutAnswerWithdrawn(event: ModelStreamEvent): boolean {
  return (
    event.kind === "model.stream.retracted" &&
    event.metadata?.reason === STREAM_CUT_AFTER_OUTPUT_REASON
  );
}
const STREAM_CUT_AFTER_OUTPUT_REASON = "stream_cut_after_output";

/**
 * The random part of a wait in the full screen: from 0.6 to the whole of its step (0.5, 1 and 2 s). The shortest waits
 * add up to 2.1 s, so the last try comes after an outage of two seconds, and helper agents that were refused together do
 * not ask again together.
 */
export const mostOfStep = (): number => 0.6 + 0.4 * Math.random();
/**
 * What the retry around a chat's provider sends again, in full screen, line mode and `--json`, on every provider: a
 * refused request, a 5xx, a dropped connection, a timeout, and an answer that ended before any of it arrived. The
 * wrapper asks this only while nothing of the answer was shown.
 *
 * A connection the server closed or reset is waited out longer than the rest: those tries are spread over 8 to 10 s, so
 * that they outlast a server that restarts. A caller that asks for waits without a random part keeps its own.
 */
export function chatModelRetryOptions(options: ModelRetryOptions): ModelRetryOptions {
  return withRefusedRetry({
    random: mostOfStep,
    ...options,
    resendStreamCutBeforeOutput: true,
    resendGatewayErrorStatus: true,
    connectionBackoff: { includeCallerRule: options.jitter !== "none" },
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
 * A provider that brings its own retry (the gateway) keeps its count until the user gives one, unless `always` is set.
 *
 * An answer that broke off part-way is sent again too, inside the same count: with `script` always, else while none of
 * its text was printed. The gateway and the built-in Bedrock are the exceptions: they may already have charged for the
 * part, so they are not asked again. For the same reason a second silence ends their call, also a later one.
 */
export function withLineModelRetry(
  provider: ModelProvider,
  maxRetries: number | undefined,
  {
    script = false,
    always = false,
    ...options
  }: Pick<ModelRetryOptions, "sleep" | "onRetry" | "onRetryResume"> & {
    readonly script?: boolean;
    readonly always?: boolean;
  },
): ModelProvider {
  if (maxRetries === undefined && !always && isRetryingModelProvider(provider)) return provider;
  // `bedrock:` as in isBuiltInBedrockProvider (bedrock-backend.ts), which would load the whole route here.
  const resendsCut =
    provider.route?.providerId !== "gateway" && !provider.id.startsWith("bedrock:");
  const most = maxRetries ?? DEFAULT_CHAT_MAX_RETRIES;
  const sentAgain = (times: number): ModelProvider =>
    createRetryingModelProvider(
      provider,
      chatModelRetryOptions({
        ...(resendsCut ? countedInCall(options) : options),
        jitter: "none",
        random: () => 1 - Number.EPSILON,
        ...(maxRetries === undefined ? defaultModelRetries(times) : namedModelRetries(times)),
      }),
    );
  const retrying = sentAgain(most);
  return resendsCut
    ? resendCutAnswers(
        retrying,
        { most, given: maxRetries !== undefined, script },
        sentAgain,
        options,
      )
    : retrying;
}

/** The wrapper counts from 1 again after a cut answer. What it reports and how long it waits follow the whole call. */
function countedInCall(
  options: Pick<ModelRetryOptions, "sleep" | "onRetry" | "onRetryResume">,
): Pick<ModelRetryOptions, "sleep" | "onRetry" | "onRetryResume"> {
  const sends = (attempt: number): number => Math.max(attempt, lineCall.getStore()?.sends ?? 0);
  return {
    sleep: (ms) => {
      const wait = Math.max(ms, retryDelayMs(sends(1)));
      return options.sleep?.(wait) ?? pause(wait, lineCall.getStore()?.signal);
    },
    onRetry: (info) => options.onRetry?.({ ...info, attempt: sends(info.attempt) }),
    onRetryResume: (info) => options.onRetryResume?.({ ...info, attempt: sends(info.attempt) }),
  };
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

type WaitCallbacks = Required<Pick<ModelRetryOptions, "onRetry" | "onRetryResume">>;
const innerWaits = new AsyncLocalStorage<WaitCallbacks>();
/** For a provider that keeps a retry of its own inside: tells its waits to the chat whose call it is. */
export const tellChatOfWaits: WaitCallbacks = {
  onRetry: (info) => innerWaits.getStore()?.onRetry(info),
  onRetryResume: (info) => innerWaits.getStore()?.onRetryResume(info),
};
/**
 * `provider`, with the waits of a retry inside it told to `callbacks`; see {@link tellChatOfWaits}. It must be a wrapper
 * the chat owns, because its methods are replaced.
 */
export function hearInnerWaits(provider: ModelProvider, callbacks: WaitCallbacks): ModelProvider {
  const { generate, stream } = provider;
  const within = <T>(step: () => T): T => innerWaits.run(callbacks, step);
  provider.generate = (request) => within(() => generate.call(provider, request));
  if (stream !== undefined)
    provider.stream = (request) => readWithin(within, () => stream.call(provider, request));
  return provider;
}
