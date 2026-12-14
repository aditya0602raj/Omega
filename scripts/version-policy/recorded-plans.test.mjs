// Fix round 6, finding 1: a release enters the record only where the release dry-run passes at the
// commit it names, with the version it records. Before this, a pull request could record a stable
// break as 1.0.1 and every CI step passed (the round-5 verifier's probe-r5-record-dep2.mjs, rebuilt
// here). Throwaway repositories (test-fixtures.mjs).
import assert from "node:assert/strict";
import { test } from "node:test";
import { DRY_RUN_WAIVERS, checkApiChanges, dryRunWaiverProblems } from "./check-api-changes.mjs";
import { dryRunOf } from "./lib/recorded-releases.mjs";
import { commitTree, workingTree } from "./lib/tree.mjs";
import { planRelease } from "./release-plan.mjs";
import { DEMO_ROOT_REPORT, changeset, commit, demoRepoFiles, demoStability, fixtureRepo, git, versionPolicy, writeFiles } from "./test-fixtures.mjs";

const at = (version, date, sha) => ({ version, date, commit: sha });
const ID = "    // (undocumented)\n    readonly id: string;\n";
const DEPRECATED_ID = "    // @deprecated (undocumented)\n    readonly id: string;\n";
const DROP_ID = changeset({ "@omega/demo": "major" }, "Breaking: Thing.id is removed.\n\nUpgrade: read Thing.key instead.");
const changelog = (unreleased) => `# Changelog\n\n## Unreleased\n${unreleased}\n## 1.0.0\n\n- First.\n`;

/**
 * 1.0.0 is recorded at the base, with Thing.id deprecated or not. PR1 removes stable Thing.id with a
 * major Breaking changeset and its changelog entry, and merges as X. Returns { dir, base, X }.
 */
function afterTheBreak(t, { deprecated }) {
  const rootReport = deprecated ? DEMO_ROOT_REPORT.replace(ID, DEPRECATED_ID) : DEMO_ROOT_REPORT;
  const repo = fixtureRepo(demoRepoFiles({ stability: demoStability(), rootReport }));
  t.after(repo.cleanup);
  writeFiles(repo.dir, { "release/version-policy.json": versionPolicy([at("1.0.0", "2026-10-01", repo.base)]), "CHANGELOG.md": changelog("") });
  commit(repo.dir, "record 1.0.0");
  git(repo.dir, "checkout", "-q", "-b", "pr1");
  const broken = rootReport.replace(deprecated ? DEPRECATED_ID : ID, "");
  assert.notEqual(broken, rootReport);
  writeFiles(repo.dir, { "api-reports/demo/index.api.md": broken, ".changeset/drop-id.md": DROP_ID, "CHANGELOG.md": changelog("\n### Breaking\n\n- Thing.id is removed.\n") });
  commit(repo.dir, "pr1");
  const pr1 = checkApiChanges({ root: repo.dir, base: "main" });
  git(repo.dir, "checkout", "-q", "main");
  git(repo.dir, "merge", "-q", "--no-ff", "pr1", "-m", "merge pr1");
  return { dir: repo.dir, base: repo.base, X: git(repo.dir, "rev-parse", "HEAD"), pr1 };
}

/** PR2: records `version` at X, deletes the changeset X holds, moves the entry under its heading. */
function record(sim, version) {
  git(sim.dir, "checkout", "-q", "-B", `record-${version}`, "main");
  writeFiles(sim.dir, {
    "release/version-policy.json": versionPolicy([at("1.0.0", "2026-10-01", sim.base), at(version, "2026-10-20", sim.X)]),
    ".changeset/drop-id.md": null,
    "CHANGELOG.md": `# Changelog\n\n## Unreleased\n\n## ${version}\n\n### Breaking\n\n- Thing.id is removed.\n\n## 1.0.0\n\n- First.\n`
  });
  commit(sim.dir, `record ${version}`);
  const summary = checkApiChanges({ root: sim.dir, base: "main" });
  git(sim.dir, "checkout", "-q", "main");
  return summary;
}

const AT_X = (version) => new RegExp(`releases\\[1\\] \\(${version.replace(/\./g, "\\.")}\\) at [0-9a-f]{12}: the release dry-run there \\(release-plan\\.mjs --version ${version.replace(/\./g, "\\.")}, with the releases recorded before it\\) fails, so the record cannot say it was released: `);

