#!/usr/bin/env node
// The first job of publish.yml: refuse every run that is not either the owner's release dispatch
// on a v<version> tag or a push to the canonical public repository's release branch (main).
//
//   node scripts/ci/publish/guard.mjs --version <x.y.z> --registries npm
//
// Reads GitHub's own run variables (GITHUB_EVENT_NAME, GITHUB_REF, GITHUB_SHA, GITHUB_REPOSITORY) and
// REPOSITORY_PRIVATE (github.event.repository.private, passed through env:).
// - On workflow_dispatch: passes only on tag v<version> whose commit is GITHUB_SHA, and only when the
//   release dry-run of that checkout plans this version (its x.y.z, for an x.y.z-rc.N) and finds
//   nothing the policy refuses, so a hand run never publishes a version the changesets do not plan.
// - On push to refs/heads/<releaseBranch>: skips cleanly (should_release=false) if HEAD already has
//   a v* tag or commit message contains [skip release]. Otherwise the version is the release
//   dry-run's plan (scripts/version-policy/release-plan.mjs: the recorded last release, the pending
//   changesets, Breaking entries): a plan with problems refuses, a plan with nothing to release
//   (bump none) skips cleanly, and a planned version enables npm, ghcr, pypi-client and github-release.
//   The tag v<version> is the version's reservation (publish.yml reserve-tag creates it before any
//   publish job), so a version that is already tagged refuses until the release is recorded.
// - On either path: a version whose major is above MAX_MAJOR refuses (Omega stays on 1.x).
// Writes outputs to GITHUB_OUTPUT. Exit 0 pass (or clean skip); 1 refused; 2 usage/unreadable policy.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { planRelease } from "../../version-policy/release-plan.mjs";
import { loadPublishPolicy, parseFlags } from "./lib.mjs";

export const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/;
const REGISTRIES = { npm: { npm: true } };

/**
 * The highest major a release may have. Omega stays on 1.x: a plan or a dispatch for 2.0.0 or later
 * refuses, so a major changeset never publishes a new major by itself. Raising it is a deliberate edit.
 */
export const MAX_MAJOR = 1;

/**
 * What a push to the release branch releases, decided by the release dry-run's plan (E17) alone. Pure.
 * Returns { refuse: [reasons] } when the plan has problems (a Breaking entry in a non-major release,
 * an API change the bump does not cover, a malformed changeset, ...), { skip: reason } when it plans no
 * release, or { version, notesLinks } for the planned version.
 */
export function pushRelease(plan) {
  if ((plan?.problems ?? []).length > 0) return { refuse: plan.problems.map((problem) => `the release plan fails: ${problem}`) };
  if (!plan?.version || plan.bump === "none") return { skip: `the release plan has nothing to release (bump ${plan?.bump ?? "none"})` };
  return { version: plan.version, notesLinks: plan.notesRelativeLinks ?? [] };
}

/** Whether a push-to-main run should skip releasing cleanly without failing the workflow. */
export function shouldSkipPushRelease({ headTags = [], commitMessage = "" } = {}) {
  const versionTags = headTags.map((t) => String(t).trim()).filter((t) => /^v\d/.test(t));
  if (versionTags.length > 0) {
    return { skip: true, reason: `HEAD already has release tag ${versionTags[0]}` };
  }
  if (/\[skip release\]/i.test(commitMessage)) {
    return { skip: true, reason: "commit message contains [skip release]" };
  }
  return { skip: false, reason: null };
}

/**
 * Every reason this run may not publish; empty means it may. Pure: `env` is the process environment,
 * `tagCommit(tag)` resolves a tag to its commit (null when absent), `notesLinks` the relative link
 * targets the release notes keep (the plan's `notesRelativeLinks`): a relative link in published notes
 * resolves nowhere, so a release whose notes hold one does not publish. `planProblems` are the problems
 * the release dry-run finds for a dispatched version (releasePlanAt), each one a refusal.
 */
/**
 * Required CI check problems for the commit being released. When `checkRuns` is supplied (an array of
 * GitHub check-run objects `{ name, status, conclusion }`), every required check listed in
 * `policy.requiredChecks` (or any failing check-run on the commit) must have completed with
 * `conclusion === "success"`. Never allows releasing from a red commit.
 */
