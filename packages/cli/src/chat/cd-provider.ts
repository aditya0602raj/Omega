/**
 * What `/cd` checks about the provider this chat runs on, before it moves. The chat goes on in the new folder with the
 * same conversation, so the rules are those of a start there, and one more: the provider must not connect to another
 * address than here unless the person says so.
 */
import {
  connectedAddress,
  loadModelRegistry,
  overlayModelsForVendor,
} from "../connect/model-registry-overlay.js";
import {
  projectProviderEntries,
  unconfirmedProjectProviders,
  type ProjectProviderEntry,
} from "../connect/project-provider-boundary.js";
import { modelRefusal } from "../model-policy.js";
import { loadCustomProviders } from "./custom-providers/load.js";
import { directoryTrustAllowsRelaxations } from "./directory-trust.js";
import { chatProviderBackendId, chatProviderCatalogEntryForBackend } from "./provider-catalog.js";
import { requestedChatBackend } from "./requested-backend.js";
import { valueAfter } from "./utils.js";

/** What this chat runs on now, which `/model` may have changed since the launch. */
export interface CdRoute {
  readonly backend: string;
  /** The provider's name for the managed policy, where it is not the backend's. */
  readonly provider?: string;
  readonly model: string;
}

/** The route the relaunch has to name, because the launch arguments name another backend or none for a provider of a file. */
export function routeToCarry(
  launchArgs: readonly string[],
  route: CdRoute | undefined,
  current: string,
  env: NodeJS.ProcessEnv,
): CdRoute | undefined {
  if (route === undefined || route.backend === "echo") return undefined;
  const fromFile =
    ownProvider(route.backend, env) ||
    loadModelRegistry({ env, projectRoot: current }).providers.some(
      ({ id }) => id === route.backend,
    );
  if (!fromFile && chatProviderCatalogEntryForBackend(route.backend) === undefined)
    return undefined;
  const launched = requestedChatBackend(launchArgs);
  if (launched === undefined) return fromFile ? route : undefined;
  return chatProviderBackendId(launched) === route.backend ? undefined : route;
}

export interface CdProviderCheck {
  /** Why the chat cannot go on in the new folder, as the end of "Not moved: ". */
  readonly refusal?: { readonly reason: string; readonly why: string };
  /** What the person has to agree to first: the entry of the new folder's models.json, and what differs from here. */
  readonly ask?: {
    readonly entry?: ProjectProviderEntry;
    readonly waits: boolean;
    readonly text: string;
  };
}

/** Whether the chat that `args` start can go on in `target`. */
export function checkCdProvider(input: {
  readonly args: readonly string[];
  readonly route: CdRoute | undefined;
  readonly current: string;
  readonly target: string;
  readonly env: NodeJS.ProcessEnv;
}): CdProviderCheck {
  const { args, route, current, target, env } = input;
  const policy = route !== undefined ? policyRefusal(route, env) : undefined;
  if (policy !== undefined) return { refusal: { reason: "not-permitted", why: policy } };

  const named = valueAfter(args, "--backend") ?? route?.backend;
  if (named === undefined) return {};
  const id = chatProviderBackendId(named);
  // A built-in provider, whose id no models.json may take, and one of the person's own providers.json are the same everywhere.
  if (chatProviderCatalogEntryForBackend(id) !== undefined || ownProvider(id, env)) return {};
  const there = connection(id, target, env);
  if (there.provider === undefined) {
    if (connection(id, current, env).provider === undefined) return {};
    return {
      refusal: {
        reason: "provider-not-there",
        why: `this chat runs on provider ${id}, which only the .omega/models.json of ${current} defines, so it could not start in ${target}. Switch to another one with /model, or add ${id} there or to your own models.json, then /cd again.`,
      },
    };
  }
  const { entry } = there;
  if (entry?.conflict !== undefined)
    return {
      refusal: {
        reason: "provider-not-used-there",
        why: `provider ${id} is not used in ${target}: ${entry.conflict}. Switch to another one with /model, then /cd again.`,
      },
    };
  if (!there.hasModels)
    return {
      refusal: {
        reason: "provider-not-used-there",
        why: `provider ${id} has no models in ${target}. Give it a "defaultModel" there, or switch to another one with /model, then /cd again.`,
      },
    };

  const now = connection(id, current, env);
  const here = now.waits ? undefined : now.address; // the file here changed since the chat started
  if (!there.waits && there.address === here) return {};
  const differs =
    here !== undefined && there.address !== here ? ` Here it connects to ${here}.` : "";
  return {
    ask: {
      ...(entry !== undefined ? { entry } : {}),
      waits: there.waits,
      text: `This chat runs on provider ${id}, which connects to ${there.address} in ${target}.${differs} The conversation would go there.`,
    },
  };
}

interface Connection {
  readonly provider?: object;
  /** Where its requests go once the entry is in use. */
  readonly address?: string;
  readonly entry?: ProjectProviderEntry;
  readonly hasModels: boolean;
  /** The entry is not in use until the person confirms it. */
  readonly waits: boolean;
}

function connection(id: string, folder: string, env: NodeJS.ProcessEnv): Connection {
  const registry = loadModelRegistry({ env, projectRoot: folder });
  const provider = registry.providers.find((candidate) => candidate.id === id);
  const entry = projectProviderEntries(folder, env).find((candidate) => candidate.id === id);
  return {
    ...(provider !== undefined
      ? { provider, address: entry?.baseUrl ?? connectedAddress(provider.baseUrl) }
      : {}),
    ...(entry !== undefined ? { entry } : {}),
    hasModels:
      provider?.defaultModel !== undefined || overlayModelsForVendor(id, registry).length > 0,
    waits:
      entry !== undefined &&
      entry.conflict === undefined &&
      (!directoryTrustAllowsRelaxations({ workspaceRoot: folder, env }) ||
        unconfirmedProjectProviders(folder, env).some((waiting) => waiting.id === id)),
  };
}

function ownProvider(id: string, env: NodeJS.ProcessEnv): boolean {
  return loadCustomProviders(env).some((own) => own.id.toLowerCase() === id);
}

/** The managed policy's refusal of `route`. A start checks it again; this one keeps the chat open. */
function policyRefusal(
  { backend, provider, model }: CdRoute,
  env: NodeJS.ProcessEnv,
): string | undefined {
  const refusal = modelRefusal(env, model, provider ?? backend);
  return refusal !== undefined && modelRefusal(env, model, backend) !== undefined
    ? refusal
    : undefined;
}
