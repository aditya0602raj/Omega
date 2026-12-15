import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Message, RunOutput, ToolResult } from "@omega/core";
import {
  ChatPlanParseError,
  chatPlanPrompt,
  executeChatPlan,
  parseChatPlan,
  renderChatPlanCard,
  renderChatPlanReceipt,
  type ChatPlanExecutorIo,
  type ChatPlanStep,
  type ChatPlanStepConfirm,
  type ChatPlanStepDecision,
  type ChatPlanStepOutcome
} from "../chat-plan.js";
import type { ChatSlashCommand } from "../chat-slash-registry.js";
import type { ChatCommandIo } from "./types.js";
import { contentToText, writeOut } from "./utils.js";
import {
  buildWorkflowCockpitSummary,
  formatWorkflowCockpitSummary,
  type ChatWorkflowCockpitSummary
} from "./workflow-cockpit-summary.js";
import type { ChatWorkflowTurnReceipt } from "./workflow-turn-receipt.js";

const COMMAND_ERROR_PROTOCOL = "omega-chat-command-error/v0";

export interface PlanSlashCommandInput {
  readonly io: ChatCommandIo;
  readonly json: boolean;
  readonly getHistory: () => Message[];
  readonly runModel: (input: string, history: readonly Message[]) => Promise<RunOutput>;
  readonly confirmStep: (request: ChatPlanStepConfirm, json: boolean) => Promise<ChatPlanStepDecision>;
  readonly persistTranscript: (history: Message[]) => Promise<void>;
  readonly getLastWorkflowReceipt?: () => ChatWorkflowTurnReceipt | undefined;
  /** The running command's stop signal (the TUI's Esc); the executor quits the plan when it fires. */
  readonly getSignal?: () => AbortSignal | undefined;
  /** Workspace root where editable plan files (`.omega/plans/<id>.md`) are persisted. */
  readonly workspaceRoot?: string;
  /** Optional editor launcher override (used by `/plan edit` before approval; defaults to `$VISUAL`/`$EDITOR`). */
  readonly openInEditor?: (filePath: string) => Promise<void> | void;
}

export type PlanEffort = "low" | "medium" | "high";

interface ParsedPlanCommand {
  readonly json: boolean;
  readonly goal: string;
  readonly subcommand?: "show" | "edit" | "resume";
  readonly planId?: string;
  readonly effort?: PlanEffort;
  readonly planningModel?: string;
  readonly draftOnly: boolean;
}

export function createPlanSlashCommand<Ctx>(
  input: PlanSlashCommandInput
): ChatSlashCommand<Ctx> {
  return {
    name: "/plan",
    summary: "typed, reviewable plan \u2014 /plan <goal>; runs step-by-step with a per-step approval gate",
    acceptsArgs: true,
    source: "builtin",
    run: async (line) => {
      const parsed = parsePlanCommand(input, line);
      if (parsed.subcommand === "show" || parsed.subcommand === "edit" || parsed.subcommand === "resume") {
        await handlePlanFileSubcommand(input, parsed);
        return;
      }
      if (parsed.goal.length === 0) {
        writeOut(input.io, formatPlanMissingArgumentError(line, parsed));
        return;
      }
      await runPlanCommand(input, parsed.goal, parsed.json, {
        ...(parsed.effort !== undefined ? { effort: parsed.effort } : {}),
        ...(parsed.planningModel !== undefined ? { planningModel: parsed.planningModel } : {}),
        draftOnly: parsed.draftOnly
      });
    }
  };
}

