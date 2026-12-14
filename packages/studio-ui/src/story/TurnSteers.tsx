// Durable steer rows on a turn's own run (and any steers not already shown under an ask row): one concern, read-only.
// Renders nothing when there are zero steers (no empty list and no "0 steers" text).

import type { ReactElement } from "react";
import type { StudioRunSteer, StudioRunView } from "@omega/studio-protocol/client";
import { SteerRow } from "../chat/AskSteerAction.js";

/** Steers on a turn view that are not already displayed under one of its ask rows. */
export function directTurnSteers(view: StudioRunView | undefined): readonly StudioRunSteer[] {
  const steers = view?.steers;
  if (steers === undefined || steers.length === 0) return [];
  const askedRunIds = new Set<string>();
  for (const call of view?.askCalls ?? []) {
    if (call.ask.runId !== null) askedRunIds.add(call.ask.runId);
  }
  for (const pending of view?.pendingAsks ?? []) {
    if (pending.runId !== null) askedRunIds.add(pending.runId);
  }
  return steers.filter((steer) => !askedRunIds.has(steer.runId));
}

export function TurnSteers({ steers }: { readonly steers: readonly StudioRunSteer[] | undefined }): ReactElement | null {
  if (steers === undefined || steers.length === 0) return null;
  return (
    <div className="chat-asks turn-steers" data-testid="turn-steers">
      <ul className="chat-calls" aria-label="Steers">
        {steers.map((steer, index) => (
          <li key={`${index}:${steer.runId}:${steer.at}:${steer.status}`} className="chat-state" data-testid="turn-steer" data-status={steer.status}>
            <SteerRow steer={steer} />
          </li>
        ))}
      </ul>
    </div>
  );
}