export function commitCheckProblems(checkRuns, policy) {
  if (checkRuns === undefined) return [];
  if (!Array.isArray(checkRuns)) return ["commit CI checks could not be read from GitHub"];
  const reasons = [];
  const failing = checkRuns.filter((run) =>
    run && run.status === "completed" && run.conclusion !== "success" && run.conclusion !== "skipped" && run.conclusion !== "neutral"
  );
  if (failing.length > 0) {
    const names = failing.map((run) => `${run.name} (${run.conclusion})`).slice(0, 5).join(", ");
    reasons.push(`commit CI is red: ${failing.length} failing check run${failing.length === 1 ? "" : "s"} (${names})`);
  }
  const requiredNames = Object.entries(policy?.requiredChecks ?? {})
    .filter(([key]) => !key.startsWith("$"))
    .flatMap(([, jobs]) => (Array.isArray(jobs) ? jobs : []));
  if (requiredNames.length > 0) {
    const succeeded = new Set(
      checkRuns
        .filter((run) => run && run.status === "completed" && run.conclusion === "success" && typeof run.name === "string")
        .map((run) => run.name.toLowerCase())
    );
    const missing = requiredNames.filter((job) => {
      const lower = job.toLowerCase();
      for (const name of succeeded) {
        if (name === lower || name.includes(lower)) return false;
      }
      return true;
    });
    if (missing.length > 0) {
      reasons.push(`required CI checks have not succeeded on this commit: ${missing.slice(0, 5).join(", ")}${missing.length > 5 ? ` and ${missing.length - 5} more` : ""}`);
    }
  }
  return reasons;
}

/**
 * Checks that README.md (when present and carrying Live GA / container tag lines) matches `version`,
 * preventing a release tag from shipping stale version lines in the public README.
 */
