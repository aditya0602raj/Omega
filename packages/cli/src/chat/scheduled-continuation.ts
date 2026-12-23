import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { canonicalJson, withFileLockSync, writeFileAtomicSync } from "@omega/core";
import { directoryTrustStorePath, resolveDirectoryKey } from "./directory-trust.js";
import type { ScheduledTask, ScheduledTaskNotRun } from "./scheduler.js";
import type { ChatTaskTreeReceiptRecord } from "./task-tree-receipts/types.js";
import { parseTaskTreeBackgroundContinuationPrompt } from "./task-tree-continuation-hint.js";

/** What Omega's continuation prompt may work on at one moment: the latest task tree, and what the session may touch. */
export interface ScheduledContinuationScope {
  /**
   * The receipt of the latest tree. It is written once, with every step in it, and a drive never adds a step to it. How
   * far the steps have come is not in it, so a tree that went on is still the same tree.
   */
  readonly tree: Pick<ChatTaskTreeReceiptRecord, "id" | "receipt"> | undefined;
  /** The permission settings, as one comparable text. */
  readonly permissions: string;
  /** True while no task tree is asked about at all: full access, or a card that was answered "this session". */
  readonly unasked: boolean;
}

/** The parts of a task that say which prompt it runs. */
type ScheduledPrompt = Pick<ScheduledTask, "id" | "prompt">;

/** The yes to one schedule, as digests of what it was given for. */
interface Allowed {
  readonly prompt: string;
  readonly tree: string;
  readonly permissions: string;
}

const MAX_SAVED = 200;
const digest = (value: unknown): string =>
  createHash("sha256").update(canonicalJson(value)).digest("hex");
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function allowedFor(prompt: string, scope: ScheduledContinuationScope): Allowed {
  const { tree, permissions } = scope;
  return {
    prompt: digest(prompt),
    tree: tree === undefined ? "" : digest([tree.id, tree.receipt]),
    permissions: digest(permissions),
  };
}

/** `<omega home>/directory-trust/scheduled-continuations.json`: a list of the schedules the person allowed, by folder and task. */
export function scheduledContinuationsStorePath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(path.dirname(directoryTrustStorePath(env)), "scheduled-continuations.json");
}

type Saved = Allowed & { readonly folder: string; readonly id: string };

/** The saved list. A missing or unreadable file allows nothing. */
function readSaved(env: NodeJS.ProcessEnv): Saved[] {
  try {
    const raw: unknown = JSON.parse(readFileSync(scheduledContinuationsStorePath(env), "utf8"));
    const list = isRecord(raw) ? raw["allowed"] : undefined;
    return !Array.isArray(list)
      ? []
      : list.filter(
          (entry): entry is Saved =>
            isRecord(entry) &&
            ["folder", "id", "prompt", "tree", "permissions"].every(
              (key) => typeof entry[key] === "string",
            ),
        );
  } catch {
    return [];
  }
}

/**
 * The yes a person gives when they schedule Omega's continuation prompt. It counts for the tree and the permission
 * settings of that moment. After a change the prompt does not run, because nobody may be there to answer a card.
 *
 * The yes is kept in the person's Omega home with the real path of the folder, so they can close the chat and go on with
 * the same session there. The schedule and the session lie in the folder itself and can come with a copy of it, so they
 * are no yes: a copied folder, or a tree that was edited, has none.
 */
export function createScheduledContinuations(input: {
  readonly workspaceRoot: string;
  readonly env: NodeJS.ProcessEnv;
  readonly now: () => ScheduledContinuationScope;
}) {
  const folder = resolveDirectoryKey(input.workspaceRoot);
  const allowed = new Map<string, Allowed>();
  // The turn gets the prompt as text only, so the task that last handed it over is looked up by that text.
  const handedOver = new Map<string, string>();
  let turn: ScheduledPrompt | undefined;

  const save = (id: string, entry: Allowed): void => {
    const file = scheduledContinuationsStorePath(input.env);
    try {
      mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      withFileLockSync(`${file}.lock`, () => {
        const others = readSaved(input.env).filter(
          (saved) => saved.folder !== folder || saved.id !== id,
        );
        writeFileAtomicSync(
          file,
          `${JSON.stringify({ allowed: [...others, { folder, id, ...entry }].slice(-MAX_SAVED) }, null, 2)}\n`,
        );
      });
    } catch {
      // Not saved: the yes then lasts for this chat, and a later one asks for it again.
    }
  };
  const refusal = (task: ScheduledPrompt): ScheduledTaskNotRun | undefined => {
    if (parseTaskTreeBackgroundContinuationPrompt(task.prompt) === undefined) return undefined;
    const scope = input.now();
    if (scope.unasked) return undefined;
    const then =
      allowed.get(task.id) ??
      readSaved(input.env).find((saved) => saved.folder === folder && saved.id === task.id);
    const current = allowedFor(task.prompt.trim(), scope);
    if (then === undefined || then.prompt !== current.prompt) return "not-allowed";
    if (then.tree !== current.tree) return "other-tree";
    return then.permissions === current.permissions ? undefined : "permissions";
  };

  return {
    /** A schedule was created here, by the person or by a call they allowed. */
    allow(task: ScheduledTask): ScheduledTask {
      if (parseTaskTreeBackgroundContinuationPrompt(task.prompt) !== undefined) {
        const entry = allowedFor(task.prompt.trim(), input.now());
        allowed.set(task.id, entry);
        save(task.id, entry);
      }
      return task;
    },
    /** Why a due task may not run, or undefined when it may. Any other prompt may run. */
    refusal,
    /** The task's prompt goes to the chat, which can hold it behind a running turn. */
    handOver(task: ScheduledPrompt): void {
      if (parseTaskTreeBackgroundContinuationPrompt(task.prompt) !== undefined)
        handedOver.set(task.prompt.trim(), task.id);
    },
    /** A turn starts with this text. Checks a scheduled one again and says which task may not run, and why. */
    startTurn(
      text: string,
      scheduled: boolean,
    ): { readonly id: string; readonly reason: ScheduledTaskNotRun } | undefined {
      turn =
        scheduled && parseTaskTreeBackgroundContinuationPrompt(text) !== undefined
          ? { id: handedOver.get(text.trim()) ?? "", prompt: text }
          : undefined;
      const reason = turn === undefined ? undefined : refusal(turn);
      return turn === undefined || reason === undefined ? undefined : { id: turn.id, reason };
    },
    /**
     * The trees the running turn may drive with no card. A scheduled continuation drives only the tree it was allowed
     * for, also one that came back with the session; any other turn drives the trees started in this chat.
     */
    drivableTrees(startedHere: ReadonlySet<string>): ReadonlySet<string> {
      if (turn === undefined) return startedHere;
      const tree = input.now().tree;
      return new Set(tree !== undefined && refusal(turn) === undefined ? [tree.id] : []);
    },
  };
}
