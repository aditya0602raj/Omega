import { cutForDisplay } from "./display-cut.js";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { FileDurableRunStore, type JsonValue, type Message } from "@omega/core";
import { ownField } from "./own-fields.js";

export type ExternalSessionSource = "claude-code" | "codex";

export interface ImportedSessionSummary {
  readonly sessionId: string;
  readonly source: ExternalSessionSource;
  readonly sourceFile: string;
  readonly turns: number;
  readonly title: string;
}

export interface SessionDashboardRow {
  readonly sessionId: string;
  readonly status: string;
  readonly turns: number;
  readonly model?: string;
  readonly worktree?: string;
  readonly estimatedCostUsd: number;
  readonly pendingApprovals: number;
  readonly updatedAt: string;
}

export interface SessionsCommandIo {
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly out?: (text: string) => void;
}

function extractTextContent(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const block of content) {
      if (typeof block === "string") {
        parts.push(block);
        continue;
      }
      if (block !== null && typeof block === "object" && !Array.isArray(block)) {
        const obj = block as Record<string, unknown>;
        const text = ownField(obj, "text") ?? ownField(obj, "content");
        if (typeof text === "string" && text.trim() !== "") parts.push(text.trim());
      }
    }
    return parts.join("\n").trim();
  }
  return "";
}

/** Parse a Claude Code JSONL or JSON transcript into Omega chat Messages. */
export function parseClaudeCodeTranscript(raw: string): {
  readonly messages: readonly Message[];
  readonly externalId?: string;
} {
  const messages: Message[] = [];
  let externalId: string | undefined;
  const trimmed = raw.trim();
  if (!trimmed) return { messages };

  const lines = trimmed.startsWith("[")
    ? (JSON.parse(trimmed) as unknown[])
    : trimmed
        .split(/\r?\n/u)
        .filter(Boolean)
        .map((line) => JSON.parse(line) as unknown);
  for (const item of lines) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const sid = ownField(rec, "sessionId");
    if (externalId === undefined && typeof sid === "string" && sid.trim() !== "")
      externalId = sid.trim();
    const type = ownField(rec, "type");
    const msg = ownField(rec, "message");
    const msgObj =
      msg !== null && typeof msg === "object" && !Array.isArray(msg)
        ? (msg as Record<string, unknown>)
        : rec;
    const roleRaw = ownField(msgObj, "role") ?? type;
    if (roleRaw !== "user" && roleRaw !== "assistant") continue;
    const text = extractTextContent(ownField(msgObj, "content"));
    if (text.length > 0) {
      messages.push({ role: roleRaw, content: text });
    }
  }
  return { messages, ...(externalId !== undefined ? { externalId } : {}) };
}

/** Parse a Codex CLI JSONL/JSON rollout transcript into Omega chat Messages. */
export function parseCodexTranscript(raw: string): {
  readonly messages: readonly Message[];
  readonly externalId?: string;
} {
  const messages: Message[] = [];
  let externalId: string | undefined;
  const trimmed = raw.trim();
  if (!trimmed) return { messages };

  let records: unknown[] = [];
  if (trimmed.startsWith("{") && !trimmed.includes("\n")) {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    const id = ownField(parsed, "id") ?? ownField(parsed, "session_id");
    if (typeof id === "string" && id.trim() !== "") externalId = id.trim();
    const items = ownField(parsed, "items") ?? ownField(parsed, "messages");
    records = Array.isArray(items) ? items : [parsed];
  } else if (trimmed.startsWith("[")) {
    records = JSON.parse(trimmed) as unknown[];
  } else {
    records = trimmed
      .split(/\r?\n/u)
      .filter(Boolean)
      .map((line) => JSON.parse(line) as unknown);
  }

  for (const item of records) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const payload = ownField(rec, "payload");
    const target =
      payload !== null && typeof payload === "object" && !Array.isArray(payload)
        ? (payload as Record<string, unknown>)
        : rec;
    const sid = ownField(target, "id") ?? ownField(rec, "session_id");
    if (
      externalId === undefined &&
      ownField(rec, "type") === "session_meta" &&
      typeof sid === "string" &&
      sid.trim() !== ""
    ) {
      externalId = sid.trim();
    }
    const roleRaw = ownField(target, "role");
    if (roleRaw !== "user" && roleRaw !== "assistant") continue;
    const text = extractTextContent(ownField(target, "content"));
    if (text.length > 0) {
      messages.push({ role: roleRaw, content: text });
    }
  }
  return { messages, ...(externalId !== undefined ? { externalId } : {}) };
}

