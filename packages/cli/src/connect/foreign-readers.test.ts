import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CODEX_LAST_REFRESH_META, readCodexCredential, readOpenCodeCredential } from "./foreign-readers.js";

describe("readCodexCredential (read-only reuse)", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "omega-codex-"));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it("prefers a stored OPENAI_API_KEY (the sanctioned path), file untouched", async () => {
    const file = path.join(dir, "auth.json");
    writeFileSync(file, JSON.stringify({ OPENAI_API_KEY: "sk-openai-REUSEDkey1234", auth_mode: "apiKey" }), "utf8");
    const before = readFileSync(file, "utf8");
    const result = await readCodexCredential({ authPath: file });
    expect(result.ok).toBe(true);
    expect(result.credential?.vendor).toBe("openai");
    expect(result.credential?.authMode).toBe("apiKey");
    expect(result.credential?.secret.reveal()).toBe("sk-openai-REUSEDkey1234");
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it.each(["chatgpt", "chatgptAuthTokens"] as const)(
    "imports %s Codex OAuth tokens without modifying the file or exposing tokens in diagnostics",
    async (authMode) => {
      const file = path.join(dir, "auth.json");
      const before = JSON.stringify({
        auth_mode: authMode,
        last_refresh: "2026-07-09T11:55:00.000Z",
        tokens: {
          access_token: "chatgpt-tok",
          refresh_token: "refresh-tok",
          account_id: "acc_1"
        }
      });
      writeFileSync(file, before, "utf8");
      const result = await readCodexCredential({ authPath: file });
      expect(result.ok).toBe(true);
      expect(result.credential?.vendor).toBe("openai");
      expect(result.credential?.authMode).toBe("oauth");
      expect(result.credential?.secret.reveal()).toBe("chatgpt-tok");
      expect(result.credential?.refreshToken?.reveal()).toBe("refresh-tok");
      expect(result.credential?.source).toBe("reuse");
      expect(result.credential?.meta?.chatgptAccountId).toBe("acc_1");
      expect(result.credential?.meta?.[CODEX_LAST_REFRESH_META]).toBe("2026-07-09T11:55:00.000Z");
      const diagnostics = `${JSON.stringify(result)}\n${inspect(result)}`;
      expect(diagnostics).not.toContain("chatgpt-tok");
      expect(diagnostics).not.toContain("refresh-tok");
      expect(readFileSync(file, "utf8")).toBe(before);
    }
  );

  it("parses the ChatGPT account id from id_token when Codex auth has no account_id field", async () => {
    const file = path.join(dir, "auth.json");
    const idTokenPayload = Buffer.from(
      JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "acct_from_jwt" } })
    ).toString("base64url");
    writeFileSync(
      file,
      JSON.stringify({
        auth_mode: "chatgpt",
        tokens: {
          access_token: "chatgpt-tok",
          id_token: `eyJhbGciOiJub25lIn0.${idTokenPayload}.sig`
        }
      }),
      "utf8"
    );
    const before = readFileSync(file, "utf8");
    const result = await readCodexCredential({ authPath: file });
    expect(result.ok).toBe(true);
    expect(result.credential?.meta?.chatgptAccountId).toBe("acct_from_jwt");
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("uses an explicit home instead of an ambient CODEX_HOME", async () => {
    const explicitHome = path.join(dir, "explicit-home");
    const ambientCodexHome = path.join(dir, "ambient-codex-home");
    mkdirSync(path.join(explicitHome, ".codex"), { recursive: true });
    mkdirSync(ambientCodexHome, { recursive: true });
    writeFileSync(path.join(explicitHome, ".codex", "auth.json"), JSON.stringify({
      auth_mode: "chatgpt",
      tokens: { access_token: "explicit-home-token", account_id: "acct_explicit" }
    }));
    writeFileSync(path.join(ambientCodexHome, "auth.json"), JSON.stringify({
      auth_mode: "chatgpt",
      tokens: { access_token: "ambient-token", account_id: "acct_ambient" }
    }));
    vi.stubEnv("CODEX_HOME", ambientCodexHome);

    const result = await readCodexCredential({ home: explicitHome });

    expect(result.ok).toBe(true);
    expect(result.credential?.secret.reveal()).toBe("explicit-home-token");
  });
});

