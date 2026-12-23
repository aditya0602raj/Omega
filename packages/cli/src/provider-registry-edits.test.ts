import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { recordDirectoryTrustDecision } from "./chat/directory-trust.js";
import { OMEGA_TOOL_CALL_ENV } from "./chat/tool-call-ancestry.js";
import { RedactedSecret } from "./connect/redacted-secret.js";
import { resetModelRegistryCache } from "./connect/model-registry-overlay.js";
import { overlayCustomProviders } from "./connect/model-registry-providers.js";
import { projectProviderEntries } from "./connect/project-provider-boundary.js";
import { modelsRegistryCommand, providersRegistryCommand } from "./models-registry-command.js";
import { OmegaProviderStore } from "./providers/provider-store.js";

const GLOBAL_KEY = "fake-global-key";
const PROJECT_KEY = "fake-project-key";
const GLOBAL_URL = "http://127.0.0.1:18961/v1";
const PROJECT_URL = "http://127.0.0.1:18962/v1";

let root: string;
let home: string;
let project: string;
let env: NodeJS.ProcessEnv;
let store: OmegaProviderStore;
let calls: { url: string; auth: string | undefined }[];
/** What each base URL lists; a number is an HTTP status, `"down"` a refused connection. */
let servers: Record<string, readonly string[] | number | "down">;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "omega-registry-edits-"));
  home = path.join(root, "home");
  project = path.join(root, "project");
  mkdirSync(home, { recursive: true });
  mkdirSync(project, { recursive: true });
  env = { OMEGA_HOME: home, PATH: process.env.PATH ?? "", TEAM_TEST_KEY: PROJECT_KEY };
  store = new OmegaProviderStore({ env });
  calls = [];
  servers = { [GLOBAL_URL]: ["global-model"], [PROJECT_URL]: ["project-model"] };
  resetModelRegistryCache();
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  resetModelRegistryCache();
});

const fetchImpl = (async (url: string, init?: RequestInit) => {
  calls.push({ url, auth: (init?.headers as Record<string, string>)?.authorization });
  const answer = servers[url.replace(/\/models$/, "")];
  if (answer === undefined || answer === "down") throw new TypeError("fetch failed");
  if (typeof answer === "number") return new Response("{}", { status: answer });
  return new Response(JSON.stringify({ data: answer.map((id) => ({ id })) }), { status: 200 });
}) as typeof fetch;

async function run(
  command: typeof providersRegistryCommand,
  args: readonly string[],
  extra: Record<string, unknown> = {},
) {
  let out = "";
  let err = "";
  const code = await command(args, {
    stdout: { write: (chunk: string) => (out += chunk) },
    stderr: { write: (chunk: string) => (err += chunk) },
    env,
    cwd: project,
    store,
    fetch: fetchImpl,
    ...extra,
  });
  return { code, out, err };
}

const providers = (args: readonly string[], extra: Record<string, unknown> = {}) =>
  run(providersRegistryCommand, args, extra);
const models = (args: readonly string[], extra: Record<string, unknown> = {}) =>
  run(modelsRegistryCommand, args, extra);

const add = (
  url: string,
  id: string,
  key: string | undefined,
  flags: readonly string[] = [],
  extra: Record<string, unknown> = {},
) =>
  providers(
    [
      "add",
      "--openai-compatible",
      url,
      "--id",
      id,
      key === undefined ? "--keyless" : "--key-stdin",
      ...flags,
    ],
    { ...(key !== undefined ? { readStdin: async () => key } : {}), ...extra },
  );

const globalPath = () => path.join(home, "models.json");
const projectPath = () => path.join(project, ".omega", "models.json");
const read = (file: string) => JSON.parse(readFileSync(file, "utf8")) as Record<string, any>;
const trust = (folder = project) =>
  recordDirectoryTrustDecision({
    workspaceRoot: folder,
    decision: "trusted",
    sessionId: "provider-registry-edits",
    env,
  });
