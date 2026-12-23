import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  SandboxProtectedPathMutationError,
  type LocalSandbox,
  type ToolApprovalRequest,
} from "@omega/core";
import { makeChatApproveTool } from "./approval-gate.js";
import { describeApprovalFactor } from "./approval-risk-gloss.js";
import { asBuiltInCall } from "./built-in-request.test-helper.js";
import { askingAsLane } from "./lane-approval-origin.js";
import { chatCanWriteOmegaFolder, OMEGA_FOLDER_LINE, sandboxCanWrite } from "./omega-folder.js";
import { createReadRootSandbox } from "./read-root-sandbox.js";
import type { ChatCommandIo, ChatConfirmRequest } from "./types.js";

let home = "";
let own = "";
let project = "";
beforeEach(() => {
  home = realpathSync(mkdtempSync(path.join(os.tmpdir(), "omega-folder-")));
  own = path.join(home, ".omega");
  project = path.join(home, "project");
  mkdirSync(own);
  mkdirSync(project);
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

/** What a macOS report says when these paths are protected. */
const seatbelt = (...statePaths: string[]): Shell => ({
  mechanism: "macos-seatbelt",
  kernelRules: { secretPaths: [], toolchainConfigPaths: [], statePaths, readOnlyPaths: [] },
});

interface Shell {
  readonly writableRoots?: readonly string[];
  readonly writeConfinement?: string;
  readonly mechanism?: string;
  readonly kernelRules?: Record<
    "secretPaths" | "toolchainConfigPaths" | "statePaths" | "readOnlyPaths",
    readonly string[]
  >;
  readonly mountNamespace?: {
    readonly enforced: boolean;
    readonly readOnlyPaths?: readonly string[];
    readonly hiddenPaths?: readonly string[];
  };
}

function sandboxAt(root: string, shell: Shell = {}): LocalSandbox {
  return {
    root,
    describeConfinement: () => ({
      shell: {
        writeConfinement: "enforced",
        mechanism: "linux-landlock",
        writableRoots: [root],
        ...shell,
        ...(shell.mountNamespace === undefined
          ? {}
          : { mountNamespace: { readOnlyPaths: [], hiddenPaths: [], ...shell.mountNamespace } }),
      },
    }),
  } as unknown as LocalSandbox;
}

function terminal(command: string, args: string[]): ToolApprovalRequest {
  return asBuiltInCall({
    id: "approval-terminal_exec",
    toolName: "terminal_exec" as ToolApprovalRequest["toolName"],
    callId: "call-terminal_exec",
    arguments: { command, args },
    reason: "test approval",
  });
}

describe("whether a command can write to Omega's own folder", () => {
  const answer = (sandbox: LocalSandbox, folder = own): boolean =>
    sandboxCanWrite(sandbox, [folder]);

  it("is no for a confined project, and for a home folder whose .omega is protected", () => {
    expect(answer(sandboxAt(project))).toBe(false);
    expect(answer(sandboxAt(project), path.join(home, "data"))).toBe(false);
    expect(
      answer(sandboxAt(home, { mountNamespace: { enforced: true, readOnlyPaths: [own] } })),
    ).toBe(false);
    expect(
      answer(sandboxAt(home, { mountNamespace: { enforced: true, hiddenPaths: [own] } })),
    ).toBe(false);
    expect(answer(sandboxAt(home, seatbelt(own)))).toBe(false);
  });

  it("is yes without confinement, whatever the workspace", () => {
    expect(answer(sandboxAt(project, { writeConfinement: "unenforced" }))).toBe(true);
    expect(
      answer(
        sandboxAt(project, {
          writeConfinement: "unenforced",
          mechanism: "none",
          writableRoots: [],
        }),
      ),
    ).toBe(true);
    expect(chatCanWriteOmegaFolder(project, { env: { HOME: home }, confineShell: "off" })).toBe(
      true,
    );
    expect(
      chatCanWriteOmegaFolder(project, { env: { HOME: home }, containerFullAccess: true }),
    ).toBe(true);
  });

  it("is yes for a home folder whose .omega the report does not call protected", () => {
    expect(answer(sandboxAt(home))).toBe(true);
    expect(
      answer(sandboxAt(home, { mountNamespace: { enforced: false, readOnlyPaths: [own] } })),
    ).toBe(true);
    expect(answer(sandboxAt(home, { mountNamespace: { enforced: true } }))).toBe(true);
    expect(answer(sandboxAt(home, seatbelt()))).toBe(true);
    expect(answer(sandboxAt(project, { writableRoots: [project, home] }))).toBe(true);
  });

  it("is yes when the workspace is Omega's own folder, lies in it, or holds it further down", () => {
    const data = path.join(home, "deep", "data");
    mkdirSync(data, { recursive: true });
    const held: Shell = { mountNamespace: { enforced: true, readOnlyPaths: [own, data] } };
    expect(answer(sandboxAt(own, held))).toBe(true);
    expect(answer(sandboxAt(path.join(own, "skills"), held))).toBe(true);
    expect(answer(sandboxAt(data, held), data)).toBe(true);
    expect(answer(sandboxAt(home, held), data)).toBe(true);
  });

  it("reads links as the folders they lead to", () => {
    const linkedHome = path.join(home, "linked-home");
    symlinkSync(home, linkedHome);
    expect(answer(sandboxAt(home), path.join(linkedHome, ".omega"))).toBe(true);
    const second = path.join(home, "second");
    mkdirSync(second);
    symlinkSync(own, path.join(second, ".omega"));
    expect(answer(sandboxAt(second, seatbelt(own)), path.join(second, ".omega"))).toBe(true);
  });

  it("counts both ~/.omega and the folder OMEGA_HOME names", () => {
    const data = path.join(home, "data");
    mkdirSync(data);
    expect(chatCanWriteOmegaFolder(data, { env: { HOME: home, OMEGA_HOME: data } })).toBe(true);
    expect(chatCanWriteOmegaFolder(own, { env: { HOME: home, OMEGA_HOME: data } })).toBe(true);
  });

  it("is yes when the report cannot be read", () => {
    expect(
      answer({
        describeConfinement() {
          throw new Error("probe failed");
        },
      } as unknown as LocalSandbox),
    ).toBe(true);
  });
});

describe("the question before a command", () => {
  const ask = async (
    sandbox: LocalSandbox,
    request: ToolApprovalRequest,
    options: {
      env?: NodeJS.ProcessEnv;
      answers?: boolean;
      prefixes?: string[];
      trusted?: boolean;
    } = {},
  ) => {
    const cards: ChatConfirmRequest[] = [];
    const decision = await makeChatApproveTool(
      {
        env: { HOME: home, ...options.env },
        ...(options.answers === false
          ? {}
          : {
              confirm: async (card: ChatConfirmRequest) => {
                cards.push(card);
                return false;
              },
            }),
      },
      false,
      sandbox,
      false,
      () => options.prefixes ?? [],
      undefined,
      () => {},
      undefined,
      undefined,
      () => options.trusted ?? true,
    )(request);
    return { cards, decision };
  };

  it("says that the command can change Omega's settings where the workspace holds them", async () => {
    const risky = terminal("chmod", ["777", "perm.txt"]);
    expect((await ask(sandboxAt(home), risky)).cards[0]?.detail).toBe(OMEGA_FOLDER_LINE);
    expect((await ask(sandboxAt(home, seatbelt(own)), risky)).cards[0]?.detail).toBeUndefined();
    expect(
      (await ask(sandboxAt(project, { writeConfinement: "unenforced" }), risky)).cards[0]?.detail,
    ).toBeUndefined();
    const elsewhere = mkdtempSync(path.join(os.tmpdir(), "omega-folder-elsewhere-"));
    try {
      expect(
        (await ask(sandboxAt(home), risky, { env: { OMEGA_HOME: elsewhere } })).cards[0]?.detail,
      ).toBeUndefined();
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it("asks nothing new in a home folder", async () => {
    const { cards, decision } = await ask(sandboxAt(home), terminal("cat", ["hello.txt"]));
    expect(decision.approved).toBe(true);
    expect(cards).toEqual([]);
    expect(
      (await ask(sandboxAt(home), terminal("chmod", ["777", "perm.txt"]))).cards[0]
        ?.onApprovalScope,
    ).toBeTypeOf("function");
  });

  it("asks every time in Omega's own folder, and remembers no answer", async () => {
    const data = path.join(home, "data");
    mkdirSync(data);
    const env = { OMEGA_HOME: data };
    const low = await ask(sandboxAt(data), terminal("cat", ["config.json"]), { env });
    expect(low.decision.approved).toBe(false);
    expect(low.cards).toHaveLength(1);
    expect(low.cards[0]).toMatchObject({
      detail: OMEGA_FOLDER_LINE,
      factor: "omega_folder",
      grants: [],
    });
    expect(low.cards[0]?.onApprovalScope).toBeUndefined();
    expect(describeApprovalFactor("omega_folder")).toContain("every command asks");
    const remembered = await ask(sandboxAt(data), terminal("chmod", ["777", "perm.txt"]), {
      env,
      prefixes: ["chmod 777"],
    });
    expect(remembered.decision.approved).toBe(false);
    expect(remembered.cards).toHaveLength(1);
  });

  it("changes nothing in Omega's own folder where nobody can answer", async () => {
    const data = path.join(home, "data");
    mkdirSync(data);
    const options = { env: { OMEGA_HOME: data }, answers: false, prefixes: ["chmod 777"] };
    expect(
      (await ask(sandboxAt(data), terminal("cat", ["config.json"]), options)).decision.approved,
    ).toBe(true);
    expect(
      (await ask(sandboxAt(data), terminal("chmod", ["777", "perm.txt"]), options)).decision
        .approved,
    ).toBe(true);
    // A background lane that cannot ask, while the chat it belongs to can.
    const lane = {
      io: {},
      isTty: false,
      confirm: (confirm: NonNullable<ChatCommandIo["confirm"]>) => confirm,
      commandPrefixes: new Set<string>(),
      orchestration: { approved: false },
      grants: new WeakSet<() => void>(),
    };
    const inLane = await askingAsLane(lane, () =>
      ask(sandboxAt(data), terminal("cat", ["config.json"]), { env: options.env }),
    );
    expect(inLane.decision.approved).toBe(true);
    expect(inLane.cards).toEqual([]);
  });
});

describe("the question before a file is written", () => {
  const edit = async (
    root: string,
    omegaHome: string,
    toolName: string,
    args: Record<string, string>,
    mode: "default" | "auto-edit" = "default",
    canAnswer = true,
  ) => {
    const cards: ChatConfirmRequest[] = [];
    const sandbox = { root, readFile: async () => "old" } as unknown as LocalSandbox;
    const request = asBuiltInCall({
      id: "a",
      toolName: toolName as ToolApprovalRequest["toolName"],
      callId: "c",
      arguments: args,
      reason: "test approval",
      ...(toolName === "file_move" ? { annotations: { destructive: true } } : {}),
    });
    const decision = await makeChatApproveTool(
      {
        env: { HOME: home, OMEGA_HOME: omegaHome },
        ...(canAnswer
          ? {
              confirm: async (card: ChatConfirmRequest) => {
                cards.push(card);
                return false;
              },
            }
          : {}),
      },
      canAnswer,
      sandbox,
      false,
      () => [],
      undefined,
      undefined,
      () => mode,
      undefined,
      () => true,
    )(request);
    return { cards, decision };
  };
  const calls = (folder: string): [string, Record<string, string>][] => [
    ["file_write", { path: path.join(folder, "config.json"), content: "new" }],
    ["edit_file", { path: path.join(folder, "connect.json"), oldString: "old", newString: "new" }],
  ];

  it("asks each time in Omega's own folder, and offers no answer for the session", async () => {
    const data = path.join(home, "data");
    mkdirSync(data);
    for (const mode of ["default", "auto-edit"] as const) {
      // The folder as the workspace, and the folder added to another workspace.
      for (const [root, folder] of [
        [data, "."],
        [project, data],
      ] as const) {
        for (const [tool, args] of calls(folder)) {
          const { cards, decision } = await edit(root, data, tool, args, mode);
          expect(decision.approved).toBe(false);
          expect(cards.map(({ grants }) => grants)).toEqual([[]]);
        }
      }
    }
    const move = await edit(data, data, "file_move", { from: "a.json", to: "config.json" });
    expect(move.cards).toHaveLength(1);
    expect(move.cards[0]?.onApprovalScope).toBeUndefined();
  });

  it("keeps the answer for the session, and auto-edit, for other files", async () => {
    const data = path.join(home, "data");
    const copy = path.join(data, "copies", "one");
    mkdirSync(copy, { recursive: true });
    for (const root of [home, project, copy]) {
      for (const [tool, args] of calls(".")) {
        expect((await edit(root, data, tool, args)).cards.map(({ grants }) => grants)).toEqual([
          ["session"],
        ]);
        expect((await edit(root, data, tool, args, "auto-edit")).decision.approved).toBe(true);
      }
    }
  });

  it("changes nothing where nobody can answer", async () => {
    const data = path.join(home, "data");
    mkdirSync(data);
    for (const [tool, args] of calls(".")) {
      expect((await edit(data, data, tool, args, "auto-edit", false)).decision.approved).toBe(true);
      expect((await edit(data, data, tool, args, "default", false)).decision.approved).toBe(false);
    }
  });
});

describe.skipIf(process.platform === "win32")(
  "the report after a command in Omega's own folder",
  () => {
    it("names the changed settings, and nothing for another file or a read", async () => {
      const data = path.join(home, "data");
      mkdirSync(path.join(data, "skills"), { recursive: true });
      writeFileSync(path.join(data, "config.json"), "{}");
      const sandbox = createReadRootSandbox({
        primaryRoot: data,
        policyOptions: { env: { ...process.env, HOME: home, OMEGA_HOME: data } },
      });
      const write = (file: string) =>
        sandbox.run({
          command: process.execPath,
          args: ["-e", `require("fs").writeFileSync(${JSON.stringify(file)}, "[1]")`],
        });
      try {
        expect((await sandbox.run({ command: "cat", args: ["config.json"] })).stdout).toBe("{}");
        expect((await write("notes.txt")).exitCode).toBe(0);
        const error = await write("config.json").catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(SandboxProtectedPathMutationError);
        expect(error).toMatchObject({
          protectedPath: "config.json",
          reverted: false,
          commandResult: { exitCode: 0 },
        });
        expect((error as Error).message).toContain(
          "protected path: config.json (the command ran and exited 0; its changes stay)",
        );
        expect(readFileSync(path.join(data, "config.json"), "utf8")).toBe("[1]");
        await expect(write("skills/new.md")).rejects.toThrow("protected path: skills (");
        await expect(write("permission-profiles.json")).rejects.toThrow(
          "protected path: permission-profiles.json (",
        );
      } finally {
        await sandbox.dispose();
      }
    });
  },
);
