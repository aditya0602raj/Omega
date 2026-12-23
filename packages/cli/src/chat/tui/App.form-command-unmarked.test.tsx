import { createElement } from "react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Composer } from "./components/Composer.js";
import { useComposerDraft } from "./composer-draft.js";
import { FORM_TEXT_DROPPED } from "./form-command.js";
import {
  cleanup,
  KEY,
  newTerminal,
  open,
  pause,
  removeFolders,
} from "./form-command-view.test-helper.js";
import { createTrackedInkRenderer } from "./ink-test-renderer.test-helper.js";
import { defaultTuiTheme } from "./theme.js";

vi.hoisted(() => {
  for (const name of ["TMUX", "STY", "ZELLIJ"]) delete process.env[name];
  process.env["TERM"] = "xterm-256color";
});

vi.mock("../reusable-login.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../reusable-login.js")>()),
  detectReusableLogins: () => [],
}));

const boxes = createTrackedInkRenderer();
beforeEach(newTerminal);
afterEach(() => {
  cleanup();
  boxes.cleanup();
});
afterAll(removeFolders);

type View = Awaited<ReturnType<typeof open>>;
const screen = ({ lastFrame }: View): string => (lastFrame() ?? "").replace(/\s+/gu, " ");
const KEPT = "Not sent: what came after the command is below it.";
const KEY_LEFT_OUT = "Something that looks like a key was left out.";
const ENTER_RUNS = "Enter runs the first line.";
/** All in a few turns of the event loop, so that no slow machine puts a pause in between. */
const read = async ({ stdin }: View, pieces: readonly string[]): Promise<void> => {
  for (const piece of pieces) {
    stdin.write(piece);
    await pause(1);
  }
};
const said = (view: View, text: string): Promise<void> =>
  vi.waitFor(() => expect(screen(view)).toContain(`${text} ${ENTER_RUNS}`));

const HALVES = [KEY.slice(0, 12), KEY.slice(12)] as const;

describe.each(["/theme", "/ps", "/login", "/model", "/setup"])(
  "a terminal that does not mark pastes, %s and text at once behind it",
  (command) => {
    it.each<readonly [string, readonly string[]]>([
      ["in one read", [`${command}\rkeep the first and the last word\r`]],
      ["in more reads", [`${command}\r`, "keep the first", " and the last word", "\r"]],
      ["behind a second Enter", [`${command}\r`, "\r", "keep the first and", " the last word\r"]],
      ["typed", [`${command}\r`, ..."keep the first and the last worx", "\x7f", "d", "\r"]],
      [
        "with a marked paste in it",
        [`${command}\r`, "keep the ", "\x1b[200~first and the last word\x1b[201~"],
      ],
    ])("%s: all of it is in the box, and no Enter runs or sends anything", async (_way, pieces) => {
      const view = await open();
      await read(view, pieces);
      await said(view, KEPT);
      expect(view.saved.at(-1)?.trimEnd()).toBe(`${command}\nkeep the first and the last word`);
      expect(screen(view)).toContain("keep the first and the last word");
      expect(view.messages).toEqual([]);
    });
  },
);

describe.each(["/login", "/model", "/setup"])(
  "a terminal that does not mark pastes, %s and something like a key behind it",
  (command) => {
    it.each<readonly [string, readonly string[]]>([
      ["in one read", [`${command}\ruse ${KEY} for this\r`]],
      ["in two reads", [`${command}\ruse ${HALVES[0]}`, `${HALVES[1]} for this\r`]],
      ["typed", [`${command}\r`, ...`use ${KEY} for this`, "\r"]],
    ])("%s: no part of it is shown or saved, and the words stay", async (_way, pieces) => {
      const view = await open();
      await read(view, pieces);
      await said(view, KEY_LEFT_OUT);
      expect(view.saved.at(-1)?.trimEnd()).toBe(`${command}\nuse for this`);
      const seen = view.frames.join("\n") + view.saved.join("\n");
      for (const half of HALVES) expect(seen).not.toContain(half);
      expect(view.messages).toEqual([]);
    });

    it("the rest of a key that comes later takes its first part out of the box", async () => {
      const view = await open();
      await read(view, [`${command}\r`, `use this ${HALVES[0]}`]);
      await said(view, KEPT);
      await read(view, [HALVES[1]]);
      await said(view, KEY_LEFT_OUT);
      expect(view.saved.at(-1)?.trimEnd()).toBe(`${command}\nuse this`);
      expect(view.frames.join("\n") + view.saved.join("\n")).not.toContain(HALVES[1]);
    });
  },
);