function collectTranscriptFiles(sourcePath: string): string[] {
  if (!existsSync(sourcePath)) return [];
  const st = statSync(sourcePath);
  if (st.isFile()) return [sourcePath];
  if (!st.isDirectory()) return [];
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const full = path.join(dir, entry);
      const childStat = statSync(full);
      if (childStat.isDirectory()) walk(full);
      else if (entry.endsWith(".jsonl") || entry.endsWith(".json")) out.push(full);
    }
  };
  walk(sourcePath);
  return out.sort();
}

export async function importExternalSessions(options: {
  readonly from: ExternalSessionSource;
  readonly sourcePath: string;
  readonly storePath: string;
  readonly cwd: string;
}): Promise<{ readonly imported: readonly ImportedSessionSummary[]; readonly skipped: number }> {
  const files = collectTranscriptFiles(options.sourcePath);
  mkdirSync(path.dirname(options.storePath), { recursive: true });
  const store = new FileDurableRunStore(options.storePath);
  const imported: ImportedSessionSummary[] = [];
  let skipped = 0;

  for (const file of files) {
    try {
      const raw = readFileSync(file, "utf8");
      const parsed =
        options.from === "claude-code" ? parseClaudeCodeTranscript(raw) : parseCodexTranscript(raw);
      if (parsed.messages.length === 0) {
        skipped += 1;
        continue;
      }
      const baseSlug = path
        .basename(file)
        .replace(/\.(?:jsonl|json)$/i, "")
        .replace(/[^a-zA-Z0-9._-]+/g, "-");
      const sessionId = `imported-${options.from}-${parsed.externalId ?? baseSlug}`;
      const firstUser = parsed.messages.find((m) => m.role === "user");
      const titleText =
        typeof firstUser?.content === "string"
          ? (firstUser.content.split("\n")[0] ?? sessionId)
          : sessionId;
      const title = cutForDisplay(titleText, 80);
      const now = new Date().toISOString();
      const projectId = path.basename(options.cwd) || "workspace";
      await store.create({
        agent: { id: "omega-chat", name: "Omega Chat", model: "auto", instructions: "" },
        input: { input: title, sessionId, workspaceId: projectId },
        metadata: {
          chatSessionId: sessionId,
          projectId,
          transcript: parsed.messages as unknown as JsonValue,
          importedFrom: options.from,
          sourceFile: file,
          importedAt: now,
          workspaceRoot: options.cwd,
          title,
        },
      });
      imported.push({
        sessionId,
        source: options.from,
        sourceFile: file,
        turns: parsed.messages.length,
        title,
      });
    } catch {
      skipped += 1;
    }
  }
  return { imported, skipped };
}

function countPendingApprovals(cwd: string): number {
  const permFile = path.join(cwd, ".omega", "tool-permissions.json");
  if (!existsSync(permFile)) return 0;
  try {
    const raw: unknown = JSON.parse(readFileSync(permFile, "utf8"));
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return 0;
    const reqs = ownField(raw as Record<string, unknown>, "requests");
    if (!Array.isArray(reqs)) return 0;
    return reqs.filter(
      (r) =>
        r !== null &&
        typeof r === "object" &&
        ownField(r as Record<string, unknown>, "status") === "pending",
    ).length;
  } catch {
    return 0;
  }
}

export async function collectSessionDashboard(options: {
  readonly storePath: string;
  readonly cwd: string;
}): Promise<{
  readonly sessions: readonly SessionDashboardRow[];
  readonly totalPendingApprovals: number;
  readonly totalCostUsd: number;
}> {
  const totalPendingApprovals = countPendingApprovals(options.cwd);
  if (!existsSync(options.storePath)) {
    return { sessions: [], totalPendingApprovals, totalCostUsd: 0 };
  }
  const store = new FileDurableRunStore(options.storePath);
  const records = await store.list();
  let totalCostUsd = 0;
  const sessions: SessionDashboardRow[] = records.map((rec) => {
    const meta = (rec.metadata ?? {}) as Record<string, unknown>;
    const rawCost = ownField(meta, "estimatedCostUsd");
    const cost = typeof rawCost === "number" && Number.isFinite(rawCost) ? rawCost : 0;
    totalCostUsd += cost;
    const rawWorktree = ownField(meta, "worktree");
    const rawModel = ownField(meta, "model");
    const rawPending = ownField(meta, "pendingApprovals");
    const rawChatId = ownField(meta, "chatSessionId");
    const rawTranscript = ownField(meta, "transcript");
    const turns = Array.isArray(rawTranscript) ? rawTranscript.length : 0;
    return {
      sessionId:
        typeof rawChatId === "string" && rawChatId.trim() !== ""
          ? rawChatId
          : ((rec.input !== undefined ? ownField(rec.input, "sessionId") : undefined) ?? rec.id),
      status: rec.status,
      turns,
      ...(typeof rawModel === "string" ? { model: rawModel } : {}),
      ...(typeof rawWorktree === "string" ? { worktree: rawWorktree } : {}),
      estimatedCostUsd: cost,
      pendingApprovals: typeof rawPending === "number" ? rawPending : 0,
      updatedAt: rec.updatedAt,
    };
  });
  return { sessions, totalPendingApprovals, totalCostUsd };
}