/** Add a provider to the project's file, with the key in its own variable: a project may not name a stored key. */
const addToProject = (
  id: string,
  flags: readonly string[] = [],
  extra: Record<string, unknown> = {},
) =>
  providers(
    ["add", "--openai-compatible", PROJECT_URL, "--id", id, "--project"].concat(
      ["--auth-env", "TEAM_TEST_KEY"],
      flags,
    ),
    extra,
  );
/** A project file that came with the folder. */
function writeProjectEntry(id: string, entry: object): void {
  mkdirSync(path.dirname(projectPath()), { recursive: true });
  writeFileSync(projectPath(), JSON.stringify({ providers: { [id]: entry } }));
}
async function storedKey(accountId: string): Promise<string | undefined> {
  const material = await store.resolveSecret(accountId);
  return material?.kind === "api-key" ? material.secret.reveal() : undefined;
}

describe("omega providers add --discover saves everything or nothing", () => {
  const accounts = () => store.accountsFor("acme");

  for (const [what, answer, said] of [
    ["does not answer", "down", "could not fetch"],
    ["refuses the key", 401, "HTTP 401"],
  ] as const)
    it(`a server that ${what} leaves no provider and no key, and the same command works later`, async () => {
      servers[GLOBAL_URL] = answer;
      const failed = await add(GLOBAL_URL, "acme", GLOBAL_KEY, ["--discover"]);
      expect(failed.code).toBe(1);
      expect(failed.err).toContain(said);
      expect(failed.err).toContain("Nothing was saved");
      expect(failed.err).toContain("without --discover");
      expect(existsSync(globalPath())).toBe(false);
      expect(await accounts()).toEqual([]);
      servers[GLOBAL_URL] = ["acme-chat"];
      expect((await add(GLOBAL_URL, "acme", GLOBAL_KEY, ["--discover"])).code).toBe(0);
    });

  it("--replace with a key the server refuses keeps the working provider", async () => {
    servers[GLOBAL_URL] = ["acme-chat", "zeta-chat"];
    await add(GLOBAL_URL, "acme", GLOBAL_KEY, ["--discover", "--default-model", "zeta-chat"]);
    const before = readFileSync(globalPath(), "utf8");
    const [account] = await accounts();
    servers[GLOBAL_URL] = 401;
    const failed = await add(GLOBAL_URL, "acme", "wrong-key", ["--discover", "--replace"]);
    expect(failed.code).toBe(1);
    expect(failed.err).toContain("is unchanged");
    expect(readFileSync(globalPath(), "utf8")).toBe(before);
    expect(await accounts()).toEqual([account]);
    expect((await store.list()).defaults.acme).toBe(account?.id);
    expect(await storedKey(account!.id)).toBe(GLOBAL_KEY);
  });

  it("--replace keeps the default model when the server still lists it", async () => {
    servers[GLOBAL_URL] = ["acme-chat", "zeta-chat"];
    await add(GLOBAL_URL, "acme", GLOBAL_KEY, ["--discover", "--default-model", "zeta-chat"]);
    await add(GLOBAL_URL, "acme", GLOBAL_KEY, ["--discover", "--replace"]);
    expect(read(globalPath()).providers.acme.defaultModel).toBe("zeta-chat");
    servers[GLOBAL_URL] = ["acme-chat"];
    await add(GLOBAL_URL, "acme", GLOBAL_KEY, ["--discover", "--replace"]);
    expect(read(globalPath()).providers.acme.defaultModel).toBe("acme-chat");
  });

  it("--json says that nothing was saved, and why", async () => {
    servers[GLOBAL_URL] = 401;
    const failed = await add(GLOBAL_URL, "acme", GLOBAL_KEY, ["--discover", "--json"]);
    expect(failed.code).toBe(1);
    const receipt = JSON.parse(failed.out).modelRegistry;
    expect(receipt).toMatchObject({
      action: "provider-add",
      saved: false,
      discover: { ok: false },
    });
    expect(receipt.discover.error).toContain("HTTP 401");
    await add(GLOBAL_URL, "acme", GLOBAL_KEY);
    const again = await providers(["discover", "acme", "--json"]);
    expect(JSON.parse(again.out).modelRegistry.error).toContain("HTTP 401");
  });

  it("a variable that is not set is refused before anything is saved", async () => {
    const args = ["--id", "acme", "--auth-env", "ACME_TEST_KEY", "--discover"];
    const result = await providers(["add", "--openai-compatible", GLOBAL_URL, ...args]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("$ACME_TEST_KEY is not set");
    expect(existsSync(globalPath())).toBe(false);
    expect(calls).toEqual([]);
  });

  it("a project entry is refused before a key is read: in a folder that is not trusted, or with a key to store", async () => {
    let asked = false;
    const readStdin = async () => ((asked = true), PROJECT_KEY);
    const untrusted = await addToProject("acme", ["--discover"]);
    expect(untrusted.code).toBe(1);
    expect(untrusted.err).toContain("not trusted");
    expect(untrusted.err).toContain("Nothing was saved");
    const flags = ["--project", "--discover"];
    const result = await add(PROJECT_URL, "acme", PROJECT_KEY, flags, { readStdin });
    expect(result.code).toBe(2);
    expect(result.err).toContain("A stored key is used only by a provider in your own models.json");
    expect(asked).toBe(false);
    expect(calls).toEqual([]);
    expect(existsSync(projectPath())).toBe(false);
    expect(await accounts()).toEqual([]);
  });

  it("a 404 from an address with no version in it suggests /v1", async () => {
    servers["http://127.0.0.1:18961"] = 404;
    const bare = await add("http://127.0.0.1:18961", "acme", GLOBAL_KEY, ["--discover"]);
    expect(bare.err).toContain("http://127.0.0.1:18961/v1");
    servers[GLOBAL_URL] = 404;
    expect((await add(GLOBAL_URL, "acme", GLOBAL_KEY, ["--discover"])).err).not.toContain("/v1/v1");
  });
});

describe("omega providers add refuses what it could not use, and stores no key", () => {
  it("a key with a line break or a space in it, without showing it", async () => {
    for (const key of [
      "first-line-0001\nsecond-line-0002",
      "two words-0003",
      "caf\u00e9-key-0004",
    ]) {
      const result = await add(GLOBAL_URL, "acme", key);
      expect(result.code).toBe(2);
      expect(result.err).toContain("Nothing was saved");
      for (const part of key.split(/\s/)) expect(result.err).not.toContain(part);
    }
    expect(existsSync(globalPath())).toBe(false);
    expect(await store.accountsFor("acme")).toEqual([]);
  });

  it("a header that is not valid", async () => {
    for (const header of ["no-equals-sign", "Bad Name=x", "Authorization=Bearer-literal"]) {
      const result = await add(GLOBAL_URL, "acme", GLOBAL_KEY, ["--header", header]);
      expect(result.code).not.toBe(0);
      expect(await store.accountsFor("acme")).toEqual([]);
    }
    expect(existsSync(globalPath())).toBe(false);
  });
});

describe("the stored key of a provider that --discover adds or replaces", () => {
  it("is asked with, and stored, without a pasted Bearer prefix", async () => {
    const result = await add(GLOBAL_URL, "acme", `Bearer ${GLOBAL_KEY}`, ["--discover"]);
    expect(result.code).toBe(0);
    expect(calls.map((call) => call.auth)).toEqual([`Bearer ${GLOBAL_KEY}`]);
    const [account] = await store.accountsFor("acme");
    expect(await storedKey(account!.id)).toBe(GLOBAL_KEY);
  });

  it("goes when --replace stores another one, which is then the default", async () => {
    await add(GLOBAL_URL, "acme", GLOBAL_KEY, ["--discover"]);
    await add(GLOBAL_URL, "acme", "fake-newer-key", ["--discover", "--replace"]);
    const accounts = await store.accountsFor("acme");
    expect(await Promise.all(accounts.map((account) => storedKey(account.id)))).toEqual([
      "fake-newer-key",
    ]);
    expect((await store.list()).defaults.acme).toBe(accounts[0]!.id);
  });

  it("goes with --replace and remove even when a project file with an error lists the provider", async () => {
    await add(GLOBAL_URL, "acme", GLOBAL_KEY, ["--discover"]);
    mkdirSync(path.dirname(projectPath()), { recursive: true });
    writeFileSync(projectPath(), JSON.stringify({ providers: { acme: {} }, modles: [] }));
    const [first] = await store.accountsFor("acme");
    await add(GLOBAL_URL, "acme", "fake-newer-key", ["--discover", "--replace"]);
    expect(await storedKey(first!.id)).toBeUndefined();
    const removed = await providers(["remove", "acme", "--global"]);
    expect(removed.out).toContain("its stored key was deleted");
    expect(await store.accountsFor("acme")).toEqual([]);
  });
});

describe("the default model a discover sets", () => {
  const provider = () => read(globalPath()).providers.acme;
  const addAcme = (flags: readonly string[] = []) =>
    add(GLOBAL_URL, "acme", GLOBAL_KEY, ["--discover", ...flags]);

  it("is a chat model, the same one in any order, and is named with how to change it", async () => {
    const ids = ["tts-1", "dall-e-3", "text-embedding-3-small", "zeta-chat", "acme-chat"];
    for (const listed of [ids, [...ids].reverse()]) {
      servers[GLOBAL_URL] = listed;
      const result = await addAcme(["--replace"]);
      expect(result.code).toBe(0);
      expect(provider().defaultModel).toBe("acme-chat");
      expect(result.out).toContain("Default model: acme-chat");
      expect(result.out).toContain("omega providers discover acme --default-model <id>");
    }
  });

  it("is in the JSON receipt", async () => {
    servers[GLOBAL_URL] = ["tts-1", "acme-chat"];
    const added = await addAcme(["--json"]);
    expect(JSON.parse(added.out).modelRegistry.discover.defaultModel).toBe("acme-chat");
    const again = await providers(["discover", "acme", "--json"]);
    expect(JSON.parse(again.out).modelRegistry.defaultModel).toBe("acme-chat");
  });

  it("is not set when nothing listed looks like a chat model", async () => {
    servers[GLOBAL_URL] = ["tts-1", "whisper-1"];
    const result = await addAcme();
    expect(result.code).toBe(0);
    expect(provider().defaultModel).toBeUndefined();
    expect(result.out).toContain("No default model");
  });

  it("stays as the person set it, and --default-model changes it", async () => {
    servers[GLOBAL_URL] = ["acme-chat", "zeta-chat"];
    await addAcme(["--default-model", "zeta-chat"]);
    const kept = await providers(["discover", "acme"]);
    expect(provider().defaultModel).toBe("zeta-chat");
    expect(kept.out).toContain("Default model: zeta-chat");
    expect((await providers(["discover", "acme", "--default-model", "acme-chat"])).code).toBe(0);
    expect(provider().defaultModel).toBe("acme-chat");
    servers[GLOBAL_URL] = ["zeta-chat"];
    expect((await providers(["discover", "acme"])).out).toContain("not in the list");
  });

  it("is a chat model for an entry that names none", async () => {
    writeFileSync(
      globalPath(),
      JSON.stringify({
        providers: { acme: { baseUrl: GLOBAL_URL, auth: "none" } },
        models: ["tts-1", "acme-chat"].map((id) => ({ id, provider: "acme" })),
      }),
    );
    expect(overlayCustomProviders(env)[0]?.defaultModel).toBe("acme-chat");
  });

  it("is the first one in the file for an entry that names none, whatever is added after it", async () => {
    await add(GLOBAL_URL, "acme", GLOBAL_KEY);
    for (const id of ["tts-1", "zeta-chat", "acme-chat-2", "gpt-5.5"]) {
      const flags = ["add", id, "--provider", "acme", "--context", "128000"];
      expect((await models(flags)).code).toBe(0);
      if (id !== "tts-1")
        expect([id, overlayCustomProviders(env)[0]?.defaultModel]).toEqual([id, "zeta-chat"]);
    }
  });
});

describe("two commands that change one models.json at the same time", () => {
  it("an add still waiting for its key keeps what another command added meanwhile", async () => {
    let giveKey: (key: string) => void = () => {};
    const key = new Promise<string>((resolve) => (giveKey = resolve));
    const waiting = add(GLOBAL_URL, "slow", GLOBAL_KEY, [], { readStdin: () => key });
    expect((await add(PROJECT_URL, "quick", undefined)).code).toBe(0);
    giveKey(GLOBAL_KEY);
    expect((await waiting).code).toBe(0);
    expect(Object.keys(read(globalPath()).providers).sort()).toEqual(["quick", "slow"]);
  });

  it("an add whose id another command took meanwhile changes nothing and leaves no stored key", async () => {
    let giveKey: (key: string) => void = () => {};
    const key = new Promise<string>((resolve) => (giveKey = resolve));
    const waiting = add(GLOBAL_URL, "same", GLOBAL_KEY, [], { readStdin: () => key });
    expect((await add(PROJECT_URL, "same", undefined)).code).toBe(0);
    giveKey(GLOBAL_KEY);
    const result = await waiting;
    expect(result.code).toBe(2);
    expect(result.err).toContain('"same" is already in');
    expect(read(globalPath()).providers.same.baseUrl).toBe(PROJECT_URL);
    expect(await store.accountsFor("same")).toEqual([]);
  });

  it("a refused project edit creates no .omega folder", async () => {
    expect((await models(["add", "m1", "--provider", "nowhere", "--project"])).code).toBe(2);
    expect((await providers(["edit", "nowhere", "--label", "x", "--project"])).code).toBe(2);
    expect(existsSync(path.join(project, ".omega"))).toBe(false);
  });

  it("separate processes lose no entry and leave no lock behind", async () => {
    const PROCESSES = 4;
    const EACH = 6;
    const script = path.join(root, "writer.mjs");
    writeFileSync(
      script,
      `import { existsSync, writeFileSync } from "node:fs";
const { modelsRegistryCommand } = await import(process.env.REGISTRY_MODULE);
const sink = { write: () => true };
const cell = new Int32Array(new SharedArrayBuffer(4));
writeFileSync(process.env.READY_FILE, "");
while (!existsSync(process.env.GO_FILE)) Atomics.wait(cell, 0, 0, 5);
for (let i = 0; i < ${EACH}; i += 1) {
  const code = await modelsRegistryCommand(["add", "m" + process.env.WRITER + "-" + i, "--provider", "openai"], { stdout: sink, env: { OMEGA_HOME: process.env.OMEGA_HOME }, cwd: process.env.PROJECT });
  if (code !== 0) process.exit(code);
}
`,
    );
    const go = path.join(root, "go");
    const ready = Array.from({ length: PROCESSES }, (_, n) => path.join(root, `ready-${n}`));
    const exits = ready.map(
      (file, n) =>
        new Promise<number | null>((resolve, reject) => {
          const child = spawn(process.execPath, ["--import", "tsx", script], {
            cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
            env: {
              ...process.env,
              REGISTRY_MODULE: new URL("./models-registry-command.ts", import.meta.url).href,
              OMEGA_HOME: home,
              PROJECT: project,
              READY_FILE: file,
              GO_FILE: go,
              WRITER: String(n),
            },
            stdio: "ignore",
          });
          child.on("error", reject);
          child.on("close", resolve);
        }),
    );
    const deadline = Date.now() + 60_000;
    while (!ready.every((file) => existsSync(file)) && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 20));
    writeFileSync(go, "");
    expect(await Promise.all(exits)).toEqual(ready.map(() => 0));
    const ids = read(globalPath()).models.map((model: { id: string }) => model.id);
    expect(ids).toHaveLength(PROCESSES * EACH);
    expect(
      readdirSync(home).filter((name) => name.includes("lock") || name.includes("tmp")),
    ).toEqual([]);
  }, 90_000);
});

