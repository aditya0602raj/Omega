// OME-1568: a generated brief plan and personal kit run unedited on the stock runtime (core runAgent, no tool
// or skill registration, no model override), and every builder path shares one default model.
import { describe, expect, it } from "vitest";
import {
  createAgentBuilderPlanFromBrief,
  createAgentSpecFromBuilderTemplate,
  OMEGA_BUILDER_TEMPLATES,
  OMEGA_DEFAULT_BUILDER_MODEL,
  resolveDefaultBuilderModel,
  withRecommendedCapabilities
} from "./builder.js";
import { createPersonalAgentKit } from "./connectors.js";
import { createOmegaAppFromBrief, runAgent } from "./framework.js";

const BRIEF = "Build a support agent that answers billing questions";

describe("generated agents on the stock runtime", () => {
  it("runs a brief plan's agent unedited through runAgent with env {}", async () => {
    const plan = createAgentBuilderPlanFromBrief(BRIEF, { env: {} });
    expect(plan.agent.model).toBe("echo");
    expect(plan.agent.tools ?? []).toEqual([]);
    expect(plan.agent.skills ?? []).toEqual([]);
    const output = await runAgent({ spec: plan.agent, tools: [] }, "What is my balance?");
    expect(output.content).toContain("What is my balance?");
  });

  it("runs a personal kit's agent unedited through runAgent with env {}", async () => {
    const kit = createPersonalAgentKit({ env: {} });
    expect(kit.agent.model).toBe("echo");
    const output = await runAgent({ spec: kit.agent, tools: [] }, "hello");
    expect(output.content).toContain("hello");
  });

  it("keeps every scaffold tool and skill as a visible recommendation, never silently dropped", () => {
    const plan = createAgentBuilderPlanFromBrief(BRIEF, { env: {} });
    expect(plan.recommendedTools.length).toBeGreaterThan(0);
    expect(plan.recommendedTools).toEqual(plan.tools);
    expect(plan.agent.metadata?.omegaRecommended).toEqual({ tools: plan.recommendedTools, skills: plan.recommendedSkills });
    const kit = createPersonalAgentKit({ env: {} });
    expect(kit.recommendedTools).toEqual(expect.arrayContaining(["web_search", "file_read", "terminal_exec"]));
    expect(kit.agent.metadata?.omegaRecommended).toEqual({ tools: kit.recommendedTools, skills: kit.recommendedSkills });

    const full = withRecommendedCapabilities(kit.agent);
    expect(full.tools).toEqual(kit.recommendedTools);
    expect(full.skills).toEqual(kit.recommendedSkills);
    const some = withRecommendedCapabilities(kit.agent, { tool: (name) => name === "web_search", skill: () => false });
    expect(some.tools).toEqual(["web_search"]);
    expect(some.skills).toBeUndefined();
  });
});

describe("one shared default builder model", () => {
  it("resolves OMEGA_MODEL first, then the provider key, then echo", () => {
    expect(resolveDefaultBuilderModel({})).toBe("echo");
    expect(resolveDefaultBuilderModel({ OMEGA_MODEL: "openai:gpt-6", ANTHROPIC_API_KEY: "k" })).toBe("openai:gpt-6");
    expect(resolveDefaultBuilderModel({ ANTHROPIC_API_KEY: "k" })).toBe(OMEGA_DEFAULT_BUILDER_MODEL);
    expect(resolveDefaultBuilderModel({ OPENAI_API_KEY: "k" })).toBe("openai:gpt-5.4");
    expect(resolveDefaultBuilderModel({ GOOGLE_API_KEY: "k" })).toBe("google:gemini-3-flash");
    expect(resolveDefaultBuilderModel({ OPENROUTER_API_KEY: "k" })).toBe("openrouter:anthropic/claude-sonnet-4.6");
    expect(resolveDefaultBuilderModel({ DEEPSEEK_API_KEY: "k" })).toBe("deepseek:deepseek-chat");
    expect(resolveDefaultBuilderModel({ AGENTCC_API_KEY: "k" })).toBe(OMEGA_DEFAULT_BUILDER_MODEL);
  });

  it("gives the plan, a template, the kit and createOmegaAppFromBrief the same model for the same env", () => {
    for (const env of [{}, { OPENAI_API_KEY: "k" }, { OMEGA_MODEL: "google:gemini-4" }, { AGENTCC_API_KEY: "k" }]) {
      const expected = resolveDefaultBuilderModel(env);
      expect(createAgentBuilderPlanFromBrief(BRIEF, { env }).agent.model).toBe(expected);
      expect(createAgentSpecFromBuilderTemplate(OMEGA_BUILDER_TEMPLATES[0]!.id, { env }).model).toBe(expected);
      expect(createPersonalAgentKit({ env }).agent.model).toBe(expected);
      expect(createOmegaAppFromBrief(BRIEF, { env, bundle: false }).agent.spec.model).toBe(expected);
    }
  });
});
