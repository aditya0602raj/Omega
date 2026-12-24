import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ModelProvider } from "@omega/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chatCommand } from "../chat-command.js";
import { savedDirectoryTrustDecision } from "./directory-trust.js";

const cleanup: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function launch(flags: readonly string[]) {
  const home = mkdtempSync(path.join(tmpdir(), "omega-trust-flag-home-"));
  const workspace = mkdtempSync(path.join(tmpdir(), "omega-trust-flag-ws-"));
  cleanup.push(home, workspace);
  let calls = 0;
  const provider: ModelProvider = {
    id: "gpt-4o",
    supports: ["text"],
    async generate() {
      calls += 1;
      return { content: "ran" };
    },
  };
  let stdout = "";
  let stderr = "";
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    stderr += String(chunk);
    return true;
  });
  const env = { ...process.env, OMEGA_HOME: home, HOME: home };
  const code = await chatCommand(
    ["--model", "gpt-4o", "--no-tui", "--lean", "--workspace", workspace, ...flags, "say hi"],
    {
      stdout: {
        isTTY: false,
        write: (chunk: string) => {
          stdout += chunk;
          return true;
        },
      },
      provider,
      env,
    },
  );
  return {
    code,
    calls,
    stdout,
    stderr,
    saved: savedDirectoryTrustDecision({ workspaceRoot: workspace, env }),
  };
}

describe("omega chat with a --trust-directory value it cannot read", () => {
  it.each([
    [["--trust-directory", "trust"], 'must be trusted or reduced, got "trust"'],
    [["--trust-directory=maybe"], 'must be trusted or reduced, got "maybe"'],
    [
      ["--trust-directory", "trusted", "--trust-directory=reduced"],
      "two different decisions: trusted, reduced",
    ],
  ])("%j runs as in 1.9, takes no trust from it and says so on stderr", async (flags, reason) => {
    const run = await launch([...flags, "--json"]);
    expect(run).toMatchObject({ code: 0, calls: 1, saved: undefined });
    expect(run.stderr).toContain("omega chat: --trust-directory ");
    expect(run.stderr).toContain(
      `${reason}. It was not used, so this directory keeps the trust it has\n`,
    );
    expect(run.stderr).toContain("running REDUCED");
    expect(run.stdout).not.toContain("--trust-directory");
  });

  it("takes a value it can read", async () => {
    const run = await launch(["--trust-directory", "trusted", "--json"]);
    expect(run).toMatchObject({ code: 0, calls: 1, saved: "trusted" });
  });
});