describe("a terminal that does not mark pastes, text at once behind a command", () => {
  it.each(["/theme", "/ps", "/login"])(
    "%s: the text is still there when its form was closed, and can be sent",
    async (command) => {
      const view = await open();
      await read(view, [`${command}\r`, "keep the first", " and the last word", "\r"]);
      await said(view, KEPT);
      await pause(150);
      view.stdin.write("\r");
      await vi.waitFor(() => expect(screen(view)).not.toContain(ENTER_RUNS));
      await pause(300);
      expect(view.messages).toEqual([]);
      view.stdin.write("\x1b");
      await vi.waitFor(() => expect(screen(view)).toContain("› keep the first and the last word"));
      await pause(700);
      view.stdin.write("\r");
      await pause(150);
      if (view.messages.length === 0) view.stdin.write("\r");
      await vi.waitFor(() =>
        expect(view.messages.map((text) => text.trim())).toEqual([
          "keep the first and the last word",
        ]),
      );
    },
  );

  it("a second such command in it waits below the first, with its text", async () => {
    const view = await open();
    await read(view, ["/theme\r/ps\r", "then say ", "hello\r"]);
    await said(view, KEPT);
    await vi.waitFor(() =>
      expect(view.saved.at(-1)?.trimEnd()).toBe("/theme\n/ps\nthen say hello"),
    );
    expect(view.messages).toEqual([]);
  });

  it("one word pasted with a command that asks for a secret is not used, and the chat says so", async () => {
    const view = await open();
    await read(view, ["/login\r", "correct-horse\r"]);
    await said(view, FORM_TEXT_DROPPED);
    expect(view.frames.join("\n") + view.saved.join("\n")).not.toContain("correct-horse");
  });

  it.each([
    ["at once", 1],
    ["letter by letter", 130],
  ])(
    "after a command that asks only for a secret all of it is left out, %s",
    async (_name, gap) => {
      const view = await open();
      await read(view, ["/secret DEMO_TOKEN\r", "p"]);
      for (const letter of "assword") {
        await pause(gap);
        view.stdin.write(letter);
      }
      await said(view, FORM_TEXT_DROPPED);
      await pause(150);
      expect(view.saved.at(-1)).toBe("/secret DEMO_TOKEN\n");
      expect(view.frames.join("\n") + view.saved.join("\n")).not.toMatch(/TOKEN\s+[password]/u);
      view.stdin.write("\r"); // the command's own Enter
      await vi.waitFor(() => expect(screen(view)).not.toContain(ENTER_RUNS));
    },
  );

  it("a key typed slowly is left out once it looks like one, and the chat says so", async () => {
    const view = await open();
    await read(view, ["/login\r"]);
    for (const letter of KEY) {
      view.stdin.write(letter);
      await pause(130);
    }
    await said(view, KEY_LEFT_OUT);
    expect(view.saved.at(-1)).toBe("/login\n");
    expect(view.messages).toEqual([]);
  });

  it("more lines of the paste that come later stay too", async () => {
    const view = await open();
    await read(view, ["/theme\r", "line one\r"]);
    await said(view, KEPT);
    await pause(120);
    await read(view, ["line two\r"]);
    await vi.waitFor(() => expect(view.saved.at(-1)?.trimEnd()).toBe("/theme\nline one\nline two"));
    expect(view.messages).toEqual([]);
  });

  it("an arrow key puts it into the box at once", async () => {
    const view = await open();
    await read(view, ["/theme\r", "abc", "\x1b[D", "X"]);
    await vi.waitFor(() => expect(view.saved.at(-1)).toBe("/theme\nabXc"));
  });

  it("what is written after the command was cleared has nothing to do with it", async () => {
    const view = await open();
    await read(view, ["/login\r", "keep the first\r"]);
    await said(view, KEPT);
    await read(view, ["\x03", `/theme\ruse ${KEY} for this\r`]);
    await vi.waitFor(() =>
      expect(view.saved.at(-1)?.trimEnd()).toBe(`/theme\nuse ${KEY} for this`),
    );
  });

  it("Ctrl-C clears it with the command", async () => {
    const view = await open();
    await read(view, ["/theme\r", "keep the first", "\x03"]);
    await pause(300);
    expect(screen(view)).toContain("draft cleared");
    expect(screen(view)).not.toContain("keep the first");
    view.stdin.write("a message");
    await pause(150);
    view.stdin.write("\r");
    await vi.waitFor(() => expect(view.messages).toEqual(["a message"]));
  });
});

describe("the message box is replaced while the text behind a command is still being read", () => {
  function Boxes({ screen, onDraft }: { screen: string; onDraft: (text: string) => void }) {
    const draft = useComposerDraft({ subscribeToPaint: false });
    return createElement(Composer, {
      key: screen,
      theme: defaultTuiTheme,
      draftStore: draft,
      uncontrolledDraft: true,
      value: "",
      onChange: (text: string) => {
        draft.edit(text);
        onDraft(text);
      },
      onSubmit: () => undefined,
      busy: false,
      columns: 100,
      placeholder: "",
    });
  }

  it.each([
    [
      "the rest of the text",
      ["keep the first and"],
      [" the last word"],
      "keep the first and the last word",
    ],
    ["the rest of a key", [`use ${HALVES[0]}`], [`${HALVES[1]} for this`], "use for this"],
  ])("%s goes on in the new box", async (_name, before, after, left) => {
    const drafts: string[] = [];
    const box = (screen: string) =>
      createElement(Boxes, { screen, onDraft: (text: string) => drafts.push(text) });
    const { stdin, rerender, frames } = boxes.render(box("start"));
    await pause(20);
    for (const piece of ["/login\r", ...before]) stdin.write(piece);
    rerender(box("app"));
    await pause(10);
    for (const piece of after) stdin.write(piece);
    await vi.waitFor(() => expect(drafts.at(-1)).toBe(`/login\n${left}`));
    for (const half of HALVES) expect(frames.join("\n") + drafts.join("\n")).not.toContain(half);
  });
});
