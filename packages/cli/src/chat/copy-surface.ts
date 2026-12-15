import { slashToken, type ChatSlashCommand } from "../chat-slash-registry.js";
import {
  clipboardDeliveryLanded,
  deliverClipboardText,
  describeClipboardDelivery,
  type ClipboardDelivery
} from "./clipboard-delivery.js";
import type { ChatMessagingHandoffPath } from "./connection-surface.js";
import {
  buildWorkflowCockpitSummary,
  formatWorkflowCockpitSummary,
  type ChatWorkflowCockpitSummary
} from "./workflow-cockpit-summary.js";
import type { ChatWorkflowTurnReceipt } from "./workflow-turn-receipt.js";
import type { ChatCommandIo } from "./types.js";
import { writeOut } from "./utils.js";

const COPY_PROTOCOL = "omega-chat-copy/v0";

type CopyReceiptStatus = "copied" | "empty" | "fallback-ready" | "failed";

export interface ChatCopyReleasePackageSequenceReference {
  readonly protocol: "omega-chat-m1-release-package-sequence/v0";
  readonly command: "/release package --json";
  readonly path: "releasePackage.finalSequence";
  readonly commands: readonly [
    "/release run --json",
    "/release evidence --json",
    "/release package --json",
    "/release package-proof --json",
    "/release package-evidence --json",
    "/copy-context --json",
    "/handoff --json",
    "/sessions --json",
    "/channels --json",
    "/notifications --json"
  ];
  readonly afterRunProofCommand: "/release package --json";
  readonly runnerDisposition: "after-run-proof";
}

export interface CopySlashCommandInput {
  readonly io: ChatCommandIo;
  readonly json: boolean;
  readonly getText: (ordinal: number) => string;
  readonly getLastWorkflowReceipt?: () => ChatWorkflowTurnReceipt | undefined;
}

export interface CopyCommandInput {
  readonly io: ChatCommandIo;
  readonly json: boolean;
  readonly text: string;
  readonly label?: string;
  readonly emptyReason?: string;
  readonly target?: "assistant_reply" | "context" | "code_block";
  readonly command?: string;
  readonly sourceCommand?: string;
  readonly next?: readonly string[];
  readonly ordinal?: number;
  readonly releasePackageSequence?: ChatCopyReleasePackageSequenceReference;
  readonly messagingHandoff?: ChatMessagingHandoffPath;
  readonly workflow?: ChatWorkflowCockpitSummary;
  readonly includeFallbackTextInJson?: boolean;
}

export function createCopySlashCommand<Ctx>(input: CopySlashCommandInput): ChatSlashCommand<Ctx> {
  return {
    name: "/copy",
    summary: "copy the latest or Nth-latest assistant reply",
    acceptsArgs: true,
    source: "builtin",
    match: (line) => slashToken(line) === "/copy",
    run: async (line) => {
      const parsed = parseCopyArgs(line, input.json);
      if (!parsed.ok) {
        writeOut(input.io, formatCopyArgumentError(line, parsed.args, parsed.json));
        return;
      }
      const workflow = copyWorkflow(input);
      if (parsed.mode === "code_list") {
        const blocks = extractFencedCodeBlocks(input.getText(1));
        if (parsed.json) {
          writeOut(input.io, `${JSON.stringify({ copyBlocks: { ok: blocks.length > 0, count: blocks.length, blocks: blocks.map((b) => ({ index: b.index, language: b.language, lines: b.lines, chars: b.code.length })) } })}\n`);
          return;
        }
        if (blocks.length === 0) {
          writeOut(input.io, "\n  No fenced code blocks found in the latest assistant reply.\n");
          return;
        }
        writeOut(input.io, `\n  Code blocks in latest reply (${blocks.length}):\n` +
          blocks.map((b) => `    #${b.index}  [${b.language || "text"}] ${b.lines} line(s) — /copy code ${b.index}`).join("\n") + "\n");
        return;
      }
      if (parsed.mode === "code") {
        const blocks = extractFencedCodeBlocks(input.getText(1));
        const chosen = blocks[parsed.blockIndex - 1];
        await handleCopyCommand({
          io: input.io,
          json: parsed.json,
          text: chosen?.code ?? "",
          label: `code block #${parsed.blockIndex}${chosen?.language ? ` (${chosen.language})` : ""} from latest reply`,
          emptyReason: blocks.length === 0 ? "no_code_block" : "code_block_out_of_range",
          target: "code_block",
          command: `/copy code ${parsed.blockIndex} --json`,
          ordinal: parsed.blockIndex,
          ...(workflow !== undefined ? { workflow } : {})
        });
        return;
      }
      const ordinal = parsed.ordinal;
      await handleCopyCommand({
        io: input.io,
        json: parsed.json,
        text: input.getText(ordinal),
        label: formatCopyLabel(ordinal),
        emptyReason: "no_assistant_reply",
        target: "assistant_reply",
        command: ordinal === 1 ? "/copy --json" : `/copy ${ordinal} --json`,
        ordinal,
        ...(workflow !== undefined ? { workflow } : {})
      });
    }
  };
}

