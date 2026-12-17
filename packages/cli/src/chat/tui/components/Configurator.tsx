import { Box, Text, useInput, useStdout } from "ink";
import { useRef, useState } from "react";
import { resolveTuiTheme } from "../theme.js";
import type { WithTheme } from "../types.js";
import { modelPickerAction } from "./ModelPicker.js";

/**
 * W4-02 — a generic LIVE-PREVIEW configurator overlay. Same bordered grammar as the model / session
 * pickers (ModelPicker / SessionPicker), but arrowing a row doesn't just highlight it — it PREVIEWS
 * the setting live in the running TUI (`onPreview`), so a `/theme`, `/skin`, or spinner pick is seen
 * before it is kept. Enter (or a 1-9 quick-pick) COMMITS the highlighted value (`onCommit`, which the
 * App wires to persist + a "(saved)" receipt); Esc RESTORES the value that was active when the overlay
 * opened (`onCancel`, which re-applies the snapshot) so trying a look is always free.
 *
 * Delight AS legibility: you see the look instead of reading a list of names and guessing. There is no
 * timer/animation here — the preview is the live app recolor (theme/skin) or a static glyph sample
 * (spinner) — so this overlay owns no motion primitive and never needs the motion module.
 *
 * A single `useInput` owner reusing the model picker's pure key machine (arrows move · Enter/1-9 select
 * · Esc cancel); the App mounts exactly one Configurator at a time, so there are no competing handlers.
 */

export interface ConfiguratorOption {
  /** The slug committed + persisted (a theme / skin / spinner-style name). */
  readonly name: string;
  /** Human label for the row. */
  readonly label: string;
  /** A one-line, TRUE gloss of what the option is (optional). */
  readonly detail?: string;
  /**
   * An optional STATIC sample rendered dim on the row (e.g. a spinner style's frame glyphs
   * `⠋ ⠙ ⠹ …`) — never animated, so no timer is introduced.
   */
  readonly sample?: string;
  /** Optional TrueColor swatch hexes rendered as compact `██` blocks next to the theme name. */
  readonly swatches?: readonly string[];
}

export interface ConfiguratorProps extends WithTheme {
  /** Overlay heading, e.g. `"theme — live preview"`. */
  readonly title: string;
  readonly options: readonly ConfiguratorOption[];
  /** The value active when the overlay opened — the initial highlight AND the Esc-restore target. */
  readonly currentName: string;
  /** Fired on every highlight move: apply the setting live WITHOUT persisting it (the preview). */
  readonly onPreview: (name: string) => void;
  /** Fired on Enter / a 1-9 quick-pick: keep + persist the value (the App appends the "(saved)" receipt). */
  readonly onCommit: (name: string) => void;
  /** Fired on Esc: restore the value active at open (the App re-applies the snapshotted `currentName`). */
  readonly onCancel: () => void;
  /** Optional visible row cap so tall option lists scroll cleanly on compact (e.g. 80x24) terminals. */
  readonly maxRows?: number;
  /** Optional terminal width for truncation (falls back to `useStdout()`). */
  readonly columns?: number;
}

function isHexColor(value: string | undefined): value is string {
  return value !== undefined && /^#[0-9a-fA-F]{6}$/.test(value);
}

/** Derive 5 uniform TrueColor swatches for non-designer themes so all rows align cleanly. */
function deriveThemeSwatches(themeName: string): readonly string[] {
  const resolved = resolveTuiTheme(themeName);
  const bg = isHexColor(resolved.panel) ? resolved.panel : isHexColor(resolved.border) ? resolved.border : "#1e1e24";
  const border = isHexColor(resolved.border) ? resolved.border : "#52525b";
  const accent = isHexColor(resolved.accent) ? resolved.accent : "#71717a";
  const bright = isHexColor(resolved.accentBright) ? resolved.accentBright : "#a1a1aa";
  const success = isHexColor(resolved.success) ? resolved.success : "#d4d4d8";
  return [bg, border, accent, bright, success];
}

function formatOptionDetail(opt: ConfiguratorOption, currentName: string): string | undefined {
  if (opt.detail === undefined) { return undefined; }
  let detail = opt.detail;
  if (opt.name === "matrix" && detail === "ember on coal") {
    detail = "warm amber on charcoal";
  }
  if (opt.name !== currentName) {
    detail = detail.replace(/\s*\(default\)/gi, "").trim();
  }
  return detail.length > 0 ? detail : undefined;
}

/** The row index the overlay opens on: the current value, or 0 when it is not in the list (pure). */
export function configuratorInitialIndex(
  options: readonly ConfiguratorOption[],
  currentName: string,
): number {
  const i = options.findIndex((o) => o.name === currentName);
  return i >= 0 ? i : 0;
}

