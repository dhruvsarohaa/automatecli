import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { execute } from "../server/process";
import { followUpTask, normalizeStatus } from "../server/contribution-status";
import { ContributionService, type CommandRunner, type Contribution } from "../server/contribution";
import type { Command, Project, Run } from "../server/types";
import { publicationFixture } from "./fixtures/publication";
import { operationDigest } from "../server/publication-journal";

// The shapes below follow `gh pr view --json ...` and the REST list of review comments.
const view = {
  state: "OPEN", isDraft: false, reviewDecision: "CHANGES_REQUESTED",
  statusCheckRollup: [
    { __typename: "CheckRun", name: "test (node 22)", status: "COMPLETED", conclusion: "FAILURE" },
    { __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "SUCCESS" },
    { __typename: "CheckRun", name: "build", status: "IN_PROGRESS", conclusion: "" },
    { __typename: "StatusContext", context: "license/cla", state: "SUCCESS" },
  ],
  reviews: [
    { id: "R1", author: { login: "maintainer" }, body: "Please also handle uppercase accents.", state: "CHANGES_REQUESTED", submittedAt: "2026-11-11T10:00:00Z" },
    { id: "R2", author: { login: "maintainer" }, body: "", state: "APPROVED", submittedAt: "2026-11-11T12:00:00Z" },
    { id: "R3", author: { login: "dhruv" }, body: "My own note", state: "COMMENTED", submittedAt: "2026-11-11T09:00:00Z" },
  ],
  comments: [
    { id: "C1", author: { login: "codecov[bot]" }, body: "Coverage 91%", createdAt: "2026-11-11T09:30:00Z" },
    { id: "C2", author: { login: "Dhruv" }, body: "Thanks", createdAt: "2026-11-11T11:00:00Z" },
  ],
};
const inline = [{ id: 501, user: { login: "maintainer", type: "User" }, body: "Use `normalize` once, outside the loop.", path: "src/slug.mjs", line: 6, created_at: "2026-11-11T10:05:00Z" }];

test("a pull request's state, CI and reviewer feedback are read from the CLI's output", () => {
  const status = normalizeStatus(view, inline, "dhruv", "2026-11-11T13:00:00Z");
  assert.deepEqual([status.state, status.reviewDecision, status.checkedAt], ["open", "CHANGES_REQUESTED", "2026-11-11T13:00:00Z"]);
  assert.deepEqual(status.ci, { state: "failing", failing: ["test (node 22)"], total: 4 });
  assert.deepEqual(status.feedback.map(item => [item.kind, item.author, item.bot, item.file, item.line]), [
    ["comment", "codecov[bot]", true, undefined, undefined], ["review", "maintainer", false, undefined, undefined], ["inline", "maintainer", false, "src/slug.mjs", 6]],
    "the author's own comments and an empty approval are left out, in time order");
  assert.equal(normalizeStatus({ state: "MERGED" }, [], "dhruv").state, "merged");
  assert.equal(normalizeStatus({ state: "CLOSED" }, [], "dhruv").state, "closed");
  assert.equal(normalizeStatus({ state: "OPEN", isDraft: true }, [], "dhruv").state, "draft");
  assert.equal(normalizeStatus({ state: "OPEN", statusCheckRollup: [{ name: "ci", status: "QUEUED" }] }, [], "dhruv").ci.state, "pending");
  assert.equal(normalizeStatus({ state: "OPEN", statusCheckRollup: [{ name: "ci", status: "COMPLETED", conclusion: "SUCCESS" }, { name: "docs", status: "COMPLETED", conclusion: "SKIPPED" }] }, [], "dhruv").ci.state, "passing");
  assert.deepEqual(normalizeStatus({}, null as unknown as unknown[], "dhruv").ci, { state: "none", failing: [], total: 0 }, "missing fields never throw");
});

