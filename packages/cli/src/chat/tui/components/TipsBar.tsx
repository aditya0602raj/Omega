import { memo, useEffect, useState } from "react";
import { Box, Text } from "ink";
import type { WithTheme } from "../types.js";
import { DEFAULT_MOTION_LEVEL, type MotionLevel } from "../motion.js";
import { CURATED_OMEGA_TIPS, selectFooterTip } from "../tips-catalog.js";

/** Rotate idle tips calmly every 35s (> idle measurement window) when animations are active. */
export const TIPS_ROTATION_INTERVAL_MS = 35_000;

export interface TipsBarProps extends WithTheme {
  readonly visible: boolean;
  readonly turnCount: number;
  readonly motion?: MotionLevel;
  readonly columns?: number;
  readonly rotationIntervalMs?: number;
}

export const TipsBar = memo(function TipsBar({
  theme,
  visible,
  turnCount,
  motion = DEFAULT_MOTION_LEVEL,
  columns,
  rotationIntervalMs = TIPS_ROTATION_INTERVAL_MS,
}: TipsBarProps) {
  const [idleTick, setIdleTick] = useState(0);

  useEffect(() => {
    if (!visible || motion === "off" || rotationIntervalMs <= 0) return;
    const timer = setInterval(() => {
      setIdleTick((t) => (t + 1) % CURATED_OMEGA_TIPS.length);
    }, rotationIntervalMs);
    if (typeof timer.unref === "function") timer.unref();
    return () => clearInterval(timer);
  }, [visible, motion, rotationIntervalMs]);

  if (!visible) return null;

  const tip = selectFooterTip(turnCount, idleTick);
  return (
    <Box {...(columns !== undefined ? { width: Math.max(1, Math.floor(columns)) } : {})}>
      <Text color={theme.dim} dimColor wrap="truncate-end">
        {`tip · ${tip.text}`}
      </Text>
    </Box>
  );
});
