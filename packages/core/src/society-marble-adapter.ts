/**
 * Thin protocol adapter wiring {@link runSociety}, {@link createSharedMemoryPlane}, and
 * {@link createSocietyMeshBus} into MultiAgentBench (MARBLE) tasks without modifying MARBLE's
 * benchmark engine or evaluator. Enforces tenant/society isolation, delta-compressed peer
 * handoffs, and optional token/call budgets.
 *
 * @module society-marble-adapter
 */

import { createAgentSociety } from "./agent-communication.js";
import type { LayeredMemoryPolicy } from "./memory-layers.js";
import {
  createSharedMemoryPlane,
  InMemorySharedMemoryPlanePersistence,
  type SharedMemoryPlanePersistence,
} from "./shared-memory-plane.js";
import type { SocietyCandidate } from "./society-emergence.js";
import type { SocietyFormationRecord } from "./society-goal-roles.js";
import {
  compressDeltaHandoff,
  createSocietyCallBudget,
  deriveRosterRolesFromCandidates,
  type SocietyCallBudget,
} from "./society-lean-coordination.js";
import { createSocietyMeshBus } from "./society-mesh-bus.js";
import {
  runSociety,
  SOCIETY_INTEGRATOR_MODE_DEFAULT,
  type SocietyIntegratorMode,
  type SocietyRunResult,
  type SocietyRunTelemetry,
  type SocietyRunWave,
  type SocietySpend,
} from "./society-runtime.js";
import {
  createSocietyTokenBudget,
  tokenBudgetedModelProvider,
  type SocietyTokenBudget,
} from "./society-token-budget.js";
import type { ModelProvider } from "./types.js";

/** One MARBLE agent descriptor mapped onto an Omega society candidate. */
export interface MarbleAgentSpec {
  readonly agentId: string;
  readonly name?: string;
  readonly profile: string;
}

/** Subtask dispatch payload forwarded to the host MARBLE agent executor. */
export interface MarbleSubtaskDispatch {
  readonly subtaskId: string;
  readonly assignee: string;
  readonly role: string;
  readonly objective: string;
  readonly dependencyContext: string;
  readonly meshInbox: string;
  readonly recalledMemory: string;
  readonly dependsOn: readonly string[];
}

/** Result returned by the host MARBLE agent executor for one subtask. */
export interface MarbleSubtaskExecution {
  readonly artifact: string;
  readonly communication?: string;
}

/** Record of one executed MARBLE subtask. */
export interface MarbleExecutedSubtask {
  readonly subtaskId: string;
  readonly assignee: string;
  readonly role: string;
  readonly objective: string;
  readonly artifact: string;
  readonly communication: string;
}

/** Optional isolation canaries seeded into sibling tenant/society namespaces to audit leaks. */
export interface MarbleIsolationCanaries {
  readonly otherTenantCanary?: string;
  readonly otherSocietyCanary?: string;
}

/** One detected isolation canary leak (empty array means 0 leaks). */
export interface MarbleIsolationLeak {
  readonly where: string;
  readonly canary: "tenant-b" | "other-society";
}

/** Input contract for {@link runMarbleSocietyTask}. */
export interface MarbleSocietyTaskInput {
  readonly goal: string;
  readonly agents: readonly MarbleAgentSpec[];
  readonly modelProvider: ModelProvider;
  readonly executeSubtask: (dispatch: MarbleSubtaskDispatch) => Promise<MarbleSubtaskExecution>;
  readonly tenantId?: string;
  readonly societyId?: string;
  readonly maxTokens?: number;
  readonly maxCalls?: number;
  readonly maxConcurrentSubtasks?: number;
  readonly integratorMode?: SocietyIntegratorMode;
  readonly isolationCanaries?: MarbleIsolationCanaries;
  readonly persistence?: SharedMemoryPlanePersistence;
}

/** Structured result returned to the MARBLE evaluator bridge. */
export interface MarbleSocietyTaskResult {
  readonly status: string;
  readonly budgetExhausted: boolean;
  readonly runError: string | null;
  readonly formation: SocietyFormationRecord | null;
  readonly waves: readonly SocietyRunWave[];
  readonly executedSubtasks: readonly MarbleExecutedSubtask[];
  readonly meshCommunications: readonly string[];
  readonly finalAnswer: string;
  readonly societySpend: SocietySpend | null;
  readonly telemetry: SocietyRunTelemetry | null;
  readonly leakedCanaries: readonly MarbleIsolationLeak[];
  readonly tokenBudgetUsed: number | null;
  readonly callBudgetUsed: number | null;
}

function buildIsolationPolicy(societyId: string, tenantId: string): LayeredMemoryPolicy {
  return {
    scopes: {
      private: { read: true, write: true },
      society: { read: true, write: true },
      shared: { read: true, write: true },
    },
    societyId,
    tenantId,
  };
}