describe("readOpenCodeCredential (read-only reuse)", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "omega-opencode-"));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it("reads an OpenCode API key entry without modifying auth.json", async () => {
    const file = path.join(dir, "auth.json");
    const before = JSON.stringify({
      opencode: { type: "api", key: "oc-api-secret-1234" }
    });
    writeFileSync(file, before, "utf8");
    const result = await readOpenCodeCredential({ authPath: file });
    expect(result.ok).toBe(true);
    expect(result.credential?.vendor).toBe("opencode");
    expect(result.credential?.authMode).toBe("apiKey");
    expect(result.credential?.secret.reveal()).toBe("oc-api-secret-1234");
    expect(result.credential?.source).toBe("reuse");
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("reads an OpenCode OAuth entry with refresh token and expiry without exposing secrets in diagnostics", async () => {
    const file = path.join(dir, "auth.json");
    const before = JSON.stringify({
      opencode: {
        type: "oauth",
        access: "oc-access-secret",
        refresh: "oc-refresh-secret",
        expires: 1_900_000_000_000
      }
    });
    writeFileSync(file, before, "utf8");
    const result = await readOpenCodeCredential({ authPath: file });
    expect(result.ok).toBe(true);
    expect(result.credential?.vendor).toBe("opencode");
    expect(result.credential?.authMode).toBe("oauth");
    expect(result.credential?.secret.reveal()).toBe("oc-access-secret");
    expect(result.credential?.refreshToken?.reveal()).toBe("oc-refresh-secret");
    expect(result.credential?.expiresAt).toBe(1_900_000_000_000);
    const diagnostics = `${JSON.stringify(result)}\n${inspect(result)}`;
    expect(diagnostics).not.toContain("oc-access-secret");
    expect(diagnostics).not.toContain("oc-refresh-secret");
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("uses XDG_DATA_HOME when no explicit home or authPath is given, and explicit home beats ambient XDG_DATA_HOME", async () => {
    const xdgDir = path.join(dir, "xdg-data");
    const explicitHome = path.join(dir, "explicit-home");
    mkdirSync(path.join(xdgDir, "opencode"), { recursive: true });
    mkdirSync(path.join(explicitHome, ".local", "share", "opencode"), { recursive: true });
    writeFileSync(
      path.join(xdgDir, "opencode", "auth.json"),
      JSON.stringify({ opencode: { type: "api", key: "oc-from-xdg" } }),
      "utf8"
    );
    writeFileSync(
      path.join(explicitHome, ".local", "share", "opencode", "auth.json"),
      JSON.stringify({ opencode: { type: "api", key: "oc-from-explicit-home" } }),
      "utf8"
    );
    vi.stubEnv("XDG_DATA_HOME", xdgDir);

    const fromXdg = await readOpenCodeCredential({});
    expect(fromXdg.ok).toBe(true);
    expect(fromXdg.credential?.secret.reveal()).toBe("oc-from-xdg");

    const fromExplicit = await readOpenCodeCredential({ home: explicitHome });
    expect(fromExplicit.ok).toBe(true);
    expect(fromExplicit.credential?.secret.reveal()).toBe("oc-from-explicit-home");
  });

  it("returns ok=false when no OpenCode entry exists", async () => {
    const file = path.join(dir, "auth.json");
    writeFileSync(file, JSON.stringify({ anthropic: { type: "api", key: "sk-ant-x" } }), "utf8");
    const result = await readOpenCodeCredential({ authPath: file });
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("no `opencode` entry");
  });

  it("isolates injected env: empty env never reads ambient XDG_DATA_HOME or host HOME, while env.XDG_DATA_HOME/HOME are honored", async () => {
    const ambientXdg = path.join(dir, "ambient-xdg");
    const injectedXdg = path.join(dir, "injected-xdg");
    mkdirSync(path.join(ambientXdg, "opencode"), { recursive: true });
    mkdirSync(path.join(injectedXdg, "opencode"), { recursive: true });
    writeFileSync(path.join(ambientXdg, "opencode", "auth.json"), JSON.stringify({ opencode: { type: "api", key: "oc-ambient-leak" } }), "utf8");
    writeFileSync(path.join(injectedXdg, "opencode", "auth.json"), JSON.stringify({ opencode: { type: "api", key: "oc-injected-ok" } }), "utf8");
    vi.stubEnv("XDG_DATA_HOME", ambientXdg);

    const isolated = await readOpenCodeCredential({ env: {} as NodeJS.ProcessEnv });
    expect(isolated.ok).toBe(false);
    expect(isolated.reason).toContain("No HOME or XDG_DATA_HOME");

    const injected = await readOpenCodeCredential({ env: { XDG_DATA_HOME: injectedXdg } as NodeJS.ProcessEnv });
    expect(injected.ok).toBe(true);
    expect(injected.credential?.secret.reveal()).toBe("oc-injected-ok");
  });
});
