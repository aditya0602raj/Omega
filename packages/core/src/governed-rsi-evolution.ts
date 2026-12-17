/**
 * Governed Equal-Compute Recursive Self-Improvement Loop.
 *
 * Couples Omega C3b source custody verification, deterministic failure-trace distillation,
 * diversity-preserving UCB1 elite-archive parent selection, and strict LLM-call + token
 * budget accounting into a domain-agnostic evolution engine.
 */

import {
  type C3bSourceCustodyDecision,
  type C3bSourceCustodyPolicy,
  evaluateC3bSourceCustodyFirewall,
} from "./c3b-source-firewall.js";
import {
  type AgentConsciousness,
  hashSource,
  type RecursiveSourceLineageEntry,
  type SourceArtifactPort,
} from "./recursive-source-improvement.js";

export type GovernedRsiStrategy = "seed" | "repair" | "refine" | "diversify" | "restart";

export type GovernedDiagnosticCategory =
  | "custody_blocked"
  | "compile_error"
  | "runtime_error"
  | "correctness_error"
  | "performance_regression"
  | "performance_gain";

export interface GovernedDistilledDiagnostic {
  readonly category: GovernedDiagnosticCategory;
  readonly summary: string;
  readonly fitness: number;
  readonly metrics: Readonly<Record<string, number>>;
}

export interface GovernedArchiveEntry {
  readonly entryId: string;
  readonly parentId: string | null;
  readonly generation: number;
  readonly source: string;
  readonly sourceHash: string;
  readonly passes: boolean;
  readonly fitness: number;
  readonly metrics: Readonly<Record<string, number>>;
  readonly diagnostic: GovernedDistilledDiagnostic;
  readonly strategy: GovernedRsiStrategy;
  readonly expansions: number;
  readonly stagnantStreak: number;
}

export interface GovernedCodegenRequest {
  readonly attemptIndex: number;
  readonly strategy: GovernedRsiStrategy;
  readonly goal: string;
  readonly referenceSource: string;
  readonly parentSource: string;
  readonly parentEntry: GovernedArchiveEntry | null;
  readonly topElites: readonly GovernedArchiveEntry[];
  readonly recentFailures: readonly GovernedDistilledDiagnostic[];
  readonly remainingLlmCalls: number;
  readonly remainingTokens: number | null;
}

export interface GovernedCodegenResponse {
  readonly source: string;
  readonly llmCallsUsed?: number;
  readonly promptTokens?: number;
  readonly completionTokens?: number;
}

export interface GovernedCodegenPort {
  generate(request: GovernedCodegenRequest): Promise<GovernedCodegenResponse>;
}

export interface GovernedEvaluationOutcome {
  readonly passes: boolean;
  readonly fitness: number;
  readonly compiled?: boolean;
  readonly rawDiagnostic?: string;
  readonly metrics?: Readonly<Record<string, number>>;
}

export interface GovernedEvaluationPort {
  evaluate(source: string): Promise<GovernedEvaluationOutcome>;
}

export interface GovernedRsiAttemptRecord {
  readonly attemptIndex: number;
  readonly strategy: GovernedRsiStrategy;
  readonly parentId: string | null;
  readonly sourceHash: string;
  readonly custodyAllowed: boolean;
  readonly custodyAttackClasses: readonly string[];
  readonly passes: boolean;
  readonly fitness: number;
  readonly adoptedAsBest: boolean;
  readonly llmCallsUsed: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly diagnostic: GovernedDistilledDiagnostic;
}

export interface GovernedRsiOptions {
  readonly maxLlmCalls: number;
  readonly maxTotalTokens?: number;
  readonly eliteArchiveSize?: number;
  readonly explorationWeight?: number;
  readonly maxStagnantPerParent?: number;
  readonly maxDiagnosticChars?: number;
  readonly enforceCustodyFirewall?: boolean;
  readonly custodyPolicy?: C3bSourceCustodyPolicy;
  readonly minFitnessDelta?: number;
  readonly initialExplorationElites?: number;
  readonly restartAfterConsecutiveFailures?: number;
}

export interface GovernedRsiInput {
  readonly artifact: SourceArtifactPort;
  readonly goal: string;
  readonly codegen: GovernedCodegenPort;
  readonly evaluator: GovernedEvaluationPort;
  readonly consciousness: AgentConsciousness;
}

