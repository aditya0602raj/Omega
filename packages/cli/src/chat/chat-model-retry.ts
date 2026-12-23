/** What a chat sends again when a model call fails. One place, for every provider and every way to chat. */
import { markModelTransportFinal, type ModelProvider } from "@omega/core";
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
