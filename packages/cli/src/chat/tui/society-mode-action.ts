export type TuiSocietyModeReceiptMode = "on" | "off" | "auto" | "elastic";
export type TuiSocietyRoutingReceiptMode = "ON" | "OFF" | "AUTO" | "ELASTIC";

export interface TuiSocietyRoutingReceiptInput {
  readonly mode: TuiSocietyRoutingReceiptMode;
  readonly depth?: number;
  readonly maxAgents?: number;
  readonly addressee?: string;
  /** Shown only when the opt-in member copies are on. */
  readonly memberCopies?: boolean;
}

export function renderSocietyModeSetReceipt(mode: TuiSocietyModeReceiptMode): string {
  const summary = societyModeSummary(mode);
  const toggleHint = mode === "off"
    ? "Enable with /society-mode on | elastic | auto"
    : "Turn off with /society-mode off  ·  Configure: /society-config";
  return [
    `society mode -> ${summary.mode}`,
    `  ${summary.liveLane}`,
    `  ${toggleHint}`,
    "  Note: multi-agent tool runs require a tool-capable backend (/login or omega code-worker).",
  ].join("\n");
}

export function renderSocietyConfigInspect(input: TuiSocietyRoutingReceiptInput): string {
  return [
    "society config",
    `  routing: ${societyRoutingDescription(input.mode)}${input.addressee !== undefined ? ` | talking to ${input.addressee}` : ""}`,
    `  depth: ${input.depth ?? "engine default"}${input.depth !== undefined ? " recursion levels" : ""}`,
    `  agents: ${input.maxAgents !== undefined ? `up to ${input.maxAgents}` : "engine default"}`,
    ...(input.memberCopies === true ? ["  member copies: on (members work in their own copies; one approval card before the workspace changes)"] : []),
    "  change: /society-config depth <0-4> · /society-config agents <n> · /society-mode off",
    "  inspect: /agents · /workflow",
  ].join("\n");
}

export function renderSocietyConfigSetReceipt(input: {
  readonly field: "depth" | "agents";
  readonly value: number;
}): string {
  const label = input.field === "depth" ? "society depth" : "society agent budget";
  const value = input.field === "depth"
    ? `${input.value} recursion level${input.value === 1 ? "" : "s"}`
    : `up to ${input.value} agents`;
  return [
    `${label} -> ${value}`,
    "  applies to the next team turn · inspect: /society-config · /agents",
  ].join("\n");
}

function societyModeSummary(mode: TuiSocietyModeReceiptMode): {
  readonly mode: TuiSocietyRoutingReceiptMode;
  readonly liveLane: string;
  readonly fullOrganism: string;
} {
  switch (mode) {
    case "on":
      return {
        mode: "ON",
        liveLane: "Fixed team of specialists collaborates on each turn and merges one answer.",
        fullOrganism: "Use /workflow society for multi-step team plans.",
      };
    case "off":
      return {
        mode: "OFF",
        liveLane: "Single-agent replies unless /workflow selects a team mode.",
        fullOrganism: "Use /workflow elastic or /workflow organism for multi-agent work.",
      };
    case "auto":
      return {
        mode: "AUTO",
        liveLane: "Automatically chooses direct, fixed team, or adaptive team per turn.",
        fullOrganism: "Use /workflow elastic for adaptive team plans.",
      };
    case "elastic":
      return {
        mode: "ELASTIC",
        liveLane: "Adaptive team sized to each task, merging parallel work into one answer.",
        fullOrganism: "Use /workflow elastic for complex multi-step work.",
      };
  }
}

function societyRoutingDescription(mode: TuiSocietyRoutingReceiptMode): string {
  switch (mode) {
    case "ON":
      return "ON fixed society lane";
    case "OFF":
      return "OFF direct lane unless workflow overrides";
    case "AUTO":
      return "AUTO gate decides direct/fixed/elastic per turn";
    case "ELASTIC":
      return "ELASTIC adaptive fork-join lane";
  }
}

/** The receipt of `/society-config member-copies on|off`. */
export function renderSocietyMemberCopiesSetReceipt(on: boolean): string {
  return [
    `society member copies -> ${on ? "on" : "off"}`,
    on
      ? "the next society turn's members change files and run commands in their own copies under .omega/society-copies; each write and command asks for approval, and one card shows the diff before anything reaches the workspace"
      : "society members are read-only; a task that changes files or runs commands is answered by one agent",
    "applies to the next fixed society turn and to society nodes of /task-tree",
    "inspect: /society-config",
  ].join("\n");
}
