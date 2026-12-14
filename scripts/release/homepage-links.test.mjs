// Every public "homepage" / "documentation" link for Omega opens the Omega docs, not the
// futureagi.com home page, the docs-site root or a GitHub folder; the README names the docs site
// and the community channels.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { REPO_ROOT, docsUrl, homepageUrl, loadDistribution } from "./coordinates.mjs";
import { linkFields } from "./stage-npm.mjs";

const OMEGA_DOCS = "https://docs.futureagi.com/docs/omega/";
const read = (relative) => readFileSync(path.join(REPO_ROOT, relative), "utf8");

test("staged npm packages link their homepage to the Omega docs; the docs root stays the site root", () => {
  const dist = loadDistribution();
  assert.equal(homepageUrl(dist), OMEGA_DOCS);
  assert.equal(linkFields(dist, path.join(REPO_ROOT, "packages", "core"), REPO_ROOT).homepage, OMEGA_DOCS);
  // Core builds page links as `${docs}docs/omega/...`, so links.docs must stay the site root.
  assert.equal(docsUrl(dist), "https://docs.futureagi.com/");
  assert.ok(homepageUrl(dist).startsWith(docsUrl(dist)));
});

test("workspace manifests that declare a homepage point at the Omega docs", () => {
  for (const name of ["core", "sdk", "memory"]) {
    const manifest = JSON.parse(read(`packages/${name}/package.json`));
    assert.equal(manifest.homepage, OMEGA_DOCS, `packages/${name}/package.json`);
  }
});

test("the PyPI client's Homepage and Documentation URLs point at the Omega docs", () => {
  const text = read("sdks/python/omega_client/pyproject.toml");
  const urls = text.slice(text.indexOf("[project.urls]")).split(/\n\[/)[0];
  const urlLines = urls.split(/\r?\n/);
  assert.ok(urlLines.includes(`Homepage = "${OMEGA_DOCS}"`));
  assert.ok(urlLines.includes(`Documentation = "${OMEGA_DOCS}"`));
});

test("both Homebrew formula sources set homepage to the Omega docs", () => {
  for (const file of ["packaging/homebrew/omega.rb", ".github/workflows/publish.yml"]) {
    const homepages = [...read(file).matchAll(/^\s*homepage "([^"]*)"$/gm)].map((match) => match[1]);
    assert.deepEqual(homepages, [OMEGA_DOCS], file);
  }
});

test("both Homebrew formula sources depend on the current node formula, not the deprecated node@22", () => {
  for (const file of ["packaging/homebrew/omega.rb", ".github/workflows/publish.yml"]) {
    const text = read(file);
    assert.doesNotMatch(text, /node@22/, file);
    assert.match(text, /^\s*depends_on "node"$/m, file);
    assert.ok(text.includes('Formula["node"].opt_bin/"node"'), file);
  }
});

test("README and installation.md name the Linux compiler prerequisite next to the Homebrew line, in the same words", () => {
  const note = "# Linux: Homebrew builds this formula from source (no bottle yet), so first run: sudo apt-get install -y build-essential";
  for (const file of ["README.md", "docs/public-docs/get-started/installation.md"]) {
    const lines = read(file).split(/\r?\n/);
    const brew = lines.indexOf("brew install future-agi/tap/omega");
    assert.notEqual(brew, -1, file);
    assert.equal(lines[brew - 1], note, file);
  }
});

test("the README links the docs site and lists Discord and the blog under Documentation & Community", () => {
  const readme = read("README.md");
  const docsLink = readme.match(/\[Docs\]\(([^)]+)\)/);
  assert.equal(docsLink?.[1], OMEGA_DOCS, "the top Docs link");
  const start = readme.indexOf("## Documentation & Community");
  assert.notEqual(start, -1);
  const section = readme.slice(start, readme.indexOf("\n## ", start + 1));
  assert.ok(section.includes(`(${OMEGA_DOCS})`), "docs site");
  assert.match(section, /\[Discord\]\(https:\/\/discord\.com\/invite\/[A-Za-z0-9]+\)/);
  assert.ok(section.includes("(https://futureagi.com/blog/)"), "blog");
});