export async function runPlanCommand(
  input: PlanSlashCommandInput,
  goal: string,
  planJson: boolean,
  options: { readonly effort?: PlanEffort; readonly planningModel?: string; readonly draftOnly?: boolean } = {}
): Promise<void> {
  const workflow = planWorkflowCockpit(input);
  if (!planJson) {
    writeOut(input.io, `\n  drafting a plan for: ${goal}\u2026\n`);
    if (workflow !== undefined) {
      writeOut(input.io, planWorkflowLine(workflow));
    }
  }

  let planText: string;
  try {
    const planRun = await input.runModel(workflowAwarePlanPrompt(goal, workflow, options.effort, options.planningModel), input.getHistory());
    planText = contentToText(planRun.content);
  } catch (error) {
    const detail = (error instanceof Error ? error.message : String(error)).slice(0, 160);
    writeOut(
      input.io,
      planJson
        ? `${JSON.stringify({ plan: "error", goal, error: detail, ...(workflow !== undefined ? { workflow } : {}) })}\n`
        : `\n  \u26a0 could not draft a plan: ${detail}\n${workflow !== undefined ? planWorkflowLine(workflow) : "\n"}`
    );
    return;
  }

  let plan;
  try {
    plan = parseChatPlan(planText, goal);
  } catch (error) {
    if (error instanceof ChatPlanParseError) {
      writeOut(
        input.io,
        planJson
          ? `${JSON.stringify({ plan: "unparseable", goal, error: error.message, ...(workflow !== undefined ? { workflow } : {}) })}\n`
          : `\n  \u26a0 I couldn't turn that into a runnable plan (${error.message}). Nothing was run.\n${workflow !== undefined ? planWorkflowLine(workflow) : "\n"}`
      );
      return;
    }
    throw error;
  }

  const savedPlan = input.workspaceRoot !== undefined
    ? savePlanMarkdownFile(input.workspaceRoot, plan, { ...(options.effort !== undefined ? { effort: options.effort } : {}), ...(options.planningModel !== undefined ? { planningModel: options.planningModel } : {}) })
    : undefined;

  // Persist the complete plan (goal, steps, previews, rollback) in the conversation transcript so
  // /history, /export, and --continue never lose the plan body.
  const planTranscriptRecord = formatPlanMarkdown(plan, {
    ...(savedPlan !== undefined ? { id: savedPlan.id } : {}),
    ...(options.effort !== undefined ? { effort: options.effort } : {}),
    ...(options.planningModel !== undefined ? { planningModel: options.planningModel } : {})
  });
  const history = input.getHistory();
  history.push(
    { role: "user", content: `/plan ${goal}` },
    { role: "assistant", content: planTranscriptRecord }
  );
  await input.persistTranscript(history);

  if (planJson) {
    writeOut(
      input.io,
      `${JSON.stringify({
        plan: {
          kind: plan.kind,
          goal: plan.goal,
          ...(plan.summary !== undefined ? { summary: plan.summary } : {}),
          steps: plan.steps,
          ...(options.effort !== undefined ? { effort: options.effort } : {}),
          ...(options.planningModel !== undefined ? { planningModel: options.planningModel } : {}),
          ...(savedPlan !== undefined ? { id: savedPlan.id, file: savedPlan.relativePath } : {}),
          ...(workflow !== undefined ? { workflow } : {})
        }
      })}\n`
    );
  } else {
    writeOut(input.io, renderChatPlanCard(plan));
    if (savedPlan !== undefined) {
      writeOut(input.io, `  Saved editable plan: ${savedPlan.relativePath} (/plan edit ${savedPlan.id} · /plan show ${savedPlan.id})\n`);
    }
  }
  if (options.draftOnly === true) {
    return;
  }

  const runPlanStep = async (step: ChatPlanStep): Promise<ChatPlanStepOutcome | { readonly status: "denied"; readonly detail: string }> => {
    const stepInput = [
      "Execute ONLY this step of the plan, then stop:",
      `Step ${step.id}: ${step.title}`,
      `Intent: ${step.intent}`,
      ...(step.preview !== undefined ? [`Suggested action: ${step.preview}`] : []),
      "Use your tools to perform and verify this step, then report only what you actually observed in one line. Do not claim files were written or commands/tests passed unless a tool call actually succeeded. Do not start later steps."
    ].join("\n");
    const stepRun = await input.runModel(stepInput, input.getHistory());
    const text = contentToText(stepRun.content).trim();
    const outcome = evaluatePlanStepOutcome(stepRun, text);
    const history = input.getHistory();
    history.push(
      { role: "user", content: `[plan step ${step.id}] ${step.title}` },
      { role: "assistant", content: text.length > 0 ? text : outcome.detail }
    );
    const toolResults = Array.isArray((stepRun as { readonly toolResults?: readonly unknown[] }).toolResults)
      ? ((stepRun as { readonly toolResults?: readonly unknown[] }).toolResults ?? [])
      : [];
    const toolDenied = toolResults.some((entry) => {
      if (entry === null || typeof entry !== "object") return false;
      const rec = entry as Record<string, unknown>;
      if (rec["approval"] === "rejected") return true;
      const meta = rec["metadata"] as Record<string, unknown> | undefined;
      if (meta?.["declineCause"] === "denied") return true;
      const err = typeof rec["error"] === "string" ? rec["error"] : "";
      const content = typeof rec["content"] === "string" ? rec["content"] : "";
      const combined = `${err}\n${content}`;
      return /\bDeclined:\s|operator chose deny|not confirmed|did not confirm/iu.test(combined);
    });
    if (toolDenied) {
      const detail = text.length > 0 ? text.split("\n")[0]!.slice(0, 200) : "denied by operator";
      return { status: "denied" as const, detail };
    }
    return outcome;
  };

  const signal = input.getSignal?.();
  const executorIo: ChatPlanExecutorIo = {
    confirm: (request) => input.confirmStep(request, planJson),
    runStep: runPlanStep,
    ...(planJson ? {} : { writeLine: (text: string) => writeOut(input.io, `${text}\n`) }),
    ...(signal !== undefined ? { signal } : {})
  };
  const execution = await executeChatPlan(plan, executorIo);
  await input.persistTranscript(input.getHistory());
  if (planJson) {
    writeOut(input.io, `${JSON.stringify({
      planExecution: {
        goal: execution.goal,
        aborted: execution.aborted,
        steps: execution.steps,
        ...(workflow !== undefined ? { workflow } : {})
      }
    })}\n`);
  } else {
    writeOut(input.io, renderChatPlanReceipt(execution));
    if (workflow !== undefined) {
      writeOut(input.io, planWorkflowLine(workflow));
    }
  }
}

