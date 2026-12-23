import { OMEGA_MODEL_PROVIDER_PHYSICAL_MAP, type ModelProvider } from "@omega/core";

/**
 * Omega's own output cap for a summary request, as a spread: left out when the request could reach a route that takes
 * no cap (a ChatGPT sign-in refuses such a request before it is sent), so a long chat can still be compacted there.
 */
export function summaryOutputCap(
  provider: ModelProvider,
  maxOutputTokens: number,
): { readonly maxOutputTokens?: number } {
  return mayRefuseCap(provider) ? {} : { maxOutputTokens };
}

/** The rule core uses for its own cap on a turn: this route, or any route inside a chain or router, refuses caps. */
function mayRefuseCap(provider: ModelProvider): boolean {
  if (provider.honorsMaxOutputTokens === false) return true;
  let refuses = false;
  try {
    provider[OMEGA_MODEL_PROVIDER_PHYSICAL_MAP]?.((member) => {
      refuses ||= mayRefuseCap(member);
      return member;
    });
  } catch {
    // Its members stay unknown, so the cap is sent, as to any route that says nothing.
  }
  return refuses;
}
