import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveChatBackend } from "./chat/backend-resolution.js";
import { loadCustomProviders } from "./chat/custom-providers.js";
import { chatProviderCatalog } from "./chat/provider-catalog.js";
import { resolveChatStartupRuntime } from "./chat/startup-runtime.js";
import { refuseUnknownChatBackend } from "./chat-command/unknown-backend-refusal.js";
import { resetModelRegistryCache } from "./connect/model-registry-overlay.js";
import {
  customProvidersListLines,
  modelsRegistryCommand,
  providerIdFromBaseUrl,
  providersRegistryCommand,
} from "./models-registry-command.js";

let root: string;
let env: NodeJS.ProcessEnv;
let file: string;
let requests: string[];

const URL_BASE = "http://127.0.0.1:18961/v1";
/** Every other name of a built-in backend. */
const ALIASES = chatProviderCatalog().flatMap((entry) =>
  entry.aliases.map((alias) => ({ alias, backend: entry.backend })),
);

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "omega-provider-name-"));
  env = { OMEGA_HOME: root, PATH: process.env.PATH ?? "" };
  file = path.join(root, "models.json");
  requests = [];
  resetModelRegistryCache();
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  resetModelRegistryCache();
});

async function run(command: typeof providersRegistryCommand, args: readonly string[]) {
  let out = "";
  let err = "";
  const code = await command(args, {
    stdout: { write: (chunk: string) => (out += chunk) },
    stderr: { write: (chunk: string) => (err += chunk) },
    env,
    cwd: path.join(root, "nowhere"),
  });
  return { code, out, err };
}

const define = (id: string) =>
  writeFileSync(
    file,
    JSON.stringify({
      providers: { [id]: { baseUrl: URL_BASE, auth: "none", defaultModel: "m1" } },
    }),
  );

const resolve = (args: readonly string[]) =>
  resolveChatBackend(
    {
      env: { ...env, ANTHROPIC_API_KEY: "test-key-not-real" },
      fetch: (async (url: string) => {
        requests.push(url);
        throw new TypeError("fetch failed");
      }) as never,
    },
    args,
  );

describe("a custom provider named like another name of a built-in backend", () => {
  it("omega providers add refuses every such name and saves nothing", async () => {
    expect(ALIASES.length).toBeGreaterThan(20);
    for (const { alias, backend } of ALIASES) {
      const args = ["add", "--openai-compatible", URL_BASE, "--id", alias, "--keyless"];
      const result = await run(providersRegistryCommand, args);
      expect([alias, result.code]).toEqual([alias, 2]);
      expect(result.err).toContain(`"${alias}"`);
      expect(result.err).toContain(`"${backend}"`);
      expect(result.err).toContain("--id");
    }
    expect(() => readFileSync(file)).toThrow();
  });

  it("an id made from the address avoids such a name", () => {
    expect(providerIdFromBaseUrl("https://api.kimi.com/v1")).toBe("kimi-custom");
    expect(providerIdFromBaseUrl("https://api.acme.com/v1")).toBe("acme");
  });

  it("in a file already saved, it is listed as not in use, and the rest of the file applies", async () => {
    writeFileSync(
      file,
      JSON.stringify({
        providers: {
          local: { baseUrl: URL_BASE, auth: "none", defaultModel: "m1" },
          acme: { baseUrl: URL_BASE, auth: "none", defaultModel: "m1" },
        },
      }),
    );
    expect(loadCustomProviders(env).map((provider) => provider.id)).toEqual(["acme"]);
    const line = customProvidersListLines({ env }).find((text) => text.includes("local"));
    expect(line).toContain('already selects the built-in backend "echo"');
    const validated = await run(modelsRegistryCommand, ["validate"]);
    expect(validated.code).toBe(0);
    expect(validated.out).toContain('provider "local" is not in use');
    expect((await run(providersRegistryCommand, ["remove", "local"])).code).toBe(0);
    expect(Object.keys(JSON.parse(readFileSync(file, "utf8")).providers)).toEqual(["acme"]);
  });

  for (const args of [
    ["--backend", "local"],
    ["--backend", "claude"],
    ["--backend", "claude", "--model", "m1"],
    ["--backend", "claude", "--model", "claude"],
    ["--model", "claude/m1"],
    ["--model", "claude:m1"],
  ]) {
    it(`chat ${args.join(" ")} is refused instead of going to the built-in backend`, async () => {
      const id = args[1]!.split(/[/:]/)[0]!;
      define(id);
      const resolved = await resolve(args);
      expect(resolved.ok).toBe(false);
      if (resolved.ok) return;
      expect(resolved.message).toContain(`"${id}"`);
      expect(resolved.message).toContain(file);
      expect(resolved.message).toContain("omega providers remove");
      expect(requests).toEqual([]);
    });
  }

  it("the start says so with exit code 2, and a prompt given as an argument lists what to do", async () => {
    define("claude");
    let text = "";
    const io = {
      env,
      workspace: root,
      stdout: { write: (chunk: string) => ((text += chunk), true) },
    };
    expect(refuseUnknownChatBackend(["--backend", "claude"], io as never)).toBe(2);
    expect(text).toContain('"claude" is a custom provider in');
    const start = await resolveChatStartupRuntime(["--backend", "claude"], {
      ...io,
      oneShot: true,
    } as never);
    expect(start.ok ? [] : start.actionable.fixes.map((fix) => fix.label)).toEqual(["next", "or"]);
  });

  it("the built-in names work as before when no custom provider has them", async () => {
    define("acme");
    expect((await resolve(["--backend", "local"])).ok).toBe(true);
    const claude = await resolve(["--backend", "claude"]);
    expect(claude.ok && claude.provider.id).not.toBe(false);
    expect((await resolve(["--backend", "acme"])).ok).toBe(true);
  });

  it("a project file in a folder that is not trusted does not take the name away", async () => {
    const project = path.join(root, "project");
    mkdirSync(path.join(project, ".omega"), { recursive: true });
    writeFileSync(
      path.join(project, ".omega", "models.json"),
      JSON.stringify({ providers: { claude: { baseUrl: URL_BASE, auth: "none" } } }),
    );
    const { setModelRegistryProjectRoot } = await import("./connect/model-registry-overlay.js");
    setModelRegistryProjectRoot(project);
    try {
      expect((await resolve(["--backend", "claude"])).ok).toBe(true);
    } finally {
      setModelRegistryProjectRoot(undefined);
    }
  });
});
