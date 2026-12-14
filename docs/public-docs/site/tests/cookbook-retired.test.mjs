/**
 * Retired cookbook recipe numbers: every `cookbook/<nn>-<slug>` redirect whose recipe folder is
 * gone must be listed in the cookbook README's "Retired recipes" table, linking to the
 * same page the redirect sends readers to, so the repo and the site agree on one target.
 *
 *   node --test docs/public-docs/site/tests/cookbook-retired.test.mjs
 */

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { REDIRECTS } from "../redirects.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const COOKBOOK = path.join(ROOT, "examples/cookbook");

function retiredSection() {
  const readme = readFileSync(path.join(COOKBOOK, "README.md"), "utf8");
  const start = readme.indexOf("### Retired recipes");
  assert.ok(start >= 0, "examples/cookbook/README.md has no 'Retired recipes' section");
  const next = readme.indexOf("\n## ", start);
  return readme.slice(start, next < 0 ? undefined : next);
}

function retiredRedirects() {
  return Object.entries(REDIRECTS)
    .filter(([from]) => /^cookbook\/\d{2}-/.test(from))
    .filter(([from]) => !existsSync(path.join(COOKBOOK, from.slice("cookbook/".length))))
    .map(([from, to]) => [from, typeof to === "string" ? to : to.to]);
}

test("the cookbook README lists each retired recipe with the same target as its redirect", () => {
  const section = retiredSection();
  const retired = retiredRedirects();
  assert.ok(retired.length > 0, "expected at least one retired cookbook redirect");
  for (const [from, to] of retired) {
    const number = from.slice("cookbook/".length, "cookbook/".length + 2);
    const row = section.split("\n").find((line) => line.startsWith(`| ${number} · `));
    assert.ok(row, `README retired table has no row for recipe ${number} (${from})`);
    const [page, anchor] = to.split("#");
    const href = `../../docs/public-docs/${page}.md${anchor ? `#${anchor}` : ""}`;
    assert.ok(row.includes(`](${href})`), `recipe ${number} row must link to ${href} (the redirect target), got: ${row}`);
    assert.doesNotMatch(to, /coming-soon/, `${from} must not redirect to a "Coming soon" section`);
  }
});

test("the retired table names no recipe that still has a folder", () => {
  const live = new Set(retiredRedirects().map(([from]) => from.slice("cookbook/".length, "cookbook/".length + 2)));
  for (const match of retiredSection().matchAll(/^\| (\d{2}) · /gm)) {
    assert.ok(live.has(match[1]), `recipe ${match[1]} is listed as retired but has no retired redirect`);
  }
});
