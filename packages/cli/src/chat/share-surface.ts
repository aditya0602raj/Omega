import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, lstatSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { Message } from "@omega/core";
import { slashToken, type ChatSlashCommand } from "../chat-slash-registry.js";
import { ownField, regExpReplace } from "../own-fields.js";
import type { ChatCommandIo } from "./types.js";
import { writeOut } from "./utils.js";

export interface SessionShareRecord {
  readonly id: string;
  /**
   * Where the snapshot can be opened: the local page's file:// URL, or, with OMEGA_SHARE_BASE_URL set, `<base>/<id>`.
   * Nothing is uploaded: a base URL only names where the operator publishes `.omega/shares` themselves.
   */
  readonly url: string;
  /** True when `url` is built from OMEGA_SHARE_BASE_URL (the operator hosts the files), false for a local file:// page. */
  readonly hosted: boolean;
  readonly readOnly: true;
  readonly createdAt: string;
  readonly revokedAt?: string;
  readonly revoked: boolean;
  readonly redactedFields: number;
  readonly messageCount: number;
  readonly htmlFile: string;
  readonly jsonFile: string;
}

export interface ShareSlashCommandInput {
  readonly io: ChatCommandIo;
  readonly json: boolean;
  readonly workspaceRoot: string;
  readonly getHistory: () => readonly Message[];
  readonly sessionId?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly now?: () => Date;
}

const SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /\bsk-[A-Za-z0-9_-]{12,}\b/g,
  /\b(?:AKIA|ASIA|AIDA|AROA)[0-9A-Z]{16}\b/g,
  /\b(?:github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{20,})\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bya29\.[0-9A-Za-z_-]{20,}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /\bAIza[0-9A-Za-z_-]{20,}\b/g,
  /\bBearer\s+[A-Za-z0-9._-]{12,}\b/gi,
  /\b(?:api[_-]?key|secret|token|password)\s*[:=]\s*["']?[A-Za-z0-9._-]{8,}["']?/gi,
];

export function redactShareText(text: string): { readonly text: string; readonly count: number } {
  let out = text;
  let count = 0;
  for (const pattern of SECRET_PATTERNS) {
    out = regExpReplace(out, pattern, () => {
      count += 1;
      return "[REDACTED]";
    });
  }
  return { text: out, count };
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** Render a self-contained sanitized HTML page export of a redacted session transcript. */
export function renderShareHtmlPage(input: {
  readonly shareId: string;
  readonly createdAt: string;
  readonly messages: readonly { readonly role: string; readonly content: string }[];
}): string {
  const rows = input.messages
    .map(
      (m) =>
        `<section class="turn turn-${escapeHtml(m.role)}"><h2>${escapeHtml(m.role)}</h2><pre>${escapeHtml(m.content)}</pre></section>`,
    )
    .join("\n");
  return [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
    `<title>Omega Shared Session ${escapeHtml(input.shareId)}</title>`,
    "<style>body{font-family:system-ui,sans-serif;max-width:860px;margin:2rem auto;padding:0 1rem;color:#111;background:#fafafa}header{border-bottom:1px solid #ddd;padding-bottom:.75rem;margin-bottom:1.5rem}.turn{background:#fff;border:1px solid #e5e5e5;border-radius:8px;padding:1rem;margin-bottom:1rem}pre{white-space:pre-wrap;word-break:break-word;margin:0;font-family:ui-monospace,monospace}</style>",
    "</head><body>",
    `<header><h1>Omega Read-Only Session Share</h1><p>ID: ${escapeHtml(input.shareId)} · Created: ${escapeHtml(input.createdAt)} · Redacted snapshot</p></header>`,
    rows,
    "</body></html>",
    "",
  ].join("\n");
}

function sharesDir(workspaceRoot: string): string {
  return path.join(workspaceRoot, ".omega", "shares");
}

function readShareIndex(workspaceRoot: string): SessionShareRecord[] {
  const idxPath = path.join(sharesDir(workspaceRoot), "index.json");
  if (!existsSync(idxPath)) return [];
  try {
    const parsed: unknown = JSON.parse(readFileSync(idxPath, "utf8"));
    return Array.isArray(parsed) ? (parsed as SessionShareRecord[]) : [];
  } catch {
    return [];
  }
}

function writeShareIndex(workspaceRoot: string, rows: readonly SessionShareRecord[]): void {
  const dir = sharesDir(workspaceRoot);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "index.json"), `${JSON.stringify(rows, null, 2)}\n`, {
    mode: 0o600,
  });
}

