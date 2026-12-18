// The tap bump: what it opens, what a rerun changes, and what it refuses, against a fake GitHub API.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { bumpTap, formulaVersion, skipReason } from "./homebrew-tap.mjs";
import { REPO_ROOT } from "./lib.mjs";

const formula = (version, node = "node") =>
  `class Omega < Formula\n  url "https://github.com/future-agi/omega/releases/download/v${version}/omega-cli-${version}.tar.gz"\n  depends_on "${node}"\nend\n`;

/** A fake of the GitHub REST calls bumpTap makes, holding main's formula, branches and pull requests. */
function fakeGitHub(mainFormula) {
  const files = new Map([["main", { text: mainFormula, sha: "f0" }]]);
  const branches = new Set(["main"]);
  const pulls = [];
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? "GET";
    const { pathname, searchParams } = new URL(url);
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push(`${method} ${pathname}`);
    const reply = (status, json) =>
      new Response(json === undefined ? "" : JSON.stringify(json), { status });
    if (
      pathname === "/repos/future-agi/homebrew-tap/contents/Formula/omega.rb" &&
      method === "GET"
    ) {
      const file = files.get(searchParams.get("ref"));
      return file
        ? reply(200, { sha: file.sha, content: Buffer.from(file.text).toString("base64") })
        : reply(404, {});
    }
    if (
      pathname === "/repos/future-agi/homebrew-tap/contents/Formula/omega.rb" &&
      method === "PUT"
    ) {
      files.set(body.branch, {
        text: Buffer.from(body.content, "base64").toString("utf8"),
        sha: `f${files.size}`,
      });
      return reply(200, {});
    }
    if (pathname === "/repos/future-agi/homebrew-tap/git/ref/heads/main")
      return reply(200, { object: { sha: "m1" } });
    if (pathname === "/repos/future-agi/homebrew-tap/git/refs" && method === "POST") {
      const name = body.ref.replace("refs/heads/", "");
      if (branches.has(name)) return reply(422, {});
      branches.add(name);
      files.set(name, files.get("main"));
      return reply(201, {});
    }
    if (pathname === "/repos/future-agi/homebrew-tap/pulls" && method === "GET") {
      return reply(
        200,
        pulls.filter((pr) => `future-agi:${pr.head}` === searchParams.get("head")),
      );
    }
    if (pathname === "/repos/future-agi/homebrew-tap/pulls" && method === "POST") {
      const pr = {
        head: body.head,
        title: body.title,
        html_url: `https://github.com/future-agi/homebrew-tap/pull/${pulls.length + 1}`,
      };
      pulls.push(pr);
      return reply(201, pr);
    }
    return reply(500, { message: `unexpected ${method} ${pathname}` });
  };
  return { fetchImpl, files, pulls, calls };
}

test("opens one pull request carrying the release's formula byte for byte, and a rerun changes nothing", async () => {
  const gh = fakeGitHub(formula("1.4.0", "node@22"));
  const next = formula("1.5.0");
  assert.equal(
    await bumpTap({ version: "1.5.0", formula: next, token: "t", fetchImpl: gh.fetchImpl }),
    "opened https://github.com/future-agi/homebrew-tap/pull/1",
  );
  assert.equal(gh.files.get("bump-omega-1.5.0").text, next);
  assert.equal(
    gh.files.get("main").text,
    formula("1.4.0", "node@22"),
    "main changes only through the pull request",
  );
  assert.deepEqual(
    gh.pulls.map((pr) => pr.title),
    ["omega 1.5.0"],
  );
  const puts = gh.calls.filter((call) => call.startsWith("PUT")).length;
  assert.equal(
    await bumpTap({ version: "1.5.0", formula: next, token: "t", fetchImpl: gh.fetchImpl }),
    "https://github.com/future-agi/homebrew-tap/pull/1 is up to date with omega 1.5.0",
  );
  assert.equal(
    gh.calls.filter((call) => call.startsWith("PUT")).length,
    puts,
    "a rerun writes nothing",
  );
  assert.equal(gh.pulls.length, 1);
});

test("never moves the tap backwards, never offers a prerelease, and leaves an identical formula alone", async () => {
  const gh = fakeGitHub(formula("1.5.0"));
  assert.match(
    await bumpTap({
      version: "1.4.0",
      formula: formula("1.4.0"),
      token: "t",
      fetchImpl: gh.fetchImpl,
    }),
    /newer than 1\.4\.0; not moving it back/,
  );
  assert.match(
    await bumpTap({
      version: "1.5.0",
      formula: formula("1.5.0"),
      token: "t",
      fetchImpl: gh.fetchImpl,
    }),
    /already installs 1\.5\.0/,
  );
  assert.match(
    await bumpTap({
      version: "1.6.0-rc.1",
      formula: formula("1.6.0-rc.1"),
      token: "t",
      fetchImpl: gh.fetchImpl,
    }),
    /prerelease/,
  );
  assert.deepEqual(
    gh.calls.filter((call) => !call.startsWith("GET")),
    [],
  );
  // Same version, different bytes (the dependency line changed): that is a fix the tap should get.
  assert.equal(skipReason({ version: "1.5.0", current: "1.5.0", sameContent: false }), null);
});

test("formulaVersion reads the release tag from the tarball URL", () => {
  assert.equal(formulaVersion(formula("1.4.0")), "1.4.0");
  assert.equal(formulaVersion("class Omega < Formula\nend\n"), null);
});

test("publish.yml's tap job copies the release asset after the GitHub Release, behind its own environment and approval", () => {
  const workflow = readFileSync(join(REPO_ROOT, ".github/workflows/publish.yml"), "utf8");
  const job = workflow.slice(
    workflow.indexOf("  publish-homebrew-tap:"),
    workflow.indexOf("\n  publish-vscode:"),
  );
  assert.match(job, /needs: \[guard, reserve-tag, publish-github-release\]/);
  assert.match(
    job,
    /vars\.HOMEBREW_TAP_APP_CLIENT_ID != ''/,
    "skips cleanly until the owner sets the app's client ID",
  );
  assert.match(job, /client-id: \$\{\{ vars\.HOMEBREW_TAP_APP_CLIENT_ID \}\}\n/);
  assert.doesNotMatch(job, /app-id:/, "app-id is deprecated at the pinned create-github-app-token");
  assert.match(job, /environment: homebrew-tap\n/);
  assert.match(job, /permissions:\n      contents: read\n      actions: read #/);
  assert.match(
    job,
    /run: node scripts\/ci\/publish\/verify-approval\.mjs --environment homebrew-tap\n/,
  );
  assert.match(job, /sha256sum -c/);
  assert.match(job, /repositories: homebrew-tap\n/);
  assert.match(job, /node scripts\/ci\/publish\/homebrew-tap\.mjs --version "\$VERSION" --formula/);
});
