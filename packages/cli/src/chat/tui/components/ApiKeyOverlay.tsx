import { Box, Text, useInput, useStdout } from "ink";
import { useRef, useState } from "react";
import type { WithTheme } from "../types.js";
import { sanitizeStrayPromptText } from "../terminal-input.js";
import { API_KEY_VENDOR_CHOICES } from "../../auth-actions.js";
import { deleteLastWord } from "./SessionPicker.js";

/**
 * Vendors that accept a pasted API key: every Connect vendor except the keyless local servers, with its
 * `VENDOR_PROFILES` label (auth-actions.API_KEY_VENDOR_CHOICES). It used to be a hand-written list of 8.
 */
export const API_KEY_OVERLAY_VENDORS: readonly { readonly id: string; readonly label: string }[] = API_KEY_VENDOR_CHOICES;

/** How many vendor rows the list shows at once; ↑/↓ scroll it, and a "↑/↓ N more" line counts the rest. */
export const API_KEY_OVERLAY_VISIBLE_VENDORS = 6;

/** The first vendor row shown for highlight `sel` in a list of `count` rows, `visible` at a time. */
export function apiKeyVendorWindowStart(sel: number, count: number, visible = API_KEY_OVERLAY_VISIBLE_VENDORS): number {
  if (count <= visible) return 0;
  return Math.min(Math.max(0, sel - Math.floor(visible / 2)), count - visible);
}

interface ApiKeyKey {
  readonly upArrow?: boolean;
  readonly downArrow?: boolean;
  readonly tab?: boolean;
  readonly shift?: boolean;
  readonly return?: boolean;
  readonly escape?: boolean;
  readonly backspace?: boolean;
  readonly delete?: boolean;
  readonly ctrl?: boolean;
  readonly meta?: boolean;
}

export type ApiKeyOverlayAction =
  | { readonly kind: "submit" }
  | { readonly kind: "moveVendor"; readonly delta: -1 | 1 }
  | { readonly kind: "pickVendor"; readonly index: number }
  | { readonly kind: "backspace" }
  | { readonly kind: "clear" }
  | { readonly kind: "deleteWord" }
  | { readonly kind: "append"; readonly ch: string }
  | { readonly kind: "cancel" }
  | { readonly kind: "noop" };

/** Only visible ASCII (incl. the `-`, `_`, `.` API keys use); anything with a control/escape char is rejected. */
const PRINTABLE_KEY_RUN = /^[\x21-\x7e]+$/;

/**
 * The part of a raw chunk that can belong to a secret. The session runs in bracketed-paste mode and
 * this overlay has no paste decoder, so Ink hands it the markers as printable chunks (`[200~`,
 * `[201~`, ESC stripped): accepted verbatim they were stored INSIDE the key, masked, and every turn
 * then failed authentication. A key copied with its trailing newline was rejected whole instead.
 * Markers, escape sequences and line breaks are dropped; what remains must be visible ASCII.
 */
export function secretInputText(ch: string): string | undefined {
  const cleaned = sanitizeStrayPromptText(ch)?.replace(/[\r\n\t]/g, "");
  return cleaned !== undefined && cleaned.length > 0 && PRINTABLE_KEY_RUN.test(cleaned) ? cleaned : undefined;
}

/**
 * Pure key dispatch — exported for deterministic tests (no Ink/stdin). Every visible ASCII character —
 * including leading digits `1`–`9` (used by Z.AI, hex, and UUID-prefixed API keys) — appends to the key
 * rather than switching vendors, so typing or pasting a key never truncates or saves under the wrong vendor.
 * Use ↑/↓ or Tab to pick the vendor.
 */
