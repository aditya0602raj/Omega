import type { KeyBindingSpec, TuiKeymap, TuiKeymapAction } from "./keymap.js";

/**
 * Keybinding reference (K1a) — the keys the TUI ACTUALLY handles, grouped for discovery via `/keys`.
 * Mirrors the real handlers: `Composer.applyComposerKey` + the slash dropdown, `App` global `useInput`,
 * `input-source.ts` ($EDITOR), and the overlay pickers. Pure data + a renderer that shows the ACTIVE
 * chord for every action `/keymap` can rebind. Keep this in sync with those handlers — no invented keys.
 */
export interface KeyBinding {
  /** The DEFAULT chord(s), as the card shows them when nothing is rebound. */
  readonly keys: string;
  readonly action: string;
  /** Set when `/keymap` can rebind this row: the card then shows the active chord, not `keys`. */
  readonly rebind?: TuiKeymapAction;
}

export interface KeyBindingGroup {
  readonly title: string;
  readonly bindings: readonly KeyBinding[];
}

export const KEYBINDINGS: readonly KeyBindingGroup[] = [
  {
    title: "composer",
    bindings: [
      { keys: "⏎ · ⌃S", action: "send (queues while busy) · steer now" },
      { keys: "⌃J · ⌥⏎ · \\⏎", action: "newline (⇧⏎ where supported)" },
      { keys: "⇥ · ↑ ↓", action: "complete slash item · history / menu navigation" },
      { keys: "⌥↑", action: "edit newest queued item" },
      { keys: "⌃A · ⌃E · ⌥← ⌥→", action: "line start / end · move by word" },
      { keys: "⌃W · ⌃U · ⌃K · ⌃Y", action: "delete word / line start / line end · yank" },
      { keys: "⌃Z · ⌃_", action: "undo · redo draft" },
      { keys: "⌃R", action: "reverse history search", rebind: "history-search" },
      { keys: "⌃V", action: "paste clipboard (text or image)", rebind: "clipboard-paste" },
      { keys: "⌃G", action: "edit draft in $EDITOR", rebind: "editor" }
    ]
  },
  {
    title: "global",
    bindings: [
      { keys: "⌃C", action: "interrupt turn · clear draft · exit (press twice)" },
      { keys: "⌃P", action: "command palette", rebind: "palette" },
      { keys: "⌃T", action: "transcript pager (full output · /copy · /raw)" },
      { keys: "⌃X", action: "switch session (resume picker)", rebind: "sessions" },
      { keys: "⌃A", action: "team activity view (while a team runs)" },
      { keys: "⌥, · ⌥.", action: "reasoning effort — lower · deeper" }
    ]
  },
  {
    title: "overlays & approvals",
    bindings: [
      { keys: "↑ ↓ · ⏎ · 1–9", action: "move · choose · quick-pick (approval: 1 once · 2 session · 3 always)" },
      { keys: "⏎", action: "approval: confirm highlighted option (`always` needs a second Enter)" },
      { keys: "v · ⌃O", action: "view full diff or command in approval" },
      { keys: "esc · ⌃C", action: "back / cancel / deny (⌃C also stops turn)" }
    ]
  },
  {
    title: "prefixes",
    bindings: [
      { keys: "/ · ! · @", action: "slash command · shell command · file mention" }
    ]
  }
];

/** A chord in the card's glyph style: `ctrl+o` → `⌃O`, `meta+h` → `⌥H`. */
export function keyBindingGlyph(binding: KeyBindingSpec): string {
  return `${binding.ctrl ? "⌃" : ""}${binding.meta ? "⌥" : ""}${binding.input.toUpperCase()}`;
}

/**
 * Render the keybinding reference as a transcript card. `keymap` is the ACTIVE keymap (defaults plus
 * `/keymap` overrides): a rebindable row shows the chord that works now. It used to render the static
 * table only, so after `/keymap set palette ctrl+o` the card still promised ⌃P (flow-keymap-rebind).
 */
export function renderKeybindings(keymap?: TuiKeymap): string {
  const keysOf = (b: KeyBinding): string => {
    const active = b.rebind !== undefined ? keymap?.get(b.rebind) : undefined;
    return active !== undefined ? keyBindingGlyph(active) : b.keys;
  };
  const width = Math.max(
    ...KEYBINDINGS.flatMap((g) => g.bindings.map((b) => keysOf(b).length))
  );
  const lines: string[] = ["keybindings", ""];
  for (const group of KEYBINDINGS) {
    lines.push(`  ${group.title}`);
    for (const b of group.bindings) {
      lines.push(`    ${keysOf(b).padEnd(width)}   ${b.action}`);
    }
    lines.push("");
  }
  return lines.join("\n").replace(/\n+$/, "");
}