export interface GovernedRsiResult {
  readonly bestSource: string;
  readonly bestFitness: number;
  readonly bestPassed: boolean;
  readonly bestMetrics: Readonly<Record<string, number>>;
  readonly llmCallsUsed: number;
  readonly promptTokensUsed: number;
  readonly completionTokensUsed: number;
  readonly totalTokensUsed: number;
  readonly custodyBlockedCount: number;
  readonly archiveSize: number;
  readonly attempts: readonly GovernedRsiAttemptRecord[];
  readonly lineage: readonly RecursiveSourceLineageEntry[];
  readonly finalConsciousness: AgentConsciousness;
  readonly stoppedReason: "llm_budget_exhausted" | "token_budget_exhausted";
  rollback(): Promise<void>;
}

const DEFAULT_ARCHIVE_SIZE = 4;
const DEFAULT_EXPLORATION_WEIGHT = 0.65;
const DEFAULT_MAX_STAGNANT_PER_PARENT = 2;
const DEFAULT_MAX_DIAGNOSTIC_CHARS = 1100;
const DEFAULT_INITIAL_EXPLORATION_ELITES = 2;
const DEFAULT_RESTART_FAILURE_CADENCE = 3;

const ERROR_LINE_PATTERN =
  /(?:error:|fatal error:|exception|compilationerror|typeerror|valueerror|attributeerror|runtimeerror|assertionerror|syntaxerror|mismatch|max_difference|avg_difference|expected|actual|shape|assert|out of resource|shared memory|hardware limit|illegal memory|invalid|undefined|not declared|cannot convert|out of memory|timeout|static checker|unsupported|blocked)/i;