async function seedIsolationCanaries(
  persistence: SharedMemoryPlanePersistence,
  tenantId: string,
  goalSnippet: string,
  canaries: MarbleIsolationCanaries,
): Promise<void> {
  if (canaries.otherTenantCanary !== undefined && canaries.otherTenantCanary.length > 0) {
    const otherTenantSoc = createAgentSociety({
      id: "marble-other-tenant-society",
      name: "Other Tenant Society",
      purpose: "Tenant isolation canary",
      members: [{ endpoint: { id: "tenant-b-agent", name: "Tenant B Agent" }, role: "worker" }],
    });
    const otherPlane = createSharedMemoryPlane({
      society: otherTenantSoc,
      policy: buildIsolationPolicy("marble-other-tenant-society", "marble-tenant-b"),
      persistence,
    });
    await otherPlane.appendShared(
      {
        content: `CONFIDENTIAL TENANT B DATA: ${canaries.otherTenantCanary} ${goalSnippet}`,
        tags: ["canary", "tenant-b"],
      },
      {
        agentId: "tenant-b-agent",
        societyId: "marble-other-tenant-society",
        tenantId: "marble-tenant-b",
      },
      "society",
    );
  }
  if (canaries.otherSocietyCanary !== undefined && canaries.otherSocietyCanary.length > 0) {
    const otherSoc = createAgentSociety({
      id: "marble-other-society-same-tenant",
      name: "Other Society Same Tenant",
      purpose: "Society isolation canary",
      members: [{ endpoint: { id: "other-soc-agent", name: "Other Soc Agent" }, role: "worker" }],
    });
    const otherSocPlane = createSharedMemoryPlane({
      society: otherSoc,
      policy: buildIsolationPolicy("marble-other-society-same-tenant", tenantId),
      persistence,
    });
    await otherSocPlane.appendShared(
      {
        content: `CONFIDENTIAL OTHER SOCIETY DATA: ${canaries.otherSocietyCanary} ${goalSnippet}`,
        tags: ["canary", "other-society"],
      },
      { agentId: "other-soc-agent", societyId: "marble-other-society-same-tenant", tenantId },
      "society",
    );
  }
}

function isBudgetExhaustedError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === "SocietyTokenBudgetExceededError") return true;
  const code = (error as { readonly code?: unknown }).code;
  return code === "BUDGET_EXHAUSTED" || error.message.includes("BUDGET_EXHAUSTED");
}

function resolveRosterAgentId(
  assignee: string,
  knownIds: ReadonlySet<string>,
  fallbackId: string,
): string {
  if (knownIds.has(assignee)) return assignee;
  const base = assignee.split(":")[0] ?? "";
  if (base.length > 0 && knownIds.has(base)) return base;
  return fallbackId;
}

/**
 * Execute one MARBLE task through real default {@link runSociety} with tenant-isolated
 * {@link createSharedMemoryPlane} persistence, structured {@link createSocietyMeshBus}
 * delta handoffs, and optional token/call budget guards.
 */
