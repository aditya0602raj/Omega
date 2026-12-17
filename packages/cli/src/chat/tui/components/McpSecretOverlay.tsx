import { Box, Text, useInput, useStdout } from "ink";
import { useRef, useState } from "react";
import type { WithTheme } from "../types.js";
import { apiKeyOverlayAction } from "./ApiKeyOverlay.js";
import { deleteLastWord } from "./SessionPicker.js";

export interface McpSecretOverlayProps extends WithTheme {
  /** The env var the value is stored under (e.g. NOTION_TOKEN). Shown; the VALUE is never echoed. */
  readonly envVarName: string;
  readonly onSubmit: (value: string) => void;
  readonly onCancel?: () => void;
  /** Optional viewport width (falls back to `useStdout()`). */
  readonly columns?: number;
}

/**
 * Phase MCP slice 3b — secure in-TUI entry of an MCP server secret for a named env var. The value is MASKED
 * (never echoed to the screen/scrollback) and stored to the governed 0600 secret file. Reuses the pure
 * `apiKeyOverlayAction` keystroke reducer (move-vendor is a no-op here — there's one fixed target).
 */
export function McpSecretOverlay({ theme, envVarName, onSubmit, onCancel, columns }: McpSecretOverlayProps) {
  const { stdout } = useStdout();
  const cols = Math.max(20, columns ?? stdout?.columns ?? 80);
  const [value, setValueState] = useState("");
  const [emptyNotice, setEmptyNotice] = useState(false);
  const valueRef = useRef("");
  const setValue = (next: string): void => {
    valueRef.current = next;
    setValueState(next);
    if (next.length > 0) setEmptyNotice(false);
  };

  useInput((ch, k) => {
    const action = apiKeyOverlayAction(ch, k);
    if (action.kind === "submit") {
      if (valueRef.current.trim().length > 0) {
        onSubmit(valueRef.current.trim());
      } else {
        setEmptyNotice(true);
      }
    } else if (action.kind === "backspace") {
      setValue(valueRef.current.slice(0, -1));
    } else if (action.kind === "clear") {
      setValue("");
    } else if (action.kind === "deleteWord") {
      setValue(deleteLastWord(valueRef.current));
    } else if (action.kind === "append") {
      setValue(valueRef.current + action.ch);
    } else if (action.kind === "cancel") {
      onCancel?.();
    }
    // moveVendor → ignored (single fixed target)
  });

  const maxBullets = Math.max(8, Math.min(40, cols - 16));
  const masked = value.length > 0 ? "•".repeat(Math.min(value.length, maxBullets)) : "";
  const countBadge = value.length > maxBullets ? ` (${value.length} chars)` : "";
  return (
    <Box
      borderStyle="round"
      borderColor={theme.glow}
      backgroundColor={theme.panel}
      flexDirection="column"
      paddingX={1}
      width={Math.min(cols, 100)}
    >
      <Text bold color={theme.accent} wrap="truncate-end">{`enter the secret for ${envVarName}`}</Text>
      <Box marginTop={1}>
        <Text wrap="truncate-end">
          <Text color={theme.muted}>{"value: "}</Text>
          <Text color={masked.length > 0 ? theme.text : theme.dim}>{masked.length > 0 ? masked : "(paste it — the value stays hidden)"}</Text>
          <Text color={theme.accent}>{"▍"}</Text>
          {countBadge.length > 0 ? <Text color={theme.dim}>{countBadge}</Text> : null}
        </Text>
      </Box>
      {emptyNotice ? (
        <Box marginTop={1}>
          <Text color={theme.warn} wrap="truncate-end">{"paste or type a secret before pressing Enter (esc cancels)"}</Text>
        </Box>
      ) : null}
      <Box marginTop={1}>
        <Text color={theme.dim} wrap="truncate-end">{"saved privately in ~/.omega/mcp-secrets.json · ctrl-u clear · Enter save · Esc cancel"}</Text>
      </Box>
    </Box>
  );
}