function parsePlanCommand(input: Pick<PlanSlashCommandInput, "json">, line: string): ParsedPlanCommand {
  const rawArgs = line.trim().split(/\s+/).slice(1);
  let json = input.json;
  let effort: PlanEffort | undefined;
  let planningModel: string | undefined;
  let draftOnly = false;
  let start = 0;
  let end = rawArgs.length;
  // Strip control flags from the leading edge only
  while (start < end) {
    const tok = rawArgs[start]!;
    if (tok === "--json") { json = true; start += 1; continue; }
    if (tok === "--draft" || tok === "--no-run") { draftOnly = true; start += 1; continue; }
    if (tok === "--effort" && start + 1 < end && /^(?:low|medium|high)$/i.test(rawArgs[start + 1]!)) {
      effort = rawArgs[start + 1]!.toLowerCase() as PlanEffort;
      start += 2;
      continue;
    }
    if (tok === "--model" && start + 1 < end) {
      planningModel = rawArgs[start + 1]!;
      start += 2;
      continue;
    }
    break;
  }
  // Strip control flags from the trailing edge only (preserving interior literal flags in the goal)
  while (end > start) {
    const tok = rawArgs[end - 1]!;
    if (tok === "--json") { json = true; end -= 1; continue; }
    if (tok === "--draft" || tok === "--no-run") { draftOnly = true; end -= 1; continue; }
    if (end - 2 >= start && rawArgs[end - 2] === "--effort" && /^(?:low|medium|high)$/i.test(tok)) {
      effort = tok.toLowerCase() as PlanEffort;
      end -= 2;
      continue;
    }
    if (end - 2 >= start && rawArgs[end - 2] === "--model") {
      planningModel = tok;
      end -= 2;
      continue;
    }
    break;
  }
  const body = rawArgs.slice(start, end);
  const first = body[0]?.toLowerCase();
  if (first === "show" || first === "edit" || first === "resume") {
    return {
      json,
      goal: "",
      subcommand: first,
      ...(body[1] !== undefined ? { planId: body[1] } : {}),
      ...(effort !== undefined ? { effort } : {}),
      ...(planningModel !== undefined ? { planningModel } : {}),
      draftOnly
    };
  }
  return {
    json,
    goal: body.join(" ").trim(),
    ...(effort !== undefined ? { effort } : {}),
    ...(planningModel !== undefined ? { planningModel } : {}),
    draftOnly
  };
}

export function formatPlanMarkdown(
  plan: { readonly goal: string; readonly summary?: string; readonly steps: readonly ChatPlanStep[] },
  meta: { readonly id?: string; readonly effort?: PlanEffort; readonly planningModel?: string } = {}
): string {
  const lines = [
    `# Plan: ${plan.goal}`,
    ...(meta.id ? [`- id: ${meta.id}`] : []),
    ...(meta.effort ? [`- effort: ${meta.effort}`] : []),
    ...(meta.planningModel ? [`- model: ${meta.planningModel}`] : []),
    ...(plan.summary ? ["", plan.summary] : []),
    "",
    "## Steps"
  ];
  for (const step of plan.steps) {
    lines.push(`${step.id}. **${step.title}** — ${step.intent}`);
    if (step.preview) lines.push(`   - action: ${step.preview}`);
  }
  lines.push("");
  return lines.join("\n");
}

