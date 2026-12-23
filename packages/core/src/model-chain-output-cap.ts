import { OMEGA_MODEL_PROVIDER_PHYSICAL_MAP, type ModelProvider } from "./types.js";

/**
 * What a chain of routes says about an output cap, as a spread: `true` only if every member enforces it, `false` if any
 * member refuses capped requests, else absent. A member that declares nothing is unknown, which is not a refusal.
 */
export function chainOutputCap(
  members: readonly ModelProvider[],
): Pick<ModelProvider, "honorsMaxOutputTokens"> {
  if (members.every((member) => member.honorsMaxOutputTokens === true))
    return { honorsMaxOutputTokens: true };
  return members.some((member) => member.honorsMaxOutputTokens === false)
    ? { honorsMaxOutputTokens: false }
    : {};
}

/**
 * Whether a capped request could reach a route that refuses it: this provider, or any provider inside it. A router or a
 * fallback chain can declare one member's claim, or none, so its members are asked.
 */
export function mayRefuseOutputCap(provider: ModelProvider): boolean {
  if (provider.honorsMaxOutputTokens === false) return true;
  let refuses = false;
  try {
    provider[OMEGA_MODEL_PROVIDER_PHYSICAL_MAP]?.((member) => {
      refuses ||= mayRefuseOutputCap(member);
      return member;
    });
  } catch {
    // Its members stay unknown, so the default cap is sent, as to any route that says nothing.
  }
  return refuses;
}

/**
 * Whether no route behind this provider takes an output cap: the provider itself, or every member of a chain. A cap a
 * person chose is left out only then, so a chain with one route that takes it still sends it there.
 */
export function alwaysRefusesOutputCap(provider: ModelProvider): boolean {
  const members: ModelProvider[] = [];
  try {
    provider[OMEGA_MODEL_PROVIDER_PHYSICAL_MAP]?.((member) => {
      if (member !== provider) members.push(member);
      return member;
    });
  } catch {
    // The members read so far count; with none, the provider's own claim does.
  }
  return members.length === 0
    ? provider.honorsMaxOutputTokens === false
    : members.every(alwaysRefusesOutputCap);
}
