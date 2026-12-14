// The runs a running reply's open asks started, plus live durable steers, from the run view (`pendingAsks`, `steers`):
// the stream's events name the ask call but not the child run Steer posts to. Read while the reply runs and one of its
// ask_agent calls has no result (or while running with steers), and read again when calls change or every few seconds.

import { useEffect, useState } from "react";
import type { StudioChatAgentMessage, StudioRunSteer } from "@omega/studio-protocol/client";
import { useOptionalConnection } from "../connection/ConnectionProvider.js";

const EVERY_MS = 3000;
export interface AskedRunOf { readonly runId: string; readonly agentId: string }
export interface AskedRunsState {
  readonly asked: ReadonlyMap<string, AskedRunOf>;
  readonly steers: readonly StudioRunSteer[] | undefined;
}

const EMPTY: ReadonlyMap<string, AskedRunOf> = new Map();

function sameSteers(a: readonly StudioRunSteer[] | undefined, b: readonly StudioRunSteer[] | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a.length !== b.length) return false;
  return a.every((item, i) => item.runId === b[i]!.runId && item.status === b[i]!.status && item.at === b[i]!.at);
}

/** The asked runs and live durable steers of a running reply; falls back to `message.steers` once settled. */
export function useAskedRunsState(message: StudioChatAgentMessage): AskedRunsState {
  const context = useOptionalConnection();
  const [found, setFound] = useState<ReadonlyMap<string, AskedRunOf>>(EMPTY);
  const [liveSteers, setLiveSteers] = useState<readonly StudioRunSteer[] | undefined>(undefined);
  const waiting = message.status === "running" && message.toolCalls.some((call) => call.name === "ask_agent" && call.ok === null);
  const key = message.toolCalls.map((call) => `${call.id}:${call.ok}`).join(",");
  const connection = context?.connection;
  const epoch = context?.epoch;
  useEffect(() => {
    if (!waiting || connection === undefined) return;
    let live = true;
    const read = (): void => {
      connection.call((api) => api.getRun(message.runId)).then((view) => {
        if (!live) return;
        const asks = (view.pendingAsks ?? []).flatMap((ask) => ask.runId === null || ask.agentId === null ? [] : [[ask.callId, { runId: ask.runId, agentId: ask.agentId }] as const]);
        setFound((before) => (before.size === asks.length && asks.every(([id, ask]) => before.get(id)?.runId === ask.runId) ? before : new Map(asks)));
        setLiveSteers((before) => (sameSteers(before, view.steers) ? before : view.steers));
      }, () => undefined);
    };
    read();
    const timer = setInterval(read, EVERY_MS);
    return () => { live = false; clearInterval(timer); };
  }, [connection, epoch, waiting, key, message.runId]);
  return { asked: waiting ? found : EMPTY, steers: waiting ? (liveSteers ?? message.steers) : message.steers };
}

/** The asked run of each of the reply's waiting ask_agent calls, by call id; empty unless the reply runs. */
export function useAskedRuns(message: StudioChatAgentMessage): ReadonlyMap<string, AskedRunOf> {
  return useAskedRunsState(message).asked;
}
