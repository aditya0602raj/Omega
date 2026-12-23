import { describe, expect, it } from "vitest";
import { authOverlayAction, orderAuthMethods } from "./AuthOverlay.js";

describe("AuthOverlay per-vendor reuse rows and row-1 ordering", () => {
  it("lists ChatGPT (Codex) and Anthropic Claude Code as separate rows starting at row 1 ahead of API key", () => {
    const methods = orderAuthMethods(undefined, [
      { vendor: "codex", source: "file" },
      { vendor: "claude-code", source: "binary-unchecked" },
    ]);
    expect(methods[0]?.method).toBe("reuse-codex");
    expect(methods[0]?.label).toContain("ChatGPT (Codex)");
    expect(methods[1]?.method).toBe("reuse-claude-code");
    expect(methods[1]?.label).toContain("Anthropic Claude Code");
    expect(methods[1]?.hint).toContain("sign-in not checked");
    expect(methods[2]?.method).toBe("apikey");
    expect(methods.some((m) => m.method === "reuse")).toBe(false);
  });

  it("highlights the found sign-in at row 1 and keeps Enter disarmed after typing", () => {
    const methods = orderAuthMethods("Continue with your ChatGPT (Codex) login");
    expect(methods[0]?.method).toBe("reuse");
    expect(methods[1]?.method).toBe("apikey");
    // Enter at default selection (0) picks the found sign-in.
    expect(authOverlayAction("", { return: true }, 0, methods.length, methods, false)).toEqual({
      kind: "choose",
      method: "reuse",
    });
    // Typing disarms Enter so stray text never submits a login choice.
    expect(authOverlayAction("", { return: true }, 0, methods.length, methods, true)).toEqual({
      kind: "refuse",
    });
  });
});
