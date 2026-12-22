/** `/dream` in a chat with a memory file as chat makes it: it runs, is undone in full, and one that was stopped can be undone in the next chat. */
import { mkdirSync, readdirSync } from "node:fs";
import path from "node:path";
import { DreamingEngine, FileMemoryStore } from "@omega/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chatCommand } from "../chat-command.js";
import { freshChatRoot, startScriptedModel } from "./chat-forge-scripted.test-helper.js";
import { createChatMemoryStore, withChatMemoryWritePolicy } from "./chat-memory-policy.js";
import { recordDirectoryTrustDecision } from "./directory-trust.js";
import { withKnownCredentialMemoryWrites } from "./known-credential-memory.js";
import { createLiveTuiController } from "./tui/live-controller.js";
import type { TuiMessage } from "./tui/types.js";

const disposers: (() => unknown)[] = [];
afterEach(async () => {
  for (const dispose of disposers.splice(0).reverse()) await dispose();
});

async function project() {
  const root = freshChatRoot("omega-dream-in-chat-");
  disposers.push(root.dispose);
  const model = await startScriptedModel(() => ({ text: "done" }));
  disposers.push(() => model.close());
  const env: NodeJS.ProcessEnv = { ...process.env, ...root.env, ...model.env, CI: "" };
  recordDirectoryTrustDecision({
    workspaceRoot: root.project,
    decision: "trusted",
    sessionId: "test",
    env,
  });
  const file = path.join(root.project, ".omega", "chat-memory.json");
  mkdirSync(path.dirname(file));
  vi.stubEnv("OMEGA_HOME", env.OMEGA_HOME ?? path.join(root.project, "..", "home"));
  disposers.push(() => vi.unstubAllEnvs());
  const store = createChatMemoryStore(file, env);
  for (const day of ["Monday", "Tuesday", "Friday"])
    await store.put({
      kind: "episodic",
      scope: "workspace",
      workspaceId: "project",
      content: `The api deploy on ${day} went to the west region after review`,
      importance: 0.5,
      tags: ["deploy", "api"],
    });
  for (let copy = 0; copy < 2; copy += 1)
    await store.put({
      kind: "semantic",
      scope: "workspace",
      workspaceId: "project",
      content: "The team ships on Tuesdays",
      importance: 0.5,
      tags: ["ship"],
    });
  const contents = async (): Promise<string[]> =>
    (await createChatMemoryStore(file, env).list(undefined, { allTenants: true }))
      .map((record) => JSON.stringify(record))
      .sort();
  return { root, env, file, contents, before: await contents() };
}
type Chat = Awaited<ReturnType<typeof project>>;

async function lineChat(
  chat: Chat,
  input: readonly string[],
): Promise<{ readonly code: number; readonly said: string }> {
  let said = "";
  const code = await chatCommand(
    ["--backend", "gateway", "--project", "project", "--no-tui", "--no-onboarding"],
    {
      stdout: { write: (text: string | Uint8Array) => ((said += String(text)), true) },
      stdin: (async function* () {
        yield* [...input, "/exit"];
      })(),
      isTty: true,
      readControlLine: async () => "",
      workspace: chat.root.project,
      env: chat.env,
    },
  );
  return { code, said };
}
const dreamId = (text: string): string =>
  /dream rollback (dream_[\w-]+)/u.exec(text)?.[1] ?? "no dream";

describe("/dream", () => {
  it("in line mode runs, is listed and is rolled back in full", async () => {
    const chat = await project();
    const { code, said } = await lineChat(chat, [
      "/dream --dry-run",
      "/dream",
      "/dream status",
      "/dream history",
    ]);
    expect(said).toContain("Dream cycle complete");
    expect(said).toContain("[applied] merged=3");
    expect(code).toBe(0);
    expect(await chat.contents()).not.toEqual(chat.before);
    const back = await lineChat(chat, [`/dream rollback ${dreamId(said)}`, "/dream history"]);
    expect(back.said).toContain("byte-exact=true");
    expect(back.said).toContain("[rolled_back]");
    expect(await chat.contents()).toEqual(chat.before);
  }, 120_000);

  it("in the full screen runs and is rolled back in full", async () => {
    const chat = await project();
    const messages: TuiMessage[] = [];
    const controller = createLiveTuiController({
      io: { workspace: chat.root.project, env: chat.env },
      args: ["--backend", "gateway", "--no-society-auto", "--project", "project"],
      workspaceRoot: chat.root.project,
    });
    disposers.push(() => controller.shutdown?.());
    const nothing = (): void => undefined;
    await controller.start({
      onMessage: (message) => messages.push(message),
      onStreamDelta: nothing,
      onStreamEnd: nothing,
      onTool: nothing,
      onThinking: nothing,
      onStatus: nothing,
      onApproval: nothing,
      onModelOptions: nothing,
      onExit: nothing,
    });
    const text = (): string => messages.map((message) => message.text).join("\n");
    controller.dispatchSlash!("/dream");
    await vi.waitFor(() => expect(text()).toContain("Dream cycle complete"), 20_000);
    controller.dispatchSlash!(`/dream rollback ${dreamId(text())}`);
    await vi.waitFor(() => expect(text()).toContain("byte-exact=true"), 20_000);
    expect(await chat.contents()).toEqual(chat.before);
  }, 120_000);

  it("that was stopped is listed in the next chat and rolled back in full", async () => {
    const chat = await project();
    const store = createChatMemoryStore(chat.file, chat.env);
    const inside = store as unknown as Record<
      "flush" | "load",
      (...given: unknown[]) => Promise<unknown>
    >;
    const flush = inside.flush.bind(store);
    let writes = 0;
    inside.flush = async (...given) => {
      const done = await flush(...given);
      if ((writes += 1) === 2) {
        inside.flush = inside.load = () => Promise.reject(new Error("the process is gone"));
        throw new Error("the process is gone");
      }
      return done;
    };
    await new DreamingEngine({ store: withKnownCredentialMemoryWrites(store, chat.env) })
      .runDreamCycle()
      .catch(() => undefined);
    expect(await chat.contents()).not.toEqual(chat.before);
    const { said } = await lineChat(chat, ["/dream history"]);
    const id = /(dream_[\w-]+) \[interrupted\]/u.exec(said)?.[1];
    expect(id).toBeDefined();
    expect((await lineChat(chat, [`/dream rollback ${id}`])).said).toContain("byte-exact=true");
    expect(await chat.contents()).toEqual(chat.before);
    expect(
      readdirSync(path.dirname(chat.file), { recursive: true }).filter((name) =>
        String(name).includes(".open"),
      ),
    ).toEqual([]);
  }, 120_000);
});

it("the wrappers chat puts around a memory store answer for every member of the store inside", async () => {
  const chat = await project();
  const store = new FileMemoryStore(chat.file);
  for (const wrapped of [
    withKnownCredentialMemoryWrites(store, chat.env),
    withChatMemoryWritePolicy(store),
    withKnownCredentialMemoryWrites(withChatMemoryWritePolicy(store), chat.env),
  ])
    for (const key of Reflect.ownKeys(store))
      expect(
        () => (wrapped as unknown as Record<PropertyKey, unknown>)[key],
        String(key),
      ).not.toThrow();
});
