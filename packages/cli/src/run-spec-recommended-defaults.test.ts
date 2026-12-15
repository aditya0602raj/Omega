import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  createAgentBuilderPlanFromBrief,
  createPersonalAgentKit
} from "@omega/core";

const CLI_ENTRY = path.resolve(import.meta.dirname, "../dist/index.js");

function runOmegaCli(args: readonly string[], cwd: string): string {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "omega-run-home-"));
  try {
    return execFileSync(process.execPath, [CLI_ENTRY, ...args], {
      cwd,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH ?? "",
        HOME: homeDir,
        NODE_ENV: "test"
      }
    });
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
}

describe("omega run --spec with generated brief plans and personal kits", () => {
  it("runs an unedited brief plan spec on echo without --backend or --model", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omega-run-plan-"));
    try {
      const plan = createAgentBuilderPlanFromBrief(
        "A support agent that answers customer questions about order status and refunds.",
        { env: {} }
      );
      const specPath = path.join(dir, "plan.agent.json");
      fs.writeFileSync(specPath, JSON.stringify(plan.agent, null, 2));

      const stdout = runOmegaCli(["run", "--spec", specPath, "--input", "hello"], dir);
      expect(stdout.trim()).toContain("Echo: hello");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("runs an unedited personal kit spec without failing on unregistered recommended tools", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omega-run-kit-"));
    try {
      const kit = createPersonalAgentKit({ env: {} });
      const specPath = path.join(dir, "kit.agent.json");
      fs.writeFileSync(specPath, JSON.stringify(kit.agent, null, 2));

      const stdout = runOmegaCli(["run", "--spec", specPath, "--input", "hello"], dir);
      expect(stdout.trim()).toContain("Echo: hello");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
