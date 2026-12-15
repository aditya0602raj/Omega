import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { authCommand, loginCommand } from "../auth-command.js";
import {
  OAUTH_PROVIDER_MENU_ENTRIES,
  oauthMethodToVendor,
  providerSignInMethods,
  vendorToOAuthMethod,
} from "../chat/tui/auth-menu-offers.js";
import { resolveConnectBackend } from "./backend.js";
import { buildAuthorizeUrl, generatePkce, refreshTokens, runCodePasteLogin } from "./oauth-flow.js";
import {
  CONNECT_OAUTH_PROVIDERS,
  CONNECT_OAUTH_VENDORS,
  oauthTermsNoticeForVendor,
  resolveOAuthProviderConfig,
} from "./providers.js";
import { RedactedSecret } from "./redacted-secret.js";
import { OmegaConnectStore } from "./store.js";

function sink() {
  const chunks: string[] = [];
  return {
    stream: { write: (s: string) => (chunks.push(s), true) },
    text: () => chunks.join(""),
  };
}

describe("Claude Pro / Max (Anthropic) subscription OAuth support", () => {
  let dir: string;
  let store: OmegaConnectStore;
  const ACCESS_1 = ["sk", "ant", "oat01", "fixtureAccess1111"].join("-");
  const REFRESH_1 = ["sk", "ant", "ort01", "fixtureRefresh2222"].join("-");
  const ACCESS_2 = ["sk", "ant", "oat01", "fixtureRotated3333"].join("-");
  const REFRESH_2 = ["sk", "ant", "ort01", "fixtureRotated4444"].join("-");

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "omega-claude-oauth-"));
    store = new OmegaConnectStore({ dir });
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("registers anthropic in CONNECT_OAUTH_PROVIDERS with PKCE S256, JSON token exchange, and client-id override", () => {
    expect(CONNECT_OAUTH_VENDORS).toContain("anthropic");
    const cfg = CONNECT_OAUTH_PROVIDERS.anthropic!;
    expect(cfg).toBeDefined();
    expect(cfg.authorizeUrl).toBe("https://claude.ai/oauth/authorize");
    expect(cfg.tokenUrl).toBe("https://console.anthropic.com/v1/oauth/token");
    expect(cfg.tokenContentType).toBe("json");
    expect(cfg.headlessMode).toBe("code-paste");
    expect(cfg.resultAuthMode).toBe("oauth");
    expect(cfg.termsNotice).toMatch(/Claude Pro or Max/i);
    expect(cfg.termsNotice).not.toMatch(/ChatGPT/i);

    const overridden = resolveOAuthProviderConfig("anthropic", {
      env: { OMEGA_OAUTH_ANTHROPIC_CLIENT_ID: "custom-anthropic-client" } as NodeJS.ProcessEnv,
    })!;
    expect(overridden.clientId).toBe("custom-anthropic-client");

    const pkce = generatePkce();
    const url = new URL(buildAuthorizeUrl(cfg, cfg.headlessRedirectUri!, pkce));
    expect(url.origin + url.pathname).toBe("https://claude.ai/oauth/authorize");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toBe(pkce.challenge);
    expect(url.searchParams.get("state")).toBe(pkce.state);
  });

  it("completes code#state headless paste login, stores 0600 credentials, and shows redacted status", async () => {
    const out = sink();
    const err = sink();
    let seenState = "";
    const result = await runCodePasteLogin({
      provider: CONNECT_OAUTH_PROVIDERS.anthropic!,
      prompt: async () => {
        const match = out.text().match(/state=([^&\s]+)/);
        seenState = match ? decodeURIComponent(match[1]!) : "";
        return `claude-auth-code-999#${seenState}`;
      },
      log: (msg) => {
        out.stream.write(msg);
      },
      fetch: (async (url: string, init?: RequestInit) => {
        expect(url).toBe("https://console.anthropic.com/v1/oauth/token");
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        expect(body.grant_type).toBe("authorization_code");
        expect(body.code).toBe("claude-auth-code-999");
        expect(body.state).toBe(seenState);
        return new Response(
          JSON.stringify({ access_token: ACCESS_1, refresh_token: REFRESH_1, expires_in: 3600 }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }) as typeof fetch,
    });
    expect(result.accessToken.reveal()).toBe(ACCESS_1);
    expect(result.refreshToken?.reveal()).toBe(REFRESH_1);

    // Persist via loginCommand with --accept-subscription-terms
    const loginOut = sink();
    const code = await loginCommand(
      ["claude", "--oauth", "--headless", "--accept-subscription-terms"],
      {
        stdout: loginOut.stream,
        stderr: err.stream,
        env: {} as NodeJS.ProcessEnv,
        store,
        isTty: false,
        prompt: async () => "claude-auth-code-cli",
        fetch: (async () =>
          new Response(
            JSON.stringify({ access_token: ACCESS_1, refresh_token: REFRESH_1, expires_in: 3600 }),
            { status: 200, headers: { "content-type": "application/json" } },
          )) as typeof fetch,
      },
    );
    expect(code).toBe(0);
    const mode = statSync(store.file).mode & 0o777;
    expect(mode).toBe(0o600);

    // Human & JSON status display without raw token leakage
    const statusOut = sink();
    expect(
      await authCommand(["status"], {
        stdout: statusOut.stream,
        env: {} as NodeJS.ProcessEnv,
        store,
      }),
    ).toBe(0);
    expect(statusOut.text()).toContain("anthropic: oauth");
    expect(statusOut.text()).toContain("expires ");
    expect(statusOut.text()).not.toContain(ACCESS_1);
    expect(statusOut.text()).not.toContain(REFRESH_1);

    const jsonOut = sink();
    expect(
      await authCommand(["status", "--json"], {
        stdout: jsonOut.stream,
        env: { OMEGA_HOME: dir } as NodeJS.ProcessEnv,
        store,
      }),
    ).toBe(0);
    expect(jsonOut.text()).not.toContain(ACCESS_1);
    expect(jsonOut.text()).not.toContain(REFRESH_1);
  });

  it("refreshes expiring Anthropic OAuth tokens proactively and persists rotated credentials atomically", async () => {
    const refreshed = await refreshTokens({
      provider: CONNECT_OAUTH_PROVIDERS.anthropic!,
      refreshToken: REFRESH_1,
      fetch: (async (url: string, init?: RequestInit) => {
        expect(url).toBe("https://console.anthropic.com/v1/oauth/token");
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        expect(body.grant_type).toBe("refresh_token");
        expect(body.refresh_token).toBe(REFRESH_1);
        return new Response(
          JSON.stringify({ access_token: ACCESS_2, refresh_token: REFRESH_2, expires_in: 7200 }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }) as typeof fetch,
      now: () => 1_700_000_000_000,
    });
    expect(refreshed.accessToken.reveal()).toBe(ACCESS_2);
    expect(refreshed.refreshToken?.reveal()).toBe(REFRESH_2);

    // Seed an expiring credential in store and confirm resolveConnectBackend rotates it on request
    await store.setCredential({
      vendor: "anthropic",
      authMode: "oauth",
      secret: new RedactedSecret(ACCESS_1, "anthropic-oauth"),
      refreshToken: new RedactedSecret(REFRESH_1, "anthropic-refresh"),
      expiresAt: Date.now() - 10_000,
      source: "login",
    });
    const seenAuth: string[] = [];
    const resolved = await resolveConnectBackend({
      vendor: "anthropic",
      store,
      env: {} as NodeJS.ProcessEnv,
      fetch: (async (url: string, init?: RequestInit) => {
        if (String(url).includes("/v1/oauth/token")) {
          return new Response(
            JSON.stringify({ access_token: ACCESS_2, refresh_token: REFRESH_2, expires_in: 7200 }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        const headers = new Headers(init?.headers);
        seenAuth.push(headers.get("authorization") ?? "");
        return new Response(
          JSON.stringify({
            id: "msg_1",
            type: "message",
            role: "assistant",
            content: [{ type: "text", text: "ok" }],
            model: "claude-sonnet-4-6",
            stop_reason: "end_turn",
            usage: { input_tokens: 1, output_tokens: 1 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }) as typeof fetch,
    });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    await resolved.provider.generate({
      messages: [{ role: "user", content: "hi" }],
      tools: [],
      modalities: ["text"],
    } as never);
    expect(seenAuth).toEqual([`Bearer ${ACCESS_2}`]);
    const persisted = (await store.load()).credentials.anthropic;
    expect(persisted?.secret.reveal()).toBe(ACCESS_2);
    expect(persisted?.refreshToken?.reveal()).toBe(REFRESH_2);
  });

  it("exposes Claude Pro / Max in TUI /login menu and refuses unsupported vendors before terms gate", async () => {
    expect(vendorToOAuthMethod("anthropic")).toBe("oauth-anthropic");
    expect(oauthMethodToVendor("oauth-anthropic")).toBe("anthropic");
    expect(
      OAUTH_PROVIDER_MENU_ENTRIES.some(
        (e) => e.vendor === "anthropic" && /Claude Pro/i.test(e.label),
      ),
    ).toBe(true);
    const methods = providerSignInMethods("anthropic");
    expect(methods.some((m) => m.kind === "oauth")).toBe(true);
    expect(oauthTermsNoticeForVendor("anthropic")).toMatch(/Claude Pro or Max/i);

    const out = sink();
    const err = sink();
    const code = await authCommand(["login", "--groq", "--oauth", "--yes"], {
      stdout: out.stream,
      stderr: err.stream,
      env: {} as NodeJS.ProcessEnv,
      store,
      isTty: false,
    });
    expect(code).toBe(2);
    expect(err.text()).toContain("OAuth sign-in isn't available for groq");
    expect(err.text()).not.toContain("ChatGPT");
  });
});
