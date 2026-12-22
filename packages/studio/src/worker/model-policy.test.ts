// The host's model policy in the worker: which providers answer once the host refused a model. Deterministic: scripted models.
import { describe, expect, it } from "vitest";
import { createOmega, ProviderRegistry, type ModelProvider } from "@omega/core";
import type { StudioWorkflowFixture } from "../server.js";
import { applyModelPolicy, type AskModelRefusals, type StudioServedModel } from "./model-policy.js";

const calls: string[] = [];
const model = (id: string, requestModel?: string): ModelProvider => ({
  id,
  supports: ["text"],
  ...(requestModel === undefined ? {} : { requestModel }),
  generate: async () => {
    calls.push(id);
    return { content: "ok" };
  },
});
const fixture = (app: unknown) =>
  ({
    workflow: { id: "w", name: "W", nodes: [], edges: [] },
    app,
  }) as unknown as StudioWorkflowFixture;
const refuse =
  (...ids: string[]): AskModelRefusals =>
  async (models) =>
    models.map(({ id }) => (ids.includes(id) ? `${id} is refused` : null));

describe("applyModelPolicy", () => {
  it("makes a refused model fail with the host's words and leaves the others", async () => {
    calls.length = 0;
    const app = createOmega({
      providers: [model("a:x"), model("a:y")],
      agents: [
        { id: "x", name: "X", instructions: "x", model: "a:x", tools: [] },
        { id: "y", name: "Y", instructions: "y", model: "a:y", tools: [] },
      ],
    });
    await applyModelPolicy([fixture(app)], undefined, refuse("a:x"));
    await expect(app.run("x", "hi")).rejects.toThrow("a:x is refused");
    expect((await app.run("y", "hi")).content).toBe("ok");
    expect(calls).toEqual(["a:y"]);
    await applyModelPolicy([fixture(app)], undefined, refuse());
    expect((await app.run("x", "hi")).content).toBe("ok"); // the rule was removed
  });

  it("tells the host what each provider requests, also after an earlier refusal", async () => {
    const asked: (readonly StudioServedModel[])[] = [];
    const providers = new ProviderRegistry().register(model("house", "gpt-5"));
    const ask: AskModelRefusals = async (models) => {
      asked.push(models);
      return models.map(() => "no");
    };
    for (let round = 0; round < 2; round += 1)
      await applyModelPolicy(
        [fixture({ providers }), fixture({ runtime: { providers } })],
        undefined,
        ask,
      );
    expect(asked).toEqual([
      [{ id: "house", requestModel: "gpt-5" }],
      [{ id: "house", requestModel: "gpt-5" }],
    ]);
  });

  it("refuses the selected model that is registered later, and says why", async () => {
    calls.length = 0;
    const providers = new ProviderRegistry();
    expect(await applyModelPolicy([fixture({ providers })], "a:late", refuse("a:late"))).toBe(
      "a:late is refused",
    );
    providers.register(model("a:late"));
    await expect(providers.get("a:late").generate({ messages: [] } as never)).rejects.toThrow(
      "a:late is refused",
    );
    expect(calls).toEqual([]);
    expect(await applyModelPolicy([fixture({ providers })], "a:late", refuse())).toBeUndefined();
    expect(providers.get("a:late").generate).toBeTypeOf("function");
  });

  it("touches no registry while no model is refused", async () => {
    const providers = new ProviderRegistry().register(model("a:x")),
      { get } = providers;
    await applyModelPolicy([fixture({ providers })], "a:x", refuse());
    expect(providers.get).toBe(get);
  });
});
