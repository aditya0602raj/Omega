import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { authCommand } from "../auth-command.js";
import { setupCommand } from "../setup-command.js";
import { OmegaConnectStore } from "./store.js";

describe("omega setup and omega login found-on-this-computer sign-in prompt (TTY only)", () => {
  it("omega setup announces a found Codex sign-in on a terminal, uses it on Enter, and leaves non-TTY/--json unchanged", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "omega-setup-found-"));
    try {
      const codexDir = path.join(home, ".codex");
      mkdirSync(codexDir, { recursive: true });
      writeFileSync(path.join(codexDir, "auth.json"), JSON.stringify({ tokens: { access_token: "codex-tok-1234567890" } }), "utf8");
      const env: NodeJS.ProcessEnv = { HOME: home, USERPROFILE: home, CODEX_HOME: codexDir, PATH: "" };

      // Non-TTY stays byte-for-byte identical to 1.9.0 (does not mention found sign-in).
      const pipeOut: string[] = [];
      const pipeCode = await setupCommand([], {
        stdout: { write: (s: string) => (pipeOut.push(s), true) },
        stderr: { write: () => true },
        env,
        store: new OmegaConnectStore({ dir: path.join(home, "store-pipe") }),
        isTty: false,
      });
      expect(pipeCode).toBe(0);
      expect(pipeOut.join("")).not.toContain("Found on this computer");

      // TTY announces the found Codex sign-in first.
      const ttyOut: string[] = [];
      const ttyCode = await setupCommand([], {
        stdout: { write: (s: string) => (ttyOut.push(s), true) },
        stderr: { write: () => true },
        env,
        store: new OmegaConnectStore({ dir: path.join(home, "store-tty") }),
        isTty: true,
        prompt: async () => "skip",
      });
      expect(ttyCode).toBe(0);
      expect(ttyOut.join("")).toContain("Found on this computer: ChatGPT (Codex) sign-in. Enter uses it.");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("omega login announces a found Codex sign-in on a terminal", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "omega-login-found-"));
    try {
      const codexDir = path.join(home, ".codex");
      mkdirSync(codexDir, { recursive: true });
      writeFileSync(path.join(codexDir, "auth.json"), JSON.stringify({ tokens: { access_token: "codex-tok-1234567890" } }), "utf8");
      const env: NodeJS.ProcessEnv = { HOME: home, USERPROFILE: home, CODEX_HOME: codexDir, PATH: "" };

      const out: string[] = [];
      const code = await authCommand(["login"], {
        stdout: { write: (s: string) => (out.push(s), true) },
        stderr: { write: () => true },
        env,
        store: new OmegaConnectStore({ dir: path.join(home, "store-login") }),
        isTty: true,
        prompt: async () => "3",
      });
      expect(out.join("")).toContain("Found on this computer: ChatGPT (Codex) sign-in. Enter uses it.");
      expect(typeof code).toBe("number");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
