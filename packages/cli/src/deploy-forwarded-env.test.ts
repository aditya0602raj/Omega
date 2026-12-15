import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { forwardedEnvLines } from "./deploy-agents-output.js";

describe("deploy forwarded env summary and Python bridge error redaction", () => {
  it("lists declared --env and --secret names sorted without values and omits internal prefixes", () => {
    const lines = forwardedEnvLines(
      { FOO_SETTING: "bar", OMEGA_INTERNAL: "x", NODE_ENV: "production" },
      ["OPENROUTER_API_KEY", "QA_PLAIN_SECRET", "FI_API_KEY"]
    );
    expect(lines).toEqual(["  Forwarded env   FOO_SETTING, OPENROUTER_API_KEY, QA_PLAIN_SECRET"]);
    expect(lines.join("\n")).not.toContain("bar");
  });

  it("returns empty lines when no user env or secret names are declared", () => {
    expect(forwardedEnvLines(undefined, undefined)).toEqual([]);
    expect(forwardedEnvLines({ OMEGA_DEPLOY_NAME: "demo" }, [])).toEqual([]);
  });

  it("surfaces exception class and masks secret values in Python LangGraph adapter errors", () => {
    const bridgeRoot = path.resolve(process.cwd(), "../../sdks/python");
    const script = [
      "import os, sys",
      `sys.path.insert(0, ${JSON.stringify(bridgeRoot)})`,
      "from omega_bridge.adapters.langgraph import _format_langgraph_error",
      "os.environ['OPENROUTER_API_KEY'] = 'sk-or-secret-value-987654321'",
      "msg = _format_langgraph_error(ValueError('custom boom sk-or-secret-value-987654321'))",
      "assert 'ValueError' in msg, msg",
      "assert 'custom boom' in msg, msg",
      "assert 'sk-or-secret-value-987654321' not in msg, msg",
      "assert '[REDACTED]' in msg, msg",
      "print(msg)"
    ].join("\n");
    const out = execFileSync("python3", ["-c", script], { encoding: "utf8" }).trim();
    expect(out).toContain("ValueError");
    expect(out).toContain("[REDACTED]");
    expect(out).not.toContain("sk-or-secret-value-987654321");
  });
});
