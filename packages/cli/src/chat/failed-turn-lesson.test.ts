import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  InMemoryDurableRunStore,
  InMemoryMemoryStore,
  type ModelProvider,
  type ModelResponse,
} from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatCommand } from "../chat-command.js";
import { defaultTrajectDbStorePath } from "./trajectdb-bridge.js";

const KEY = ["sk", "proj", "lessonkey0123456789abcdefghijklmnop"].join("-");
// The key stands where the message used to be cut: its first characters were the last ones kept.
const MESSAGE = `${"the provider said no; ".repeat(8)}it refused ${KEY} is not valid`;

const refusing: ModelProvider = {
  id: "fixture-refusing",
  supports: ["text"],
  generate: async (): Promise<ModelResponse> => {
    throw new Error(MESSAGE);
  },
};

describe("the stored lesson of a failed turn", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "omega-failed-lesson-"));
    vi.stubEnv("OMEGA_HOME", path.join(root, "home"));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  it("holds no part of a key that the message had where it is cut", async () => {
    expect(MESSAGE.slice(0, 200)).toContain(KEY.slice(0, 12));
    await chatCommand(["--model", refusing.id, "--no-tui", "--json", "hello"], {
      provider: refusing,
      stdout: { write: () => true },
      workspace: root,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
    }).catch(() => undefined);
    const rows = readFileSync(defaultTrajectDbStorePath(process.env), "utf8").trim().split("\n");
    const lessons = rows.flatMap((row) => (JSON.parse(row) as { lessons: string[] }).lessons);
    expect(lessons.join("\n")).toContain("the provider said no;");
    expect(lessons.join("\n")).not.toContain("sk-");
  }, 60_000);
});
