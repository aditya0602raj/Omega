// The slash commands page's "Add your own commands" example: the manifest the page includes, saved
// under .omega/slash-commands, runs as /user:review-diff in a trusted folder and is not loaded in an
// untrusted one. Offline echo backend; `--json` prints the command's receipt instead of a model turn.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeWorkspace, pipeChat } from "../ch2/chat-driver.ts";

const MANIFEST = readFileSync(fileURLToPath(new URL("./review-diff.json", import.meta.url)), "utf8");
const FILES = { ".omega/slash-commands/review-diff.json": MANIFEST };

test("trusted folder: /user:review-diff loads from the page's manifest and takes inline arguments", () => {
  const ws = makeWorkspace({ files: FILES });
  try {
    const run = pipeChat(ws, ["--backend", "echo", "--trust-directory", "trusted"], "/user:review-diff error handling\n");
    assert.equal(run.status, 0, run.stderr);
    const receipt = run.records.find((record) => "slashExtension" in record)?.slashExtension as
      | { command: string; summary: string; invocation: { args: string }; effect: { kind: string; usage: string; argumentHint?: string } }
      | undefined;
    assert.ok(receipt, `no slashExtension receipt in ${JSON.stringify(run.records)}`);
    assert.equal(receipt.command, "/user:review-diff");
    assert.equal(receipt.summary, "Review the uncommitted changes");
    assert.equal(receipt.invocation.args, "error handling");
    assert.equal(receipt.effect.kind, "prompt");
    assert.equal(receipt.effect.usage, "/user:review-diff [focus]");
    assert.equal(receipt.effect.argumentHint, "optional area to focus on");
  } finally {
    ws.cleanup();
  }
});

test("untrusted folder: the project command is not loaded", () => {
  const ws = makeWorkspace({ files: FILES });
  try {
    const run = pipeChat(ws, ["--backend", "echo"], "/user:review-diff\n");
    assert.ok(!run.records.some((record) => "slashExtension" in record), JSON.stringify(run.records));
  } finally {
    ws.cleanup();
  }
});
