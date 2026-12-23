import { readFileSync } from "node:fs";
import { CONNECT_VENDORS } from "../../connect/backend.js";
import { customProvidersPath } from "./path.js";
import { normalizeCustomProvider } from "./normalize.js";
import type { CustomProviderDef } from "./types.js";

export function loadCustomProviders(
  env: NodeJS.ProcessEnv = process.env,
  read: (path: string) => string = (p) => readFileSync(p, "utf8"),
): readonly CustomProviderDef[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(read(customProvidersPath(env)));
  } catch {
    return [];
  }
  const list = (parsed as { providers?: unknown })?.providers;
  if (!Array.isArray(list)) {
    return [];
  }
  const reserved = new Set<string>(CONNECT_VENDORS.map((v) => v.toLowerCase()));
  const out: CustomProviderDef[] = [];
  const seen = new Set<string>();
  for (const raw of list) {
    const def = normalizeCustomProvider(raw, reserved);
    if (def !== null && !seen.has(def.id.toLowerCase())) {
      seen.add(def.id.toLowerCase());
      out.push(def);
    }
  }
  registerCredentialVariables(out.flatMap(credentialVariablesOf));
  return out;
}

/** The environment variables a definition reads a credential from: its key's, and those of its credential headers. */
export function credentialVariablesOf(def: CustomProviderDef): readonly string[] {
  const headers = Object.entries(def.headers ?? {}).flatMap(([header, value]) => (typeof value !== "string" && CREDENTIAL_HEADER.test(header) ? [value.env] : []));
  return [...(def.keyless === true || def.credentialRef !== undefined ? [] : [def.apiKeyEnv]), ...headers];
}

const CREDENTIAL_HEADER = /auth|cookie|credential|key|password|secret|token/iu;

import { registerCredentialVariables } from "../../connect/stored-secret-values.js";
