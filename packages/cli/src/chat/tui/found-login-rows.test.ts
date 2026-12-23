import { describe, expect, it } from "vitest";
import { foundLoginRows } from "./found-login-rows.js";
import type { TuiModelOption } from "./types.js";

const openai = (via: NonNullable<TuiModelOption["via"]>): TuiModelOption => ({
  vendor: "openai",
  label: "OpenAI",
  defaultModel: "m",
  configured: via !== "none",
  via,
});

describe("foundLoginRows", () => {
  it("lists nothing before the providers are known", () => {
    expect(foundLoginRows([], ["codex"], [])).toEqual([]);
  });

  it("does not offer a sign-in that would replace what is connected in Omega", () => {
    expect(foundLoginRows([], ["codex", "claude-code"], [openai("connect")])).toEqual([
      "claude-code",
    ]);
    expect(foundLoginRows([], ["codex", "claude-code"], [openai("env")])).toEqual([
      "codex",
      "claude-code",
    ]);
  });

  it("keeps every shown row in its place, also one whose sign-in has gone", () => {
    expect(foundLoginRows(["claude-code"], ["codex"], [openai("none")])).toEqual([
      "claude-code",
      "codex",
    ]);
    expect(foundLoginRows(["codex"], ["codex"], [openai("connect")])).toEqual(["codex"]);
  });
});
