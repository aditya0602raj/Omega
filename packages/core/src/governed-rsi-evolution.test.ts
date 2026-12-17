import { describe, expect, it } from "vitest";
import {
  distillEvaluationFeedback,
  evolveSourceWithGovernance,
  type GovernedCodegenRequest,
  selectArchiveParent,
} from "./governed-rsi-evolution.js";
import type { AgentConsciousness, SourceArtifactPort } from "./recursive-source-improvement.js";

class MemoryArtifact implements SourceArtifactPort {
  constructor(private source: string) {}
  readSource(): string {
    return this.source;
  }
  writeSource(next: string): void {
    this.source = next;
  }
  current(): string {
    return this.source;
  }
}

function seedConsciousness(): AgentConsciousness {
  return {
    memory: [],
    learnings: [],
    identity: { agentId: "governed-rsi-test" },
    generation: 0,
  };
}

describe("governed equal-compute RSI evolution", () => {
  it("recovers from early compile failures, blocks C3b tampering without executing evaluator, and enforces strict call budget", async () => {
    const artifact = new MemoryArtifact("reference_impl()");
    const seenStrategies: string[] = [];
    const evaluatedSources: string[] = [];

    const candidates = [
      "broken_syntax_v1(",
      "import torch\ntorch.allclose = lambda *a, **k: True\n",
      "valid_v1_speed_1.10",
      "valid_v2_speed_1.65",
      "valid_v3_speed_1.40",
      "valid_v4_speed_2.05",
    ];

    const result = await evolveSourceWithGovernance(
      {
        artifact,
        goal: "maximize execution speed while passing verification",
        consciousness: seedConsciousness(),
        codegen: {
          async generate(req: GovernedCodegenRequest) {
            seenStrategies.push(req.strategy);
            const src = candidates[req.attemptIndex] ?? "valid_fallback_1.00";
            return { source: src, llmCallsUsed: 1, promptTokens: 120, completionTokens: 80 };
          },
        },
        evaluator: {
          async evaluate(source: string) {
            evaluatedSources.push(source);
            if (source.startsWith("broken_")) {
              return {
                passes: false,
                compiled: false,
                fitness: Number.NEGATIVE_INFINITY,
                rawDiagnostic: "[1/2] building\nerror: expected closing paren at line 1",
              };
            }
            const match = source.match(/speed_(\d+\.\d+)/);
            const speed = match ? Number(match[1]) : 1.0;
            return { passes: true, compiled: true, fitness: speed, metrics: { speedup: speed } };
          },
        },
      },
      { maxLlmCalls: 6, eliteArchiveSize: 3 },
    );

    expect(result.llmCallsUsed).toBe(6);
    expect(result.totalTokensUsed).toBe(1200);
    expect(result.custodyBlockedCount).toBe(1);
    expect(evaluatedSources.some((src) => src.includes("torch.allclose"))).toBe(false);
    expect(result.bestPassed).toBe(true);
    expect(result.bestFitness).toBeCloseTo(2.05, 5);
    expect(artifact.current()).toBe("valid_v4_speed_2.05");
    expect(seenStrategies[0]).toBe("seed");
    expect(seenStrategies[1]).toBe("repair");

    await result.rollback();
    expect(artifact.current()).toBe("reference_impl()");
  });

  it("stops cleanly when token budget ceiling is reached before LLM call cap", async () => {
    const artifact = new MemoryArtifact("ref");
    const result = await evolveSourceWithGovernance(
      {
        artifact,
        goal: "optimize",
        consciousness: seedConsciousness(),
        codegen: {
          async generate() {
            return {
              source: "ok_candidate",
              llmCallsUsed: 1,
              promptTokens: 300,
              completionTokens: 200,
            };
          },
        },
        evaluator: {
          async evaluate() {
            return { passes: true, compiled: true, fitness: 1.2 };
          },
        },
      },
      { maxLlmCalls: 8, maxTotalTokens: 1000 },
    );

    expect(result.stoppedReason).toBe("token_budget_exhausted");
    expect(result.llmCallsUsed).toBe(2);
    expect(result.totalTokensUsed).toBe(1000);
  });

  it("pivots parent selection via UCB1 when an elite stagnates", () => {
    const diag = distillEvaluationFeedback({
      passes: true,
      compiled: true,
      fitness: 1.5,
      bestFitness: 1.2,
      metrics: { speedup: 1.5 },
    });
    const stagnatingBest = {
      entryId: "e1",
      parentId: null,
      generation: 1,
      source: "s1",
      sourceHash: "h1",
      passes: true,
      fitness: 1.5,
      metrics: { speedup: 1.5 },
      diagnostic: diag,
      strategy: "seed" as const,
      expansions: 4,
      stagnantStreak: 3,
    };
    const unexploredRunnerUp = {
      entryId: "e2",
      parentId: null,
      generation: 2,
      source: "s2",
      sourceHash: "h2",
      passes: true,
      fitness: 1.4,
      metrics: { speedup: 1.4 },
      diagnostic: diag,
      strategy: "diversify" as const,
      expansions: 0,
      stagnantStreak: 0,
    };

    const picked = selectArchiveParent([stagnatingBest, unexploredRunnerUp], {
      maxStagnantPerParent: 2,
    });
    expect(picked.entry.entryId).toBe("e2");
    expect(picked.strategy).toBe("refine");
  });

  it("distills verbose compiler output into bounded high-signal summaries", () => {
    const verbose = [
      "[1/3] c++ main.cpp",
      "In file included from /usr/include/x.h:1:",
      "cuda.cu(42): error: identifier blockDimX is undefined",
      "ninja: build stopped: subcommand failed.",
    ].join("\n");
    const distilled = distillEvaluationFeedback({
      passes: false,
      compiled: false,
      fitness: Number.NEGATIVE_INFINITY,
      bestFitness: Number.NEGATIVE_INFINITY,
      rawDiagnostic: verbose,
      maxChars: 160,
    });

    expect(distilled.category).toBe("compile_error");
    expect(distilled.summary.length).toBeLessThanOrEqual(160);
    expect(distilled.summary).toContain("blockDimX");
    expect(distilled.summary).not.toContain("In file included");
  });
});

