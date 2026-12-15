import { describe, expect, it } from "vitest";
import {
  defineTool,
  runAgent,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
} from "./index.js";
import { resolveEgressOnlyTraceSink } from "./default-trace-sink.js";
import { resolveDefaultUndeclaredWindowBytes } from "./context-overflow-guard.js";

describe("long-run agent memory bounds", () => {
  it("returns a zero-retention no-op sink when no trace egress is configured", () => {
    const sink = resolveEgressOnlyTraceSink({});
    expect(typeof sink.record).toBe("function");
    expect("events" in sink).toBe(false);
  });

  it("reads OMEGA_DEFAULT_CONTEXT_WINDOW_TOKENS and supports disabling with 0", () => {
    expect(resolveDefaultUndeclaredWindowBytes({})).toBeGreaterThan(0);
    expect(
      resolveDefaultUndeclaredWindowBytes({ OMEGA_DEFAULT_CONTEXT_WINDOW_TOKENS: "0" }),
    ).toBeUndefined();
    expect(
      resolveDefaultUndeclaredWindowBytes({ OMEGA_DEFAULT_CONTEXT_WINDOW_TOKENS: "16000" }),
    ).toBe(16000 * 4);
  });

  it("keeps message history and tool results bounded across 10 concurrent agents x 400 tool steps", async () => {
    const echoTool = defineTool({
      name: "step_probe",
      description: "Returns a deterministic payload for soak validation.",
      annotations: { readOnly: true },
      inputSchema: {
        type: "object",
        properties: { step: { type: "number" } },
        required: ["step"],
      },
      async execute(input) {
        return { step: input.step, payload: "x".repeat(2048) };
      },
    });

    const totalSteps = 400;
    const makeProvider = (agentIdx: number): ModelProvider => {
      let step = 0;
      return {
        id: `soak-provider-${agentIdx}`,
        supports: ["text", "tools"],
        async generate(_req: ModelRequest): Promise<ModelResponse> {
          step += 1;
          if (step <= totalSteps) {
            return {
              content: "",
              toolCalls: [
                { id: `call-${agentIdx}-${step}`, name: "step_probe", arguments: { step } },
              ],
            };
          }
          return { content: `completed-${agentIdx}` };
        },
      };
    };

    const outputs = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        runAgent(
          {
            id: `soak-agent-${idx}`,
            name: `Soak Agent ${idx}`,
            instructions: "Call step_probe until done.",
            model: `soak-provider-${idx}`,
            tools: ["step_probe"],
          },
          "begin soak",
          {
            maxTurns: totalSteps + 10,
            providers: [makeProvider(idx)],
            tools: [echoTool],
          },
        ),
      ),
    );

    for (let idx = 0; idx < outputs.length; idx += 1) {
      const out = outputs[idx]!;
      expect(out.content).toBe(`completed-${idx}`);
      expect(out.messages.length).toBeLessThanOrEqual(140);
      expect(out.toolResults.length).toBe(totalSteps);
      // Older tool results are compacted while the most recent 64 retain full payload.
      expect(out.toolResults[0]?.metadata?.compacted).toBe(true);
      expect(out.toolResults[totalSteps - 1]?.metadata?.compacted).toBeUndefined();
    }
  }, 30_000);
});
