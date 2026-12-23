// The host's model policy, applied where the project's code runs: one concern. The process that starts the worker may
// refuse models (the omega CLI passes the check of the managed settings file). The worker cannot read that policy: its
// environment has none of the host's OMEGA_MANAGED_ variables. So before each run and each try it asks the host about
// every model the project's registries list. A refused model then answers each call with the host's words and sends
// nothing. Asked per run, so a rule that changes applies to a server that is already running. While the host has no
// policy, no provider is looked at; while no model is refused, no registry is touched.
//
// Runs share the registries, and two of them can ask at the same time. So an answer only changes the models it was
// asked about: a run never lifts the refusal of a model it did not know of.

import type { ModelProvider, ProviderRegistry } from "@omega/core";
import { isOmegaAgentWorkflow } from "../chat/omega-agent-admission.js";
import type { StudioWorkflowFixture } from "../server.js";

/** A model as its provider is registered: the id agents name, and what its requests name when the provider says so. */
export type StudioServedModel = Pick<ModelProvider, "id" | "requestModel" | "route">;
/** Why the host refuses a model, or undefined when it may be used. */
export interface StudioModelRefusal {
  (model: StudioServedModel): string | undefined;
  /** False while the host has no policy: then no model is looked at or asked about. */
  readonly inForce?: () => boolean;
}
/** The host's answers over the worker's channel, in the order asked: null permits, and null for all is no policy. */
export type AskModelRefusals = (
  models: readonly StudioServedModel[],
) => Promise<readonly (string | null)[] | null>;

type Registry = Pick<ProviderRegistry, "get" | "list">;
interface Refusal {
  readonly why: string;
  /** Which question got this answer; an earlier one does not replace it. */
  readonly question: number;
}
interface Gate {
  readonly get: Registry["get"];
  readonly refused: Map<string, Refusal>;
}
const gates = new WeakMap<Registry, Gate>();
let questions = 0;

/** What the host is asked with `modelRefusals`, answered from its check. */
export function modelRefusalAnswers(
  refusal: StudioModelRefusal | undefined,
  models: readonly StudioServedModel[],
): readonly (string | null)[] | null {
  if (refusal === undefined || refusal.inForce?.() === false) return null;
  return models.map((model) => refusal(model) ?? null);
}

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
      app.modelRefusal = async (id) => (await ask([{ id }]))?.[0] ?? undefined;
  }
  let question = (questions += 1);
  if ((await ask([])) === null) {
    for (const registry of registries)
      for (const id of [...(gates.get(registry)?.refused.keys() ?? [])])
        settle(registry, id, undefined, question);
    return undefined;
  }
  const served = [...registries].flatMap((registry) =>
    registry.list().map((id) => ({ registry, id, model: servedModel(registry, id) })),
  );
  question = questions += 1;
  const answers = await ask([
    ...served.map(({ model }) => model),
    ...(selected === undefined ? [] : [{ id: selected }]),
  ]);
  served.forEach(({ registry, id }, index) =>
    settle(registry, id, answers?.[index] ?? undefined, question),
  );
  if (selected === undefined) return undefined;
  const named = answers?.[served.length] ?? undefined;
  // By what was listed when it was asked: another run may have registered the model since.
  for (const registry of registries)
    if (!served.some((model) => model.registry === registry && model.id === selected))
      settle(registry, selected, named, question);
  const listed = served.flatMap(({ id }, index) => (id === selected ? [answers?.[index]] : []));
  return listed.length === 0 ? named : (listed.find((why) => typeof why === "string") ?? undefined);
}

/** What the host is told of a listed model: its id alone when the project cannot build its provider (a key not set). */
function servedModel(registry: Registry, id: string): StudioServedModel {
  try {
    const { requestModel, route } = (gates.get(registry)?.get ?? registry.get.bind(registry))(id);
    return {
      id,
      ...(requestModel === undefined ? {} : { requestModel }),
      ...(route === undefined ? {} : { route }),
    };
  } catch {
    return { id };
  }
}

/** Records the answer to `question` about one model, unless a later question already has one. */
function settle(registry: Registry, id: string, why: string | undefined, question: number): void {
  const refused = gates.get(registry)?.refused;
  if ((refused?.get(id)?.question ?? 0) > question) return;
  if (why === undefined) refused?.delete(id);
  else gate(registry).set(id, { why, question });
}

/** The refused ids of a registry whose `get` answers them with a refusing provider. */
function gate(registry: Registry): Map<string, Refusal> {
  const known = gates.get(registry);
  if (known !== undefined) return known.refused;
  const get = registry.get.bind(registry);
  const refused = new Map<string, Refusal>();
  registry.get = (id) => {
    const why = refused.get(id)?.why;
    return why === undefined
      ? get(id)
      : { id, supports: supportsOf(get, id), generate: () => Promise.reject(new Error(why)) };
  };
  gates.set(registry, { get, refused });
  return refused;
}

function supportsOf(get: Registry["get"], id: string): ModelProvider["supports"] {
  try {
    return get(id).supports;
  } catch {
    return ["text"];
  }
}
