import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { ContributionService } from "../server/contribution";
import { operationDigest } from "../server/publication-journal";
import { publicationFixture } from "./fixtures/publication";

for (const point of ["commit-before", "commit-after", "save-prepared"]) {
  test(`preparation resumes the identical commit after ${point}`, async () => {
    const fixture = await publicationFixture();
    try {
      fixture.faults.add(point);
      await assert.rejects(fixture.prepare(), /Injected/);
      const intent = await fixture.service().operationFor(fixture.run.id);
      assert.ok(intent); assert.equal(fixture.created, 0);
      const { operation, approved } = await fixture.prepare();
      assert.equal(operation.id, intent.id); assert.equal(operation.createdAt, intent.createdAt);
      const commitCommands = fixture.calls.filter(call => call.args[0] === "commit-tree");
      assert.ok(commitCommands.length <= 2);
      if (commitCommands.length === 2) assert.deepEqual(commitCommands[0], commitCommands[1], "intent fixes every commit-tree input");
      await fixture.service().publish(fixture.run, fixture.project, approved);
      assert.equal(fixture.created, 1);
    } finally { await fixture.cleanup(); }
  });
}

for (const point of ["push-before", "push-after", "save-branch-confirmed", "pr-before", "pr-after", "save-pr-confirmed", "ref-after", "save-complete"]) {
  test(`delivery reconciles ${point} without a second commit or pull request`, async () => {
    const fixture = await publicationFixture();
    try {
      const { operation, approved } = await fixture.prepare(); fixture.faults.add(point);
      await assert.rejects(fixture.service().publish(fixture.run, fixture.project, approved), /preserved|Injected/);
      const failed = await fixture.service().operationFor(fixture.run.id);
      assert.equal(failed!.stage, "reconciliation-required"); assert.equal(failed!.sha, operation.sha);
      const result = await fixture.service().publish(fixture.run, fixture.project, approved);
      assert.equal(result.sha, operation.sha); assert.equal(fixture.created, 1); assert.equal(fixture.verifications, 1);
      assert.equal(fixture.calls.filter(call => call.args[0] === "commit-tree").length, 1);
      const reconstructed = await fixture.service().receiptFor(fixture.run.id);
      assert.equal(reconstructed!.mode, "publish"); assert.deepEqual(reconstructed!.receipt, result);
    } finally { await fixture.cleanup(); }
  });
}

test("changed messages replace local preparation and require a new exact-revision approval", async () => {
  const fixture = await publicationFixture();
  try {
    const first = await fixture.prepare(), second = await fixture.prepare("Use the approved final message");
    assert.notEqual(first.operation.id, second.operation.id); assert.notEqual(first.operation.sha, second.operation.sha); assert.notEqual(first.operation.digest, second.operation.digest);
    await assert.rejects(fixture.service().publish(fixture.run, fixture.project, first.approved), /exact operation digest/);
    const result = await fixture.service().publish(fixture.run, fixture.project, second.approved);
    assert.equal(result.sha, second.operation.sha); assert.equal(fixture.verifications, 2);
  } finally { await fixture.cleanup(); }
});

test("checks from the original candidate cannot qualify a reauthored commit", async () => {
  const fixture = await publicationFixture();
  try {
    const options = { verify: async () => structuredClone(fixture.run) };
    const bad = new ContributionService(fixture.data, fixture.runner, () => "gh", async () => {}, options);
    const preview = await bad.preview(fixture.run, fixture.project);
    await assert.rejects(bad.prepare(fixture.run, fixture.project, { title: "Fix value", body: "Approved text", policyDigest: preview.policy!.digest! }), /exact final publication commit/);
    assert.equal(fixture.created, 0); assert.equal(fixture.calls.filter(call => call.args.includes("push")).length, 0);
  } finally { await fixture.cleanup(); }
});

test("remote branch movement is refused even when the new head is an ancestor of the approved commit", async () => {
  const fixture = await publicationFixture();
  try {
    const { operation, approved } = await fixture.prepare();
    await fixture.git("push", fixture.remote, `${fixture.run.baseSha}:refs/heads/${operation.branch}`);
    await assert.rejects(fixture.service().publish(fixture.run, fixture.project, approved), /remote branch moved/);
    assert.equal(await fixture.head(operation.branch), fixture.run.baseSha); assert.equal(fixture.created, 0);
  } finally { await fixture.cleanup(); }
});

test("the trusted hook refuses a branch changed between reconciliation and Git advertisement", async () => {
  const fixture = await publicationFixture();
  try {
    const { operation, approved } = await fixture.prepare();
    const wrapped = new ContributionService(fixture.data, async (spec, options) => {
      if (spec.args.includes("push")) await fixture.git("push", fixture.remote, `${fixture.run.baseSha}:refs/heads/${operation.branch}`);
      return fixture.runner(spec, options);
    }, () => "gh", async () => {});
    await assert.rejects(wrapped.publish(fixture.run, fixture.project, approved), /remote branch moved after approval/);
    assert.equal(await fixture.head(operation.branch), fixture.run.baseSha); assert.equal(fixture.created, 0);
  } finally { await fixture.cleanup(); }
});

test("trusted hooks compare odd valid branch names literally without executing their contents", async () => {
  const fixture = await publicationFixture();
  try {
    const { operation, approved } = await fixture.prepare();
    const marker = path.join(fixture.repo, "publication-injection"), branch = "odd'$(touch${IFS}publication-injection)";
    await fixture.git("check-ref-format", `refs/heads/${branch}`);
    operation.branch = branch; operation.digest = operationDigest(operation); await fixture.journal.write(operation);
    await fixture.service().publish(fixture.run, fixture.project, { ...approved, operationDigest: operation.digest });
    assert.equal(await fixture.head(branch), operation.sha);
    await assert.rejects(readFile(marker), { code: "ENOENT" });
  } finally { await fixture.cleanup(); }
});

test("unknown operation versions and expired or wrong-account approvals preserve the journal and refuse delivery", async () => {
  const fixture = await publicationFixture();
  try {
    const { operation, approved } = await fixture.prepare(), file = path.join(fixture.data, "contributions", `${fixture.run.id}.operation.json`);
    fixture.login = "someone-else";
    await assert.rejects(fixture.service().publish(fixture.run, fixture.project, approved), /account changed/);
    fixture.login = "dhruv"; operation.expiresAt = "2000-01-01T00:00:00Z"; operation.digest = operationDigest(operation); await fixture.journal.write(operation);
    await assert.rejects(fixture.service().publish(fixture.run, fixture.project, { ...approved, operationDigest: operation.digest }), /expired/);
    const newer = JSON.stringify({ ...operation, version: 99 }); await writeFile(file, newer);
    await assert.rejects(fixture.service().operationFor(fixture.run.id), /unsupported version/);
    assert.equal(await readFile(file, "utf8"), newer); assert.equal(fixture.created, 0);
  } finally { await fixture.cleanup(); }
});

test("changed project target or upstream base invalidates an otherwise eligible prepared approval", async () => {
  const fixture = await publicationFixture();
  try {
    const { operation, approved } = await fixture.prepare();
    await assert.rejects(fixture.service().publish(fixture.run, { ...fixture.project, sourceUrl: "https://github.com/another/repository.git" }, approved), /target repository changed/);
    await fixture.git("push", fixture.remote, `${fixture.run.candidateSha}:refs/heads/main`);
    await assert.rejects(fixture.service().publish(fixture.run, fixture.project, approved), /Contributor policy changed|target base branch moved/);
    assert.equal(await fixture.head(operation.branch), null); assert.equal(fixture.created, 0);
  } finally { await fixture.cleanup(); }
});
