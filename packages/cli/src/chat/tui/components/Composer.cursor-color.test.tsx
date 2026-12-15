/**
 * Rendered-ANSI proof for OME-2696: mid-line cursor highlights the character under the cursor
 * with SGR 7 inverse in place (zero inserted cell, zero phantom space on blink-off), preserves
 * paste-token accent tint, and works cleanly under `plainTuiTheme` (NO_COLOR / bold+dim).
 *
 * Follows the same `FORCE_COLOR` + dynamic-import pattern as `MessageLine.command-diff-color.test.tsx`
 * so chalk initializes with 24-bit color enabled for this file only.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const COLD_IMPORT_BUDGET_MS = 60_000;
const LEFT = "\x1b[D";
const ANSI_RE = /\u001b\[[0-9;]*m/gu;
const stripAnsi = (s: string): string => s.replace(ANSI_RE, "");

const rgbOf = (hex: string): string => {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (m === null) throw new Error(`not a hex colour: ${hex}`);
  return `38;2;${[m[1], m[2], m[3]].map((h) => Number.parseInt(String(h), 16)).join(";")}`;
};

describe("Composer — rendered ANSI mid-line cursor highlight (OME-2696)", () => {
  const prevForceColor = process.env.FORCE_COLOR;
  const prevNoColor = process.env.NO_COLOR;
  let React: typeof import("react");
  let render: typeof import("ink-testing-library").render;
  let Composer: typeof import("./Composer.js").Composer;
  let defaultTuiTheme: typeof import("../theme.js").defaultTuiTheme;
  let plainTuiTheme: typeof import("../theme.js").plainTuiTheme;

  beforeAll(async () => {
    delete process.env.NO_COLOR;
    process.env.FORCE_COLOR = "3";
    React = await import("react");
    ({ render } = await import("ink-testing-library"));
    ({ Composer } = await import("./Composer.js"));
    ({ defaultTuiTheme, plainTuiTheme } = await import("../theme.js"));
  }, COLD_IMPORT_BUDGET_MS);

  afterAll(() => {
    if (prevForceColor === undefined) delete process.env.FORCE_COLOR;
    else process.env.FORCE_COLOR = prevForceColor;
    if (prevNoColor === undefined) delete process.env.NO_COLOR;
    else process.env.NO_COLOR = prevNoColor;
  });

  function makeHarness(initial: string, theme: typeof defaultTuiTheme) {
    return function Harness() {
      const [value, setValue] = React.useState(initial);
      return React.createElement(Composer, {
        theme,
        value,
        onChange: setValue,
        onSubmit: () => {},
      });
    };
  }

  const rawPromptLine = (frame: string): string =>
    frame.split("\n").find((l) => stripAnsi(l).includes("›")) ?? "";

  it("inverts the character under the cursor on blink-on, restores normal text on blink-off, and re-shows on move", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const Harness = makeHarness("do", defaultTuiTheme);
      const { stdin, lastFrame, unmount } = render(React.createElement(Harness));
      const accentRgb = rgbOf(defaultTuiTheme.accent);
      const oInverted = new RegExp(
        `d\\u001b\\[7m\\u001b\\[${accentRgb}mo\\u001b\\[39m\\u001b\\[27m`,
        "u",
      );
      const dInverted = new RegExp(
        `\\u001b\\[7m\\u001b\\[${accentRgb}md\\u001b\\[39m\\u001b\\[27mo`,
        "u",
      );

      await vi.waitFor(() =>
        expect(stripAnsi(rawPromptLine(lastFrame() ?? ""))).toContain("› do▍"),
      );

      // Move cursor left onto 'o'.
      stdin.write(LEFT);
      await vi.waitFor(() => expect(rawPromptLine(lastFrame() ?? "")).toMatch(oInverted));
      const onLine = rawPromptLine(lastFrame() ?? "");
      expect(stripAnsi(onLine)).toContain("› do");
      expect(stripAnsi(onLine)).not.toContain("d o");
      expect(stripAnsi(onLine)).not.toContain("▍");

      // Blink-off: inverse clears, text remains "do" with zero phantom space.
      vi.advanceTimersByTime(500);
      await vi.waitFor(() => expect(rawPromptLine(lastFrame() ?? "")).not.toContain("\u001b[7m"));
      const offLine = rawPromptLine(lastFrame() ?? "");
      expect(stripAnsi(offLine)).toContain("› do");
      expect(stripAnsi(offLine)).not.toContain("d o");

      // Moving left onto 'd' during a blink-off beat immediately illuminates 'd' with SGR 7.
      stdin.write(LEFT);
      await vi.waitFor(() => expect(rawPromptLine(lastFrame() ?? "")).toMatch(dInverted));
      expect(stripAnsi(rawPromptLine(lastFrame() ?? ""))).toContain("› do");
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps paste-token accent tint intact when the cursor sits on its leading '['", async () => {
    const token = "[pasted 8 lines — sent in full]";
    const initial = `fix ${token} now`;
    const Harness = makeHarness(initial, defaultTuiTheme);
    const { stdin, lastFrame, unmount } = render(React.createElement(Harness));
    const accentRgb = rgbOf(defaultTuiTheme.accent);

    // Wait for mount before stepping left past " now" (4 chars) and atomically onto the paste token's '['.
    await vi.waitFor(() => expect(stripAnsi(rawPromptLine(lastFrame() ?? ""))).toContain("now▍"));
    for (let i = 0; i < 5; i += 1) {
      stdin.write(LEFT);
    }
    // Ink coalesces the shared accent foreground across '[' (inverted) and the rest of the token (non-inverted).
    const expectedToken = `\u001b[7m\u001b[${accentRgb}m[\u001b[27m${token.slice(1)}\u001b[39m`;
    await vi.waitFor(() => {
      expect(rawPromptLine(lastFrame() ?? "")).toContain(expectedToken);
    });
    expect(stripAnsi(rawPromptLine(lastFrame() ?? ""))).toContain(`› ${initial}`);
    unmount();
  });

  it("renders a mid-line cursor cleanly under plainTuiTheme (accent: 'bold') without crashing", async () => {
    const Harness = makeHarness("do", plainTuiTheme);
    const { stdin, lastFrame, unmount } = render(React.createElement(Harness));
    stdin.write(LEFT);
    await vi.waitFor(() => {
      const line = rawPromptLine(lastFrame() ?? "");
      expect(line).toContain("\u001b[7m");
    });
    const line = rawPromptLine(lastFrame() ?? "");
    expect(stripAnsi(line)).toContain("› do");
    expect(stripAnsi(line)).not.toContain("d o");
    expect(line).toContain("\u001b[7m\u001b[1mo\u001b[22m\u001b[27m");
    unmount();
  });
});