test("a stable break cannot be recorded as a patch or a minor release; as the major it needs, it can", (t) => {
  const sim = afterTheBreak(t, { deprecated: true });
  assert.deepEqual(sim.pr1.problems, [], "PR1 itself (a stable removal with a major changeset) passes the gate");
  const patch = record(sim, "1.0.1").problems.join("\n");
  assert.match(patch, new RegExp(`${AT_X("1.0.1").source}the release would be built as 1\\.0\\.1 \\(patch from 1\\.0\\.0\\), but the plan is 2\\.0\\.0`));
  const minor = record(sim, "1.1.0").problems.join("\n");
  assert.match(minor, new RegExp(`${AT_X("1.1.0").source}the release would be built as 1\\.1\\.0 \\(minor from 1\\.0\\.0\\), but the plan is 2\\.0\\.0`));
  const major = record(sim, "2.0.0");
  assert.deepEqual(major.problems, []);
  assert.deepEqual(major.releasePlans.map((row) => `${row.version} ${row.plan} ${row.problems}`), ["2.0.0 2.0.0 0"]);
});

test("the whole dry-run runs at the recorded commit: a removal whose deprecation never shipped is refused even as a major", (t) => {
  const sim = afterTheBreak(t, { deprecated: false });
  const major = record(sim, "2.0.0").problems.join("\n");
  assert.match(major, new RegExp(`${AT_X("2.0.0").source}@omega/demo \\. Thing\\.id is stable and removed, but was not @deprecated in 1\\.0\\.0`));
});

test("a Breaking changelog entry at the recorded commit holds a release to the major", (t) => {
  const repo = fixtureRepo(demoRepoFiles());
  t.after(repo.cleanup);
  writeFiles(repo.dir, { "release/version-policy.json": versionPolicy([at("1.0.0", "2026-10-01", repo.base)]) });
  commit(repo.dir, "record 1.0.0");
  writeFiles(repo.dir, { ".changeset/add.md": changeset({ "@omega/demo": "minor" }, "Added: a flag."), "CHANGELOG.md": changelog("\n### Breaking\n\n- The flag replaces an option.\n") });
  const X = commit(repo.dir, "a minor changeset beside a Breaking entry");
  git(repo.dir, "checkout", "-q", "-b", "record");
  writeFiles(repo.dir, { "release/version-policy.json": versionPolicy([at("1.0.0", "2026-10-01", repo.base), at("1.1.0", "2026-10-20", X)]), ".changeset/add.md": null });
  commit(repo.dir, "record 1.1.0");
  const problems = checkApiChanges({ root: repo.dir, base: "main" }).problems.join("\n");
  assert.match(problems, /releases\[1\] \(1\.1\.0\) at [0-9a-f]{12}: .*a Breaking entry would ship in 1\.1\.0 \(minor from 1\.0\.0\), which does not bump the major: CHANGELOG\.md Unreleased Breaking: The flag replaces an option\./);
});

test("the first release is admitted as the first public release, and not from a commit without the policy", (t) => {
  const repo = fixtureRepo(demoRepoFiles());
  t.after(repo.cleanup);
  git(repo.dir, "checkout", "-q", "-b", "record");
  writeFiles(repo.dir, { "release/version-policy.json": versionPolicy([at("1.0.0", "2026-10-01", repo.base)]) });
  commit(repo.dir, "record 1.0.0");
  const first = checkApiChanges({ root: repo.dir, base: "main" });
  assert.deepEqual(first.problems, []);
  assert.deepEqual(first.releasePlans.map((row) => `${row.version} ${row.plan}`), ["1.0.0 1.0.0"]);

  const bare = fixtureRepo({ "README.md": "before the version policy\n" });
  t.after(bare.cleanup);
  writeFiles(bare.dir, demoRepoFiles());
  commit(bare.dir, "the version policy");
  git(bare.dir, "checkout", "-q", "-b", "record");
  writeFiles(bare.dir, { "release/version-policy.json": versionPolicy([at("1.0.0", "2026-10-01", bare.base)]) });
  commit(bare.dir, "record 1.0.0 at a commit without the policy");
  assert.match(checkApiChanges({ root: bare.dir, base: "main" }).problems.join("\n"), /releases\[0\] \(1\.0\.0\) at [0-9a-f]{12}: the release dry-run \(release-plan\.mjs --version 1\.0\.0\) cannot run at that commit: release\/version-policy\.json: missing at [0-9a-f]{12}/);
});