export async function handleCopyCommand(input: CopyCommandInput): Promise<void> {
  const label = input.label ?? "latest assistant reply";
  const emptyReason = input.emptyReason ?? "no_assistant_reply";
  const target = input.target ?? "assistant_reply";
  const metadata = {
    ...(input.command !== undefined ? { command: input.command } : {}),
    ...(input.sourceCommand !== undefined ? { sourceCommand: input.sourceCommand } : {}),
    ...(input.next !== undefined ? { next: input.next } : {}),
    ...(input.ordinal !== undefined ? { ordinal: input.ordinal } : {}),
    ...(input.releasePackageSequence !== undefined ? { releasePackageSequence: input.releasePackageSequence } : {}),
    ...(input.messagingHandoff !== undefined ? { messagingHandoff: input.messagingHandoff } : {}),
    ...(input.workflow !== undefined ? { workflow: input.workflow } : {})
  };
  if (input.text.length === 0) {
    writeOut(input.io, formatCopyReceipt({
      json: input.json,
      ok: false,
      status: "empty",
      target,
      reason: emptyReason,
      label,
      ...metadata
    }));
    return;
  }
  // OMEGA-QA-043 — this surface emits the SSH/tmux-safe OSC-52 escape and must then report that
  // route honestly. It deliberately does NOT spawn the OS clipboard bridges: `/copy-context --json`
  // is a scripting path whose contract is to carry the text in `fallbackText`, and spawning
  // pbcopy/xclip from here would both change what the command does and write to a real clipboard
  // during tests. Sharing the PROBE, not the side effects, is what stops the two from disagreeing.
  const delivery: ClipboardDelivery = input.json !== true && input.io.isTty === true
    ? emitOsc52Only(input.io, input.text)
    : "none";
  if (input.io.copyText !== undefined) {
    try {
      await input.io.copyText(input.text);
      writeOut(input.io, formatCopyReceipt({
        json: input.json,
        ok: true,
        status: "copied",
        target,
        chars: input.text.length,
        label,
        ...metadata
      }));
      return;
    } catch (error) {
      const detail = (error instanceof Error ? error.message : String(error)).slice(0, 100);
      writeOut(input.io, formatCopyReceipt({
        json: input.json,
        ok: false,
        status: input.includeFallbackTextInJson === true ? "fallback-ready" : "failed",
        target,
        reason: detail,
        label,
        fallbackText: input.text,
        fallbackTextInJson: input.includeFallbackTextInJson === true,
        ...metadata
      }));
      return;
    }
  }
  // Only OSC-52 can have carried it here, and only when it was actually emitted. Saying
  // "Clipboard bridge unavailable" right after emitting it is the contradiction this fixes.
  if (clipboardDeliveryLanded(delivery)) {
    writeOut(input.io, formatCopyReceipt({
      json: input.json,
      ok: true,
      status: "copied",
      target,
      chars: input.text.length,
      label,
      delivery,
      ...metadata
    }));
    return;
  }
  writeOut(input.io, formatCopyReceipt({
    json: input.json,
    ok: false,
    status: input.includeFallbackTextInJson === true ? "fallback-ready" : "failed",
    target,
    reason: "clipboard_unavailable",
    chars: input.text.length,
    label,
    delivery,
    fallbackText: input.text,
    fallbackTextInJson: input.includeFallbackTextInJson === true,
    ...metadata
  }));
}

