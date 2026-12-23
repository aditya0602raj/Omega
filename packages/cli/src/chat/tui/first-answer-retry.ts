import { isTransientModelError } from "@omega/core";
import { refusedModelAddress } from "../../model-network-error.js";

/** How long after a refused connection another refusal still belongs to the same moment (the first resend waits 1 s or more). */
const SAME_MOMENT_MS = 900;
/** After this long a refusal is a new one: the person sent the message again. */
const FORGET_MS = 5_000;

/**
 * Which failures the chat's model calls are tried again after. While the model has not answered yet, a refused
 * connection most likely means that no server runs at that address, so each call is tried once more, after about a
 * second, and then the person is told. Once the model has answered, a refusal is a server that restarts, and it gets
 * every retry the policy allows.
 */
export function createFirstAnswerRetry(now: () => number = Date.now): {
  answered(): void;
  isTransient(error: unknown): boolean;
} {
  let answered = false;
  let refusedAt: number | undefined;
  return {
    answered: () => {
      answered = true;
    },
    isTransient(error) {
      if (answered || refusedModelAddress(error) === undefined) return isTransientModelError(error);
      const at = now();
      if (refusedAt === undefined || at - refusedAt > FORGET_MS) refusedAt = at;
      return at - refusedAt < SAME_MOMENT_MS;
    },
  };
}
