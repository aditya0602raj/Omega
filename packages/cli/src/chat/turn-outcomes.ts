export function emptyTurnOutcomes() {
  return { submitted: 0, completed: 0, interrupted: 0, failed: 0 };
}

export type TurnOutcomes = ReturnType<typeof emptyTurnOutcomes>;

export function outcomeLine(counts: TurnOutcomes): string {
  return `Turns: ${counts.submitted} submitted · ${counts.completed} completed · ${counts.interrupted} interrupted · ${counts.failed} failed`
    + "\n  Reported tokens include partial usage when available; not billed spend.";
}