/**
 * Emit the OSC-52 set-clipboard escape and report whether it actually went out. Uses the shared
 * module's sequence builder (and its size cap) so both copy surfaces agree on when OSC-52 applies.
 */
function emitOsc52Only(io: ChatCommandIo, text: string): ClipboardDelivery {
  try {
    return deliverClipboardText(text, {
      spawn: (() => ({ status: 1, error: new Error("bridges not used by this surface") })) as never,
      writeEscape: (sequence: string) => { writeOut(io, sequence); }
    });
  } catch {
    // Fail-soft: OSC 52 is best-effort; the fallback path below still carries the text.
    return "none";
  }
}

function formatCopyReceipt(input: {
  readonly json: boolean;
  readonly ok: boolean;
  readonly status: CopyReceiptStatus;
  readonly target: "assistant_reply" | "context" | "code_block";
  readonly label: string;
  readonly chars?: number;
  readonly reason?: string;
  readonly fallbackText?: string;
  readonly fallbackTextInJson?: boolean;
  readonly command?: string;
  readonly sourceCommand?: string;
  readonly next?: readonly string[];
  readonly ordinal?: number;
  readonly releasePackageSequence?: ChatCopyReleasePackageSequenceReference;
  readonly messagingHandoff?: ChatMessagingHandoffPath;
  readonly workflow?: ChatWorkflowCockpitSummary;
  /** Which route carried the text — the receipt may claim no more than this (OMEGA-QA-043). */
  readonly delivery?: ClipboardDelivery;
}): string {
  if (input.json) {
    return `${JSON.stringify({
      copy: {
        protocol: COPY_PROTOCOL,
        ...(input.delivery !== undefined ? { delivery: input.delivery } : {}),
        ...(input.command !== undefined ? { command: input.command } : {}),
        ok: input.ok,
        status: input.status,
        target: input.target,
        ...(input.chars !== undefined ? { chars: input.chars } : {}),
        ...(input.reason !== undefined ? { reason: input.reason } : {}),
        ...(input.fallbackTextInJson === true && input.fallbackText !== undefined
          ? { fallbackText: input.fallbackText, fallbackTextChars: input.fallbackText.length }
          : {}),
        ...(input.sourceCommand !== undefined ? { sourceCommand: input.sourceCommand } : {}),
        ...(input.next !== undefined ? { next: input.next } : {}),
        ...(input.ordinal !== undefined ? { ordinal: input.ordinal } : {}),
        ...(input.releasePackageSequence !== undefined ? { releasePackageSequence: input.releasePackageSequence } : {}),
        ...(input.messagingHandoff !== undefined ? { messagingHandoff: input.messagingHandoff } : {}),
        ...(input.workflow !== undefined ? { workflow: input.workflow } : {}),
        copiedToClipboard: input.ok,
        fallbackReady: input.status === "fallback-ready",
        modelTurn: false
      }
    })}\n`;
  }
  const messaging = formatCopyMessagingHandoff(input.messagingHandoff);
  const workflow = input.workflow !== undefined
    ? `\n  Workflow: ${formatWorkflowCockpitSummary(input.workflow)}`
    : "";
  if (input.ok) {
    // Name the route only when it is not the plain OS clipboard, so the common case stays short.
    const how = input.delivery === "osc52" ? ` — ${describeClipboardDelivery(input.delivery)}` : "";
    return `\n  Copied ${input.label} (${input.chars ?? 0} chars)${how}.${workflow}${messaging}\n`;
  }
  if (input.reason === "clipboard_unavailable" && input.fallbackText !== undefined) {
    return `\n  ${describeClipboardDelivery("none")}. ${input.label}:${workflow}${messaging}\n\n${input.fallbackText}\n`;
  }
  if (input.reason === "no_assistant_reply" || input.reason === "no_context") {
    return `\n  Nothing to copy yet (${input.label} is empty).${workflow}\n`;
  }
  return `\n  Could not copy to clipboard: ${input.reason ?? "unknown"}${workflow}${messaging}\n`;
}

function formatCopyMessagingHandoff(messagingHandoff: ChatMessagingHandoffPath | undefined): string {
  return messagingHandoff === undefined
    ? ""
    : `\n  Messaging handoff: ${messagingHandoff.path.join(" -> ")}; delivery=${messagingHandoff.delivery}; live=${messagingHandoff.liveDelivery}`;
}

