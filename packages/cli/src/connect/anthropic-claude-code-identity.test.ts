// Connect Anthropic OAuth sends `Authorization: Bearer` + `anthropic-beta: oauth-2025-04-20`,
// never `x-api-key` and never a fake `claude-code/` User-Agent.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveConnectBackend } from "./backend.js";
import { ANTHROPIC_OAUTH_BETA, CONNECT_OAUTH_PROVIDERS } from "./providers.js";
import { RedactedSecret } from "./redacted-secret.js";
import { OmegaConnectStore } from "./store.js";

const CLAUDE_OAUTH_CLIENT_ID = "9d1c250a-e61b-44d9-88ed-5944d1962f5e";

describe("Connect and Claude OAuth tokens", () => {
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

  it("a stored Claude OAuth token resolves and sends Bearer auth with oauth-2025-04-20 beta (no x-api-key, no claude-code UA)", async () => {
    let seenHeaders: Headers | undefined;
    const resolved = await resolveConnectBackend({
      vendor: "anthropic",
      store,
      env: {} as NodeJS.ProcessEnv,
      fetch: (async (_url: string | URL, init?: RequestInit) => {
        seenHeaders = new Headers(init?.headers);
        return Response.json({
          id: "msg_1",
          type: "message",
          role: "assistant",
          model: "claude-sonnet-4-6",
          content: [{ type: "text", text: "ok" }],
          stop_reason: "end_turn",
          usage: { input_tokens: 1, output_tokens: 1 }
        });
      }) as typeof fetch
    });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.authMode).toBe("oauth");
    await resolved.provider.generate({
      agent: { id: "a", name: "a", instructions: "Reply.", model: resolved.model, sandbox: { mode: "none" } },
      messages: [{ role: "user", content: "hi" }],
      tools: [],
      modalities: ["text"],
      maxOutputTokens: 32
    });
    expect(seenHeaders?.get("authorization")).toBe("Bearer sk-ant-oat01-TESTTOKEN");
    expect(seenHeaders?.get("x-api-key")).toBeNull();
    expect(seenHeaders?.get("anthropic-beta")).toContain(ANTHROPIC_OAUTH_BETA);
    expect(seenHeaders?.get("user-agent") ?? "").not.toMatch(/claude-code/i);
  });

  it("a stored active OAuth token keeps Tier-1 precedence over ANTHROPIC_API_KEY env fallback, while a legacy quarantined token falls back to ANTHROPIC_API_KEY", async () => {
    const resolved = await resolveConnectBackend({
      vendor: "anthropic",
      store,
      env: { ANTHROPIC_API_KEY: "sk-ant-api03-ENV" } as NodeJS.ProcessEnv
    });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.authMode).toBe("oauth");
    expect(resolved.source).toBe("store");

    // Legacy quarantined token (no meta.oauthFlow, no Anthropic terms) must NEVER activate over ANTHROPIC_API_KEY.
    const legacyHome = mkdtempSync(path.join(tmpdir(), "omega-connect-claude-legacy-"));
    try {
      const legacyStore = new OmegaConnectStore({ dir: legacyHome });
      await legacyStore.setCredential({
        vendor: "anthropic",
        authMode: "oauth",
        secret: new RedactedSecret("sk-ant-oat01-LEGACY", "anthropic-oauth"),
        source: "login"
      });
      const fallback = await resolveConnectBackend({
        vendor: "anthropic",
        store: legacyStore,
        env: { ANTHROPIC_API_KEY: "sk-ant-api03-ENV" } as NodeJS.ProcessEnv
      });
      expect(fallback.ok).toBe(true);
      if (fallback.ok) {
        expect(fallback.authMode).toBe("apiKey");
        expect(fallback.source).toBe("env");
      }
      const refused = await resolveConnectBackend({
        vendor: "anthropic",
        store: legacyStore,
        env: {} as NodeJS.ProcessEnv
      });
      expect(refused.ok).toBe(false);
    } finally {
      rmSync(legacyHome, { recursive: true, force: true });
    }
  });

  it("Connect registers the verified Anthropic OAuth PKCE config without embedding any client secret", () => {
    const cfg = CONNECT_OAUTH_PROVIDERS.anthropic;
    expect(cfg).toBeDefined();
    expect(cfg!.clientId).toBe(CLAUDE_OAUTH_CLIENT_ID);
    expect(cfg!.authorizeUrl).toBe("https://claude.ai/oauth/authorize");
    expect(cfg!.tokenUrl).toBe("https://console.anthropic.com/v1/oauth/token");
    expect(cfg!.headlessRedirectUri).toBe("https://console.anthropic.com/oauth/code/callback");
    expect(cfg!.redirectHost).toBe("localhost");
    expect(cfg!.tokenContentType).toBe("json");
    expect(JSON.stringify(cfg)).not.toMatch(/client_secret|clientSecret/i);
  });
});
