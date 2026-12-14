#!/usr/bin/env node
// The first script of every publish job in publish.yml (the workflow policy requires it there):
// prove from GitHub itself that the environment is protected the way the policy says before
// anything is downloaded or published.
//
//   GH_TOKEN=<the job token> node scripts/ci/publish/verify-approval.mjs --environment npm-publish
//
// One environment model serves both triggers (the push to the release branch and the owner's tag
// dispatch), so the owner may configure each environment either way and both paths keep working:
//   - always: admins cannot bypass it, and its custom deployment policies are only tag:<tagPattern>
//     and/or branch:<releaseBranch>;
//   - with a required_reviewers rule (approval click): the rule names a policy approver, and this run
//     has an `approved` review of the environment by an approver and no rejection, on push and dispatch;
//   - without one (hands-free): a push to refs/heads/<releaseBranch> of the canonical repository
//     passes; a dispatch passes only when GitHub names a policy approver as the run's triggering actor
//     (GET /repos/{repo}/actions/runs/{run_id}), so the owner's own dispatch is the approval.
// Any HTTP failure, missing token or unexpected shape refuses. Exit 0 approved; 1 refused; 2 usage.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadPublishPolicy, parseFlags } from "./lib.mjs";

/** The environment's required_reviewers rule, or null when it has none (a hands-free environment). Pure. */
export function reviewersRule(environment) {
  return (environment?.protection_rules ?? []).find((rule) => rule?.type === "required_reviewers") ?? null;
}

/** Every reason the environment's protection falls short of the policy. Pure. `requireReviewers` refuses a hands-free environment. */
export function environmentProblems(environment, branchPolicies, { approvers, tagPattern, releaseBranch, requireReviewers = false } = {}) {
  const problems = [];
  const rule = reviewersRule(environment);
  if (rule) {
    const users = (rule.reviewers ?? []).filter((item) => item?.type === "User").map((item) => item.reviewer?.login);
    if (!users.some((login) => approvers.includes(login))) problems.push(`none of its required reviewers (${users.join(", ") || "no user"}) is a policy approver (${approvers.join(", ")})`);
  } else if (requireReviewers) problems.push("it has no required reviewers, so a job in it starts without anyone's approval");
  if (environment?.can_admins_bypass !== false) problems.push("repository admins can bypass its protection (can_admins_bypass is not false)");
  const deploy = environment?.deployment_branch_policy;
  if (!deploy || deploy.custom_branch_policies !== true || deploy.protected_branches !== false) {
    problems.push("its deployment policy is not 'selected tags only' (deployment_branch_policy must be custom, not protected branches)");
  }
  const policies = branchPolicies?.branch_policies;
  if (!Array.isArray(policies) || policies.length === 0) problems.push("it lists no deployment tag policy");
  else {
    const allowBranch = typeof releaseBranch === "string" && releaseBranch.length > 0;
    for (const item of policies) {
      const okTag = item?.type === "tag" && item?.name === tagPattern;
      const okBranch = allowBranch && item?.type === "branch" && item?.name === releaseBranch;
      if (!okTag && !okBranch) {
        problems.push(
          allowBranch
            ? `its deployment policy ${item?.type ?? "?"}:${item?.name ?? "?"} is not tag:${tagPattern} or branch:${releaseBranch}`
            : `its deployment policy ${item?.type ?? "?"}:${item?.name ?? "?"} is not exactly tag:${tagPattern}`
        );
      }
    }
  }
  return problems;
}

/** Every reason the run's approvals do not show the owner's go for this environment. Pure. */
export function approvalProblems(approvals, environmentName, approvers) {
  if (!Array.isArray(approvals)) return ["GitHub returned no approval list for this run"];
  const forThis = approvals.filter((item) => (item?.environments ?? []).some((env) => env?.name === environmentName));
  const problems = [];
  const rejected = forThis.filter((item) => item?.state === "rejected");
  if (rejected.length > 0) problems.push(`${rejected.map((item) => item.user?.login).join(", ")} rejected ${environmentName} for this run`);
  const approved = forThis.filter((item) => item?.state === "approved" && approvers.includes(item.user?.login));
  if (approved.length === 0) {
    const others = forThis.filter((item) => item?.state === "approved").map((item) => item.user?.login);
    problems.push(others.length > 0 ? `${environmentName} was approved by ${others.join(", ")}, who is not a policy approver (${approvers.join(", ")})` : `nobody approved ${environmentName} for this run`);
  }
  return problems;
}

