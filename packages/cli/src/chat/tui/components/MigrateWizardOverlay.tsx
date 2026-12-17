import { Box, Text, useInput, useStdout } from "ink";
import type { MigrationPlan } from "../../../migrate/types.js";
import { asDesignerThemeTokens } from "../themes.js";
import type { WithTheme } from "../types.js";

export interface MigrateWizardOverlayProps extends WithTheme {
  readonly plan: MigrationPlan;
  readonly statusMessage?: string;
  readonly lastBackupId?: string;
  readonly columns?: number;
  readonly onDryRun?: () => void;
  readonly onApply?: () => void;
  readonly onRollback?: () => void;
  readonly onClose?: () => void;
}

function clip(text: string, width: number): string {
  if (text.length <= width) return text.padEnd(width);
  return `${text.slice(0, Math.max(1, width - 1))}…`;
}

/**
 * Interactive `/migrate` 1-Command Migration Wizard Overlay.
 * Shows detected setups side-by-side (`SOURCE -> OMEGA TARGET`), guarantees read-only source files,
 * and supports Dry-Run preview, Atomic Apply with timestamped backup, and 1-click Rollback.
 */
export function MigrateWizardOverlay({
  theme,
  plan,
  statusMessage,
  lastBackupId,
  columns,
  onDryRun,
  onApply,
  onRollback,
  onClose
}: MigrateWizardOverlayProps) {
  const tokens = asDesignerThemeTokens(theme);
  const { stdout } = useStdout();

  useInput(
    (ch, key) => {
      if (key.escape || (key.ctrl && ch === "c")) {
        onClose?.();
        return;
      }
      if (key.ctrl || key.meta) {
        return;
      }
      if (key.return || ch === "a" || ch === "A") {
        onApply?.();
        return;
      }
      if (ch === "d" || ch === "D") {
        onDryRun?.();
        return;
      }
      if (ch === "r" || ch === "R") {
        onRollback?.();
      }
    },
    { isActive: onApply !== undefined || onDryRun !== undefined || onRollback !== undefined || onClose !== undefined }
  );

  const cols = columns ?? stdout?.columns ?? 110;
  const width = cols > 20 ? Math.min(cols, 114) : undefined;
  const innerWidth = Math.max(48, (width ?? cols) - 4);
  const visibleRows = plan.rows.slice(0, 10);
  const sourceW = Math.min(14, Math.max(6, ...visibleRows.map((r) => r.sourceLabel.length)));
  const remaining = Math.max(24, innerWidth - sourceW - 9);
  const maxFrom = Math.max(11, ...visibleRows.map((r) => r.fromDisplay.length));
  const maxTo = Math.max(12, ...visibleRows.map((r) => r.toTarget.length));
  const maxDetail = Math.max(6, ...visibleRows.map((r) => r.detail.length));

  let fromW: number;
  let toW: number;
  let detailW: number;
  if (maxFrom + maxTo + maxDetail <= remaining) {
    fromW = maxFrom;
    toW = maxTo;
    detailW = Math.max(maxDetail, remaining - fromW - toW);
  } else {
    fromW = Math.min(maxFrom, Math.max(12, Math.floor(remaining * 0.34)));
    toW = Math.min(maxTo, Math.max(12, Math.floor(remaining * 0.34)));
    detailW = Math.max(8, remaining - fromW - toW);
    if (fromW < maxFrom && detailW > maxDetail) {
      const give = Math.min(maxFrom - fromW, detailW - maxDetail);
      fromW += give;
      detailW -= give;
    }
    if (toW < maxTo && detailW > maxDetail) {
      const give = Math.min(maxTo - toW, detailW - maxDetail);
      toW += give;
      detailW -= give;
    }
  }

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={tokens.modalBorder}
      backgroundColor={tokens.modalBg}
      paddingX={1}
      paddingY={1}
      {...(width !== undefined ? { width } : {})}
    >
      <Box>
        <Text color={tokens.highlight} bold wrap="truncate-end">{"Migrate settings"}</Text>
        <Text color={tokens.muted}>{`  (${plan.selectedSources.length} source${plan.selectedSources.length === 1 ? "" : "s"} · ${plan.rows.length} item${plan.rows.length === 1 ? "" : "s"})`}</Text>
      </Box>

      <Box marginTop={1} flexDirection="column">
        <Text wrap="truncate-end">
          <Text color={tokens.muted}>{"Detected  : "}</Text>
          {plan.selectedSources.length > 0 ? (
            <Text color={tokens.accentBright} bold>{plan.selectedSources.join(" · ")}</Text>
          ) : (
            <Text color={tokens.warn}>{"None detected in workspace or home"}</Text>
          )}
        </Text>
        <Text wrap="truncate-end">
          <Text color={tokens.muted}>{"Guarantee : "}</Text>
          <Text color={tokens.success} bold>{"READ-ONLY source files"}</Text>
          <Text color={tokens.muted}>{" · Timestamped backup in .omega/backups/ · 1-click rollback"}</Text>
        </Text>
      </Box>

      {visibleRows.length > 0 ? (
        <Box marginTop={1} flexDirection="column">
          <Text color={tokens.accent} bold wrap="truncate-end">
            {`${clip("SOURCE", sourceW)} │ ${clip("IMPORT ITEM", fromW)} → ${clip("OMEGA TARGET", toW)} │ DETAIL`}
          </Text>
          <Text color={tokens.border} wrap="truncate-end">
            {`${"─".repeat(sourceW)}─┼─${"─".repeat(fromW)}───${"─".repeat(toW)}─┼─${"─".repeat(detailW)}`}
          </Text>
          {visibleRows.map((row, idx) => (
            <Text key={`${row.sourceId}-${row.fromDisplay}-${idx}`} wrap="truncate-end">
              <Text color={tokens.accentBright}>{clip(row.sourceLabel, sourceW)}</Text>
              <Text color={tokens.border}>{" │ "}</Text>
              <Text color={tokens.text}>{clip(row.fromDisplay, fromW)}</Text>
              <Text color={tokens.highlight}>{" → "}</Text>
              <Text color={tokens.success} bold>{clip(row.toTarget, toW)}</Text>
              <Text color={tokens.border}>{" │ "}</Text>
              <Text color={tokens.muted}>{row.detail}</Text>
            </Text>
          ))}
        </Box>
      ) : null}

      {lastBackupId ? (
        <Box marginTop={1}>
          <Text color={tokens.success} wrap="truncate-end">
            {`✓ Backup ready: ${lastBackupId}  (press [r] for 1-click rollback)`}
          </Text>
        </Box>
      ) : null}

      {statusMessage ? (
        <Box marginTop={1}>
          <Text color={tokens.accentBright} bold wrap="truncate-end">
            {statusMessage}
          </Text>
        </Box>
      ) : null}

      <Box marginTop={1}>
        <Text color={tokens.dim}>
          {"[d] dry-run preview · [Enter / a] atomic apply · [r] 1-click rollback · [Esc] close"}
        </Text>
      </Box>
    </Box>
  );
}
