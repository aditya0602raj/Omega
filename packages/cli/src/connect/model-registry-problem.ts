/**
 * Why a custom provider name does not work: the registry file that lists it has an error (so nothing in that file
 * applies), or the provider is listed and not in use. The refusals of an unknown provider or backend, `omega models
 * list --provider` and `omega doctor` say it, so one mistake in models.json does not read as "no such provider".
 */
import { loadCustomProviders } from "../chat/custom-providers/load.js";
import { customProvidersPath } from "../chat/custom-providers/path.js";
import { loadCustomProviders as loadUsableCustomProviders } from "../chat/custom-providers/with-overlay.js";
import { builtInBackendNamed } from "./custom-provider-name.js";
import { overlayProviderInactiveReason } from "./model-registry-providers.js";
import {
  loadModelRegistry,
  type MergedModelRegistry,
  type OverlayFileState,
  type OverlayLocationOptions,
} from "./model-registry-overlay.js";
import { catalogModelIdsForVendor } from "./models-dev.js";
import { vendorForBackend } from "./vendor-metadata.js";

/** `2 errors, the first: models[0].contextWindow: must be ...`, or the one error. */
export function registryFileErrors(file: OverlayFileState): string {
  const first = file.errors[0] ?? "unknown error";
  return file.errors.length > 1 ? `${file.errors.length} errors, the first: ${first}` : first;
}

/**
 * The registry file with an error that keeps `providerId` from working, in one sentence; undefined when no file does.
 * A file that cannot be parsed may list any provider, so it counts too, and then the name is not repeated.
 */
export function registryFileProblem(
  registry: MergedModelRegistry,
  providerId: string,
): string | undefined {
  const broken = registry.files.filter((file) => file.errors.length > 0);
  const listed = broken.find((file) => file.providerIds?.includes(providerId));
  const file = listed ?? broken.find((entry) => entry.providerIds === undefined);
  if (file === undefined) return undefined;
  return `${listed !== undefined ? `"${providerId}" is in ${file.path}, but nothing in that file` : `Nothing in ${file.path}`} applies until it is fixed: ${registryFileErrors(file)}. Check it with: omega models validate.`;
}

/** Why the custom provider `name` does not work, in one sentence; undefined when no registry file lists it. */
export function customProviderProblem(
  name: string,
  options: OverlayLocationOptions = {},
): string | undefined {
  const id = name.trim().toLowerCase();
  if (id === "") return undefined;
  const registry = loadModelRegistry(options);
  const provider = registry.providers.find((entry) => entry.id === id);
  if (provider === undefined) return registryFileProblem(registry, id);
  const inactive = overlayProviderInactiveReason(provider, registry, options.env ?? process.env);
  return inactive !== undefined
    ? `"${id}" is a custom provider that is not in use: ${inactive}.`
    : undefined;
}

interface ShadowedProvider {
  /** `"x" is a custom provider in <file> and also another name of the built-in backend "y"`. */
  readonly problem: string;
  readonly builtIn: string;
  readonly rename: string;
}

/**
 * The custom provider `name`, when the name is also another name of a built-in backend. The built-in one wins, so a
 * message would go to a service the person did not mean. A project file in a folder that is not trusted never counts.
 */
function shadowedProvider(name: string, env: NodeJS.ProcessEnv): ShadowedProvider | undefined {
  const id = name.trim().toLowerCase();
  const builtIn = builtInBackendNamed(id);
  if (builtIn === undefined || builtIn === id) return undefined;
  const registry = loadModelRegistry({ env });
  const untrusted = registry.files.some((file) => file.untrusted === true);
  const listed = registry.providers.find(
    (entry) => entry.id === id && !(entry.layer === "project" && untrusted),
  );
  const file =
    listed !== undefined
      ? registry.files.find((entry) => entry.layer === listed.layer)?.path
      : loadCustomProviders(env).some((entry) => entry.id.toLowerCase() === id)
        ? customProvidersPath(env)
        : undefined;
  if (file === undefined) return undefined;
  return {
    problem: `"${id}" is a custom provider in ${file} and also another name of the built-in backend "${builtIn}"`,
    builtIn,
    rename:
      listed !== undefined
        ? `remove it and add it again under another id (omega providers remove ${id})`
        : "give it another id in that file",
  };
}

/**
 * The refusal of a chat start whose `--backend`, or `--model <name>/<model>` without one, names a custom provider that
 * a built-in backend shadows. Nothing is sent.
 */
export function shadowedProviderRefusal(
  backend: string | undefined,
  model: string | undefined,
  env: NodeJS.ProcessEnv,
): string | undefined {
  const named = backend ?? /^([^/:]+)[/:]/.exec(model ?? "")?.[1] ?? "";
  const shadowed = shadowedProvider(named, env);
  if (shadowed === undefined) return undefined;
  const { problem, rename, builtIn } = shadowed;
  return `${problem}, so nothing was sent. To use yours, ${rename}; to use the built-in one, pass --backend ${builtIn}.`;
}

/**
 * The same refusal for a switch inside a chat: `typed` is what follows `/model` (`<name>`, `<name> <model>`,
 * `<name>/<model>` or `<name>:<model>`). `modelId` is the model the switch would ask for: when it is all of what was
 * typed, no part of it was read as a provider's name (an OpenRouter id such as `google/<model>`), so there is none.
 */
export function shadowedSwitchRefusal(
  typed: string,
  env: NodeJS.ProcessEnv,
  modelId?: string,
): string | undefined {
  const words = typed.trim().split(/\s+/);
  if (modelId !== undefined && modelId.toLowerCase() === words.join(" ").toLowerCase())
    return undefined;
  const shadowed = shadowedProvider(
    words.length > 1 ? words[0]! : words[0]!.split(/[/:]/)[0]!,
    env,
  );
  if (shadowed === undefined) return undefined;
  const { problem, rename, builtIn } = shadowed;
  return `${problem}, so the model was not switched and nothing was sent. To use yours, ${rename}; to use the built-in one, type /model ${builtIn}${builtIn === "echo" ? "" : "/<model>"}.`;
}

/**
 * {@link shadowedSwitchRefusal} for line mode's `/model`, which stays on the session's backend and hands it the text
 * typed. A backend whose own model ids have a slash (OpenRouter, a local server) is given such an id as it is.
 */
export function shadowedLineSwitchRefusal(
  typed: string,
  backend: string,
  env: NodeJS.ProcessEnv,
): string | undefined {
  const refusal = shadowedSwitchRefusal(typed, env);
  if (refusal === undefined) return undefined;
  if (builtInBackendNamed(typed.split(/[/:]/)[0]!) === backend) return refusal;
  const vendor = vendorForBackend(backend);
  const ids =
    vendor !== undefined
      ? catalogModelIdsForVendor(vendor)
      : (loadUsableCustomProviders(env).find((entry) => entry.id.toLowerCase() === backend)
          ?.models ?? []);
  return ids.length > 0 && !ids.some((id) => id.includes("/")) ? refusal : undefined;
}