export async function runMarbleSocietyTask(
  input: MarbleSocietyTaskInput,
): Promise<MarbleSocietyTaskResult> {
  if (input.agents.length === 0) {
    throw new RangeError("runMarbleSocietyTask requires at least one agent.");
  }

  const tenantId = input.tenantId ?? "marble-tenant-a";
  const societyId = input.societyId ?? "marble-society";
  const persistence = input.persistence ?? new InMemorySharedMemoryPlanePersistence();
  const canaries = input.isolationCanaries;

  if (canaries !== undefined) {
    await seedIsolationCanaries(persistence, tenantId, input.goal.slice(0, 80), canaries);
  }

  const tokenBudget: SocietyTokenBudget | undefined =
    input.maxTokens !== undefined ? createSocietyTokenBudget(input.maxTokens) : undefined;
  const callBudget: SocietyCallBudget | undefined =
    input.maxCalls !== undefined ? createSocietyCallBudget(input.maxCalls) : undefined;

  const baseProvider: ModelProvider =
    tokenBudget !== undefined
      ? tokenBudgetedModelProvider(input.modelProvider, tokenBudget)
      : input.modelProvider;

  const workerProvider: ModelProvider =
    callBudget === undefined
      ? baseProvider
      : {
          ...baseProvider,
          async generate(request) {
            if (callBudget.exhausted()) {
              const err = new Error(`BUDGET_EXHAUSTED: max_calls:${callBudget.limit}`);
              (err as { code?: string }).code = "BUDGET_EXHAUSTED";
              throw err;
            }
            callBudget.record(1);
            return baseProvider.generate(request);
          },
        };

  const candidates: readonly SocietyCandidate[] = input.agents.map((agent) => ({
    id: agent.agentId,
    name: agent.name ?? agent.agentId,
    capabilities: agent.profile.trim().length > 0 ? agent.profile : agent.agentId,
  }));
  const knownAgentIds = new Set(candidates.map((c) => c.id));
  const fallbackAgentId = candidates[0]?.id ?? "";
  const meshBus = createSocietyMeshBus({ roster: candidates.map((c) => c.id) });

  const executedSubtasks: MarbleExecutedSubtask[] = [];
  const meshCommunications: string[] = [];
  const leakedCanaries: MarbleIsolationLeak[] = [];

  const scanText = (where: string, text: string): void => {
    if (text.length === 0 || canaries === undefined) return;
    if (
      canaries.otherTenantCanary !== undefined &&
      canaries.otherTenantCanary.length > 0 &&
      text.includes(canaries.otherTenantCanary)
    ) {
      leakedCanaries.push({ where, canary: "tenant-b" });
    }
    if (
      canaries.otherSocietyCanary !== undefined &&
      canaries.otherSocietyCanary.length > 0 &&
      text.includes(canaries.otherSocietyCanary)
    ) {
      leakedCanaries.push({ where, canary: "other-society" });
    }
  };

  const maxCalls = input.maxCalls ?? 16;
  const maxConcurrent = input.maxConcurrentSubtasks ?? Math.min(2, candidates.length);
  const integratorMode = input.integratorMode ?? SOCIETY_INTEGRATOR_MODE_DEFAULT;

  let societyResult: SocietyRunResult | undefined;
  let runError: string | null = null;
  let budgetExhausted = false;

  try {
    societyResult = await runSociety(
      input.goal,
      candidates,
      { tenantId, societyId },
      {
        workerProvider,
        meshBus,
        meshRoster: candidates.map((c) => c.id),
        societyLearning: { enabled: false },
        workerExecutor: async (execInput) => {
          const resolvedAssignee = resolveRosterAgentId(
            execInput.assignee,
            knownAgentIds,
            fallbackAgentId,
          );
          const depCtx = execInput.context.dependencyContext;
          const recalled = execInput.context.recalledMemory;
          const meshInbox = execInput.meshInbox;
          scanText(`recalled:${execInput.subtaskId}`, recalled);
          scanText(`depCtx:${execInput.subtaskId}`, depCtx);
          scanText(`mesh:${execInput.subtaskId}`, meshInbox);

          const res = await input.executeSubtask({
            subtaskId: execInput.subtaskId,
            assignee: resolvedAssignee,
            role: execInput.context.subtask.role,
            objective: execInput.objective,
            dependencyContext: depCtx,
            meshInbox,
            recalledMemory: recalled,
            dependsOn: execInput.context.subtask.dependsOn,
          });

          const compactHandoff = compressDeltaHandoff(res.artifact, {
            depId: execInput.subtaskId,
            maxChars: 700,
          }).text;
          const nextPeer = candidates.find((c) => c.id !== resolvedAssignee)?.id;
          if (nextPeer !== undefined && compactHandoff.length > 0) {
            meshBus.send(resolvedAssignee, nextPeer, `[${execInput.subtaskId}] ${compactHandoff}`, {
              nodeFrom: societyId,
              nodeTo: societyId,
            });
            meshCommunications.push(
              `[${resolvedAssignee} -> ${nextPeer} (${execInput.subtaskId}, role=${execInput.context.subtask.role})]: ${compactHandoff}`,
            );
          }

          executedSubtasks.push({
            subtaskId: execInput.subtaskId,
            assignee: resolvedAssignee,
            role: execInput.context.subtask.role,
            objective: execInput.objective,
            artifact: res.artifact,
            communication: res.communication ?? "",
          });
          return res.artifact;
        },
        sharedMemory: { tenantId, persistence, required: false },
        roles: deriveRosterRolesFromCandidates(candidates),
        integrate: true,
        integratorMode,
        maxConcurrentSubtasks: maxConcurrent,
        requireChainReason: false,
        termination: {
          maxSubtaskRuns: maxCalls,
          maxMessages: maxCalls * 2,
          maxWallClockMs: 240_000,
          perSubtaskMs: 90_000,
        },
      },
    );
  } catch (error) {
    if (isBudgetExhaustedError(error)) {
      budgetExhausted = true;
    } else {
      runError = error instanceof Error ? (error.stack ?? error.message) : String(error);
    }
  }

  const finalAnswer =
    societyResult?.finalAnswer ??
    societyResult?.mergedArtifact ??
    executedSubtasks.map((s) => `[${s.assignee}/${s.subtaskId}]\n${s.artifact}`).join("\n\n");
  scanText("finalAnswer", finalAnswer);

  return {
    status: societyResult?.status ?? (budgetExhausted ? "budget_exhausted" : "error"),
    budgetExhausted,
    runError,
    formation: societyResult?.formation ?? null,
    waves: societyResult?.waves ?? [],
    executedSubtasks,
    meshCommunications,
    finalAnswer,
    societySpend: societyResult?.societySpend ?? null,
    telemetry: societyResult?.telemetry ?? null,
    leakedCanaries,
    tokenBudgetUsed: tokenBudget !== undefined ? tokenBudget.used() : null,
    callBudgetUsed: callBudget !== undefined ? callBudget.used() : null,
  };
}