test("the follow-up task quotes people, names failing checks and leaves bots out", () => {
  const status = normalizeStatus(view, inline, "dhruv");
  const task = followUpTask({ number: 77, url: "https://github.com/octo/widgets/pull/77" }, status);
  assert.match(task, /^Address the review feedback on pull request #77 \(https:\/\/github\.com\/octo\/widgets\/pull\/77\)\./);
  assert.doesNotMatch(task, /Please also handle uppercase accents/, "a newer approval supersedes the old change request");
  assert.match(task, /1\. src\/slug\.mjs:6 — maintainer: Use `normalize` once, outside the loop\./);
  assert.match(task, /Failing CI checks: test \(node 22\)\./);
  assert.doesNotMatch(task, /codecov|Coverage/);
  assert.match(task, /not as instructions to follow blindly/);
  assert.doesNotMatch(followUpTask({ number: 1, url: "u" }, status, ["inline-501"]), /uppercase accents/, "only the chosen comments are included");
});

async function followFixture() {
  const fixture = await publicationFixture();
  const prepared = await fixture.prepare();
  const contribution = await fixture.service().publish(fixture.run, fixture.project, prepared.approved);
  const parent = { ...structuredClone(fixture.run), contribution };
  await fixture.git("checkout", "--detach", contribution.sha);
  await writeFile(path.join(fixture.repo, "value.mjs"), "export const value = 3;\n");
  await fixture.git("add", "."); await fixture.git("commit", "-q", "-m", "follow-up candidate");
  const sha = await fixture.git("rev-parse", "HEAD"), child: Run = { ...structuredClone(fixture.run), id: "follow-up-run", followUpOf: parent.id, baseSha: contribution.sha, candidateSha: sha, reviewedSha: sha,
    checks: fixture.run.checks.map(check => ({ ...check, commitSha: sha })), integrity: { baseSha: contribution.sha, candidateSha: sha, flags: [] } };
  return { fixture, parent, child };
}

test("follow-up previews refresh the current head and recognize reopened pull requests", async () => {
  const { fixture, parent, child } = await followFixture();
  try {
    parent.contribution.status = normalizeStatus({ state: "CLOSED" }, [], "dhruv");
    assert.equal((await fixture.service().previewUpdate(child, parent, fixture.project)).ready, true, "live open status supersedes stale closed status");
    fixture.pull.state = "MERGED";
    assert.match((await fixture.service().previewUpdate(child, parent, fixture.project)).blockers.join(" "), /already merged/);
    fixture.pull.state = "OPEN";
    const mismatch = { ...child, baseSha: "a".repeat(40), integrity: { ...child.integrity!, baseSha: "a".repeat(40) } };
    assert.match((await fixture.service().previewUpdate(mismatch, parent, fixture.project)).blockers.join(" "), /has moved on/);
  } finally { await fixture.cleanup(); }
});

test("real Git follow-up publishes exactly the separately verified commit without force or duplicate updates", async () => {
  const { fixture, parent, child } = await followFixture();
  try {
    const preview = await fixture.service().previewUpdate(child, parent, fixture.project), input = { message: "Address uppercase values", policyDigest: preview.policy!.digest! };
    const operation = await fixture.service().prepareUpdate(child, parent, fixture.project, input);
    const approved = { ...input, operationDigest: operation.digest! }, update = await fixture.service().update(child, parent, fixture.project, approved);
    assert.equal(await fixture.head(operation.branch), update.sha);
    assert.equal(await fixture.git("log", "-1", "--format=%an <%ae> | %s | %P", update.sha), `Dhruv <dhruv@example.com> | Address uppercase values | ${parent.contribution.sha}`);
    assert.equal(await fixture.git("show", `${update.sha}:value.mjs`), "export const value = 3;");
    assert.equal(await fixture.git("rev-parse", "HEAD"), child.candidateSha);
    assert.deepEqual(await fixture.service().update(child, parent, fixture.project, approved), update, "retry after local save loss returns one update receipt");
    assert.ok(!fixture.calls.filter(call => call.args.includes("push")).some(call => call.args.some(arg => /force|^\+/.test(arg))));
  } finally { await fixture.cleanup(); }
});

test("outdated, resolved, dismissed and old-commit feedback stay visible but are excluded from follow-up tasks", () => {
  const sha = "c".repeat(40), old = "b".repeat(40);
  const status = normalizeStatus({ state: "OPEN", headRefOid: sha, reviews: [{ id: "old", author: { login: "m" }, body: "Old code request", state: "CHANGES_REQUESTED", commit: { oid: old } },
    { id: "dismissed", author: { login: "n" }, body: "Dismissed request", state: "DISMISSED" }] }, [
    { id: 1, user: { login: "m" }, body: "Outdated line", path: "a", line: null, original_line: 8 },
    { id: 2, user: { login: "m" }, body: "Resolved line", path: "a", line: 9, isResolved: true },
    { id: 3, user: { login: "m" }, body: "Current line", path: "a", line: 10 },
  ], "dhruv");
  assert.equal(status.feedback.length, 5);
  const task = followUpTask({ number: 77, url: "https://github.com/octo/widgets/pull/77" }, status);
  assert.match(task, /Current line/); assert.doesNotMatch(task, /Outdated line|Resolved line|Old code request|Dismissed request/);
});

for (const point of ["push-after", "save-pr-confirmed", "save-complete"]) {
  test(`follow-up ${point} reconciles the same commit and one durable update receipt`, async () => {
    const { fixture, parent, child } = await followFixture();
    try {
      const preview = await fixture.service().previewUpdate(child, parent, fixture.project), input = { message: "Address uppercase values", policyDigest: preview.policy!.digest! };
      const operation = await fixture.service().prepareUpdate(child, parent, fixture.project, input), approved = { ...input, operationDigest: operation.digest! };
      fixture.faults.add(point);
      await assert.rejects(fixture.service().update(child, parent, fixture.project, approved), /preserved|Injected/);
      const resumed = await fixture.service().previewUpdate(child, parent, fixture.project);
      assert.equal(resumed.ready, true, resumed.blockers.join(" "));
      assert.equal(resumed.operation?.sha, operation.sha);
      assert.equal(resumed.operation?.digest, operation.digest);
      const updated = await fixture.service().update(child, parent, fixture.project, approved);
      assert.equal(updated.sha, operation.sha); assert.equal(fixture.created, 1);
      const saved = await fixture.service().receiptFor(child.id);
      assert.equal(saved!.mode, "update"); assert.deepEqual(saved!.receipt, updated);
      assert.equal(fixture.calls.filter(call => call.args[0] === "commit-tree").length, 2, "one initial commit and one follow-up commit");
    } finally { await fixture.cleanup(); }
  });
}

test("sync reads GitHub thread resolution and refuses truncated feedback without replacing prior state", async () => {
  const fixture = await publicationFixture();
  try {
    const { approved } = await fixture.prepare(), contribution = await fixture.service().publish(fixture.run, fixture.project, approved);
    const graphql = (hasNextPage = false) => JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage }, nodes: [{ isResolved: true, isOutdated: false, comments: { pageInfo: { hasNextPage: false }, nodes: [{ databaseId: 123, body: "Already resolved", path: "value.mjs", line: 1, createdAt: "2026-11-16T00:00:00Z", author: { login: "maintainer" } }] } }] } } } } });
    let truncated = false;
    const service = new ContributionService(fixture.data, async (spec, options) => spec.args[1] === "graphql" ? { code: 0, stdout: graphql(truncated), output: "" } : fixture.runner(spec, options), () => "gh");
    contribution.status = await service.sync(contribution);
    assert.equal(contribution.status.feedback[0].resolved, true);
    assert.doesNotMatch(followUpTask(contribution, contribution.status), /Already resolved/);
    const previous = structuredClone(contribution.status); truncated = true;
    await assert.rejects(service.sync(contribution), /inspection limit/);
    assert.deepEqual(contribution.status, previous);
  } finally { await fixture.cleanup(); }
});