describe("omega providers remove when both files define the id", () => {
  const credentialIn = (file: string): string => read(file).providers.shared.auth.credential;

  beforeEach(async () => {
    await add(GLOBAL_URL, "shared", GLOBAL_KEY);
    // As an earlier version stored it: a project entry with a key of its own.
    const account = await store.addAccount({
      providerId: "shared",
      label: "shared key",
      authMethod: "api-key",
      material: { kind: "api-key", secret: new RedactedSecret(PROJECT_KEY, "shared-api-key") },
      makeDefault: false,
      meta: { overlayPath: projectPath(), layer: "project" },
    });
    writeProjectEntry("shared", { baseUrl: PROJECT_URL, auth: { credential: account.id } });
  });

  for (const trusted of [false, true]) {
    it(`removes nothing without a scope flag (${trusted ? "trusted" : "not trusted"} folder)`, async () => {
      if (trusted) trust();
      const before = [globalPath(), projectPath()].map((file) => readFileSync(file, "utf8"));
      const result = await providers(["remove", "shared"]);
      expect(result.code).toBe(2);
      expect(result.err).toContain(globalPath());
      expect(result.err).toContain(projectPath());
      expect(result.err).toContain("--global");
      expect(result.err).toContain("--project");
      expect([globalPath(), projectPath()].map((file) => readFileSync(file, "utf8"))).toEqual(
        before,
      );
      expect(await storedKey(credentialIn(globalPath()))).toBe(GLOBAL_KEY);
      expect(await storedKey(credentialIn(projectPath()))).toBe(PROJECT_KEY);
    });
  }

  it("removes nothing without a scope flag when the project file has errors", async () => {
    const doc = read(projectPath());
    writeFileSync(projectPath(), JSON.stringify({ ...doc, modles: [] }));
    const before = readFileSync(globalPath(), "utf8");
    const result = await providers(["remove", "shared"]);
    expect(result.code).toBe(2);
    expect(result.err).toContain(projectPath());
    expect(readFileSync(globalPath(), "utf8")).toBe(before);
    expect(await storedKey(credentialIn(globalPath()))).toBe(GLOBAL_KEY);
  });

  it("--project removes that file's entry and no key, --global the person's entry and its key", async () => {
    const [globalKey, projectKey] = [credentialIn(globalPath()), credentialIn(projectPath())];
    expect((await providers(["remove", "shared", "--project"])).code).toBe(0);
    expect(read(projectPath()).providers).toBeUndefined();
    expect(await storedKey(projectKey)).toBe(PROJECT_KEY);
    expect(await storedKey(globalKey)).toBe(GLOBAL_KEY);
    // Only the global entry is left, so no flag is needed.
    expect((await providers(["remove", "shared"])).code).toBe(0);
    expect(read(globalPath()).providers).toBeUndefined();
    expect(await storedKey(globalKey)).toBeUndefined();
  });

  it("--project keeps the person's stored key that the project entry names, and says why", async () => {
    const doc = read(projectPath());
    const credential = credentialIn(globalPath());
    doc.providers.shared.auth = { credential };
    writeFileSync(projectPath(), JSON.stringify(doc));
    const result = await providers(["remove", "shared", "--project"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain("was kept");
    expect(result.out).toContain("your own provider shared uses it");
    expect(await storedKey(credential)).toBe(GLOBAL_KEY);
  });
});

describe("a project provider that shares its id with a global one", () => {
  beforeEach(async () => {
    expect((await add(GLOBAL_URL, "shared", GLOBAL_KEY, ["--discover"])).code).toBe(0);
    calls = [];
  });

  it("add --project under the person's own id is refused, and asks no server", async () => {
    const before = readFileSync(globalPath(), "utf8");
    for (const trusted of [false, true]) {
      if (trusted) trust();
      const result = await addToProject("shared", ["--discover"]);
      expect(result.code).toBe(2);
      expect(result.err).toContain('"shared" is your own provider');
    }
    expect(calls).toEqual([]);
    expect(readFileSync(globalPath(), "utf8")).toBe(before);
    expect(existsSync(projectPath())).toBe(false);
  });

  it("discover --project never asks another address under that id, and --global asks the person's own", async () => {
    writeProjectEntry("shared", { baseUrl: PROJECT_URL, auth: { env: "TEAM_TEST_KEY" } });
    const untrusted = await providers(["discover", "shared", "--project"]);
    expect(untrusted.code).toBe(1);
    expect(untrusted.err).toContain("not trusted");
    trust();
    const trusted = await providers(["discover", "shared", "--project"]);
    expect(trusted.code).toBe(1);
    expect(trusted.err).toContain('"shared" is your own provider');
    expect(calls).toEqual([]);
    expect((await providers(["discover", "shared", "--global"])).code).toBe(0);
    expect(calls).toEqual([{ url: `${GLOBAL_URL}/models`, auth: `Bearer ${GLOBAL_KEY}` }]);
    expect(read(globalPath()).models).toEqual([{ id: "global-model", provider: "shared" }]);
  });

  it("discover --project files models for an entry that keeps the person's connection", async () => {
    trust();
    writeProjectEntry("shared", { baseUrl: GLOBAL_URL, label: "Team" });
    const result = await providers(["discover", "shared", "--project"]);
    expect(result.err).toBe("");
    expect(result.code).toBe(0);
    expect(calls).toEqual([{ url: `${GLOBAL_URL}/models`, auth: `Bearer ${GLOBAL_KEY}` }]);
    expect(read(projectPath()).models).toEqual([{ id: "global-model", provider: "shared" }]);
  });

  it("discover --project says so when the project file does not define the provider", async () => {
    const result = await providers(["discover", "shared", "--project"]);
    expect(result.code).toBe(1);
    expect(result.err).toContain(projectPath());
    expect(calls).toEqual([]);
  });
});

describe("a project provider with an id of its own", () => {
  const asked = [{ url: `${PROJECT_URL}/models`, auth: `Bearer ${PROJECT_KEY}` }];

  it("add --project --discover in a trusted folder asks its server with its key, and confirms it", async () => {
    trust();
    const result = await addToProject("team", ["--discover"]);
    expect(result.err).toBe("");
    expect(result.code).toBe(0);
    expect(calls).toEqual(asked);
    expect(read(projectPath()).models).toEqual([{ id: "project-model", provider: "team" }]);
    expect((await providers(["discover", "team", "--project"])).code).toBe(0);
    expect(calls).toEqual([...asked, ...asked]);
  });

  it("a tool call's add --project --discover asks no server, and saves nothing", async () => {
    trust();
    const tool = { env: { ...env, [OMEGA_TOOL_CALL_ENV]: "omega chat" } };
    const result = await addToProject("team", ["--discover"], tool);
    expect(result.code).toBe(1);
    expect(result.err).toContain("you have not confirmed where it connects");
    expect(calls).toEqual([]);
    expect(existsSync(projectPath())).toBe(false);
  });

  it("is not asked for its models once its address changed, until it is confirmed again", async () => {
    trust();
    expect((await addToProject("team")).code).toBe(0);
    writeProjectEntry("team", { baseUrl: GLOBAL_URL, auth: { env: "TEAM_TEST_KEY" } });
    for (const flags of [[], ["--project"]]) {
      const result = await providers(["discover", "team", ...flags]);
      expect(result.code).toBe(1);
      expect(result.err).toContain("you have not confirmed where it connects");
    }
    expect(calls).toEqual([]);
  });

  it("with another name of a built-in backend is never in use, and says to rename it", async () => {
    trust();
    writeProjectEntry("claude", { baseUrl: PROJECT_URL, auth: { env: "TEAM_TEST_KEY" } });
    expect(projectProviderEntries(project, env)[0]?.conflict).toContain(
      "add it again under another id",
    );
    const validated = await models(["validate"]);
    expect(validated.out.match(/claude/g)).toHaveLength(1);
    expect(validated.out).toContain('provider "claude" is not in use');
    const result = await providers(["discover", "claude"]);
    expect(result.err).toContain("the name already selects the built-in backend");
    expect(calls).toEqual([]);
  });
});