export function Configurator({ theme, title, options, currentName, onPreview, onCommit, onCancel, maxRows, columns }: ConfiguratorProps) {
  const { stdout } = useStdout();
  const cols = Math.max(20, columns ?? stdout?.columns ?? 100);
  // Self-cap by terminal height: border(2) + title + hint + margin + 2 scroll lines + margin + footer = 9.
  const termRows = stdout?.rows;
  const compact = termRows !== undefined && termRows <= 20;
  const heightCap = termRows !== undefined && Number.isFinite(termRows) && termRows > 0
    ? Math.max(3, termRows - (compact ? 12 : 14))
    : undefined;
  const effectiveMaxRows = maxRows !== undefined && maxRows > 0
    ? (heightCap !== undefined ? Math.min(maxRows, heightCap) : maxRows)
    : heightCap;
  const initialIndex = configuratorInitialIndex(options, currentName);
  const [sel, setSelState] = useState(initialIndex);
  const selRef = useRef(initialIndex);
  const setSel = (next: number): void => {
    selRef.current = next;
    setSelState(next);
  };

  useInput((ch, key) => {
    const currentSel = selRef.current;
    const action = modelPickerAction(ch, key, currentSel, options.length);
    if (action.kind === "select") {
      // Enter on the highlight, or a digit jumping straight to the n-th row. `onCommit` applies the
      // value itself, so a quick-pick that skipped the intermediate previews still lands correctly.
      const picked = options[action.index];
      if (picked !== undefined) {
        onCommit(picked.name);
      }
    } else if (action.kind === "move") {
      const next = Math.min(Math.max(0, currentSel + action.delta), options.length - 1);
      if (next !== currentSel) {
        setSel(next);
        const opt = options[next];
        if (opt !== undefined) {
          onPreview(opt.name); // live, non-persisting — the whole TUI reflects the highlighted value
        }
      }
    } else if (action.kind === "cancel") {
      onCancel();
    }
  });

  const windowSize = effectiveMaxRows !== undefined && effectiveMaxRows > 0 && options.length > effectiveMaxRows ? effectiveMaxRows : options.length;
  const maxStart = Math.max(0, options.length - windowSize);
  const start = windowSize < options.length
    ? Math.min(maxStart, Math.max(0, sel - Math.floor(windowSize / 2)))
    : 0;
  const visible = options.slice(start, start + windowSize);
  const above = start;
  const below = Math.max(0, options.length - (start + visible.length));

  const hasSwatches = options.some((o) => o.swatches !== undefined && o.swatches.length > 0);
  const maxNumberLabelWidth = Math.max(
    0,
    ...options.map((o, idx) => `${idx + 1}. ${o.label}`.length)
  );
  const quickMax = Math.min(9, options.length);
  const quickHint = quickMax >= 2 ? `1-${quickMax} quick · ` : quickMax === 1 ? "1 quick · " : "";

  return (
    <Box
      borderStyle="round"
      borderColor={theme.glow}
      backgroundColor={theme.panel}
      flexDirection="column"
      paddingX={1}
      width={Math.min(cols, 110)}
    >
      <Text bold color={theme.accent} wrap="truncate-end">{title}</Text>
      {compact ? null : <Text color={theme.muted} wrap="truncate-end">{"live preview — arrow to try each · esc keeps the one you started with"}</Text>}
      <Box flexDirection="column" marginTop={compact ? 0 : 1}>
        {above > 0 ? <Text color={theme.dim} wrap="truncate-end">{`  ↑ ${above} more above`}</Text> : null}
        {visible.map((opt, offset) => {
          const i = start + offset;
          const active = sel === i;
          const isCurrent = opt.name === currentName;
          const numberedLabel = `${i + 1}. ${opt.label}`.padEnd(maxNumberLabelWidth);
          const swatches = cols < 60
            ? undefined
            : opt.swatches !== undefined && opt.swatches.length > 0
            ? opt.swatches
            : hasSwatches
              ? deriveThemeSwatches(opt.name)
              : undefined;
          const detail = formatOptionDetail(opt, currentName);
          return (
            <Text key={opt.name} wrap="truncate-end">
              <Text color={active ? theme.accentBright : theme.dim}>{active ? "▸ " : "  "}</Text>
              <Text color={active ? theme.accentBright : theme.text} bold={active} inverse={active}>
                {numberedLabel}
              </Text>
              {swatches !== undefined && swatches.length > 0 ? (
                <>
                  <Text>{"  "}</Text>
                  {swatches.map((hex, sIdx) => (
                    <Text key={`${opt.name}-sw-${sIdx}`} color={hex}>{"██"}</Text>
                  ))}
                </>
              ) : null}
              {detail !== undefined ? <Text color={theme.muted}>{`  ${detail}`}</Text> : null}
              {opt.sample !== undefined ? <Text color={theme.dim}>{`  ${opt.sample}`}</Text> : null}
              {isCurrent ? <Text color={theme.success}>{"  ● current"}</Text> : null}
            </Text>
          );
        })}
        {below > 0 ? <Text color={theme.dim} wrap="truncate-end">{`  ↓ ${below} more below`}</Text> : null}
      </Box>
      <Box marginTop={compact ? 0 : 1}>
        <Text color={theme.dim} wrap="truncate-end">{`↑/↓ preview · ${quickHint}enter keep · esc restore`}</Text>
      </Box>
    </Box>
  );
}