function copyWorkflow(input: CopySlashCommandInput): ChatWorkflowCockpitSummary | undefined {
  const receipt = input.getLastWorkflowReceipt?.();
  return receipt !== undefined ? buildWorkflowCockpitSummary(receipt) : undefined;
}

export interface ExtractedCodeBlock {
  readonly index: number;
  readonly language: string;
  readonly code: string;
  readonly lines: number;
}

/** Extract fenced Markdown code blocks (`\`\`\`lang ... \`\`\``) in order from an assistant reply. */
export function extractFencedCodeBlocks(markdown: string): readonly ExtractedCodeBlock[] {
  const blocks: ExtractedCodeBlock[] = [];
  const pattern = /```([^\n`]*)\n([\s\S]*?)```/gu;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(markdown)) !== null) {
    const language = (match[1] ?? "").trim();
    const rawCode = match[2] ?? "";
    const code = rawCode.endsWith("\n") ? rawCode.slice(0, -1) : rawCode;
    blocks.push({
      index: blocks.length + 1,
      language,
      code,
      lines: code.length === 0 ? 0 : code.split("\n").length
    });
  }
  return blocks;
}

type ParsedCopyArgs =
  | { readonly ok: true; readonly mode: "reply"; readonly json: boolean; readonly ordinal: number }
  | { readonly ok: true; readonly mode: "code"; readonly json: boolean; readonly blockIndex: number }
  | { readonly ok: true; readonly mode: "code_list"; readonly json: boolean }
  | { readonly ok: false; readonly json: boolean; readonly args: string };

function parseCopyArgs(line: string, globalJson: boolean): ParsedCopyArgs {
  const args = line.trim().split(/\s+/).slice(1);
  const json = globalJson || args.includes("--json");
  const extras = args.filter((arg) => arg !== "--json");
  if (extras.length === 0) {
    return { ok: true, mode: "reply", json, ordinal: 1 };
  }
  if (extras.length === 1 && /^[1-9]\d*$/u.test(extras[0] ?? "")) {
    const ordinal = Number(extras[0]);
    if (Number.isSafeInteger(ordinal)) {
      return { ok: true, mode: "reply", json, ordinal };
    }
  }
  const first = (extras[0] ?? "").toLowerCase();
  if (first === "blocks" && extras.length === 1) {
    return { ok: true, mode: "code_list", json };
  }
  if (first === "code" || first === "block") {
    if (extras.length === 1) {
      return { ok: true, mode: "code", json, blockIndex: 1 };
    }
    if (extras.length === 2 && (extras[1] ?? "").toLowerCase() === "list") {
      return { ok: true, mode: "code_list", json };
    }
    if (extras.length === 2 && /^[1-9]\d*$/u.test(extras[1] ?? "")) {
      const blockIndex = Number(extras[1]);
      if (Number.isSafeInteger(blockIndex)) {
        return { ok: true, mode: "code", json, blockIndex };
      }
    }
  }
  return {
    ok: false,
    json,
    args: args.join(" ")
  };
}

function formatCopyArgumentError(line: string, args: string, json: boolean): string {
  const error = {
    protocol: "omega-chat-command-error/v0",
    input: line.trim(),
    token: "/copy",
    reason: "unexpected-arguments",
    args,
    valid: ["[N]", "--json", "N --json"],
    examples: ["/copy", "/copy --json", "/copy 2", "/copy 2 --json"]
  };
  if (json) {
    return `${JSON.stringify({ commandError: error })}\n`;
  }
  return [
    "",
    "  Command not run: /copy only accepts an optional positive response number and --json.",
    `  Extra arguments: ${args}`,
    "  Try: /copy | /copy --json | /copy 2 --json",
    "  Search: /help copy",
    ""
  ].join("\n");
}

function formatCopyLabel(ordinal: number): string {
  return ordinal === 1 ? "latest assistant reply" : `${formatOrdinal(ordinal)} latest assistant reply`;
}

function formatOrdinal(value: number): string {
  const mod100 = value % 100;
  if (mod100 >= 11 && mod100 <= 13) {
    return `${value}th`;
  }
  switch (value % 10) {
    case 1:
      return `${value}st`;
    case 2:
      return `${value}nd`;
    case 3:
      return `${value}rd`;
    default:
      return `${value}th`;
  }
}