export function parsePlanMarkdown(markdown: string, fallbackId = "plan"): {
  readonly kind: "omega-chat-plan/v0";
  readonly goal: string;
  readonly steps: readonly ChatPlanStep[];
} {
  const lines = markdown.split(/\r?\n/u);
  const heading = lines.find((l) => l.startsWith("# Plan:"))?.slice("# Plan:".length).trim() || fallbackId;
  const steps: ChatPlanStep[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const m = /^(\d+)\.\s+\*\*(.+?)\*\*(?:\s+[—-]\s+(.*))?$/u.exec(line.trim());
    if (m) {
      const nextLine = lines[i + 1]?.trim() ?? "";
      const previewMatch = /^-\s+action:\s+(.*)$/u.exec(nextLine);
      steps.push({
        id: Number(m[1]),
        title: m[2]!.trim(),
        intent: (m[3] ?? m[2]!).trim(),
        risk: "low",
        reversible: true,
        reversibility: "reversible",
        ...(previewMatch ? { preview: previewMatch[1]!.trim() } : {})
      });
    }
  }
  return { kind: "omega-chat-plan/v0", goal: heading, steps };
}

function savePlanMarkdownFile(
  workspaceRoot: string,
  plan: { readonly goal: string; readonly summary?: string; readonly steps: readonly ChatPlanStep[] },
  meta: { readonly effort?: PlanEffort; readonly planningModel?: string }
): { readonly id: string; readonly filePath: string; readonly relativePath: string } {
  const plansDir = path.join(workspaceRoot, ".omega", "plans");
  mkdirSync(plansDir, { recursive: true });
  const slug = plan.goal.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").substring(0, 32) || "plan";
  const id = `${slug}-${randomUUID().slice(0, 8)}`;
  const filePath = path.join(plansDir, `${id}.md`);
  writeFileSync(filePath, formatPlanMarkdown(plan, { id, ...meta }), "utf8");
  writeFileSync(path.join(plansDir, "latest.txt"), id, "utf8");
  return { id, filePath, relativePath: path.join(".omega", "plans", `${id}.md`) };
}

function resolveSavedPlanFile(workspaceRoot: string, requestedId?: string): { readonly id: string; readonly filePath: string; readonly relativePath: string } | undefined {
  const plansDir = path.join(workspaceRoot, ".omega", "plans");
  const id = requestedId ?? (existsSync(path.join(plansDir, "latest.txt")) ? readFileSync(path.join(plansDir, "latest.txt"), "utf8").trim() : undefined);
  if (!id) return undefined;
  const safeId = path.basename(id).replace(/\.md$/i, "");
  const filePath = path.join(plansDir, `${safeId}.md`);
  if (!existsSync(filePath)) return undefined;
  return { id: safeId, filePath, relativePath: path.join(".omega", "plans", `${safeId}.md`) };
}

