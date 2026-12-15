// Claude Pro / Max OAuth readiness: a stored Anthropic OAuth credential is a first-class ready
// credential across setup, onboarding, model picker, chat backend resolution, and provider store.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveChatBackend } from "./chat/backend-resolution.js";
import { detectProviders } from "./chat/onboarding-wizard.js";
import { inspectSetupStoredCredentials } from "./chat/setup-credentials.js";
import { RedactedSecret } from "./connect/redacted-secret.js";
import { OmegaConnectStore, hasUsableStoredCredential } from "./connect/store.js";
import { OmegaProviderStore } from "./providers/provider-store.js";
import { setupCommand } from "./setup-command.js";

describe("a stored Claude Pro / Max OAuth credential is counted as a ready credential", () => {
  let home: string;
  let workspace: string;
  let env: NodeJS.ProcessEnv;
  beforeEach(async () => {
    home = mkdtempSync(path.join(tmpdir(), "omega-claude-oauth-ready-"));
    workspace = mkdtempSync(path.join(tmpdir(), "omega-claude-oauth-ready-ws-"));
    env = { OMEGA_HOME: home, OMEGA_PROVIDERS_FILE: path.join(home, "providers.json") } as NodeJS.ProcessEnv;
    await new OmegaConnectStore({ dir: home }).setCredential({
      vendor: "anthropic",
      authMode: "oauth",
      secret: new RedactedSecret("sk-ant-oat01-READY", "anthropic-oauth"),
      source: "login"
    });
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
    rmSync(workspace, { recursive: true, force: true });
  });

  function setup(args: readonly string[], runEnv: NodeJS.ProcessEnv = env): Promise<{ code: number; text: string }> {
    const out: string[] = [];
    return setupCommand(args, {
      stdout: { write: (value: string) => (out.push(value), true) },
      env: runEnv,
      store: new OmegaConnectStore({ dir: home }),
      workspaceRoot: workspace,
      isTty: false
    }).then((code) => ({ code, text: out.join("") }));
  }

  it("omega setup reports anthropic oauth as ready", async () => {
    const { code, text } = await setup([]);
    expect(code).toBe(0);
    expect(text).toMatch(/ready.*anthropic/iu);
  });

  it("omega setup --json lists anthropic as ready", async () => {
    const { text } = await setup(["--json"]);
    const receipt = (JSON.parse(text) as { setupOnboarding: { credentials: { status: string; readyBackends: unknown[] } } }).setupOnboarding;
    expect(receipt.credentials.status).toBe("ready");
    expect(JSON.stringify(receipt.credentials.readyBackends)).toContain("anthropic");
  });

  it("detectProviders and inspectSetupStoredCredentials count anthropic oauth", async () => {
    const detected = detectProviders(env);
    expect(detected.some((p) => p.vendor === "anthropic" && p.configured)).toBe(true);
    const inspected = await inspectSetupStoredCredentials(env);
    expect(inspected.ok).toBe(true);
    expect(inspected.vendors).toContain("anthropic");
    expect(hasUsableStoredCredential(await new OmegaConnectStore({ dir: home }).load())).toBe(true);
  });

  it("resolveChatBackend resolves anthropic oauth cleanly", async () => {
    const resolved = await resolveChatBackend({ env, workspace }, ["--backend", "anthropic"]);
    expect(resolved.ok).toBe(true);
  });

  it("omega providers lifts anthropic oauth as an available account", async () => {
    const providerStore = new OmegaProviderStore({ env, dir: home });
    const accounts = await providerStore.accountsFor("anthropic");
    expect(accounts.length).toBeGreaterThan(0);
  });
});
