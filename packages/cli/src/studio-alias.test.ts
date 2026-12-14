import { describe, expect, it, vi } from "vitest";
import { registeredCommands } from "./cli-registered-commands.js";
import { canonicalHelpNames } from "./help-family-filter.js";
import { studioDevHelp } from "./dev/dev-command.js";
import { main } from "./index.js";

describe("omega studio command alias", () => {
  it("registers studio in top-level dispatch and maps help alias to dev", () => {
    expect(registeredCommands()).toContain("studio");
    expect(canonicalHelpNames("studio")).toEqual({ family: "dev", subcommand: undefined });
  });

  it("prints studioDevHelp() cleanly on `omega studio --help`", async () => {
    let stdout = "";
    const write = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
      stdout += chunk.toString();
      return true;
    });
    const prevCode = process.exitCode;
    try {
      process.exitCode = undefined;
      await main(["studio", "--help"]);
    } finally {
      write.mockRestore();
      process.exitCode = prevCode;
    }
    expect(stdout).toContain(studioDevHelp().split("\n")[0]!);
    expect(stdout).toContain("--project");
    expect(stdout).toContain("--port");
  });

  it("dispatches `omega studio` to `omega dev` with an alias notice on stderr (and surfaces dev arg errors)", async () => {
    let stderr = "";
    const writeErr = vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
      stderr += chunk.toString();
      return true;
    });
    const prevCode = process.exitCode;
    try {
      process.exitCode = undefined;
      await expect(main(["studio", "--unknown-studio-flag-for-test"])).rejects.toThrow(/Unknown omega dev option/);
    } finally {
      writeErr.mockRestore();
      process.exitCode = prevCode;
    }
    expect(stderr).toContain("`omega studio` is an alias for `omega dev`");
  });
});
