/**
 * Names a custom provider cannot have because chat already gives them a meaning: a built-in backend or one of its
 * other names (`local` and `offline` are echo, `lms` is LM Studio, `claude` is Anthropic). The built-in one wins
 * wherever a backend is named, so a custom provider with such a name would never be reached.
 */
import { chatProviderCatalogEntryForBackend } from "../chat/provider-catalog-data.js";

/** The built-in backend the name selects, or undefined when a custom provider may have it. */
export function builtInBackendNamed(name: string): string | undefined {
  return chatProviderCatalogEntryForBackend(name)?.backend;
}

/** `the name already selects the built-in backend "echo"`, or undefined when the name is free. */
export function takenProviderNameReason(name: string): string | undefined {
  const backend = builtInBackendNamed(name);
  return backend !== undefined
    ? `the name already selects the built-in backend "${backend}"`
    : undefined;
}
