// The host's model policy, applied where the project's code runs: one concern. The process that starts the worker may
// refuse models (the omega CLI passes the check of the managed settings file). The worker cannot read that policy: its
// environment has none of the host's OMEGA_MANAGED_ variables. So before each run and each try it asks the host about
// every model the project's registries can serve. A refused model then answers each call with the host's words and
// sends nothing. Asked per run, so a rule that changes applies to a server that is already running. While no model is
// refused, no registry is touched.

import type { ModelProvider, ProviderRegistry } from "@omega/core";
import { isOmegaAgentWorkflow } from "../chat/omega-agent-admission.js";
import type { StudioWorkflowFixture } from "../server.js";

/** A model as its provider is registered: the id agents name, and what its requests name when the provider says so. */
export type StudioServedModel = Pick<ModelProvider, "id" | "requestModel" | "route">;
/** Why the host refuses a model, or undefined when it may be used. */
export type StudioModelRefusal = (model: StudioServedModel) => string | undefined;
/** The host's answers over the worker's channel, in the order asked; null permits. */
export type AskModelRefusals = (
  models: readonly StudioServedModel[],
) => Promise<readonly (string | null)[]>;

type Registry = Pick<ProviderRegistry, "get" | "list">;
interface Gate {
  readonly get: Registry["get"];
  readonly refused: Map<string, string>;
}
const gates = new WeakMap<Registry, Gate>();

/**
 * Asks the host about every registered model and about `selected` (one a run or a try names, which may be registered
 * later), and gates the registries by the answers. Returns why `selected` is refused, if it is.
 */
export async function applyModelPolicy(
  fixtures: Iterable<StudioWorkflowFixture>,
  selected: string | undefined,
  ask: AskModelRefusals,
): Promise<string | undefined> {
  const registries = new Set<Registry>();
  for (const fixture of fixtures) {
    const app = fixture.app as
      | {
          providers?: Registry;
          runtime?: { providers?: Registry };
          modelRefusal?: (id: string) => Promise<string | undefined>;
        }
      | undefined;
    const runner = fixture.runnerOptions?.runtime as { readonly providers?: Registry } | undefined;
    for (const registry of [app?.providers, app?.runtime?.providers, runner?.providers]) {
      if (typeof registry?.list === "function" && typeof registry.get === "function")
        registries.add(registry);
    }
    // An Omega Agents entry builds its handle inside each run, so its adapter asks then.
    if (app !== undefined && isOmegaAgentWorkflow(fixture.workflow))
      app.modelRefusal = async (id) => (await ask([{ id }]))[0] ?? undefined;
  }
  const served = [...registries].flatMap((registry) => {
    const get = gates.get(registry)?.get ?? registry.get.bind(registry);
    return registry.list().map((id) => ({ registry, get, model: servedModel(id, get(id)) }));
  });
  const answers = await ask([
    ...served.map(({ model }) => model),
    ...(selected === undefined ? [] : [{ id: selected }]),
  ]);
  const named = selected === undefined ? undefined : (answers[served.length] ?? undefined);
  for (const registry of registries) gates.get(registry)?.refused.clear();
  let found: string | undefined;
  served.forEach(({ registry, model }, index) => {
    const why = answers[index] ?? undefined;
    if (why !== undefined) gate(registry).set(model.id, why);
    if (model.id === selected) found ??= why;
  });
  if (selected === undefined) return undefined;
  if (named !== undefined)
    for (const registry of registries)
      if (!registry.list().includes(selected)) gate(registry).set(selected, named);
  return served.some(({ model }) => model.id === selected) ? found : named;
}

function servedModel(id: string, { requestModel, route }: ModelProvider): StudioServedModel {
  return {
    id,
    ...(requestModel === undefined ? {} : { requestModel }),
    ...(route === undefined ? {} : { route }),
  };
}

/** The refused ids of a registry whose `get` answers them with a refusing provider. */
function gate(registry: Registry): Map<string, string> {
  const known = gates.get(registry);
  if (known !== undefined) return known.refused;
  const get = registry.get.bind(registry);
  const refused = new Map<string, string>();
  registry.get = (id) => {
    const why = refused.get(id);
    return why === undefined
      ? get(id)
      : { id, supports: get(id).supports, generate: () => Promise.reject(new Error(why)) };
  };
  gates.set(registry, { get, refused });
  return refused;
}
