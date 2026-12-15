// A stored Anthropic OAuth credential is active across every readiness surface: setup, model picker,
// first-run wizard, /setup checks, echo notice, and provider accounts.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ModelRequest } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveChatBackend } from "./chat/backend-resolution.js";
import { detectProviders } from "./chat/onboarding-wizard.js";
import { inspectSetupStoredCredentials } from "./chat/setup-credentials.js";
import { RedactedSecret } from "./connect/redacted-secret.js";
import { OmegaConnectStore, hasUsableStoredCredential } from "./connect/store.js";
import { OmegaProviderStore } from "./providers/provider-store.js";
import { setupCommand } from "./setup-command.js";

const request = { messages: [{ role: "user", content: "hi" }], tools: [], modalities: ["text"] } as unknown as ModelRequest;

describe("a stored Anthropic OAuth token is counted as a ready credential across all surfaces", () => {
  let home: string;
  let workspace: string;
  let env: NodeJS.ProcessEnv;
  beforeEach(async () => {
    home = mkdtempSync(path.join(tmpdir(), "omega-claude-oauth-ready-"));
    workspace = mkdtempSync(path.join(tmpdir(), "omega-claude-oauth-ready-ws-"));
    env = { OMEGA_HOME: home, OMEGA_PROVIDERS_FILE: path.join(home, "providers.json") } as NodeJS.ProcessEnv;
    const store = new OmegaConnectStore({ dir: home });
    await store.acknowledgeTos("2026-12-15T00:00:00.000Z", "anthropic");
    await store.setCredential({
      vendor: "anthropic",
      authMode: "oauth",
      secret: new RedactedSecret("sk-ant-oat01-ACTIVE", "anthropic-oauth"),
      source: "login",
      meta: { oauthFlow: "anthropic-pkce" }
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

  it("omega setup reports anthropic (oauth, stored) as ready", async () => {
    const { text } = await setup([]);
    expect(text).toMatch(/ready (?:for|to chat with): anthropic \(oauth, stored\)/iu);
  });

  it("omega setup --json lists anthropic as a ready backend", async () => {
    const { text } = await setup(["--json"]);
    const receipt = (JSON.parse(text) as { setupOnboarding: { credentials: { status: string; readyBackends: { backend: string }[] } } }).setupOnboarding;
    expect(receipt.credentials.status).toBe("ready");
    expect(receipt.credentials.readyBackends.map((b) => b.backend)).toContain("anthropic");
  });

  it("omega setup --answers --check finds the stored anthropic credential", async () => {
    const { text } = await setup(["--answers", JSON.stringify({ backend: "anthropic", model: "claude-sonnet-4-6" }), "--dry-run", "--check"]);
    expect(text).toContain("anthropic stored credential present");
  });

  it("the model picker and the first-run wizard show Anthropic as configured via connect oauth", () => {
    expect(detectProviders(env).find((p) => p.vendor === "anthropic")).toMatchObject({ configured: true, via: "connect", authMode: "oauth" });
  });

  it("the full-screen chat recognizes it as a usable stored credential", async () => {
    expect(hasUsableStoredCredential(await new OmegaConnectStore({ dir: home }).load())).toBe(true);
  });

  it("the chat's /setup checks count it as a stored credential", async () => {
    expect((await inspectSetupStoredCredentials(env)).vendors).toContain("anthropic");
  });

  it("the offline echo notice points to omega chat --backend anthropic", async () => {
    const resolved = await resolveChatBackend({ env }, []);
    if (!resolved.ok) throw new Error(resolved.message);
    const content = String((await resolved.provider.generate(request)).content);
    expect(content).toContain("omega chat --backend anthropic");
  });

  it("omega providers lifts the stored Anthropic OAuth token as acct_anthropic_legacy", async () => {
    const view = await new OmegaProviderStore({ dir: home, env }).list();
    expect(view.accounts.map((account) => account.id)).toContain("acct_anthropic_legacy");
  });

  it("stored active OAuth stays ready even when ANTHROPIC_API_KEY is also present in the environment", async () => {
    const withKey = { ...env, ANTHROPIC_API_KEY: "sk-ant-api03-ENV" } as NodeJS.ProcessEnv;
    expect((await setup([], withKey)).text).toContain("anthropic (oauth, stored)");
    expect(detectProviders(withKey).find((p) => p.vendor === "anthropic")).toMatchObject({ configured: true, via: "connect", authMode: "oauth" });
  });
});

describe("a legacy quarantined Claude token (without meta.oauthFlow / Anthropic terms) stays skipped across every surface", () => {
  let home: string;
  let workspace: string;
  let env: NodeJS.ProcessEnv;
  beforeEach(async () => {
    home = mkdtempSync(path.join(tmpdir(), "omega-claude-legacy-quarantine-"));
    workspace = mkdtempSync(path.join(tmpdir(), "omega-claude-legacy-quarantine-ws-"));
    env = { OMEGA_HOME: home, OMEGA_PROVIDERS_FILE: path.join(home, "providers.json") } as NodeJS.ProcessEnv;
    await new OmegaConnectStore({ dir: home }).setCredential({
      vendor: "anthropic",
      authMode: "oauth",
      secret: new RedactedSecret("sk-ant-oat01-LEGACY", "anthropic-oauth"),
      source: "login"
    });
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
    rmSync(workspace, { recursive: true, force: true });
  });

  it("is excluded from setup readiness, detectProviders, hasUsableStoredCredential, /setup checks, and provider accounts, and falls back to ANTHROPIC_API_KEY", async () => {
    const out: string[] = [];
    await setupCommand(["--json"], {
      stdout: { write: (value: string) => (out.push(value), true) },
      env,
      store: new OmegaConnectStore({ dir: home }),
      workspaceRoot: workspace,
      isTty: false
    });
    const receipt = (JSON.parse(out.join("")) as { setupOnboarding: { credentials: { status: string; readyBackends: { backend: string }[] } } }).setupOnboarding;
    expect(receipt.credentials.readyBackends.map((b) => b.backend)).not.toContain("anthropic");
    expect(detectProviders(env).find((p) => p.vendor === "anthropic")).toMatchObject({ configured: false, via: "none" });
    expect(hasUsableStoredCredential(await new OmegaConnectStore({ dir: home }).load())).toBe(false);
    expect((await inspectSetupStoredCredentials(env)).vendors).not.toContain("anthropic");
    const view = await new OmegaProviderStore({ dir: home, env }).list();
    expect(view.accounts.map((account) => account.id)).not.toContain("acct_anthropic_legacy");

    // With ANTHROPIC_API_KEY set, readiness uses env instead of silently activating the quarantined token.
    const withKey = { ...env, ANTHROPIC_API_KEY: "sk-ant-api03-ENV" } as NodeJS.ProcessEnv;
    expect(detectProviders(withKey).find((p) => p.vendor === "anthropic")).toMatchObject({ configured: true, via: "env", authMode: "apiKey" });
  });
});
