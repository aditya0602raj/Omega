/**
 * the `claude-code` chat backend runs `claude -p` with no tools (`--tools ""`), so a tool call the model
 * writes is only text: nothing runs and no result comes back. Printed as is, the user saw raw `<invoke name="bash">`
 * markup followed by "waiting for the tool results", which never arrive.
 *
 * Two parts:
 *   - {@link CLAUDE_CODE_NO_TOOLS_NOTE} tells the model up front that no tool can run here.
 *   - {@link ToolMarkupFilter} removes any tool-call markup the model writes anyway, across stream chunk boundaries,
 *     and puts one plain line in its place that names the tool and says nothing ran.
 */

/** Appended to the system prompt on every `claude-code` chat turn. */
export const CLAUDE_CODE_NO_TOOLS_NOTE = [
  "Omega's claude-code chat backend cannot run tools: no tool call will run and no tool result will come back.",
  "Do not write tool-call markup such as <invoke> or <function_calls>.",
  "Answer from the conversation alone. If the task needs files read or commands run, say so in one sentence and suggest",
  'running it as one task with tools: `omega code-worker chat --provider claude-code --task "<the task>"`.',
].join(" ");

/** The line shown in place of the first tool call in a turn. */
export function toolCallBlockedNotice(tool: string | undefined): string {
  const what = tool !== undefined ? `\`${tool}\`` : "a tool";
  return (
    `⚠ The model asked to run ${what}, but the claude-code backend can't run tools, so nothing ran. ` +
    'To run it with tools, use `omega code-worker chat --provider claude-code --task "..."`.'
  );
}

/** The shorter line for each later tool call in the same turn. */
export function toolCallBlockedRepeatNotice(tool: string | undefined): string {
  return `⚠ Also asked to run ${tool !== undefined ? `\`${tool}\`` : "a tool"}; nothing ran.`;
}

/** Blocks removed whole, open tag to close tag. `invoke` carries the tool name. */
const BLOCKS: readonly {
  readonly open: string;
  readonly close: string;
  readonly names: boolean;
}[] = [
  { open: "<invoke", close: "</invoke>", names: true },
  { open: "<function_results", close: "</function_results>", names: false },
];
/** Wrapper tags removed on their own; the blocks inside them are handled above. */
const WRAPPERS: readonly string[] = ["<function_calls>", "</function_calls>"];
const OPENERS: readonly string[] = [...BLOCKS.map((block) => block.open), ...WRAPPERS];
/** A block that never closes is dropped after this many characters, so the buffer stays bounded. */
const MAX_BLOCK_CHARS = 200_000;

function toolName(block: string): string | undefined {
  const match = /^<invoke\s+name\s*=\s*"([^"]{1,80})"/u.exec(block);
  return match?.[1];
}

/** Length of the longest suffix of `text` that is a proper prefix of some opener: it may finish in the next chunk. */
function partialOpenerTail(text: string): number {
  let best = 0;
  for (const opener of OPENERS) {
    for (let n = Math.min(opener.length - 1, text.length); n > best; n -= 1) {
      if (text.endsWith(opener.slice(0, n))) {
        best = n;
        break;
      }
    }
  }
  return best;
}

/**
 * A streaming filter: `push` each text chunk and show what it returns; `flush` at the end of the turn. Text outside
 * tool-call markup passes through unchanged. Pure apart from its own buffer.
 */
export class ToolMarkupFilter {
  private pending = "";
  private inside: (typeof BLOCKS)[number] | undefined;
  private blocked = 0;

  /** How many tool calls were removed this turn. */
  get blockedCount(): number {
    return this.blocked;
  }

  push(chunk: string): string {
    this.pending += chunk;
    let out = "";
    for (;;) {
      if (this.inside !== undefined) {
        const end = this.pending.indexOf(this.inside.close);
        if (end < 0) {
          if (this.pending.length > MAX_BLOCK_CHARS)
            this.pending = this.pending.slice(-this.inside.close.length);
          return out;
        }
        const block = this.pending.slice(0, end);
        this.pending = this.pending.slice(end + this.inside.close.length);
        if (this.inside.names) out += this.notice(toolName(block));
        this.inside = undefined;
        continue;
      }
      let at = -1;
      let opener = "";
      for (const candidate of OPENERS) {
        const index = this.pending.indexOf(candidate);
        if (index >= 0 && (at < 0 || index < at)) {
          at = index;
          opener = candidate;
        }
      }
      if (at < 0) {
        const keep = partialOpenerTail(this.pending);
        out += this.pending.slice(0, this.pending.length - keep);
        this.pending = this.pending.slice(this.pending.length - keep);
        return out;
      }
      out += this.pending.slice(0, at);
      this.pending = this.pending.slice(at);
      if (WRAPPERS.includes(opener)) {
        this.pending = this.pending.slice(opener.length);
        continue;
      }
      this.inside = BLOCKS.find((block) => block.open === opener);
    }
  }

  /** End of the turn: a block left open is a tool call that never finished; anything else is plain text. */
  flush(): string {
    if (this.inside !== undefined) {
      const named = this.inside.names ? this.notice(toolName(this.pending)) : "";
      this.inside = undefined;
      this.pending = "";
      return named;
    }
    const rest = this.pending;
    this.pending = "";
    return rest;
  }

  private notice(tool: string | undefined): string {
    this.blocked += 1;
    return `\n${this.blocked === 1 ? toolCallBlockedNotice(tool) : toolCallBlockedRepeatNotice(tool)}\n`;
  }
}

/** Filter a whole reply at once (the non-streaming fallback). */
export function stripToolMarkup(text: string): string {
  const filter = new ToolMarkupFilter();
  return filter.push(text) + filter.flush();
}

/** True when a session's provider is the claude-code chat backend (`claude-code` or `claude-code:<model>`). */
export function isClaudeCodeRoute(providerId: string | undefined): boolean {
  return (
    providerId === CLAUDE_CODE_ROUTE ||
    (providerId !== undefined && providerId.startsWith(`${CLAUDE_CODE_ROUTE}:`))
  );
}
const CLAUDE_CODE_ROUTE = "claude-code";

/**
 * Said once when a session switches to the claude-code backend after the welcome box was drawn (the box is printed
 * once, so it cannot change): on it the model chats but runs no tools, so "explain this repo" or an edit cannot work.
 */
export const CLAUDE_CODE_CHAT_ONLY_NOTE =
  "Claude Code (your subscription) is chat only here: it can't run tools or read and edit files in this folder. " +
  'For a task with tools, run: omega code-worker chat --provider claude-code --task "<the task>"';