async function handlePlanFileSubcommand(input: PlanSlashCommandInput, parsed: ParsedPlanCommand): Promise<void> {
  if (!input.workspaceRoot) {
    writeOut(input.io, parsed.json ? `${JSON.stringify({ planFile: { ok: false, error: "no_workspace" } })}\n` : "\n  Plan file storage is unavailable in this session.\n");
    return;
  }
  const found = resolveSavedPlanFile(input.workspaceRoot, parsed.planId);
  if (!found) {
    writeOut(input.io, parsed.json ? `${JSON.stringify({ planFile: { ok: false, error: "not_found" } })}\n` : "\n  No saved plan found under .omega/plans/. Create one with /plan <goal>.\n");
    return;
  }
  if (parsed.subcommand === "show") {
    const content = readFileSync(found.filePath, "utf8");
    const parsedPlan = parsePlanMarkdown(content, found.id);
    writeOut(input.io, parsed.json
      ? `${JSON.stringify({ planFile: { ok: true, id: found.id, file: found.relativePath, plan: parsedPlan, content } })}\n`
      : `\n  Plan file: ${found.relativePath}\n\n${content}\n`);
    return;
  }
  if (parsed.subcommand === "edit") {
    if (input.openInEditor) {
      await input.openInEditor(found.filePath);
    } else {
      const editor = process.env.VISUAL || process.env.EDITOR || "vi";
      spawnSync(editor, [found.filePath], { stdio: "inherit" });
    }
    const editedContent = readFileSync(found.filePath, "utf8");
    const reloaded = parsePlanMarkdown(editedContent, found.id);
    writeOut(input.io, parsed.json
      ? `${JSON.stringify({ planFile: { ok: true, action: "edited", id: found.id, file: found.relativePath, steps: reloaded.steps } })}\n`
      : `\n  Reloaded edited plan ${found.relativePath} (${reloaded.steps.length} step(s)). Run /plan resume ${found.id} to execute.\n`);
    return;
  }
  if (parsed.subcommand === "resume") {
    const content = readFileSync(found.filePath, "utf8");
    const reloaded = parsePlanMarkdown(content, found.id);
    if (reloaded.steps.length === 0) {
      writeOut(input.io, parsed.json ? `${JSON.stringify({ planFile: { ok: false, error: "empty_plan" } })}\n` : `\n  Plan ${found.relativePath} has no runnable steps.\n`);
      return;
    }
    const runPlanStep = async (step: ChatPlanStep): Promise<string> => {
      const stepRun = await input.runModel(`Execute ONLY step ${step.id} (${step.title}): ${step.intent}`, input.getHistory());
      const text = contentToText(stepRun.content).trim();
      const history = input.getHistory();
      history.push({ role: "user", content: `[plan step ${step.id}] ${step.title}` }, { role: "assistant", content: text });
      return text.length > 0 ? text.split("\n")[0]!.slice(0, 200) : "done";
    };
    const execution = await executeChatPlan(reloaded, {
      confirm: (request) => input.confirmStep(request, parsed.json),
      runStep: runPlanStep,
      ...(parsed.json ? {} : { writeLine: (text: string) => writeOut(input.io, `${text}\n`) })
    });
    await input.persistTranscript(input.getHistory());
    writeOut(input.io, parsed.json
      ? `${JSON.stringify({ planExecution: { id: found.id, file: found.relativePath, goal: execution.goal, aborted: execution.aborted, steps: execution.steps } })}\n`
      : renderChatPlanReceipt(execution));
  }
}

function parseJsonControlArgs(args: readonly string[]): { readonly json: boolean; readonly bodyArgs: readonly string[] } {
  let start = 0;
  let end = args.length;
  let json = false;
  while (start < end && args[start] === "--json") {
    json = true;
    start += 1;
  }
  while (end > start && args[end - 1] === "--json") {
    json = true;
    end -= 1;
  }
  return { json, bodyArgs: args.slice(start, end) };
}

function formatPlanMissingArgumentError(line: string, parsed: ParsedPlanCommand): string {
  const input = line.trim();
  const args = input.split(/\s+/).slice(1).join(" ");
  const valid = ["/plan <goal>", "/plan <goal> --json"];
  const examples = ["/plan rename the retry budget across the chat module --json"];
  if (parsed.json) {
    return `${JSON.stringify({
      commandError: {
        protocol: COMMAND_ERROR_PROTOCOL,
        input,
        token: "/plan",
        reason: "missing-arguments",
        ...(args.length > 0 ? { args } : {}),
        detail: "missing plan goal",
        valid,
        examples,
        next: {
          help: "/help plan",
          commandsJson: "/commands plan --json"
        }
      }
    })}\n`;
  }
  return [
    "",
    "  Command not run: /plan missing plan goal.",
    args.length > 0 ? `  Arguments: ${args}` : "  Arguments: none",
    `  Valid: ${valid.join(" | ")}`,
    `  Try: ${examples[0]}`,
    "  Search: /help plan",
    ""
  ].join("\n");
}

function planWorkflowCockpit(input: PlanSlashCommandInput): ChatWorkflowCockpitSummary | undefined {
  const receipt = input.getLastWorkflowReceipt?.();
  return receipt !== undefined ? buildWorkflowCockpitSummary(receipt) : undefined;
}