export function createSessionShare(input: {
  readonly workspaceRoot: string;
  readonly messages: readonly Message[];
  readonly sessionId?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly now?: () => Date;
}): SessionShareRecord {
  const now = (input.now ?? (() => new Date()))();
  const createdAt = now.toISOString();
  const id = `shr_${randomBytes(6).toString("hex")}`;
  const dir = sharesDir(input.workspaceRoot);
  mkdirSync(dir, { recursive: true });

  let redactedFields = 0;
  const sanitized = input.messages.map((m) => {
    const rawText = typeof m.content === "string" ? m.content : JSON.stringify(m.content);
    const res = redactShareText(rawText);
    redactedFields += res.count;
    return { role: m.role, content: res.text };
  });

  let baseUrl = (input.env?.OMEGA_SHARE_BASE_URL ?? "").trim();
  while (baseUrl.endsWith("/")) baseUrl = baseUrl.slice(0, -1);
  const jsonFile = path.join(".omega", "shares", `${id}.json`);
  const htmlFile = path.join(".omega", "shares", `${id}.html`);
  // No share server exists: without an operator-hosted base URL the honest link is the local page itself.
  const hosted = baseUrl.length > 0;
  const url = hosted
    ? `${baseUrl}/${id}`
    : pathToFileURL(path.join(input.workspaceRoot, htmlFile)).href;

  writeFileSync(
    path.join(input.workspaceRoot, jsonFile),
    `${JSON.stringify(
      {
        protocol: "omega-session-share/v1",
        id,
        url,
        hosted,
        readOnly: true,
        sessionId: ownField(input, "sessionId") ?? null,
        createdAt,
        redactedFields,
        messages: sanitized,
      },
      null,
      2,
    )}\n`,
    { mode: 0o600 },
  );

  writeFileSync(
    path.join(input.workspaceRoot, htmlFile),
    renderShareHtmlPage({ shareId: id, createdAt, messages: sanitized }),
    { mode: 0o600 },
  );

  const record: SessionShareRecord = {
    id,
    url,
    hosted,
    readOnly: true,
    createdAt,
    revoked: false,
    redactedFields,
    messageCount: sanitized.length,
    htmlFile,
    jsonFile,
  };
  const rows = readShareIndex(input.workspaceRoot);
  rows.push(record);
  writeShareIndex(input.workspaceRoot, rows);
  return record;
}

function isSafeShareId(shareId: string): boolean {
  if (!shareId.startsWith("shr_") || shareId.length <= 4) return false;
  for (let i = 4; i < shareId.length; i += 1) {
    const code = shareId.charCodeAt(i);
    const isDigit = code >= 48 && code <= 57;
    const isLowerHex = code >= 97 && code <= 102;
    if (!isDigit && !isLowerHex) return false;
  }
  return true;
}

function safeRemoveShareFile(baseDir: string, filePath: string): void {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(filePath);
  const rel = path.relative(resolvedBase, resolvedTarget);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return;
  try {
    if (lstatSync(resolvedBase).isSymbolicLink()) return;
    if (lstatSync(resolvedTarget).isSymbolicLink()) return;
  } catch {
    return;
  }
  rmSync(resolvedTarget, { force: true });
}