export function readmeVersionProblems(readmeText, version) {
  if (typeof readmeText !== "string" || !SEMVER.test(version ?? "")) return [];
  const reasons = [];
  const gaMatch = /\*\*Live GA `v([^`]+)` channels:\*\*/.exec(readmeText);
  if (gaMatch && gaMatch[1] !== version) {
    reasons.push(`README.md advertises Live GA v${gaMatch[1]}, but this release is v${version}; update README.md before tagging`);
  }
  const dockerMatch = /ghcr\.io\/future-agi\/omega-server:([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)/.exec(readmeText);
  if (dockerMatch && dockerMatch[1] !== version) {
    reasons.push(`README.md pulls ghcr.io/future-agi/omega-server:${dockerMatch[1]}, but this release is ${version}; update README.md before tagging`);
  }
  return reasons;
}

async function fetchCommitCheckRuns(env) {
  const token = env.GH_TOKEN || env.GITHUB_TOKEN;
  if (!token || !env.GITHUB_REPOSITORY || !env.GITHUB_SHA) return undefined;
  let apiBase = env.GITHUB_API_URL || "https://api.github.com";
  while (apiBase.endsWith("/")) apiBase = apiBase.slice(0, -1);
  const url = `${apiBase}/repos/${env.GITHUB_REPOSITORY}/commits/${env.GITHUB_SHA}/check-runs?per_page=100`;
  const response = await fetch(url, {
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "user-agent": "omega-publish-guard",
      "x-github-api-version": "2022-11-28"
    }
  });
  if (!response.ok) {
    throw new Error(`GitHub check-runs API returned HTTP ${response.status} for ${env.GITHUB_SHA.slice(0, 12)}`);
  }
  const body = await response.json();
  return Array.isArray(body?.check_runs) ? body.check_runs : [];
}

export function refusals({ version, registries, env, policy, tagCommit, notesLinks = [], planProblems = [], checkRuns, readmeText }) {
  const reasons = [];
  if (!SEMVER.test(version ?? "")) reasons.push(`version ${JSON.stringify(version)} is not x.y.z`);
  else if (/^0\.0\.0(?:-|$)/.test(version ?? "") || /-(?:stage|staging|test|atest|dev)(?:[.-]|$)/i.test(version ?? "")) {
    reasons.push(`version ${JSON.stringify(version)} is a staging/rehearsal version and may never be published to public registries; use publish_private_staging or local loopback staging instead`);
  }
  else if (Number(version.split(".")[0]) > MAX_MAJOR) reasons.push(`version ${version} is a new major, and Omega stays on ${MAX_MAJOR}.x: no ${version.split(".")[0]}.x release publishes while MAX_MAJOR in scripts/ci/publish/guard.mjs is ${MAX_MAJOR} (\`pnpm release:plan\` names the pending changesets and API changes that plan the major)`);
  if (/^0\.0\.0(?:-|$)/.test(version ?? "") || /-(?:stage|staging|test|atest|dev)(?:[.-]|$)/i.test(version ?? "")) {
    reasons.push(`version ${JSON.stringify(version)} is a staging/rehearsal version and may never be published to public registries; use publish_private_staging or local loopback staging instead`);
  }
  if (!Object.hasOwn(REGISTRIES, registries)) reasons.push(`registries must be one of ${Object.keys(REGISTRIES).join(", ")}`);
  const event = env.GITHUB_EVENT_NAME;
  const tag = `v${version}`;
  const releaseBranch = policy.publish.releaseBranch;
  if (event === "workflow_dispatch") {
    if (env.GITHUB_REF !== `refs/tags/${tag}`) reasons.push(`the run is on ${env.GITHUB_REF || "no ref"}; dispatch it on the tag ${tag}`);
    const commit = SEMVER.test(version ?? "") ? tagCommit(tag) : null;
    if (!commit) reasons.push(`the tag ${tag} does not exist here`);
    else if (commit !== env.GITHUB_SHA) reasons.push(`the tag ${tag} names ${commit}, not the commit being built (${env.GITHUB_SHA})`);
  } else if (event === "push") {
    if (!releaseBranch) {
      reasons.push("the policy names no release branch for push releases (.github/workflow-policy.json publish.releaseBranch)");
    } else if (env.GITHUB_REF !== `refs/heads/${releaseBranch}`) {
      reasons.push(`the run is on ${env.GITHUB_REF || "no ref"}; push releases run only on refs/heads/${releaseBranch}`);
    }
    const existing = SEMVER.test(version ?? "") && tagCommit ? tagCommit(tag) : null;
    if (existing) reasons.push(`the tag ${tag} already exists on ${existing}: the planned version is taken; record that release in release/version-policy.json and ship its changesets before the next push release`);
  } else {
    reasons.push(`the run was started by ${event || "nothing"}, not workflow_dispatch or push to ${releaseBranch ?? "main"}`);
  }
  if (!policy.publish.repository) reasons.push("the policy names no canonical public repository yet (.github/workflow-policy.json publish.repository)");
  else if (env.GITHUB_REPOSITORY !== policy.publish.repository) reasons.push(`this is ${env.GITHUB_REPOSITORY}, not ${policy.publish.repository}`);
  if (env.REPOSITORY_PRIVATE !== "false") reasons.push("the repository is not public: npm provenance names a public source");
  // A dispatch publishes only the version the release dry-run plans from the recorded releases and
  // the pending changesets (release/version-policy.json, .changeset/): a tag that disagrees refuses.
  for (const problem of planProblems) reasons.push(`the release dry-run at this checkout refuses ${tag}: ${problem}`);
  const links = notesLinks.length;
  if (links > 0) reasons.push(`the release notes hold ${links} relative link${links === 1 ? "" : "s"} (${notesLinks.slice(0, 3).join(", ")}${links > 3 ? ` and ${links - 3} more` : ""}), which resolve only inside this repository; the release dry-run points them at the tag ${tag} once publish.repository is set, and its notes-links warning names any it cannot (scripts/version-policy/release-plan.mjs)`);
  reasons.push(...readmeVersionProblems(readmeText, version));
  reasons.push(...commitCheckProblems(checkRuns, policy));
  return reasons;
}

/** The core x.y.z of a version: a pre-release x.y.z-rc.N is planned as the release it stages. */
export function plannedVersionOf(version) {
  return String(version ?? "").replace(/-[0-9A-Za-z.-]+$/, "");
}

/**
 * The release dry-run at the checkout `root` for a dispatched `version`: the relative link targets
 * its notes keep, and every problem it finds (a version other than the planned one among them).
 */
export function releasePlanAt(root, version) {
  let plan;
  try {
    plan = planRelease({ root, version: plannedVersionOf(version) });
  } catch (error) {
    throw new Error(`the release notes cannot be planned: ${error.message}`);
  }
  return { notesLinks: plan.notesRelativeLinks, planProblems: [...plan.problems] };
}

function tagCommitIn(cwd) {
  return (tag) => {
    try {
      return execFileSync("git", ["rev-parse", "--verify", "--quiet", `refs/tags/${tag}^{commit}`], { cwd, encoding: "utf8" }).trim() || null;
    } catch {
      return null;
    }
  };
}