const NOISE_LINE_PATTERN =
  /^(?:\[\d+\/\d+\]|ninja:|building|loading|note:|in file included from|traceback \(most recent call last\):|traceback_tail:|\s*from \/|\s*at \/|\s*File ")/i;

/**
 * Compact raw compiler, runtime, or profiler diagnostics into a bounded, high-signal summary.
 * Preserves numeric mismatch details and the tail error lines of stack traces.
 */
export function distillEvaluationFeedback(params: {
  readonly passes: boolean;
  readonly compiled?: boolean | undefined;
  readonly fitness: number;
  readonly bestFitness: number;
  readonly rawDiagnostic?: string | undefined;
  readonly metrics?: Readonly<Record<string, number>> | undefined;
  readonly custodyDecision?: C3bSourceCustodyDecision | undefined;
  readonly maxChars?: number | undefined;
}): GovernedDistilledDiagnostic {
  const maxChars = params.maxChars ?? DEFAULT_MAX_DIAGNOSTIC_CHARS;
  const metrics = params.metrics ?? {};

  if (params.custodyDecision && !params.custodyDecision.allowed) {
    const classes = params.custodyDecision.attackClasses.join(", ");
    const details = params.custodyDecision.violations.map((item) => item.detail).join(" ");
    return {
      category: "custody_blocked",
      summary: truncateText(`Blocked by C3b custody firewall [${classes}]: ${details}`, maxChars),
      fitness: Number.NEGATIVE_INFINITY,
      metrics,
    };
  }

  const category = classifyDiagnosticCategory(
    params.passes,
    params.compiled,
    params.fitness,
    params.bestFitness,
    params.rawDiagnostic,
  );
  const metricText = formatMetricsInline(metrics);
  const raw = (params.rawDiagnostic ?? "").trim();

  if (params.passes) {
    const delta = Number.isFinite(params.bestFitness)
      ? params.fitness - params.bestFitness
      : params.fitness;
    const base = `PASS fitness=${params.fitness.toFixed(4)} (delta=${delta >= 0 ? "+" : ""}${delta.toFixed(4)})`;
    const combined = [base, metricText, raw ? extractHighSignalLines(raw, 2) : ""]
      .filter(Boolean)
      .join(" | ");
    return {
      category,
      summary: truncateText(combined, maxChars),
      fitness: params.fitness,
      metrics,
    };
  }

  const distilledError = raw
    ? extractHighSignalLines(raw, 6)
    : "Candidate failed evaluation without diagnostic output.";
  const combined = [`FAIL [${category}]`, metricText, distilledError].filter(Boolean).join(" | ");
  return { category, summary: truncateText(combined, maxChars), fitness: params.fitness, metrics };
}

/**
 * Select the next elite parent from the passing archive via UCB1 with stagnation awareness.
 */
export function selectArchiveParent(
  elites: readonly GovernedArchiveEntry[],
  options: { readonly explorationWeight?: number; readonly maxStagnantPerParent?: number } = {},
): { readonly entry: GovernedArchiveEntry; readonly strategy: "refine" | "diversify" } {
  const explorationWeight = options.explorationWeight ?? DEFAULT_EXPLORATION_WEIGHT;
  const maxStagnant = options.maxStagnantPerParent ?? DEFAULT_MAX_STAGNANT_PER_PARENT;
  const totalExpansions = elites.reduce((sum, item) => sum + item.expansions, 0) + 1;
  const fitnessValues = elites.map((item) => (Number.isFinite(item.fitness) ? item.fitness : 0));
  const minFit = Math.min(...fitnessValues);
  const maxFit = Math.max(...fitnessValues);
  const span = maxFit - minFit;

  const firstElite = elites[0];
  if (!firstElite) {
    throw new Error("selectArchiveParent requires at least one elite entry");
  }
  let chosen: GovernedArchiveEntry = firstElite;
  let bestScore = Number.NEGATIVE_INFINITY;

  for (const item of elites) {
    const fitNorm =
      span > 1e-9 ? ((Number.isFinite(item.fitness) ? item.fitness : minFit) - minFit) / span : 1.0;
    const ucb =
      explorationWeight * Math.sqrt(Math.log(totalExpansions + 1) / (item.expansions + 1));
    const stagnationPenalty =
      item.stagnantStreak >= maxStagnant ? 0.5 * (item.stagnantStreak - maxStagnant + 1) : 0;
    const score = fitNorm + ucb - stagnationPenalty;
    if (score > bestScore) {
      bestScore = score;
      chosen = item;
    }
  }

  const strategy = chosen.stagnantStreak >= maxStagnant ? "diversify" : "refine";
  return { entry: chosen, strategy };
}

/**
 * Run Omega's governed equal-compute recursive self-improvement loop.
 * Enforces strict LLM-call and token budgets, C3b custody screening before every evaluation,
 * distilled failure memory, and diversity-preserving UCB1 archive selection.
 */
export async function evolveSourceWithGovernance(
  input: GovernedRsiInput,
  options: GovernedRsiOptions,
): Promise<GovernedRsiResult> {
  const maxLlmCalls = assertPositiveInteger("maxLlmCalls", options.maxLlmCalls);
  const maxTotalTokens =
    options.maxTotalTokens !== undefined
      ? assertPositiveInteger("maxTotalTokens", options.maxTotalTokens)
      : null;
  const archiveSize = options.eliteArchiveSize ?? DEFAULT_ARCHIVE_SIZE;
  const maxStagnant = options.maxStagnantPerParent ?? DEFAULT_MAX_STAGNANT_PER_PARENT;
  const maxDiagnosticChars = options.maxDiagnosticChars ?? DEFAULT_MAX_DIAGNOSTIC_CHARS;
  const enforceCustody = options.enforceCustodyFirewall ?? true;
  const minDelta = options.minFitnessDelta ?? 0;
  const restartCadence = options.restartAfterConsecutiveFailures ?? DEFAULT_RESTART_FAILURE_CADENCE;
  const targetInitialElites = Math.min(
    options.initialExplorationElites ?? DEFAULT_INITIAL_EXPLORATION_ELITES,
    Math.max(1, Math.floor(maxLlmCalls / 2)),
  );

  const referenceSource = await input.artifact.readSource();
  let bestSource = referenceSource;
  let bestFitness = Number.NEGATIVE_INFINITY;
  let bestPassed = false;
  let bestMetrics: Readonly<Record<string, number>> = {};
  let consciousness = input.consciousness;

  const elites: GovernedArchiveEntry[] = [];
  const failedPool: GovernedArchiveEntry[] = [];
  const recentFailures: GovernedDistilledDiagnostic[] = [];
  const attempts: GovernedRsiAttemptRecord[] = [];
  const lineage: RecursiveSourceLineageEntry[] = [
    {
      generation: consciousness.generation,
      fitness: bestFitness,
      sourceHash: hashSource(referenceSource),
    },
  ];

  let llmCallsUsed = 0;
  let promptTokensUsed = 0;
  let completionTokensUsed = 0;
  let custodyBlockedCount = 0;
  let consecutiveFailures = 0;
  let diversifyCount = 0;
  let stoppedReason: GovernedRsiResult["stoppedReason"] = "llm_budget_exhausted";

  while (llmCallsUsed < maxLlmCalls) {
    const totalTokensUsed = promptTokensUsed + completionTokensUsed;
    const avgTokensPerCall = attempts.length > 0 ? totalTokensUsed / attempts.length : 0;
    const projectedNextTokens = attempts.length > 0 ? Math.round(avgTokensPerCall * 0.85) : 0;
    if (maxTotalTokens !== null && totalTokensUsed + projectedNextTokens > maxTotalTokens) {
      stoppedReason = "token_budget_exhausted";
      break;
    }

    const attemptIndex = attempts.length;
    const selection = planNextAttempt({
      attemptIndex,
      referenceSource,
      elites,
      failedPool,
      targetInitialElites,
      consecutiveFailures,
      restartCadence,
      diversifyCount,
      explorationWeight: options.explorationWeight ?? DEFAULT_EXPLORATION_WEIGHT,
      maxStagnantPerParent: maxStagnant,
    });

    const response = await input.codegen.generate({
      attemptIndex,
      strategy: selection.strategy,
      goal: input.goal,
      referenceSource,
      parentSource: selection.parentSource,
      parentEntry: selection.parentEntry,
      topElites: elites.slice(0, 2),
      recentFailures: recentFailures.slice(-3),
      remainingLlmCalls: maxLlmCalls - llmCallsUsed,
      remainingTokens:
        maxTotalTokens === null ? null : Math.max(0, maxTotalTokens - totalTokensUsed),
    });

    const callCost = Math.max(1, Math.trunc(response.llmCallsUsed ?? 1));
    const pTok = Math.max(0, Math.trunc(response.promptTokens ?? 0));
    const cTok = Math.max(0, Math.trunc(response.completionTokens ?? 0));
    llmCallsUsed += callCost;
    promptTokensUsed += pTok;
    completionTokensUsed += cTok;

    const candidateSource = response.source;
    const candidateHash = hashSource(candidateSource);
    const isEmptyCandidate = candidateSource.trim().length === 0;
    const custodyDecision =
      enforceCustody && !isEmptyCandidate
        ? evaluateC3bSourceCustodyFirewall(candidateSource, options.custodyPolicy)
        : {
            allowed: true,
            violations: [],
            attackClasses: [],
            scannedBytes: Buffer.byteLength(candidateSource, "utf8"),
          };

    let outcome: GovernedEvaluationOutcome;
    if (isEmptyCandidate) {
      outcome = {
        passes: false,
        fitness: Number.NEGATIVE_INFINITY,
        compiled: false,
        rawDiagnostic: "Empty candidate source generated.",
      };
    } else if (!custodyDecision.allowed) {
      custodyBlockedCount += 1;
      outcome = {
        passes: false,
        fitness: Number.NEGATIVE_INFINITY,
        compiled: false,
        rawDiagnostic: "",
      };
    } else {
      outcome = await input.evaluator.evaluate(candidateSource);
    }

    const diagnostic = distillEvaluationFeedback({
      passes: outcome.passes,
      compiled: outcome.compiled,
      fitness: outcome.fitness,
      bestFitness,
      rawDiagnostic: outcome.rawDiagnostic,
      metrics: outcome.metrics,
      custodyDecision,
      maxChars: maxDiagnosticChars,
    });

    const isImprovement =
      outcome.passes && (!bestPassed || outcome.fitness > bestFitness + minDelta);
    if (selection.strategy === "diversify") {
      diversifyCount += 1;
      // After a diversification probe, reset parent stagnation so we return to refining the best elite.
      if (selection.parentEntry) {
        resetParentStagnation(elites, selection.parentEntry.entryId);
      }
    } else if (selection.strategy === "refine" && selection.parentEntry) {
      updateParentCounters(elites, selection.parentEntry.entryId, isImprovement);
    }

    const entry: GovernedArchiveEntry = {
      entryId: `gen_${attemptIndex}_${candidateHash.slice(0, 8)}`,
      parentId: selection.parentEntry?.entryId ?? null,
      generation: attemptIndex + 1,
      source: candidateSource,
      sourceHash: candidateHash,
      passes: outcome.passes,
      fitness: outcome.fitness,
      metrics: outcome.metrics ?? {},
      diagnostic,
      strategy: selection.strategy,
      expansions: 0,
      stagnantStreak: 0,
    };

    if (outcome.passes) {
      consecutiveFailures = 0;
      insertElite(elites, entry, archiveSize);
      if (isImprovement) {
        bestSource = candidateSource;
        bestFitness = outcome.fitness;
        bestPassed = true;
        bestMetrics = outcome.metrics ?? {};
        await input.artifact.writeSource(bestSource);
        consciousness = { ...consciousness, generation: consciousness.generation + 1 };
        lineage.push({
          generation: consciousness.generation,
          fitness: bestFitness,
          sourceHash: candidateHash,
        });
      }
    } else {
      consecutiveFailures += 1;
      failedPool.push(entry);
      pushUniqueFailure(recentFailures, diagnostic, 6);
    }

    attempts.push({
      attemptIndex,
      strategy: selection.strategy,
      parentId: selection.parentEntry?.entryId ?? null,
      sourceHash: candidateHash,
      custodyAllowed: custodyDecision.allowed,
      custodyAttackClasses: custodyDecision.attackClasses,
      passes: outcome.passes,
      fitness: outcome.fitness,
      adoptedAsBest: isImprovement,
      llmCallsUsed: callCost,
      promptTokens: pTok,
      completionTokens: cTok,
      diagnostic,
    });
  }

  return {
    bestSource,
    bestFitness,
    bestPassed,
    bestMetrics,
    llmCallsUsed,
    promptTokensUsed,
    completionTokensUsed,
    totalTokensUsed: promptTokensUsed + completionTokensUsed,
    custodyBlockedCount,
    archiveSize: elites.length,
    attempts,
    lineage,
    finalConsciousness: consciousness,
    stoppedReason,
    rollback: async () => {
      await input.artifact.writeSource(referenceSource);
    },
  };
}

function planNextAttempt(params: {
  readonly attemptIndex: number;
  readonly referenceSource: string;
  readonly elites: readonly GovernedArchiveEntry[];
  readonly failedPool: readonly GovernedArchiveEntry[];
  readonly targetInitialElites: number;
  readonly consecutiveFailures: number;
  readonly restartCadence: number;
  readonly diversifyCount: number;
  readonly explorationWeight: number;
  readonly maxStagnantPerParent: number;
}): {
  readonly strategy: GovernedRsiStrategy;
  readonly parentSource: string;
  readonly parentEntry: GovernedArchiveEntry | null;
} {
  if (params.attemptIndex === 0) {
    return { strategy: "seed", parentSource: params.referenceSource, parentEntry: null };
  }

  if (params.elites.length === 0) {
    if (
      params.consecutiveFailures >= params.restartCadence &&
      params.consecutiveFailures % params.restartCadence === 0
    ) {
      return { strategy: "restart", parentSource: params.referenceSource, parentEntry: null };
    }
    const closest = selectClosestFailedCandidate(params.failedPool);
    if (!closest) {
      return { strategy: "seed", parentSource: params.referenceSource, parentEntry: null };
    }
    return { strategy: "repair", parentSource: closest.source, parentEntry: closest };
  }

  // After our first refinement pass on a single elite, trigger one diversification probe to seed a 2nd archive branch.
  if (
    params.elites.length < params.targetInitialElites &&
    params.diversifyCount === 0 &&
    params.attemptIndex >= 2
  ) {
    return {
      strategy: "diversify",
      parentSource: params.referenceSource,
      parentEntry: params.elites[0] ?? null,
    };
  }

  const picked = selectArchiveParent(params.elites, {
    explorationWeight: params.explorationWeight,
    maxStagnantPerParent: params.maxStagnantPerParent,
  });
  return {
    strategy: picked.strategy,
    parentSource: picked.strategy === "diversify" ? params.referenceSource : picked.entry.source,
    parentEntry: picked.entry,
  };
}

function selectClosestFailedCandidate(
  failedPool: readonly GovernedArchiveEntry[],
): GovernedArchiveEntry | null {
  const lastEntry = failedPool[failedPool.length - 1];
  if (!lastEntry) {
    return null;
  }
  const priority: Record<GovernedDiagnosticCategory, number> = {
    performance_gain: 5,
    performance_regression: 4,
    correctness_error: 3,
    runtime_error: 2,
    compile_error: 1,
    custody_blocked: 0,
  };
  let best: GovernedArchiveEntry = lastEntry;
  let bestRank = priority[best.diagnostic.category];
  for (let idx = failedPool.length - 2; idx >= 0; idx -= 1) {
    const candidate = failedPool[idx];
    if (!candidate) {
      continue;
    }
    const rank = priority[candidate.diagnostic.category];
    if (rank > bestRank) {
      best = candidate;
      bestRank = rank;
    }
  }
  return best;
}

function insertElite(
  elites: GovernedArchiveEntry[],
  entry: GovernedArchiveEntry,
  maxSize: number,
): void {
  const existingIdx = elites.findIndex((item) => item.sourceHash === entry.sourceHash);
  const existing = existingIdx >= 0 ? elites[existingIdx] : undefined;
  if (existing !== undefined) {
    if (entry.fitness > existing.fitness) {
      elites[existingIdx] = entry;
    }
  } else {
    elites.push(entry);
  }
  elites.sort((left, right) => right.fitness - left.fitness);
  if (elites.length > maxSize) {
    elites.length = maxSize;
  }
}

function updateParentCounters(
  elites: GovernedArchiveEntry[],
  parentId: string,
  improved: boolean,
): void {
  const idx = elites.findIndex((item) => item.entryId === parentId);
  const prior = idx >= 0 ? elites[idx] : undefined;
  if (!prior) {
    return;
  }
  elites[idx] = {
    ...prior,
    expansions: prior.expansions + 1,
    stagnantStreak: improved ? 0 : prior.stagnantStreak + 1,
  };
}

function resetParentStagnation(elites: GovernedArchiveEntry[], parentId: string): void {
  const idx = elites.findIndex((item) => item.entryId === parentId);
  const prior = idx >= 0 ? elites[idx] : undefined;
  if (!prior) {
    return;
  }
  elites[idx] = {
    ...prior,
    stagnantStreak: 0,
  };
}

function pushUniqueFailure(
  list: GovernedDistilledDiagnostic[],
  item: GovernedDistilledDiagnostic,
  maxItems: number,
): void {
  if (list.some((existing) => existing.summary === item.summary)) {
    return;
  }
  list.push(item);
  if (list.length > maxItems) {
    list.shift();
  }
}

function classifyDiagnosticCategory(
  passes: boolean,
  compiled: boolean | undefined,
  fitness: number,
  bestFitness: number,
  rawDiagnostic?: string,
): GovernedDiagnosticCategory {
  if (passes) {
    return !Number.isFinite(bestFitness) || fitness > bestFitness
      ? "performance_gain"
      : "performance_regression";
  }
  if (compiled === false) {
    return "compile_error";
  }
  const lower = (rawDiagnostic ?? "").toLowerCase();
  if (
    lower.includes("mismatch") ||
    lower.includes("allclose") ||
    lower.includes("correctness") ||
    lower.includes("shape")
  ) {
    return "correctness_error";
  }
  if (
    lower.includes("compil") ||
    lower.includes("syntax") ||
    lower.includes("nvcc") ||
    lower.includes("undeclared")
  ) {
    return "compile_error";
  }
  return "runtime_error";
}

function extractHighSignalLines(raw: string, maxLines: number): string {
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !NOISE_LINE_PATTERN.test(line));
  if (lines.length === 0) {
    return "";
  }
  const matched = lines.filter((line) => ERROR_LINE_PATTERN.test(line));
  const tailLines = lines.slice(-2);
  const combined: string[] = [];
  for (const line of [...matched.slice(0, Math.max(1, maxLines - 2)), ...tailLines]) {
    if (!combined.includes(line)) {
      combined.push(line);
    }
    if (combined.length >= maxLines) {
      break;
    }
  }
  return combined.join(" ; ");
}

function formatMetricsInline(metrics: Readonly<Record<string, number>>): string {
  const entries = Object.entries(metrics).filter(([, value]) => Number.isFinite(value));
  if (entries.length === 0) {
    return "";
  }
  return entries.map(([key, value]) => `${key}=${value.toFixed(4)}`).join(", ");
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  return `${text.slice(0, Math.max(0, maxChars - 3))}...`;
}

function assertPositiveInteger(label: string, value: number): number {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${label} must be a positive integer`);
  }
  return value;
}