export function revokeSessionShare(
  workspaceRoot: string,
  shareId: string,
  now: () => Date = () => new Date(),
): SessionShareRecord | undefined {
  if (!isSafeShareId(shareId)) return undefined;
  const rows = readShareIndex(workspaceRoot);
  const idx = rows.findIndex(
    (r) => ownField(r as unknown as Record<string, unknown>, "id") === shareId,
  );
  if (idx === -1) return undefined;
  const target = rows[idx]!;
  const dir = sharesDir(workspaceRoot);
  safeRemoveShareFile(dir, path.join(dir, `${shareId}.json`));
  safeRemoveShareFile(dir, path.join(dir, `${shareId}.html`));
  const updated: SessionShareRecord = { ...target, revoked: true, revokedAt: now().toISOString() };
  rows[idx] = updated;
  writeShareIndex(workspaceRoot, rows);
  return updated;
}

/** Dedicated `/share` command (separate from `/feedback`) to create, list, and revoke redacted read-only shares. */
export function createShareSlashCommand<Ctx>(input: ShareSlashCommandInput): ChatSlashCommand<Ctx> {
  return {
    name: "/share",
    summary:
      "save, list, or revoke a redacted read-only session snapshot (local files; nothing is uploaded) — /share [create|list|revoke <id>] (use /feedback for feedback)",
    acceptsArgs: true,
    source: "builtin",
    match: (line) => slashToken(line) === "/share",
    run: (line) => {
      const raw = line.trim().slice("/share".length).trim();
      const json = input.json || /(?:^|\s)--json(?:\s|$)/.test(raw);
      const tokens = raw
        .replace(/(?:^|\s)--json(?=\s|$)/g, " ")
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      const sub = (tokens[0] ?? "create").toLowerCase();

      if (sub === "list") {
        const rows = readShareIndex(input.workspaceRoot);
        writeOut(
          input.io,
          json
            ? `${JSON.stringify({ share: { ok: true, action: "list", shares: rows } })}\n`
            : rows.length === 0
              ? "\n  No session shares created yet. Run /share to save a redacted read-only snapshot.\n"
              : `\n  Session shares (${rows.length}):\n${rows.map((r) => `    ${r.id}  [${r.revoked ? "revoked" : "active"}]  ${r.url}`).join("\n")}\n`,
        );
        return;
      }

      if (sub === "revoke") {
        const id = tokens[1];
        if (!id) {
          writeOut(
            input.io,
            json
              ? `${JSON.stringify({ share: { ok: false, error: "missing_share_id" } })}\n`
              : "\n  usage: /share revoke <shareId>\n",
          );
          return;
        }
        const revoked = revokeSessionShare(input.workspaceRoot, id, input.now);
        if (!revoked) {
          writeOut(
            input.io,
            json
              ? `${JSON.stringify({ share: { ok: false, error: "not_found", id } })}\n`
              : `\n  Share '${id}' not found.\n`,
          );
          return;
        }
        writeOut(
          input.io,
          json
            ? `${JSON.stringify({ share: { ok: true, action: "revoked", record: revoked } })}\n`
            : `\n  Revoked share ${revoked.id}; snapshot files deleted.\n`,
        );
        return;
      }

      const record = createSessionShare({
        workspaceRoot: input.workspaceRoot,
        messages: input.getHistory(),
        ...(() => {
          const sid = ownField(input, "sessionId");
          return sid !== undefined ? { sessionId: sid } : {};
        })(),
        ...(input.env !== undefined ? { env: input.env } : {}),
        ...(input.now !== undefined ? { now: input.now } : {}),
      });
      writeOut(
        input.io,
        json
          ? `${JSON.stringify({ share: { ok: true, action: "created", record } })}\n`
          : record.hosted
            ? `\n  Read-only session snapshot saved locally (redacted ${record.redactedFields} secret(s); nothing was uploaded):\n    page: ${record.htmlFile}\n    url: ${record.url} (works once you publish ${record.htmlFile} at OMEGA_SHARE_BASE_URL)\n    revoke: /share revoke ${record.id}\n`
            : `\n  Read-only session snapshot saved locally (redacted ${record.redactedFields} secret(s); nothing was uploaded):\n    page: ${record.url}\n    revoke: /share revoke ${record.id}\n`,
      );
    },
  };
}