export function apiKeyOverlayAction(ch: string, key: ApiKeyKey, _keyEmpty = false): ApiKeyOverlayAction {
  // Ctrl-C is the universal way out; it is never a character of the key.
  if (key.escape || (key.ctrl === true && ch === "c")) { return { kind: "cancel" }; }
  if (key.ctrl === true && ch === "u") { return { kind: "clear" }; }
  if (key.ctrl === true && ch === "w") { return { kind: "deleteWord" }; }
  if (key.return) { return { kind: "submit" }; }
  if (key.upArrow || (key.tab === true && key.shift === true)) { return { kind: "moveVendor", delta: -1 }; }
  if (key.downArrow || key.tab) { return { kind: "moveVendor", delta: 1 }; }
  if (key.backspace || key.delete) { return { kind: "backspace" }; }
  if (!key.ctrl && !key.meta && ch.length > 0) {
    const text = secretInputText(ch);
    if (text !== undefined) { return { kind: "append", ch: text }; }
  }
  return { kind: "noop" };
}

export interface ApiKeyOverlayProps extends WithTheme {
  readonly onSubmit: (vendor: string, key: string) => void;
  readonly onCancel?: () => void;
  /**
   * Ask for THIS vendor's key only (TUI-B06, audit FR-03): picking a provider that has no key in `/model`
   * opens the field for it. The vendor list is not shown, ↑/↓ do nothing, and digits are part of the key.
   */
  readonly vendor?: string;
  /** With `vendor`: the model the switch goes to once the key is saved (shown, so the user knows what Enter does). */
  readonly switchTo?: string;
  /** Optional viewport dimensions (falls back to `useStdout()`). */
  readonly columns?: number;
  readonly rows?: number;
}

/**
 * Secure in-TUI API-key entry (Phase AUTH). Pick a vendor (↑/↓ or Tab), paste/type the key (MASKED — never
 * echoed to the screen/scrollback), Enter to store it. The key never appears in the transcript. With
 * `vendor`, the field is for that vendor alone.
 */
