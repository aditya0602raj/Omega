// Three deploy pages show command blocks that fail when a reader runs them as written: a start right after the block's own
// emergency stop (start asks for --yes to clear it), an --edit on the greeter approval (it has no inputSchema), and a
// health check sent before the container has started. These pages are the source that the docs site sync copies, so the
// fixes have to live here or the next sync drops them.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (path) => readFileSync(join(root, path), "utf8");
/** The body of the first fenced block after `marker`, as lines. */
function blockAfter(text, marker) {
  const at = text.indexOf(marker);
  assert.ok(at >= 0, `marker ${JSON.stringify(marker)} exists`);
  const open = text.indexOf("```", at);
  const start = text.indexOf("\n", open) + 1;
  return text.slice(start, text.indexOf("\n```", start)).split("\n");
}

test("deploy docs: a start after the block's own emergency stop passes --yes", () => {
  const lines = blockAfter(read("docs/public-docs/deploy/deployment-operations.md"), "#### Run it");
  const stop = lines.findIndex(
    (line) => line.includes("deploy stop") && line.includes("--emergency"),
  );
  const start = lines.findIndex((line) => line.startsWith("omega deploy start"));
  assert.ok(stop >= 0 && start > stop, "the block stops with --emergency, then starts");
  assert.match(lines[start], /\s--yes(\s|$)/u);
});

test("deploy docs: the greeter walkthrough approves without --edit, and --edit is shown for a schema'd tool", () => {
  const page = read("docs/public-docs/deploy/answer-an-approval.md");
  assert.ok(page.includes("omega init greeter"), "the walkthrough uses the greeter project");
  const first = blockAfter(page, "From the CLI, approve");
  assert.equal(first.length, 1);
  assert.match(first[0], /^omega interrupts resolve "\$INTERRUPT_ID" --approve --server/u);
  assert.ok(!first[0].includes("--edit"));
  assert.ok(page.includes("The `omega init greeter` approval has no `inputSchema`"));
  const edit = blockAfter(page, "for a tool whose schema has an `amount` field");
  assert.ok(edit[0].includes("--approve --edit amount=25"));
});

test("deploy docs: the health check after docker run -d waits for the server to start", () => {
  const lines = blockAfter(
    read("docs/public-docs/deploy/run-the-image.md"),
    "## Check that it works",
  );
  assert.equal(lines[0], "until curl -fsS http://127.0.0.1:8080/health; do sleep 1; done");
});