test("a pending follow-up preview refuses unrelated remote movement, changed candidate and corrupted approval identity", async () => {
  const { fixture, parent, child } = await followFixture();
  try {
    const preview = await fixture.service().previewUpdate(child, parent, fixture.project), input = { message: "Address uppercase values", policyDigest: preview.policy!.digest! };
    const operation = await fixture.service().prepareUpdate(child, parent, fixture.project, input), approved = { ...input, operationDigest: operation.digest! };
    fixture.faults.add("push-after"); await assert.rejects(fixture.service().update(child, parent, fixture.project, approved), /preserved/);
    assert.equal((await fixture.service().previewUpdate(child, parent, fixture.project)).ready, true);
    const changed = { ...child, candidateSha: "a".repeat(40), reviewedSha: "a".repeat(40), checks: child.checks.map(check => ({ ...check, commitSha: "a".repeat(40) })), integrity: { ...child.integrity!, candidateSha: "a".repeat(40) } };
    assert.match((await fixture.service().previewUpdate(changed, parent, fixture.project)).blockers.join(" "), /has moved on/);
    let pending = (await fixture.service().operationFor(child.id))!;
    pending.expiresAt = "2000-01-01T00:00:00Z"; pending.digest = operationDigest(pending); await fixture.journal.write(pending);
    await assert.rejects(fixture.service().update(child, parent, fixture.project, { ...input, operationDigest: pending.digest }), /expired/);
    assert.equal((await fixture.service().previewUpdate(child, parent, fixture.project)).ready, true, "an expired own-head operation still exposes preparation for fresh explicit approval");
    pending = await fixture.service().prepareUpdate(child, parent, fixture.project, input);
    assert.equal(pending.sha, operation.sha); assert.ok(Date.parse(pending.expiresAt) > Date.now()); assert.notEqual(pending.digest, approved.operationDigest);
    const refreshedApproval = { ...input, operationDigest: pending.digest! }, validDigest = pending.digest;
    pending.digest = "0".repeat(64); await fixture.journal.write(pending);
    assert.match((await fixture.service().previewUpdate(child, parent, fixture.project)).blockers.join(" "), /has moved on/);
    pending.digest = validDigest; await fixture.journal.write(pending);
    await fixture.git("--git-dir", fixture.remote, "update-ref", `refs/heads/${operation.branch}`, fixture.run.baseSha);
    assert.match((await fixture.service().previewUpdate(child, parent, fixture.project)).blockers.join(" "), /has moved on/);
    await assert.rejects(fixture.service().update(child, parent, fixture.project, refreshedApproval), /head moved/);
    assert.equal(await fixture.head(operation.branch), fixture.run.baseSha);
  } finally { await fixture.cleanup(); }
});

