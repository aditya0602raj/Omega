/**
 * The integration live-status check (live-status.mjs): the fixtures below are small doc trees in a
 * temporary directory; the last tests run the check on the real tree, which CI holds to zero problems.
 *
 *     node --test scripts/docs/evidence/live-status.test.mjs
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { INTEGRATIONS, LABEL, cellStatus, checkLiveStatus, main } from "./live-status.mjs";

const scratch = mkdtempSync(path.join(tmpdir(), "omega-live-status-"));
after(() => rmSync(scratch, { recursive: true, force: true }));
let trees = 0;

/** A temporary repository holding `files` (paths relative to docs/public-docs/integrations). */
function tree(files) {
  const root = path.join(scratch, `t${(trees += 1)}`);
  for (const [relative, text] of Object.entries(files)) {
    const file = path.join(root, INTEGRATIONS, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  return root;
}

const page = (title, meta, ...body) => [`# ${title}`, `<!-- page: type=integration status=ready evidence=ci-replay ${meta} -->`, "", ...body, ""].join("\n");
const label = (date) => `${LABEL} (status as of ${date})`;
const codes = (root) => checkLiveStatus(root).map((problem) => `${problem.file.slice(INTEGRATIONS.length + 1)} ${problem.code}`);

const CLEAN = {
  "models/acme.md": page("Acme", "vendor=acme live=live-pass live-checked=2026-10-08", "**Status:** live. On 2026-10-08 the live test called the tool."),
  "models/zeta.md": page("Zeta", "vendor=zeta live=experimental-unverified live-checked=2026-12-14", `**Status:** ${label("2026-12-14")}. Only a fake server has answered.`),
  "memory/custom.md": page("Custom", "vendor=omega live=no-service", "Your own store."),
  "models/index.md": [
    "# Models",
    "<!-- page: type=reference status=ready -->",
    "",
    "| Provider | Model string | Status |",
    "| --- | --- | --- |",
    "| [Acme](acme.md) | `acme:<model>` | Live, key (2026-10-08) |",
    "| [Zeta](zeta.md#set-up) | `zeta:<model>` | Experimental: unverified (key pending) |",
    "",
    "| Provider | Price |",
    "| --- | --- |",
    "| [Zeta](zeta.md) | Live pricing |",
    ""
  ].join("\n"),
  "by-vendor.md": [
    "# By vendor",
    "<!-- page: type=landing status=ready -->",
    "",
    "| Vendor | Read | How it is tested |",
    "| --- | --- | --- |",
    "| Acme | [Acme](models/acme.md) | Live, key |",
    "| Custom | [Custom](memory/custom.md) | In CI (no outside service) |",
    ""
  ].join("\n")
};

test("a tree whose pages carry a dated result or the label, with agreeing indexes, has no problem", () => {
  assert.deepEqual(checkLiveStatus(tree(CLEAN)), []);
});

test("a ready integration page with no live= fails; other page types and other areas do not", () => {
  const root = tree({
    ...CLEAN,
    "models/bare.md": page("Bare", "vendor=bare"),
    "models/draft.md": page("Draft", "vendor=draft").replace("status=ready", "status=stub"),
    "tools/hammer.md": page("Hammer", "vendor=hammer")
  });
  assert.deepEqual(codes(root), ["models/bare.md live-missing"]);
});

test("a live result needs its date, and the page must show it", () => {
  const root = tree({
    ...CLEAN,
    "models/acme.md": page("Acme", "vendor=acme live=live-pass", "**Status:** live."),
    "observability/trace.md": page("Trace", "vendor=trace live=live-fail live-checked=2026-11-02", "**Status:** the run failed.", "<!-- 2026-11-02 in a comment is not shown -->"),
    "channels/chat.md": page("Chat", "vendor=chat live=live-blocked live-checked=2026-11-03", "**Status:** blocked on 2026-11-03: no account."),
    "memory/store.md": page("Store", "vendor=store live=live-pass live-checked=2026-11-04", "**Status:** live.", "<!-- an unclosed comment hides 2026-11-04 too")
  });
  assert.deepEqual(codes(root), ["models/acme.md live-date-missing", "memory/store.md live-date-not-shown", "observability/trace.md live-date-not-shown"]);
});

test("an experimental page must carry the dated label in its prose, and only an experimental page may", () => {
  const root = tree({
    ...CLEAN,
    "models/zeta.md": page("Zeta", "vendor=zeta live=experimental-unverified live-checked=2026-12-14", "**Status:** key pending."),
    "models/eta.md": page("Eta", "vendor=eta live=experimental-unverified live-checked=2026-12-14", `**Status:** ${label("2026-11-01")}.`),
    "models/theta.md": page("Theta", "vendor=theta live=experimental-unverified live-checked=2026-12-14", "```text", label("2026-12-14"), "```"),
    "models/acme.md": page("Acme", "vendor=acme live=live-pass live-checked=2026-10-08", `**Status:** live on 2026-10-08. ${label("2026-10-08")}.`),
    "models/no-date.md": page("No date", "vendor=nodate live=experimental-unverified", `**Status:** ${LABEL}.`)
  });
  assert.deepEqual(codes(root), [
    "models/acme.md label-contradicts",
    "models/eta.md label-missing",
    "models/no-date.md live-date-missing",
    "models/theta.md label-missing",
    "models/zeta.md label-missing"
  ]);
});

test("no-service is for Omega's own pieces only", () => {
  const root = tree({ ...CLEAN, "channels/mail.md": page("Mail", "vendor=google live=no-service", "Mail.") });
  assert.deepEqual(codes(root), ["channels/mail.md no-service-vendor"]);
});

test("an index row that reads differently from the page it links to fails, wherever the link points in the page", () => {
  const root = tree({
    ...CLEAN,
    "models/index.md": CLEAN["models/index.md"]
      .replace("Live, key (2026-10-08) |", "Experimental: unverified |")
      .replace("Experimental: unverified (key pending) |", "Key pending |"),
    "by-vendor.md": CLEAN["by-vendor.md"].replace("| Live, key |", "| Not run |"),
    "memory/index.md": ["# Memory", "<!-- page: type=reference status=ready -->", "", "| Store | How it was tested |", "| --- | --- |", "| [Zeta](../models/zeta.md#limits) | Live, Docker |", ""].join("\n")
  });
  const problems = checkLiveStatus(root).filter((problem) => problem.code === "index-mismatch");
  assert.deepEqual(
    problems.map((problem) => `${problem.file.slice(INTEGRATIONS.length + 1)}:${problem.line} ${problem.detail}`),
    [
      'by-vendor.md:6 "Not run" reads as no live result, but models/acme.md has live=live-pass',
      'models/index.md:6 "Experimental: unverified" reads as experimental-unverified, but models/acme.md has live=live-pass',
      'models/index.md:7 "Key pending" reads as no live result, but models/zeta.md has live=experimental-unverified',
      'memory/index.md:6 "Live, Docker" reads as live-pass, but models/zeta.md has live=experimental-unverified'
    ]
  );
});

test("an index cell's first words give the status it states", () => {
  assert.equal(cellStatus("Live, key (2026-10-08)"), "live-pass");
  assert.equal(cellStatus("Live (Cassandra 5 in Docker)"), "live-pass");
  assert.equal(cellStatus("**Live**, in CI"), "live-pass");
  assert.equal(cellStatus("Experimental: unverified (key pending)"), "experimental-unverified");
  assert.equal(cellStatus("Live, failed on 2026-11-02"), "live-fail");
  assert.equal(cellStatus("Blocked: no account"), "live-blocked");
  assert.equal(cellStatus("Key pending"), null);
  assert.equal(cellStatus("Not run (fake-server test only)"), null);
  assert.equal(cellStatus("Emulator (Pinecone Local)"), null);
});

test("main exits 1 and lists the problems, 0 on a clean tree, 2 on a bad argument", () => {
  const output = () => {
    const chunks = [];
    return { write: (chunk) => chunks.push(chunk), text: () => chunks.join("") };
  };
  const out = output();
  const err = output();
  assert.equal(main(["--root", tree({ ...CLEAN, "models/bare.md": page("Bare", "vendor=bare") })], { stdout: out, stderr: err }), 1);
  assert.match(err.text(), /models\/bare\.md:2 live-missing/);
  assert.match(out.text(), /1 problem/);
  assert.equal(main(["--root", tree(CLEAN)], { stdout: output(), stderr: output() }), 0);
  assert.equal(main(["--bogus"], { stdout: output(), stderr: output() }), 2);
});

test("the real docs: every integration page carries a dated live result or the experimental label, and the indexes agree", () => {
  const problems = checkLiveStatus();
  assert.deepEqual(
    problems.map((problem) => `${problem.file}:${problem.line} ${problem.code} ${problem.detail}`),
    [],
    "run node scripts/docs/evidence/live-status.mjs for the list"
  );
});