function gitLines(cwd, args) {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8" }).split(/\r?\n/).filter(Boolean);
  } catch {
    return [];
  }
}

function writeOutputs(entries) {
  if (!process.env.GITHUB_OUTPUT) return;
  const body = Object.entries(entries).map(([k, v]) => `${k}=${v}\n`).join("");
  appendFileSync(process.env.GITHUB_OUTPUT, body);
}

const SKIPPED = {
  should_release: "false",
  version: "",
  npm: "false",
  publish_npm: "false",
  publish_pypi_client: "false",
  publish_ghcr: "false",
  publish_github_release: "false",
  publish_vscode: "false",
  auto_tag: "false",
};

async function main() {
  let flags;
  let policy;
  try {
    flags = parseFlags(process.argv.slice(2), [], ["version", "registries"]);
    policy = loadPublishPolicy();
  } catch (error) {
    console.error(`publish guard: ${error.message}`);
    process.exit(2);
  }

  const isPush = process.env.GITHUB_EVENT_NAME === "push";
  let version = flags.version ?? "";
  let registries = flags.registries ?? "";
  let planned = null;

  if (isPush) {
    const headTags = gitLines(process.cwd(), ["tag", "--points-at", "HEAD", "--list", "v*"]);
    const commitMessage = gitLines(process.cwd(), ["log", "-1", "--format=%B", "HEAD"]).join("\n");
    const skipCheck = shouldSkipPushRelease({ headTags, commitMessage });
    if (skipCheck.skip) {
      writeOutputs(SKIPPED);
      console.log(`publish guard: skipped push release (${skipCheck.reason})`);
      return;
    }
    let plan;
    try {
      plan = planRelease({ root: process.cwd() });
    } catch (error) {
      console.error(`publish guard: the release cannot be planned: ${error.message}`);
      process.exit(2);
    }
    const decision = pushRelease(plan);
    if (decision.refuse) {
      for (const reason of decision.refuse) console.error(`publish guard: refused: ${reason}`);
      process.exit(1);
    }
    if (decision.skip) {
      writeOutputs(SKIPPED);
      console.log(`publish guard: skipped push release (${decision.skip})`);
      return;
    }
    if (version && version !== decision.version) {
      console.error(`publish guard: refused: --version ${version} is not the planned version ${decision.version}`);
      process.exit(1);
    }
    version = decision.version;
    planned = decision.notesLinks;
    if (!registries) registries = "npm";
  }

  let notesLinks = planned;
  let planProblems = [];
  if (notesLinks === null) {
    try {
      ({ notesLinks, planProblems } = releasePlanAt(process.cwd(), version));
    } catch (error) {
      console.error(`publish guard: ${error.message}`);
      process.exit(2);
    }
  }

  const checkRuns = isPush ? undefined : await fetchCommitCheckRuns(process.env);
  const readmePath = resolve(process.cwd(), "README.md");
  const readmeText = !isPush && existsSync(readmePath) ? readFileSync(readmePath, "utf8") : undefined;
  const reasons = refusals({ version, registries, env: process.env, policy, tagCommit: tagCommitIn(process.cwd()), notesLinks, planProblems, checkRuns, readmeText });
  if (reasons.length > 0) {
    for (const reason of reasons) console.error(`publish guard: refused: ${reason}`);
    process.exit(1);
  }

  const chosen = REGISTRIES[registries];
  writeOutputs({
    should_release: "true",
    version,
    npm: String(chosen.npm),
    publish_npm: isPush ? "true" : String(process.env.INPUT_PUBLISH_NPM === "true"),
    publish_pypi_client: isPush ? "true" : String(process.env.INPUT_PUBLISH_PYPI_CLIENT === "true"),
    publish_ghcr: isPush ? "true" : String(process.env.INPUT_PUBLISH_GHCR === "true"),
    publish_github_release: isPush ? "true" : String(process.env.INPUT_PUBLISH_GITHUB_RELEASE === "true"),
    publish_vscode: isPush ? "false" : String(process.env.INPUT_PUBLISH_VSCODE === "true"),
    auto_tag: isPush ? "true" : "false",
  });
  console.log(`publish guard: v${version} on ${process.env.GITHUB_SHA} in ${process.env.GITHUB_REPOSITORY} may go to ${registries}${isPush ? " (push to the release branch: the planned version, tag reserved by reserve-tag)" : " once each environment's protection passes verify-approval"}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`publish guard: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  });
}
