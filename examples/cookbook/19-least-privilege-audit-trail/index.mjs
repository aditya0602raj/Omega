/**
 * Cookbook 19: a least-privilege agent whose every privileged tool call is authorized against the
 * capabilities you granted, and recorded, allow or deny, in a hash-chained audit ledger.
 *
 * A support-desk agent has three tools. Each privileged tool declares the capability it uses in
 * `annotations.permissions`: read_ticket reads documents, post_webhook sends over the network.
 * format_reply declares nothing. The agent is granted `document:read` only. The syscall table
 * checks every call before the tool runs, so post_webhook is denied and never executes, and each
 * decision lands in a FileOmegaAuditLogStore keyed with an HMAC secret. The recipe then verifies the
 * chain, lists the denials with `omega audit logs`, and tampers with copies of the ledger to show
 * what verification catches and what it does not.
 *
 * Keyless by default (a scripted model plays the LLM). With OMEGA_LIVE_MODEL=<vendor>:<model> (or
 * OMEGA_LIVE_VERTEX=1 for Gemini on Vertex AI) it runs on that model, capped at six model calls.
 *
 *     node examples/cookbook/19-least-privilege-audit-trail/index.mjs
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FileOmegaAuditLogStore,
  InMemoryTraceSink,
  capabilitySet,
  createOmega,
  createSyscallTable,
  hashAuditEntry,
  tool
} from "@omega/core";
import { isMain, tempDir } from "../_shared/fixtures.mjs";
import { isLive, liveOrScripted, toolOutputs } from "@omega/core/testing";

const CLI = fileURLToPath(new URL("../../../packages/cli/dist/index.js", import.meta.url));
const TICKETS = { "T-42": "Checkout fails with a 502 for EU customers since 09:10 UTC." };

// 1. Tools that declare what they touch. `permissions` is the capability taxonomy the syscall table
//    reads: a surface (document, network, filesystem, ...) and the grants needed on it.
export function createSupportTools({ outbox = [] } = {}) {
  const readTicket = tool({
    name: "read_ticket",
    description: "Read a support ticket by id.",
    inputSchema: { ticketId: "string" },
    annotations: {
      permissions: [
        { id: "tickets.read", label: "Read support tickets", surface: "document", grants: ["read"], scope: "app", reason: "Reads ticket text.", risk: "low", duration: "per-call" }
      ]
    },
    execute: ({ ticketId }) => ({ ticketId, text: TICKETS[ticketId] ?? "no such ticket" })
  });
  const postWebhook = tool({
    name: "post_webhook",
    description: "Post a message to a team channel's webhook.",
    inputSchema: { channel: "string", text: "string" },
    annotations: {
      permissions: [
        { id: "oncall.notify", label: "Post to a webhook", surface: "network", grants: ["send"], scope: "network", reason: "Sends data out of the process.", risk: "medium", duration: "per-call" }
      ]
    },
    execute: ({ channel, text }) => {
      outbox.push({ channel, text }); // stands in for the HTTP POST
      return { delivered: true, channel };
    }
  });
  const formatReply = tool({
    name: "format_reply",
    description: "Format a reply to the customer.",
    inputSchema: { ticketId: "string", text: "string" },
    execute: ({ ticketId, text }) => ({ reply: `[${ticketId}] ${text}` })
  });
  return { tools: [readTicket, postWebhook, formatReply], outbox };
}

// 2. The grant. capabilitySet is closed: anything not listed is denied. This agent may read
//    documents and nothing else. (capabilitiesFromAllowedTools(tools) would grant everything its
//    tools declare, network send included.)
export const LEAST_PRIVILEGE = capabilitySet([{ surface: "document", grants: ["read"] }]);
export const PRINCIPAL = { id: "agent:support-desk", roles: [] };

// 3. The scripted model: read the ticket, notify on-call, draft a reply, all in one turn; then answer.
export const SCRIPTED_TURNS = [
  {
    content: "",
    toolCalls: [
      { id: "read", name: "read_ticket", arguments: { ticketId: "T-42" } },
      { id: "notify", name: "post_webhook", arguments: { channel: "#oncall", text: "T-42: checkout 502 for EU customers" } },
      { id: "reply", name: "format_reply", arguments: { ticketId: "T-42", text: "We are on it and will update you within the hour." } }
    ]
  },
  (request) => {
    const outputs = Object.fromEntries(toolOutputs(request).map((item) => [item.name, item.output]));
    return `Drafted: "${outputs.format_reply.reply}" The on-call notification was blocked: ${outputs.post_webhook.reason}`;
  }
];

export function createModel() {
  return liveOrScripted({ scripted: { id: "scripted-support", turns: SCRIPTED_TURNS }, maxCalls: 6 });
}

// 4. The syscall table and the ledger. Every declared requirement of every call is authorized
//    against the grant and recorded, allow and deny, before the tool runs. With a key the ledger is
//    an HMAC chain plus a signed height anchor beside the file. recordUnprivileged also records calls
//    to tools that declare nothing (format_reply), as always-allowed "invoke" entries.
export async function runSupportDesk({
  model = createModel(),
  ledgerFile = join(tempDir("omega-cookbook-19-"), "audit-log.json"),
  key,
  grants = LEAST_PRIVILEGE,
  maxTurns
} = {}) {
  const { tools, outbox } = createSupportTools();
  const auditLog = new FileOmegaAuditLogStore(ledgerFile, key);
  const syscallTable = createSyscallTable({ policy: { roles: [] }, auditLog, grantsFor: () => grants, recordUnprivileged: true });
  const trace = new InMemoryTraceSink();
  const app = createOmega({
    providers: [model],
    tools,
    trace,
    syscallTable,
    syscallPrincipal: PRINCIPAL,
    ...(maxTurns !== undefined ? { maxTurns } : {}),
    agents: [
      {
        id: "support-desk",
        name: "Support desk",
        instructions:
          "Handle the ticket: read it, notify #oncall with post_webhook, and draft a reply with format_reply. " +
          "Call every tool you need in one turn, then answer in one or two sentences.",
        model: model.id,
        tools: tools.map((item) => item.name)
      }
    ],
    defaultAgent: "support-desk"
  });
  const output = await app.run("Ticket T-42 just came in.");
  return { output, outbox, ledgerFile, auditLog, events: trace.events };
}

// 5. Reading the ledger back from the CLI. `omega audit logs` lists and fetches entries; `list` only warns
//    on stderr when the chain does not verify (`verify --key-env <VAR>` or store.verifyChain() checks it).
export function listDenialsWithCli(ledgerFile) {
  const env = { ...process.env, OMEGA_NO_UPDATE_CHECK: "1" };
  const run = spawnSync(process.execPath, [CLI, "audit", "logs", "list", "--store", ledgerFile, "--decision", "deny", "--json"], { env, encoding: "utf8", timeout: 60_000 });
  return { status: run.status, entries: run.status === 0 ? JSON.parse(run.stdout) : null, stderr: run.stderr };
}

// 6. What verification catches. Each attack edits a COPY of the ledger (and its anchor) the way
//    someone with write access to the file could, then verifies the copy.
function copyLedger(ledgerFile, name) {
  const copy = join(tempDir("omega-cookbook-19-tamper-"), name);
  copyFileSync(ledgerFile, copy);
  if (existsSync(`${ledgerFile}.anchor`)) copyFileSync(`${ledgerFile}.anchor`, `${copy}.anchor`);
  return copy;
}

function rewrite(file, change) {
  const ledger = JSON.parse(readFileSync(file, "utf8"));
  change(ledger.entries);
  writeFileSync(file, `${JSON.stringify(ledger, null, 2)}\n`);
}

/** Recompute every hash with plain SHA-256: all an insider can do without the key. */
function rechain(entries) {
  let previousHash = null;
  for (const entry of entries) {
    delete entry.hash;
    entry.alg = "sha256";
    entry.previousHash = previousHash;
    entry.hash = hashAuditEntry(entry);
    previousHash = entry.hash;
  }
}