function flagValue(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return undefined;
  return args[idx + 1];
}

function sessionsHelpText(): string {
  return [
    "omega sessions — manage, inspect, and import Omega chat sessions.",
    "",
    "  omega sessions list [--store <file>] [--json]              List stored sessions",
    "  omega sessions dashboard [--store <file>] [--json]         Live multi-session status, worktree, cost, and approvals",
    "  omega sessions import --from claude-code|codex <path> [--store <file>] [--json]",
    "                                                             Import Claude Code or Codex CLI session transcripts",
    "",
  ].join("\n");
}

export async function sessionsCommand(
  args: readonly string[],
  io: SessionsCommandIo = {},
): Promise<number> {
  const cwd = io.cwd ?? process.cwd();
  const out = io.out ?? ((text: string) => process.stdout.write(text));
  const json = args.includes("--json");
  const sub = args[0] && !args[0].startsWith("-") ? args[0] : "dashboard";
  const storePath = path.resolve(
    cwd,
    flagValue(args, "--store") ?? path.join(".omega", "chat-sessions.json"),
  );

  if (args.includes("--help") || args.includes("-h") || sub === "help") {
    out(sessionsHelpText());
    return 0;
  }

  if (sub === "import") {
    const fromRaw = (flagValue(args, "--from") ?? "").toLowerCase();
    if (fromRaw !== "claude-code" && fromRaw !== "codex") {
      out(
        "usage: omega sessions import --from claude-code|codex <path> [--store <file>] [--json]\n",
      );
      return 2;
    }
    const skip = new Set(["--from", "--store"]);
    const positionals: string[] = [];
    for (let i = 1; i < args.length; i += 1) {
      const tok = args[i]!;
      if (skip.has(tok)) {
        i += 1;
        continue;
      }
      if (tok.startsWith("-")) continue;
      positionals.push(tok);
    }
    const targetPath = positionals[0];
    if (!targetPath) {
      out(
        "usage: omega sessions import --from claude-code|codex <path> [--store <file>] [--json]\n",
      );
      return 2;
    }
    const resolved = path.resolve(cwd, targetPath);
    if (!existsSync(resolved)) {
      out(`Import source not found: ${resolved}\n`);
      return 1;
    }
    const result = await importExternalSessions({
      from: fromRaw,
      sourcePath: resolved,
      storePath,
      cwd,
    });
    if (json) {
      out(
        `${JSON.stringify({ protocol: "omega-sessions-import/v1", from: fromRaw, storePath, ...result })}\n`,
      );
    } else {
      out(
        `Imported ${result.imported.length} ${fromRaw} session(s) (${result.skipped} skipped) into ${storePath}.\n`,
      );
      for (const s of result.imported) {
        out(`  ${s.sessionId}  (${s.turns} messages)  ${s.title}\n`);
      }
    }
    return 0;
  }

  if (sub === "dashboard" || sub === "list") {
    const dash = await collectSessionDashboard({ storePath, cwd });
    if (json) {
      out(`${JSON.stringify({ protocol: "omega-sessions-dashboard/v1", ...dash })}\n`);
      return 0;
    }
    if (dash.sessions.length === 0) {
      out(
        `No sessions found in ${storePath}. Pending workspace approvals: ${dash.totalPendingApprovals}.\n`,
      );
      return 0;
    }
    out(
      `Sessions (${dash.sessions.length}) · total cost: $${dash.totalCostUsd.toFixed(4)} · pending approvals: ${dash.totalPendingApprovals}\n`,
    );
    for (const row of dash.sessions) {
      const wt = row.worktree ? ` · worktree:${row.worktree}` : "";
      out(
        `  ${row.sessionId}  [${row.status}]  ${row.turns} msgs  $${row.estimatedCostUsd.toFixed(4)}${wt}\n`,
      );
    }
    return 0;
  }

  out(sessionsHelpText());
  return 2;
}
