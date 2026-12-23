/** A custom provider that lists no chat model has no default anywhere: chat asks for one instead of taking the first. */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveChatBackend } from "./chat/backend-resolution.js";
import { detectAllProviderOptions } from "./chat/custom-providers.js";
import { resolveChatStartupRuntime } from "./chat/startup-runtime.js";
import { safeTuiError } from "./chat/tui/error-safety.js";
import { pickQuickStartModelOption } from "./chat/tui/onboarding-completion.js";
import { resolveTuiProviderRebind } from "./chat/tui/provider-rebind.js";
import { modelArgChoices } from "./chat/tui/slash-arg-sources.js";
import { resetModelRegistryCache } from "./connect/model-registry-overlay.js";
import { modelsRegistryCommand, providersRegistryCommand } from "./models-registry-command.js";
import { providersCommand } from "./providers/providers-command.js";

const URL_BASE = "http://127.0.0.1:18963/v1";
let home: string;
let env: NodeJS.ProcessEnv;
/** The model of each chat request. */
let asked: string[];
let out: string;

beforeEach(async () => {
  home = mkdtempSync(path.join(tmpdir(), "omega-no-default-"));
  env = { OMEGA_HOME: home, PATH: process.env.PATH ?? "" };
  asked = [];
  resetModelRegistryCache();
  const args = ["add", "--openai-compatible", URL_BASE, "--id", "nochat", "--keyless"];
  expect(await run(providersRegistryCommand, [...args, "--discover"])).toBe(0);
  expect(out).toContain("No default model: nothing listed looks like a chat model");
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  resetModelRegistryCache();
});

const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
  if (String(url).endsWith("/models"))
    return Response.json({ data: [{ id: "tts-1" }, { id: "dall-e-3" }] });
  asked.push((JSON.parse(String(init?.body)) as { model: string }).model);
  return Response.json({ choices: [{ message: { role: "assistant", content: "ok" } }] });
}) as typeof fetch;

async function run(
  command: typeof providersRegistryCommand | typeof providersCommand,
  args: readonly string[],
): Promise<number> {
  out = "";
  const write = { write: (chunk: string) => (out += chunk) };
  return await command([...args], {
    stdout: write,
    stderr: write,
    env,
    cwd: path.join(home, "nowhere"),
    fetch: fetchImpl,
  } as never);
}

async function chat(...args: string[]): Promise<string | undefined> {
  const resolved = await resolveChatBackend({ env, fetch: fetchImpl }, args);
  if (!resolved.ok) return resolved.message;
  await resolved.provider.generate({ messages: [{ role: "user", content: "hi" }] } as never);
  return undefined;
}

describe("a custom provider with no model that looks like a chat model", () => {
  it("is refused with nothing sent when a chat names no model, and says how to name or set one", async () => {
    const refusal = await chat("--backend", "nochat");
    expect(refusal).toContain("nochat has no default model");
    expect(refusal).toContain("--model <id>");
    expect(refusal).toContain("omega providers discover nochat --default-model <id>");
    const start = await resolveChatStartupRuntime(["--backend", "nochat"], {
      env,
      fetch: fetchImpl,
      workspace: home,
      oneShot: true,
    } as never);
    expect(start.ok ? undefined : start.actionable).toEqual({
      summary: "nochat has no default model, and none listed for it looks like a chat model",
      fixes: [
        { label: "next", text: "start again with --backend nochat --model <id>" },
        { label: "or set it", text: "omega providers discover nochat --default-model <id>" },
      ],
    });
    expect(asked).toEqual([]);
  });

  it("runs the model a person names, and the default they set", async () => {
    expect(await chat("--backend", "nochat", "--model", "dall-e-3")).toBeUndefined();
    const set = ["discover", "nochat", "--default-model", "tts-1"];
    expect(await run(providersRegistryCommand, set)).toBe(0);
    expect(await chat("--backend", "nochat")).toBeUndefined();
    expect(asked).toEqual(["dall-e-3", "tts-1"]);
  });

  it("starts on a chat model added later", async () => {
    const added = ["add", "late-chat", "--provider", "nochat", "--context", "128000"];
    expect(await run(modelsRegistryCommand, added)).toBe(0);
    expect(await chat("--backend", "nochat")).toBeUndefined();
    expect(asked).toEqual(["late-chat"]);
  });

  it("omega provider catalog and check show no default", async () => {
    expect(await run(providersCommand, ["catalog", "nochat"])).toBe(0);
    expect(out).toContain("default=-");
    expect(await run(providersCommand, ["catalog", "nochat", "--json"])).toBe(0);
    expect(JSON.parse(out)[0]).not.toHaveProperty("defaultModel");
    expect(JSON.parse(out)[0].models).toEqual(["tts-1", "dall-e-3"]);
    expect(await run(providersCommand, ["check", "nochat"])).toBe(1);
    expect(out).toContain("omega provider check nochat/<model>");
    expect(readFileSync(path.join(home, "models.json"), "utf8")).not.toContain("defaultModel");
  });

  it("in a running chat, /model nochat is refused the same way and quick setup does not offer it", async () => {
    const option = detectAllProviderOptions(env).find((entry) => entry.vendor === "nochat")!;
    expect(option.configured).toBe(true);
    expect(pickQuickStartModelOption([option])).toBeUndefined();
    const choices = modelArgChoices([option], {}, () => []);
    expect(choices).toEqual([{ value: "nochat", summary: "nochat · no default model" }]);
    const rebind = (model: string) =>
      resolveTuiProviderRebind({ vendor: "nochat", model, env, fetch: fetchImpl });
    const refused = await rebind(option.defaultModel);
    const shown = safeTuiError("CODE", "Model switch", refused.ok ? "" : refused.reason);
    expect(shown).toContain("/model nochat <id>");
    expect(shown).toContain("omega providers discover nochat --default-model <id>.");
    expect((await rebind("tts-1")).ok).toBe(true);
  });
});
