import {
  CHAT_WORKFLOW_ROUTE_DISCOVERY_ORDER,
  describeChatWorkflowRouteOverride,
  workflowOverrideSocietyRouting,
  type ChatWorkflowRouteOverride,
} from "../workflow-route-override.js";

/** Plain-English name for each route, so the picker reads for non-engineers (not just the internal token). */
const WORKFLOW_ROUTE_PLAIN_LABELS: Readonly<Record<ChatWorkflowRouteOverride, string>> = {
  auto: "smart default",
  direct: "direct answer",
  organism: "full Omega task tree",
  society: "fixed society",
  elastic: "elastic society",
};

export interface TuiWorkflowModeGuideItem {
  readonly mode: ChatWorkflowRouteOverride;
  readonly command: string;
  readonly label: string;
  readonly useWhen: string;
  readonly runs: string;
  readonly inspect: string;
}

const WORKFLOW_MODE_GUIDE: Readonly<Record<ChatWorkflowRouteOverride, TuiWorkflowModeGuideItem>> = {
  auto: {
    mode: "auto",
    command: "/workflow auto",
    label: "smart default",
    useWhen: "everyday questions and mixed work",
    runs: "answers directly; uses a task plan or team only when asked",
    inspect: "/now · /route last",
  },
  direct: {
    mode: "direct",
    command: "/workflow direct",
    label: "direct answer",
    useWhen: "quick questions or small edits",
    runs: "single coordinator reply with no multi-agent fan-out",
    inspect: "/route last",
  },
  organism: {
    mode: "organism",
    command: "/workflow organism",
    label: "task plan",
    useWhen: "multi-file or multi-step work across lanes",
    runs: "plans steps, delegates to workers, and reviews changes",
    inspect: "/tasks · /route last",
  },
  society: {
    mode: "society",
    command: "/workflow society",
    label: "fixed team",
    useWhen: "review, debate, or multi-perspective synthesis",
    runs: "runs a fixed team of specialists and merges one answer",
    inspect: "/agents · /route last",
  },
  elastic: {
    mode: "elastic",
    command: "/workflow elastic",
    label: "adaptive team",
    useWhen: "large or open-ended work needing parallel workers",
    runs: "sizes the team to the task and merges one answer",
    inspect: "/agents · /route last",
  },
};

export function workflowModeGuideItems(): readonly TuiWorkflowModeGuideItem[] {
  return CHAT_WORKFLOW_ROUTE_DISCOVERY_ORDER.map((mode) => WORKFLOW_MODE_GUIDE[mode]);
}

export function workflowModeOptionsLine(): string {
  return CHAT_WORKFLOW_ROUTE_DISCOVERY_ORDER.map((mode) => `${mode} (${WORKFLOW_ROUTE_PLAIN_LABELS[mode]})`).join(" · ");
}

function workflowModeCurrentLine(current: ChatWorkflowRouteOverride | undefined): string {
  if (current === undefined) {
    return "current: auto (smart default)";
  }
  return `current: ${current} (${WORKFLOW_ROUTE_PLAIN_LABELS[current]})`;
}

function workflowModeGuideLines(selected?: ChatWorkflowRouteOverride): readonly string[] {
  return workflowModeGuideItems().map((item) => {
    const marker = item.mode === selected ? "●" : "·";
    return `${marker} ${item.mode.padEnd(9)} ${item.label.padEnd(15)} ${item.useWhen}`;
  });
}

export function renderWorkflowModeInspect(current: ChatWorkflowRouteOverride | undefined): string {
  return [
    "workflow — how the next task runs",
    `  ${workflowModeCurrentLine(current)}`,
    ...workflowModeGuideLines(current).map((line) => `  ${line}`),
    "  Switch: /workflow <mode>  ·  Inspect: /now · /route last",
    "  Note: multi-agent tool runs require a tool-capable backend (/login or omega code-worker).",
  ].join("\n");
}

export function renderWorkflowModeSetReceipt(mode: ChatWorkflowRouteOverride): string {
  const item = WORKFLOW_MODE_GUIDE[mode];
  return [
    `workflow -> ${describeChatWorkflowRouteOverride(mode)}`,
    `  ${item.label}: ${item.runs}`,
    `  Switch: /workflow <mode>  ·  Reset: /workflow auto`,
  ].join("\n");
}

export function workflowModeUiRoutingState(mode: ChatWorkflowRouteOverride): {
  readonly societyMode: boolean;
  readonly societyAuto: boolean;
} {
  const routing = workflowOverrideSocietyRouting(mode);
  return {
    // The chip reflects an explicit society route; auto (the launch default) has none.
    societyMode: routing.societyModeOn,
    societyAuto: routing.societyAutoMode,
  };
}