test("the dry-run reads a commit as the maintainer's checkout of it reads", (t) => {
  for (const deprecated of [true, false]) {
    const sim = afterTheBreak(t, { deprecated });
    const options = { root: sim.dir, record: [at("1.0.0", "2026-10-01", sim.base)], version: "2.0.0", date: "2026-10-20" };
    const fromCheckout = planRelease({ ...options, tree: workingTree(sim.dir), branch: null });
    const fromCommit = planRelease({ ...options, tree: commitTree(sim.dir, "HEAD") });
    assert.deepEqual(fromCommit, fromCheckout);
    assert.equal(fromCommit.problems.length === 0, deprecated);
  }
});

test("dryRunOf plans the first release, the current line, and a security release of an older line", () => {
  const r = [at("1.0.0", "2026-01-01", "a".repeat(40)), at("2.0.0", "2026-06-01", "b".repeat(40)), at("1.0.1", "2026-07-01", "c".repeat(40)), at("2.1.0", "2026-08-01", "d".repeat(40))];
  assert.deepEqual(dryRunOf(r, 0), { record: [], version: "1.0.0", date: "2026-01-01" });
  assert.deepEqual(dryRunOf(r, 1), { record: r.slice(0, 1), version: "2.0.0", date: "2026-06-01" });
  assert.deepEqual(dryRunOf(r, 2), { record: r.slice(0, 2), version: "1.0.1", date: "2026-07-01", line: "1" });
  assert.deepEqual(dryRunOf(r, 3), { record: r.slice(0, 3), version: "2.1.0", date: "2026-08-01" });
});

// OME-2623: 1.0.1 was published from a commit that still held the changeset 1.0.0 shipped, so the
// dry-run there plans 2.0.0. Its record carries a dryRunWaiver, honoured only for the frozen pair in
// DRY_RUN_WAIVERS and only with a reason; every other waiver fails the gate.
const V101 = DRY_RUN_WAIVERS[0];
const REASON = "Published from a commit that still held the changeset 1.0.0 shipped; recorded for history.";
const history = (extra = {}) => [at("1.0.0", "2026-12-10", "a".repeat(40)), { ...at("1.0.1", "2026-12-11", V101.commit), dryRunWaiver: REASON, ...extra }];

test("the gate's waiver list is one frozen pair: 1.0.1 at the commit it was published from", () => {
  assert.equal(DRY_RUN_WAIVERS.length, 1);
  assert.equal(V101.version, "1.0.1");
  assert.match(V101.commit, /^[0-9a-f]{40}$/);
  assert.ok(Object.isFrozen(DRY_RUN_WAIVERS) && Object.isFrozen(V101));
  assert.throws(() => DRY_RUN_WAIVERS.push({ version: "1.1.0", commit: "b".repeat(40) }), TypeError);
});

test("a waiver on the 1.0.1 record, at its commit and with a reason, is honoured", () => {
  const { problems, waived } = dryRunWaiverProblems(history());
  assert.deepEqual(problems, []);
  assert.deepEqual([...waived], [1]);
  assert.deepEqual([...dryRunWaiverProblems(history().slice(0, 1)).waived], [], "no waiver, nothing waived");
  assert.deepEqual(dryRunWaiverProblems({}).problems, ["releases must be a list"]);
});

