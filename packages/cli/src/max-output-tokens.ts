import type { ModelProvider, ModelRequest, PidBudgetControllerOptions } from "@omega/core";

/** `--max-output-tokens`: a whole number from 1 up, or the reason it is not one. */
export function parseMaxOutputTokens(
  value: string | undefined,
):
  | { readonly ok: true; readonly tokens?: number }
  | { readonly ok: false; readonly message: string } {
  if (value === undefined) return { ok: true };
  if (!/^[1-9][0-9]{0,8}$/u.test(value.trim())) {
    return {
      ok: false,
      message: `--max-output-tokens needs a whole number of tokens from 1 up, not ${JSON.stringify(value)}.`,
    };
  }
  return { ok: true, tokens: Number(value.trim()) };
}

/** A session's call held at or below `--max-output-tokens`; a call that asks for less keeps its ask. */
export function holdToMaxOutputTokens(
  request: ModelRequest,
  cap: number | undefined,
): ModelRequest {
  if (cap === undefined) return request;
  return { ...request, maxOutputTokens: Math.min(request.maxOutputTokens ?? cap, cap) };
}

/**
 * The per-call output ceiling a one-shot run paces under. The pacing controller's own default (65,536) is more than many
 * models take, and a server refuses a call that asks for more than its model can write. So with no cap chosen, the ceiling
 * is the output limit the provider states for its model, and a call to a model whose limit is not known names none, as
 * calls in a session do. A route that refuses a call with a cap (`honorsMaxOutputTokens: false`, such as a ChatGPT login)
 * gets none either: the model's own limit would read there as a cap the person chose. `OMEGA_MAX_OUTPUT_TOKENS` (a number or `off`), which `--max-output-tokens` also sets, decides first.
 */
export function oneShotOutputCeiling(
  env: NodeJS.ProcessEnv,
  provider: ModelProvider,
): Pick<PidBudgetControllerOptions, "baseMaxOutputTokens" | "disableOutputTokenCap"> {
  if (/^(?:off|none|0|[1-9][0-9]*)$/iu.test(env.OMEGA_MAX_OUTPUT_TOKENS?.trim() ?? "")) return {};
  const limit = provider.limits?.outputTokens?.value;
  if (limit === undefined || provider.honorsMaxOutputTokens === false)
    return { disableOutputTokenCap: true };
  return limit < 65_536 ? { baseMaxOutputTokens: limit } : {};
}
