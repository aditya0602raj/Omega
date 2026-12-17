// Connect never sends a stored Claude OAuth token directly to api.anthropic.com (even if it carries
// `meta.oauthFlow: "anthropic-pkce"` from an earlier version). Consumer Claude subscriptions run
// strictly through the unmodified local Claude Code CLI (`--backend claude-code`).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveConnectBackend, UNUSED_CLAUDE_TOKEN_REASON } from "./backend.js";
import { CONNECT_OAUTH_PROVIDERS } from "./providers.js";
import { RedactedSecret } from "./redacted-secret.js";
import { OmegaConnectStore } from "./store.js";

describe("Connect quarantines all stored Claude OAuth tokens", () => {
  let home: string;
  let store: OmegaConnectStore;
  beforeEach(async () => {
    home = mkdtempSync(path.join(tmpdir(), "omega-connect-claude-oauth-"));
    store = new OmegaConnectStore({ dir: home });
    await store.acknowledgeTos("2026-12-15T00:00:00.000Z", "anthropic");
    await store.setCredential({
      vendor: "anthropic",
      authMode: "oauth",
      secret: new RedactedSecret("sk-ant-oat01-TESTTOKEN", "anthropic-oauth"),
      refreshToken: new RedactedSecret("sk-ant-ort01-TESTREFRESH", "anthropic-refresh"),
      source: "login",
      meta: { oauthFlow: "anthropic-pkce" }
    });
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  it("refuses any stored Claude OAuth token before any network call and points to claude-code or Console API key", async () => {
    let fetchCalls = 0;
    const resolved = await resolveConnectBackend({
      vendor: "anthropic",
      store,
      env: {} as NodeJS.ProcessEnv,
      fetch: (async () => {
        fetchCalls += 1;
        throw new Error("quarantined token must never reach fetch");
      }) as typeof fetch
    });
    expect(resolved.ok).toBe(false);
    if (resolved.ok) return;
    expect(resolved.reason).toBe(UNUSED_CLAUDE_TOKEN_REASON);
    expect(resolved.reason).toContain("omega chat --backend claude-code");
    expect(resolved.reason).toContain("omega login claude");
    expect(fetchCalls).toBe(0);
  });

  it("falls back to ANTHROPIC_API_KEY when a quarantined Claude OAuth token is in connect.json", async () => {
    const resolved = await resolveConnectBackend({
      vendor: "anthropic",
      store,
      env: { ANTHROPIC_API_KEY: "sk-ant-api03-ENV" } as NodeJS.ProcessEnv
    });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.authMode).toBe("apiKey");
    expect(resolved.source).toBe("env");
  });

  it("does not register a direct Anthropic PKCE OAuth provider in CONNECT_OAUTH_PROVIDERS", () => {
    expect(CONNECT_OAUTH_PROVIDERS.anthropic).toBeUndefined();
  });
});