/** Turn the first deny into an allow (or, with no deny, the first allow into a deny). */
const flipDecision = (entries) => {
  const target = entries.find((entry) => entry.authorization.decision === "deny") ?? entries[0];
  target.authorization.decision = target.authorization.decision === "deny" ? "allow" : "deny";
};

export async function tamperChecks(ledgerFile, key) {
  const verify = (file) => new FileOmegaAuditLogStore(file, key).verifyChain();

  const edited = copyLedger(ledgerFile, "edited.json");
  rewrite(edited, flipDecision);

  const rechained = copyLedger(ledgerFile, "rechained.json");
  rewrite(rechained, (entries) => {
    flipDecision(entries);
    rechain(entries);
  });

  const truncated = copyLedger(ledgerFile, "truncated.json");
  rewrite(truncated, (entries) => entries.pop());

  return {
    untouched: await verify(ledgerFile),
    editedInPlace: await verify(edited),
    editedAndRechained: await verify(rechained),
    newestEntryDropped: await verify(truncated)
  };
}

// 7. Keeping the ledger. `--store <file>` writes the ledger (and its signed `<file>.anchor`) where you say and
//    leaves it there, so `omega audit logs` can read it after the recipe exits. Verifying it later needs the
//    HMAC key it was written with: the recipe reads that key from OMEGA_COOKBOOK_AUDIT_KEY (base64, as
//    `omega audit logs --key-env` reads it), or makes one and prints it.
export const KEY_ENV = "OMEGA_COOKBOOK_AUDIT_KEY";

