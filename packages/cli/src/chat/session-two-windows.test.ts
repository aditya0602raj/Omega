// Two windows on one saved chat, each with its own store object on the same files, as two omega processes have.
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentSpec, DurableRunStore, Message } from "@omega/core";
import { afterEach, describe, expect, it } from "vitest";
import {
  createForkedSession,
  persistSessionTitle,
  persistTranscript,
  persistTranscriptForRestart,
  restoreTranscript,
} from "./session-controls.js";
import { createChatSessionRuntime } from "./session-runtime.js";
import { ChatSessionStoreV2 } from "./session-store-v2.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const agent: AgentSpec = {
  id: "omega-chat",
  name: "omega chat",
  model: "fixture",
  instructions: "",
};
const turns = (...texts: string[]): Message[] =>
  texts.map((content, index) => ({ role: index % 2 === 0 ? "user" : "assistant", content }));

interface Window {
  readonly store: DurableRunStore;
  readonly id: string;
  readonly history: Message[];
}
function openWindow(root: string): Promise<Window> {
  const store = new ChatSessionStoreV2(path.join(root, "sessions.v2"));
  return createChatSessionRuntime({
    args: ["--session", "chat-1", "--project", "p1"],
    workspaceRoot: root,
    io: { sessionStore: store },
    agent,
    rsiEnabled: false,
  }).then((opened) => ({ store, id: opened.sessionRecord.id, history: opened.history }));
}
async function answer(window: Window, ...texts: string[]): Promise<void> {
  window.history.push(...turns(...texts));
  expect(await persistTranscript(window.store, window.id, window.history)).toEqual({ saved: true });
}
const restart = (window: Window): ReturnType<typeof persistTranscriptForRestart> =>
  persistTranscriptForRestart(window.store, window.id, window.history);
async function onDisk(window: Window): Promise<readonly unknown[]> {
  return restoreTranscript((await window.store.get(window.id))!).map((message) => message.content);
}
/** Window A with one turn, and window B opened on the same chat after it. */
async function two(): Promise<{ readonly a: Window; readonly b: Window }> {
  const root = mkdtempSync(path.join(os.tmpdir(), "omega-two-windows-"));
  roots.push(root);
  const a = await openWindow(root);
  await answer(a, "morning", "ok");
  const b = await openWindow(root);
  expect(b.history).toHaveLength(2);
  return { a, b };
}

describe("the save of a chat that starts again, while another window has it open too", () => {
  it("keeps the other window's newer turns when this one has nothing of its own to save", async () => {
    const { a, b } = await two();
    await answer(b, "afternoon", "done");
    expect(await restart(a)).toEqual({ saved: true, changedElsewhere: true });
    expect(await onDisk(a)).toEqual(["morning", "ok", "afternoon", "done"]);
  });

  it("does the same in a window that only opened the chat and never wrote to it", async () => {
    const { a, b } = await two();
    expect(await restart(b)).toEqual({ saved: true });
    await answer(a, "afternoon", "done");
    expect(await restart(b)).toEqual({ saved: true, changedElsewhere: true });
    expect(await onDisk(b)).toEqual(["morning", "ok", "afternoon", "done"]);
  });

  it("writes nothing when both have something new, and a fork then keeps both", async () => {
    const { a, b } = await two();
    await answer(b, "afternoon", "done");
    a.history.push(...turns("only here", "yes"));
    expect(await restart(a)).toEqual({ saved: false, changedElsewhere: true });
    expect(await onDisk(a)).toEqual(["morning", "ok", "afternoon", "done"]);
    const fork = await createForkedSession(a.store, agent, "chat-1", "p1", a.history, "");
    expect(await restart({ ...a, id: fork.durableRunId! })).toEqual({ saved: true });
  });

  it("saves what is not saved yet when no other window changed the chat", async () => {
    const { a, b } = await two();
    a.history.push(...turns("more", "yes"));
    await persistSessionTitle(b.store, b.id, "a new title"); // changes the record, not the chat
    expect(await restart(a)).toEqual({ saved: true });
    expect(await onDisk(a)).toEqual(["morning", "ok", "more", "yes"]);
  });
});
