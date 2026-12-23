import type { TuiEventHandlers, TuiMessage } from "./types.js";

/**
 * Collects the streamed answer in `deltas`. The chat keeps back the last characters of an answer while they can be the
 * start of a key saved on this machine, and shows them with the finished message. The keys of a test's home are random,
 * so without this a test that reads only the stream misses the end of its answer now and then.
 */
export function collectStream(deltas: string[]): Pick<TuiEventHandlers, "onStreamDelta"> & { readonly finished: (message: TuiMessage) => void } {
  let open = "";
  return {
    onStreamDelta: (text) => {
      deltas.push(text);
      open += text;
    },
    finished: (message) => {
      if (message.role !== "assistant" && message.liveStream !== "discard") return;
      // Only a held end: a longer rest was never streamed, and the test should see that.
      const rest = message.role === "assistant" && message.text.startsWith(open) ? message.text.slice(open.length) : "";
      if (open !== "" && rest !== "" && rest.length < 8) deltas.push(rest);
      open = "";
    },
  };
}