test("a waiver on any other record is refused: another version, or 1.0.1 at another commit", () => {
  const onFirst = [{ ...at("1.0.0", "2026-12-10", "a".repeat(40)), dryRunWaiver: REASON }, ...history().slice(1)];
  const first = dryRunWaiverProblems(onFirst);
  assert.deepEqual([...first.waived], [1]);
  assert.equal(first.problems.length, 1);
  assert.match(first.problems[0], /^releases\[0\] \(1\.0\.0\) at aaaaaaaaaaaa carries a dryRunWaiver, but the gate waives the release dry-run only for 1\.0\.1 at [0-9a-f]{40} \(DRY_RUN_WAIVERS/);
  const elsewhere = dryRunWaiverProblems(history({ commit: "c".repeat(40) }));
  assert.deepEqual([...elsewhere.waived], []);
  assert.match(elsewhere.problems.join("\n"), /^releases\[1\] \(1\.0\.1\) at cccccccccccc carries a dryRunWaiver, but the gate waives the release dry-run only for 1\.0\.1/);
});

test("a waiver with an empty reason is refused, even on the 1.0.1 record", () => {
  for (const empty of ["", "   ", null, 0, []]) {
    const { problems, waived } = dryRunWaiverProblems(history({ dryRunWaiver: empty }));
    assert.deepEqual([...waived], [], JSON.stringify(empty));
    assert.deepEqual(problems, ["releases[1] (1.0.1) carries an empty dryRunWaiver; a waiver says, in plain words, why the dry-run at that commit cannot pass"]);
  }
});

test("a waiver on a release recorded after 1.0.1 is refused", () => {
  const later = [...history(), { ...at("1.1.0", "2026-12-20", "d".repeat(40)), dryRunWaiver: REASON }];
  const { problems, waived } = dryRunWaiverProblems(later);
  assert.deepEqual([...waived], [1]);
  assert.deepEqual(problems, ["releases[2] (1.1.0) carries a dryRunWaiver, but it is recorded after 1.0.1, the last release a waiver may name; a release recorded from now on passes the release dry-run at its commit"]);
});

test("in the gate: the waiver admits only the allowed pair's failing dry-run, and a recorded waiver is never edited", (t) => {
  const sim = afterTheBreak(t, { deprecated: true });
  const recordWaived = (version, waiver, allowed) => {
    git(sim.dir, "checkout", "-q", "-B", `waive-${version}`, "main");
    writeFiles(sim.dir, {
      "release/version-policy.json": versionPolicy([at("1.0.0", "2026-10-01", sim.base), { ...at(version, "2026-10-20", sim.X), ...(waiver === undefined ? {} : { dryRunWaiver: waiver }) }]),
      ".changeset/drop-id.md": null
    });
    commit(sim.dir, `record ${version} with a waiver`);
    const summary = checkApiChanges({ root: sim.dir, base: "main", ...(allowed ? { dryRunWaivers: allowed } : {}) });
    git(sim.dir, "checkout", "-q", "main");
    return summary;
  };
  const pair = [{ version: "1.0.1", commit: sim.X }];
  const accepted = recordWaived("1.0.1", REASON, pair);
  assert.deepEqual(accepted.problems, []);
  assert.deepEqual(accepted.releasePlans.map((row) => `${row.version} ${row.plan} ${row.problems} ${row.waiver}`), [`1.0.1 2.0.0 1 ${REASON}`]);
  // Without a waiver, or with the shipped list (which names the real 1.0.1 commit, not this one), it fails.
  assert.match(recordWaived("1.0.1", undefined, pair).problems.join("\n"), AT_X("1.0.1"));
  const shipped = recordWaived("1.0.1", REASON).problems.join("\n");
  assert.match(shipped, /releases\[1\] \(1\.0\.1\) at [0-9a-f]{12} carries a dryRunWaiver, but the gate waives the release dry-run only for 1\.0\.1 at /);
  assert.match(shipped, AT_X("1.0.1"));
  const empty = recordWaived("1.0.1", " ", pair).problems.join("\n");
  assert.match(empty, /carries an empty dryRunWaiver/);
  assert.match(empty, AT_X("1.0.1"));
  const minor = recordWaived("1.1.0", REASON, pair).problems.join("\n");
  assert.match(minor, /releases\[1\] \(1\.1\.0\) at [0-9a-f]{12} carries a dryRunWaiver, but the gate waives the release dry-run only for 1\.0\.1/);
  assert.match(minor, AT_X("1.1.0"));
  // Once recorded, the waiver is part of the record: rewording, dropping or adding one is an edit.
  assert.deepEqual(recordWaived("1.0.1", REASON, pair).problems, []);
  git(sim.dir, "merge", "-q", "--no-ff", "waive-1.0.1", "-m", "merge the 1.0.1 record");
  git(sim.dir, "checkout", "-q", "-b", "reword");
  writeFiles(sim.dir, { "release/version-policy.json": versionPolicy([at("1.0.0", "2026-10-01", sim.base), { ...at("1.0.1", "2026-10-20", sim.X), dryRunWaiver: "another reason" }]) });
  commit(sim.dir, "reword the waiver");
  assert.match(checkApiChanges({ root: sim.dir, base: "main", dryRunWaivers: pair }).problems.join("\n"), /releases\[1\] was 1\.0\.1 2026-10-20 [0-9a-f]{40} \(dryRunWaiver "Published from .*"\) and this change makes it 1\.0\.1 2026-10-20 [0-9a-f]{40} \(dryRunWaiver "another reason"\); a recorded release is never edited/);
});