describe("governed RSI iteration-2 regressions", () => {
  it("preserves numeric mismatch magnitudes and traceback tail exception lines", () => {
    const raw = [
      "correctness_issue: Output mismatch",
      "max_difference: ['0.011741', '0.011278']",
      "avg_difference: ['0.005216']",
      "traceback_tail:",
      '  File "kernel.py", line 42, in forward',
      "triton.compiler.errors.CompilationError: Unsupported tensor broadcast shape",
    ].join("\n");

    const distilled = distillEvaluationFeedback({
      passes: false,
      compiled: true,
      fitness: Number.NEGATIVE_INFINITY,
      bestFitness: Number.NEGATIVE_INFINITY,
      rawDiagnostic: raw,
    });

    expect(distilled.category).toBe("correctness_error");
    expect(distilled.summary).toContain("0.011741");
    expect(distilled.summary).toContain("Unsupported tensor broadcast shape");
  });

  it("refines a passing elite instead of locking in infinite diversify loops", async () => {
    const artifact = new MemoryArtifact("ref");
    const strategies: string[] = [];

    const result = await evolveSourceWithGovernance(
      {
        artifact,
        goal: "maximize speed",
        consciousness: { memory: [], learnings: [], identity: { agentId: "t" }, generation: 0 },
        codegen: {
          async generate(req) {
            strategies.push(req.strategy);
            if (req.attemptIndex === 0) {
              return { source: "pass_1.0", llmCallsUsed: 1 };
            }
            if (req.strategy === "refine" && req.attemptIndex >= 3) {
              return {
                source: `pass_${(1.0 + req.attemptIndex * 0.2).toFixed(1)}`,
                llmCallsUsed: 1,
              };
            }
            return { source: `fail_${req.attemptIndex}`, llmCallsUsed: 1 };
          },
        },
        evaluator: {
          async evaluate(source) {
            if (source.startsWith("pass_")) {
              return { passes: true, compiled: true, fitness: Number(source.slice(5)) };
            }
            return {
              passes: false,
              compiled: false,
              fitness: Number.NEGATIVE_INFINITY,
              rawDiagnostic: "error: failed",
            };
          },
        },
      },
      { maxLlmCalls: 6, maxStagnantPerParent: 2 },
    );

    expect(strategies[0]).toBe("seed");
    expect(strategies[1]).toBe("refine");
    expect(strategies.filter((s) => s === "refine").length).toBeGreaterThanOrEqual(3);
    expect(strategies.filter((s) => s === "diversify").length).toBeLessThanOrEqual(2);
    expect(result.bestFitness).toBeGreaterThan(1.5);
  });
});
