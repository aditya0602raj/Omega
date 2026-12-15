// The journey READMEs name the tarball `pnpm pack:cli` makes and the version `omega --version` prints. Both come from
// packages/cli/package.json, so a release that bumps it and leaves the READMEs behind fails here.
//
//   node --test examples/journeys/readme-version.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const read = (relative) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");
const { version } = JSON.parse(read("../../packages/cli/package.json"));

for (const readme of ["./core/README.md", "./agents/README.md"]) {
  test(`${readme} names omega ${version}`, () => {
    const text = read(readme);
    const tarballs = [...text.matchAll(/omega-cli-([0-9][^\s`/]*?)\.tgz/g)].map((match) => match[1]);
    assert.ok(tarballs.length > 0, `${readme} names the packed tarball`);
    assert.deepEqual([...new Set(tarballs)], [version], `${readme}: every omega-cli-<version>.tgz is ${version}`);
    const printed = [...text.matchAll(/`omega --version` prints `([^`]+)`/g)].map((match) => match[1]);
    assert.ok(printed.length > 0, `${readme} says what omega --version prints`);
    assert.deepEqual([...new Set(printed)], [version], `${readme}: omega --version prints ${version}`);
  });
}