function workflowAwarePlanPrompt(
  goal: string,
  workflow: ChatWorkflowCockpitSummary | undefined,
  effort?: PlanEffort,
  planningModel?: string
): string {
  const effortNote = effort ? `\nPlanning effort: ${effort}${planningModel ? ` (planning model: ${planningModel})` : ""}.` : planningModel ? `\nPlanning model: ${planningModel}.` : "";
  const base = `${chatPlanPrompt(goal)}${effortNote}`;
  if (workflow === undefined) {
    return base;
  }
  return [
    base,
    "",
    "Current Omega workflow evidence:",
    `- ${formatWorkflowCockpitSummary(workflow)}`,
    "Use this evidence when choosing the plan shape. If it shows a dirty preflight blocker, include the inspection or repair work before claiming readiness."
  ].join("\n");
}

function planWorkflowLine(workflow: ChatWorkflowCockpitSummary): string {
  return `  workflow: ${formatWorkflowCockpitSummary(workflow)}\n`;
}

function inspectToolResultFailure(result: ToolResult): string | undefined {
  if (!result.ok) {
    const reason = typeof result.error === "string" && result.error.trim().length > 0
      ? result.error.trim()
      : "failed";
    return `${result.name}: ${reason}`;
  }
  const content = result.content;
  if (content !== null && typeof content === "object" && !Array.isArray(content)) {
    const record = content as Record<string, unknown>;
    if (Object.hasOwn(record, "timedOut") && record["timedOut"] === true) {
      return `${result.name}: timed out`;
    }
    if (Object.hasOwn(record, "exitCode") && typeof record["exitCode"] === "number" && record["exitCode"] !== 0) {
      return `${result.name}: exited with code ${record["exitCode"]}`;
    }
    if (Object.hasOwn(record, "ok") && record["ok"] === false) {
      const errorText = Object.hasOwn(record, "error") && typeof record["error"] === "string" && record["error"].trim().length > 0
        ? record["error"].trim()
        : "failed";
      return `${result.name}: ${errorText}`;
    }
    if (Object.hasOwn(record, "error") && typeof record["error"] === "string" && record["error"].trim().length > 0) {
      return `${result.name}: ${record["error"].trim()}`;
    }
  }
  return undefined;
}

function evaluatePlanStepOutcome(stepRun: RunOutput, text: string): ChatPlanStepOutcome {
  const firstLine = text.length > 0 ? text.split("\n")[0]!.trim().slice(0, 200) : "";
  const toolResults = Array.isArray(stepRun.toolResults) ? stepRun.toolResults : [];
  let failedToolCalls = 0;
  const unresolvedFailures = new Map<string, string>();
  for (const result of toolResults) {
    const failure = inspectToolResultFailure(result);
    if (failure !== undefined) {
      failedToolCalls += 1;
      unresolvedFailures.set(result.name, failure);
    } else {
      unresolvedFailures.delete(result.name);
    }
  }
  if (Object.hasOwn(stepRun, "decline") && stepRun.decline !== undefined) {
    return {
      status: "failed",
      detail: firstLine.length > 0 ? firstLine : "step declined",
      toolCalls: toolResults.length,
      failedToolCalls
    };
  }
  if (unresolvedFailures.size > 0) {
    const reasons = [...unresolvedFailures.values()].join("; ");
    const combined = firstLine.length > 0 ? `${reasons} — ${firstLine}` : reasons;
    return {
      status: "failed",
      detail: combined.slice(0, 200),
      toolCalls: toolResults.length,
      failedToolCalls
    };
  }
  if (toolResults.length === 0) {
    if (firstLine.length === 0) {
      return {
        status: "failed",
        detail: "no tools ran and model returned no output",
        toolCalls: 0,
        failedToolCalls: 0
      };
    }
    return {
      status: "unverified",
      detail: `no tools ran — ${firstLine}`,
      toolCalls: 0,
      failedToolCalls: 0
    };
  }
  if (Object.hasOwn(stepRun, "stopReason") && stepRun.stopReason !== undefined) {
    const detail = firstLine.length > 0
      ? `stopped early (${stepRun.stopReason}) — ${firstLine}`
      : `stopped early (${stepRun.stopReason})`;
    return {
      status: "unverified",
      detail,
      toolCalls: toolResults.length,
      failedToolCalls
    };
  }
  return {
    status: "ran",
    detail: firstLine.length > 0 ? firstLine : `${toolResults.length} tool call${toolResults.length === 1 ? "" : "s"} succeeded`,
    toolCalls: toolResults.length,
    failedToolCalls
  };
}
