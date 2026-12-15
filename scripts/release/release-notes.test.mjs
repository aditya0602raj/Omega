// The version in package.json must have user-facing release notes: a CHANGELOG.md section and highlight,
// a docs/public-docs/releases/<version>.md page linked from the Help nav, install commands that match the
// README, and no internal tracker ids.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";

const ROOT = resolve(import.meta.dirname, "../..");
const read = (path) => readFileSync(join(ROOT, path), "utf8");
const VERSION = JSON.parse(read("package.json")).version;
const PAGE = `docs/public-docs/releases/${VERSION}.md`;

// QA and tracker ids that belong in internal logs, not release notes.
const INTERNAL_IDS = /\b(?:BUG|SC|M10K|OME)-\d{3,}\b|\bC\d{4}\b|\bSOTA\b/;
const INSTALL_FENCE = /<!-- verified-by: scripts\/release\/install-remote\.test\.mjs -->\n```bash\n[\s\S]*?\n```\n/;

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The `## v<version> (...)` section of CHANGELOG.md, up to the next H2. */
function changelogSection(changelog) {
  const match = new RegExp(`^## v${escape(VERSION)} \\(\\d{4}-\\d{2}-\\d{2}\\)\\n[\\s\\S]*?(?=^## )`, "m").exec(changelog);
  return match?.[0];
}

test("CHANGELOG.md has a section and a current highlight for the package version", () => {
  const changelog = read("CHANGELOG.md");
  const section = changelogSection(changelog);
  assert.ok(section, `CHANGELOG.md has no "## v${VERSION} (YYYY-MM-DD)" section`);
  assert.match(section, /^### (?:Security|Added|Changed|Fixed)$/m);
  assert.ok(section.includes(`releases/${VERSION}.md`), "the section links the release notes page");

  const highlights = /^## Highlights\n([\s\S]*?)(?=^## )/m.exec(changelog)?.[1] ?? "";
  const first = /^### (.+)$/m.exec(highlights)?.[1];
  assert.ok(first?.startsWith(`v${VERSION} `), `the newest Highlights entry is "${first}", not v${VERSION}`);
});

test("the release notes page exists and the Help nav links it", () => {
  assert.ok(existsSync(join(ROOT, PAGE)), `${PAGE} is missing`);
  assert.ok(read("docs/public-docs/site/nav/help.mjs").includes(`page: "releases/${VERSION}"`));
});

test("the release notes use the README install commands", () => {
  const readme = INSTALL_FENCE.exec(read("README.md"))?.[0];
  assert.ok(readme, "README.md has no verified install block");
  assert.equal(INSTALL_FENCE.exec(read(PAGE))?.[0], readme);
  const page = read(PAGE);
  assert.doesNotMatch(page, /install-remote\.sh\s*\|\s*sh\b/, "pipe install-remote.sh to sh");
  assert.doesNotMatch(page, /docker pull (?!ghcr\.io\/)/, "only the GHCR images the README documents");
});

test("the release notes cite no internal ids", () => {
  assert.doesNotMatch(read(PAGE), INTERNAL_IDS);
  assert.doesNotMatch(changelogSection(read("CHANGELOG.md")) ?? "", INTERNAL_IDS);
});