export function ApiKeyOverlay({ theme, onSubmit, onCancel, vendor, switchTo, columns, rows }: ApiKeyOverlayProps) {
  const { stdout } = useStdout();
  const cols = Math.max(20, columns ?? stdout?.columns ?? 80);
  const termRows = rows ?? stdout?.rows;
  const compact = termRows !== undefined && termRows <= 20;
  const vendors = API_KEY_OVERLAY_VENDORS;
  const lockedIndex = vendor !== undefined ? vendors.findIndex((v) => v.id === vendor) : -1;
  const locked = lockedIndex >= 0 ? vendors[lockedIndex] : undefined;
  const [vendorSel, setVendorSelState] = useState(Math.max(0, lockedIndex));
  const [key, setKeyState] = useState("");
  const [emptyNotice, setEmptyNotice] = useState(false);
  // The input handler reads the latest key and vendor from refs, not from the render it was created in: Ink
  // re-attaches the handler only after a render commits, so an Enter right behind the last keystroke used to
  // meet the previous render's empty key and was dropped.
  const keyRef = useRef("");
  const vendorSelRef = useRef(Math.max(0, lockedIndex));
  const setKey = (next: string): void => {
    keyRef.current = next;
    setKeyState(next);
    if (next.length > 0) setEmptyNotice(false);
  };
  const setVendorSel = (next: number): void => { vendorSelRef.current = next; setVendorSelState(next); };

  useInput((ch, k) => {
    const action = apiKeyOverlayAction(ch, k);
    if (action.kind === "submit") {
      if (keyRef.current.trim().length > 0) {
        onSubmit((locked ?? vendors[vendorSelRef.current]!).id, keyRef.current.trim());
      } else {
        setEmptyNotice(true);
      }
    } else if (action.kind === "moveVendor") {
      if (locked === undefined) { setVendorSel(Math.min(Math.max(0, vendorSelRef.current + action.delta), vendors.length - 1)); }
    } else if (action.kind === "pickVendor") {
      if (action.index < vendors.length) { setVendorSel(action.index); }
    } else if (action.kind === "backspace") {
      setKey(keyRef.current.slice(0, -1));
    } else if (action.kind === "clear") {
      setKey("");
    } else if (action.kind === "deleteWord") {
      setKey(deleteLastWord(keyRef.current));
    } else if (action.kind === "append") {
      setKey(keyRef.current + action.ch);
    } else if (action.kind === "cancel") {
      onCancel?.();
    }
  });

  const maxBullets = Math.max(8, Math.min(40, cols - 14));
  const masked = key.length > 0 ? "•".repeat(Math.min(key.length, maxBullets)) : "";
  const countBadge = key.length > maxBullets ? ` (${key.length} chars)` : "";
  const visibleVendors = termRows !== undefined && termRows <= 17
    ? 3
    : compact
      ? 4
      : API_KEY_OVERLAY_VISIBLE_VENDORS;
  const start = apiKeyVendorWindowStart(vendorSel, vendors.length, visibleVendors);
  const shown = vendors.slice(start, start + visibleVendors);
  const below = vendors.length - start - shown.length;
  return (
    <Box
      borderStyle="round"
      borderColor={theme.glow}
      backgroundColor={theme.panel}
      flexDirection="column"
      paddingX={1}
      width={Math.min(cols, 100)}
    >
      <Text bold color={theme.accent} wrap="truncate-end">{locked !== undefined ? `${locked.label} needs an API key` : "enter an API key"}</Text>
      {locked !== undefined ? (
        <Box marginTop={compact ? 0 : 1}>
          <Text color={theme.muted} wrap="truncate-end">{`paste it to switch to ${switchTo ?? locked.label}`}</Text>
        </Box>
      ) : (
        <Box flexDirection="column" marginTop={compact ? 0 : 1}>
          {start > 0 ? <Text color={theme.dim} wrap="truncate-end">{`  ↑ ${start} more`}</Text> : null}
          {shown.map((v, offset) => {
            const i = start + offset;
            return (
              <Text key={v.id} wrap="truncate-end">
                <Text color={i === vendorSel ? theme.accentBright : theme.dim}>{i === vendorSel ? "▸ " : "  "}</Text>
                <Text color={i === vendorSel ? theme.accentBright : theme.text} bold={i === vendorSel} inverse={i === vendorSel}>{` ${v.label} `}</Text>
              </Text>
            );
          })}
          {below > 0 ? <Text color={theme.dim} wrap="truncate-end">{`  ↓ ${below} more`}</Text> : null}
        </Box>
      )}
      <Box marginTop={compact ? 0 : 1}>
        <Text wrap="truncate-end">
          <Text color={theme.muted}>{"key: "}</Text>
          {/* S19: the placeholder is DIM (not `text`) so it doesn't read like already-entered input. */}
          <Text color={masked.length > 0 ? theme.text : theme.dim}>{masked.length > 0 ? masked : "(paste your key)"}</Text>
          <Text color={theme.accent}>{"▍"}</Text>
          {countBadge.length > 0 ? <Text color={theme.dim}>{countBadge}</Text> : null}
        </Text>
      </Box>
      {emptyNotice ? (
        <Box marginTop={compact ? 0 : 1}>
          <Text color={theme.warn} wrap="truncate-end">{"paste or type an API key before pressing Enter (esc cancels)"}</Text>
        </Box>
      ) : null}
      {/* S25: a "where it's stored" reassurance (the sibling AuthOverlay has one) — local + masked, never in scrollback. */}
      {!compact ? (
        <Box marginTop={1}>
          <Text color={theme.dim} wrap="truncate-end">{"stored in your local Omega config · masked here, never shown in the transcript"}</Text>
        </Box>
      ) : null}
      <Box marginTop={compact ? 0 : 1}>
        <Text color={theme.dim}>{locked !== undefined
          ? "paste key (hidden) · enter save and switch · esc or ctrl-c cancel"
          : "↑/↓ or tab pick vendor · paste key (hidden) · enter save · esc or ctrl-c cancel"}</Text>
      </Box>
    </Box>
  );
}