/** Read GitHub environment (and run approvals on dispatch); any failure is a refusal. `fetchImpl` is injectable for tests. */
export async function verifyApproval({ environmentName, env, policy, fetchImpl = fetch }) {
  const token = env.GH_TOKEN;
  const repo = env.GITHUB_REPOSITORY;
  const runId = env.GITHUB_RUN_ID;
  const api = (env.GITHUB_API_URL || "https://api.github.com").replace(/\/$/, "");
  const missing = [["GH_TOKEN", token], ["GITHUB_REPOSITORY", repo], ["GITHUB_RUN_ID", runId]].filter(([, value]) => !value).map(([name]) => name);
  if (missing.length > 0) return { ok: false, problems: [`${missing.join(", ")} is not set, so the approval cannot be read from GitHub`] };
  if (!Object.values(policy.publish.environments).some((item) => item.name === environmentName)) {
    return { ok: false, problems: [`${environmentName} is not a publish environment in the policy`] };
  }
  const isPush = env.GITHUB_EVENT_NAME === "push";
  const { approvers, tagPattern, releaseBranch, repository } = policy.publish;
  if (isPush) {
    const pushProblems = [];
    if (!repository || repo !== repository) pushProblems.push(`repository ${repo} is not canonical ${repository ?? "(unset)"}`);
    if (!releaseBranch || env.GITHUB_REF !== `refs/heads/${releaseBranch}`) {
      pushProblems.push(`push release requires refs/heads/${releaseBranch ?? "main"}, got ${env.GITHUB_REF || "no ref"}`);
    }
    if (pushProblems.length > 0) return { ok: false, problems: pushProblems };
  }
  const get = async (path) => {
    const response = await fetchImpl(`${api}${path}`, { headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" } });
    if (!response.ok) throw new Error(`GET ${path} answered ${response.status}`);
    return response.json();
  };
  const name = encodeURIComponent(environmentName);
  const run = encodeURIComponent(runId);
  try {
    const environment = await get(`/repos/${repo}/environments/${name}`);
    const branchPolicies = await get(`/repos/${repo}/environments/${name}/deployment-branch-policies`);
    const problems = environmentProblems(environment, branchPolicies, { approvers, tagPattern, releaseBranch }).map((text) => `environment ${environmentName}: ${text}`);
    if (reviewersRule(environment)) {
      // The approval-click model, on either trigger: GitHub held the job for a reviewer; prove an approver approved it.
      problems.push(...approvalProblems(await get(`/repos/${repo}/actions/runs/${run}/approvals`), environmentName, approvers));
    } else if (!isPush) {
      // Hands-free environment, hand dispatch: the dispatch itself is the approval, so only an approver may start it.
      const actor = (await get(`/repos/${repo}/actions/runs/${run}`))?.triggering_actor?.login;
      if (!actor || !approvers.includes(actor)) problems.push(`environment ${environmentName} has no required reviewers, and this dispatch was started by ${actor ?? "nobody GitHub names"}, who is not a policy approver (${approvers.join(", ")})`);
    }
    return { ok: problems.length === 0, problems };
  } catch (error) {
    return { ok: false, problems: [`could not read the approval from GitHub: ${error.message}`] };
  }
}

async function main() {
  let flags;
  let policy;
  try {
    flags = parseFlags(process.argv.slice(2), ["environment"]);
    policy = loadPublishPolicy();
  } catch (error) {
    console.error(`verify-approval: ${error.message}`);
    process.exit(2);
  }
  const result = await verifyApproval({ environmentName: flags.environment, env: process.env, policy });
  if (!result.ok) {
    for (const problem of result.problems) console.error(`verify-approval: refused: ${problem}`);
    process.exit(1);
  }
  console.log(`verify-approval: ${flags.environment} is protected as the policy requires for run ${process.env.GITHUB_RUN_ID}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
