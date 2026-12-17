import { Box, Text, useInput } from "ink";
import { useMemo, useRef, useState } from "react";
import type { GatewayCatalogTool } from "../../../gateway-client.js";
import { parseMouseEvent } from "../mouse.js";
import { PASTE_STALE_MS } from "../terminal-input-guard.js";
import type { WithTheme } from "../types.js";
import { deleteLastWord, filterChunkText } from "./SessionPicker.js";

export interface ToolsExplorerOverlayProps extends WithTheme {
  readonly tools: readonly GatewayCatalogTool[];
  readonly totalCatalogCount?: number;
  readonly initialQuery?: string;
  readonly loading?: boolean;
  readonly columns?: number;
  readonly maxVisible?: number;
  readonly onQueryChange?: (query: string) => void;
  readonly onSelect?: (tool: GatewayCatalogTool) => void;
  readonly onClose?: () => void;
}

/**
 * Interactive `/tools` quick-search overlay across Gateway's 2,000+ tools and local/MCP tools.
 */
export function ToolsExplorerOverlay({
  theme,
  tools,
  totalCatalogCount,
  initialQuery = "",
  loading = false,
  columns,
  maxVisible = 10,
  onQueryChange,
  onSelect,
  onClose
}: ToolsExplorerOverlayProps) {
  const [query, setQuery] = useState(initialQuery);
  const [selectedIdx, setSelectedIdx] = useState(0);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return tools;
    const terms = q.split(/\s+/).filter(Boolean);
    return tools.filter((t) => {
      const hay = `${t.name} ${t.connector} ${t.category} ${t.description}`.toLowerCase();
      return terms.every((term) => hay.includes(term));
    });
  }, [tools, query]);

  const clampedIdx = filtered.length === 0 ? 0 : Math.min(selectedIdx, filtered.length - 1);
  const windowStart = Math.max(0, Math.min(clampedIdx - Math.floor(maxVisible / 2), Math.max(0, filtered.length - maxVisible)));
  const visible = filtered.slice(windowStart, windowStart + maxVisible);

  const pasteEventAt = useRef<number | undefined>(undefined);

  useInput((ch, key) => {
    const input = ch ?? "";
    const at = Date.now();
    if (input === "[200~") { pasteEventAt.current = at; return; }
    if (input === "[201~") { pasteEventAt.current = undefined; return; }
    if (parseMouseEvent(input) !== undefined) { return; }
    const pasting = pasteEventAt.current !== undefined && at - pasteEventAt.current <= PASTE_STALE_MS;
    pasteEventAt.current = pasting ? at : undefined;
    if (pasting) {
      if (key.return) { return; }
      const text = !key.ctrl && !key.meta && !key.escape ? filterChunkText(input) : undefined;
      if (text !== undefined) {
        const next = query + text;
        setQuery(next);
        setSelectedIdx(0);
        onQueryChange?.(next);
      }
      return;
    }
    if (key.ctrl && input === "c") {
      onClose?.();
      return;
    }
    if (key.escape) {
      if (query.length > 0) {
        setQuery("");
        setSelectedIdx(0);
        onQueryChange?.("");
      } else {
        onClose?.();
      }
      return;
    }
    if (key.ctrl && input === "u") {
      setQuery("");
      setSelectedIdx(0);
      onQueryChange?.("");
      return;
    }
    if (key.ctrl && input === "w") {
      const next = deleteLastWord(query);
      setQuery(next);
      setSelectedIdx(0);
      onQueryChange?.(next);
      return;
    }
    if (key.ctrl || key.meta) {
      return;
    }
    if (key.return) {
      const chosen = filtered[clampedIdx];
      if (chosen && onSelect) onSelect(chosen);
      else onClose?.();
      return;
    }
    if (key.upArrow) {
      setSelectedIdx((i) => Math.max(0, i - 1));
      return;
    }
    if (key.downArrow) {
      setSelectedIdx((i) => Math.min(Math.max(0, filtered.length - 1), i + 1));
      return;
    }
    if (key.backspace || key.delete) {
      const next = query.slice(0, -1);
      setQuery(next);
      setSelectedIdx(0);
      onQueryChange?.(next);
      return;
    }
    const text = filterChunkText(input);
    if (text !== undefined) {
      const next = query + text;
      setQuery(next);
      setSelectedIdx(0);
      onQueryChange?.(next);
    }
  }, { isActive: true });

  const totalLabel = (totalCatalogCount ?? tools.length).toLocaleString("en-US");
  const maxWidth = columns !== undefined && columns > 20 ? Math.min(columns, 118) : undefined;

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={theme.accent}
      backgroundColor={theme.panel}
      paddingX={2}
      paddingY={1}
      {...(maxWidth !== undefined ? { width: maxWidth } : {})}
    >
      <Box>
        <Text color={theme.highlight} bold>{"⚡ Omega Tool Explorer"}</Text>
        <Text color={theme.muted}>{`  (${filtered.length} shown · ${totalLabel} catalog tools)`}</Text>
      </Box>
      <Box marginTop={1}>
        <Text color={theme.accent} bold>{"Search ▸ "}</Text>
        {query ? (
          <Text wrap="truncate-end">
            <Text color={theme.text}>{query}</Text>
            <Text color={theme.accent}>{"▍"}</Text>
          </Text>
        ) : (
          <Text wrap="truncate-end">
            <Text color={theme.accent}>{"▍"}</Text>
            <Text color={theme.dim}>{"search github, stripe, slack, jira, postgres, linear…"}</Text>
          </Text>
        )}
      </Box>

      <Box marginTop={1} flexDirection="column">
        {loading ? (
          <Text color={theme.muted}>{"Querying Future AGI Gateway tool catalog…"}</Text>
        ) : visible.length === 0 ? (
          <Text color={theme.warn}>{`No tools match "${query}".`}</Text>
        ) : (
          visible.map((tool, offset) => {
            const idx = windowStart + offset;
            const active = idx === clampedIdx;
            return (
              <Text key={tool.id} wrap="truncate-end">
                <Text color={active ? theme.accentBright : theme.dim}>{active ? "▸ " : "  "}</Text>
                <Text color={active ? theme.accentBright : theme.text} bold={active} inverse={active}>
                  {tool.name}
                </Text>
                <Text color={theme.accent}>{`  [${tool.connector}]`}</Text>
                <Text color={theme.muted}>{`  ${tool.description}`}</Text>
              </Text>
            );
          })
        )}
      </Box>

      <Box marginTop={1}>
        <Text color={theme.dim} wrap="truncate-end">
          {query.length > 0
            ? "Type to search · Ctrl-U/W clear · ↑/↓ navigate · Enter inspect · Esc clear filter"
            : "Type to search 2,000+ tools · ↑/↓ navigate · Enter inspect · Esc close"}
        </Text>
      </Box>
    </Box>
  );
}