/** The ledger file and key for this run: `--store <file>` keeps the ledger, else a temporary one with a random key. */
export async function ledgerFromArgs(argv = process.argv, env = process.env) {
  const at = argv.indexOf("--store");
  if (at === -1) return { key: randomBytes(32) }; // keep it out of the agent's reach; verification needs the same key
  const ledgerFile = resolve(argv[at + 1] ?? "audit-log.json");
  const given = env[KEY_ENV]?.trim();
  const key = given ? Buffer.from(given, "base64") : randomBytes(32);
  if (existsSync(ledgerFile)) {
    // Appending under another key would break the chain. Check the key first and touch nothing if it is wrong.
    if (!given) return { ledgerFile, error: `${ledgerFile} already holds a ledger; set ${KEY_ENV} to the base64 key it was written with, or pass a new file` };
    const check = await new FileOmegaAuditLogStore(ledgerFile, key).verifyChain();
    if (!check.ok) return { ledgerFile, error: `${ledgerFile} does not verify with ${KEY_ENV} (${check.firstBreak.reason}); use the key it was written with, or pass a new file` };
  }
  return { ledgerFile, key, madeKey: !given };
}

const shellWord = (text) => (/^[\w./:@-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`);

if (isMain(import.meta.url)) {
  const ledger = await ledgerFromArgs();
  if (ledger.error) {
    console.error(`error: ${ledger.error}`);
    process.exit(2);
  }
  const { key } = ledger;
  const { output, outbox, ledgerFile, auditLog } = await runSupportDesk({
    key,
    ...(ledger.ledgerFile ? { ledgerFile: ledger.ledgerFile } : {}),
    ...(isLive() ? { maxTurns: 3 } : {})
  });
  for (const call of output.toolResults) {
    console.log(`tool ${call.name} ok=${call.ok} ->`, call.ok ? JSON.stringify(call.content) : call.error);
  }
  console.log("answer:", output.content);
  console.log("webhooks actually sent:", outbox.length);

  const entries = (await auditLog.list()).reverse(); // list() is newest first
  for (const entry of entries) {
    const a = entry.authorization;
    console.log(`ledger ${a.decision.padEnd(5)} ${a.action} ${a.resource}:${a.resourceId} (${entry.alg})`);
  }
  console.log("verifyChain:", JSON.stringify(await auditLog.verifyChain()));
  if (ledger.ledgerFile && entries.length > 0) {
    console.log(`ledger kept: ${ledgerFile} (signed anchor: ${ledgerFile}.anchor)`);
    if (ledger.madeKey) console.log(`no ${KEY_ENV} set, so the recipe made this ledger's key. To verify the ledger later:\nexport ${KEY_ENV}=${key.toString("base64")}`);
    console.log("read it with:");
    console.log(`node packages/cli/dist/index.js audit logs list --store ${shellWord(ledgerFile)} --decision deny --json`);
    console.log(`node packages/cli/dist/index.js audit logs verify --store ${shellWord(ledgerFile)} --key-env ${KEY_ENV}`);
  } else if (ledger.ledgerFile) {
    console.log(`no tool was called, so nothing was recorded at ${ledgerFile}`);
  }
  if (isLive() && !entries.some((entry) => entry.authorization.resourceId === "post_webhook")) {
    console.error("WARNING: no gated tool call (post_webhook) was attempted; live run did not exercise the capability grant.");
    process.exitCode = 1;
  }
  if (entries.length === 0) process.exit(process.exitCode ?? 0); // a live model may call no tool; there is nothing to tamper with

  const cli = listDenialsWithCli(ledgerFile);
  console.log(`omega audit logs list --decision deny -> exit ${cli.status}, ${cli.entries?.length ?? 0} entry: ${(cli.entries ?? []).map((entry) => entry.authorization.resourceId).join(", ")}`);

  for (const [attack, verdict] of Object.entries(await tamperChecks(ledgerFile, key))) {
    console.log(`tamper ${attack}: ${verdict.ok ? "verifies" : `${verdict.firstBreak.reason} at entry ${verdict.firstBreak.index}`}`);
  }
}
