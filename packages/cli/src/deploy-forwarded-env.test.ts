import { describe, expect, it } from "vitest";
import { forwardedEnvLines } from "./deploy-agents-output.js";

describe("deploy forwarded env summary", () => {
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
});
