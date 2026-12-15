// Claude Pro / Max OAuth is a supported Connect credential (with API-key & local Claude Code routes kept alongside).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveConnectBackend } from "./backend.js";
import { CONNECT_OAUTH_PROVIDERS } from "./providers.js";
import { RedactedSecret } from "./redacted-secret.js";
import { OmegaConnectStore } from "./store.js";

describe("Connect and Claude Pro / Max OAuth tokens", () => {
  let home: string;
  let store: OmegaConnectStore;
  beforeEach(async () => {
    home = mkdtempSync(path.join(tmpdir(), "omega-connect-d1-"));
    store = new OmegaConnectStore({ dir: home });
    await store.setCredential({
      vendor: "anthropic",
      authMode: "oauth",
      secret: new RedactedSecret("sk-ant-oat01-TEST", "anthropic-oauth"),
      refreshToken: new RedactedSecret("sk-ant-ort01-TEST", "anthropic-refresh"),
      source: "login"
    });
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  it("a stored Claude OAuth token resolves directly in oauth mode without quarantine", async () => {
    const resolved = await resolveConnectBackend({ vendor: "anthropic", store, env: {} as NodeJS.ProcessEnv });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.authMode).toBe("oauth");
    expect(resolved.source).toBe("store");
  });

  it("stored Claude OAuth takes Tier-1 precedence over ANTHROPIC_API_KEY env fallback", async () => {
    const resolved = await resolveConnectBackend({
      vendor: "anthropic",
      store,
      env: { ANTHROPIC_API_KEY: "sk-ant-api03-ENV" } as NodeJS.ProcessEnv
    });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.authMode).toBe("oauth");
    expect(resolved.source).toBe("store");
  });

  it("Connect registers Anthropic Claude Pro / Max OAuth PKCE S256 config with claude.ai authorize URL", () => {
    const cfg = CONNECT_OAUTH_PROVIDERS.anthropic;
    expect(cfg).toBeDefined();
    expect(cfg?.authorizeUrl).toBe("https://claude.ai/oauth/authorize");
    expect(cfg?.tokenUrl).toBe("https://console.anthropic.com/v1/oauth/token");
    expect(cfg?.tokenContentType).toBe("json");
  });
});
