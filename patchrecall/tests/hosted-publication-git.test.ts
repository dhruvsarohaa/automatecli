import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, mkdir, writeFile, readFile, chmod, lstat, symlink, rename, readdir } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { createExecutionState, grantExecutionLease, reduceExecutionEvent, protocolDigest, type ExecutionState, type AuthorizedArtifact, type CandidateEvidence } from "../server/protocol";
import { runnerCommitBytes, RUNNER_COMMIT_EVIDENCE_TYPE } from "../server/protocol/runner-commit";
import { buildJobTemplate } from "./fixtures/hosted-jobs";
import { assessPolicy } from "../server/contribution-policy";
import { CandidateObjectSource, runTrustedGit, type CandidateAuthority } from "../server/hosted/publication/candidate";
import { LocalBareGitTransport, type PublicationGitTransport } from "../server/hosted/publication/git-transport";
import { TrustedPublisher, type DraftPullProvider } from "../server/hosted/publication/publisher";
import { GitHubAppConnection, GitHubDraftPullProvider, GitHubHttpsGitTransport } from "../server/hosted/publication/github-app";
import { generateKeyPairSync } from "node:crypto";
import { startFakeGitHub } from "./fixtures/fake-github";
import { PublicationError, type PublicationClaim, type PublicationIntent, type PublicationObservation, type PublicationStage, type RepositoryGrant, type PublisherLedger } from "../server/hosted/publication/types";

const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const refusal = (code: string) => (error: unknown) => error instanceof PublicationError && error.code === code;
async function fixture(t: { after(fn: () => Promise<void>): void }, options: { head?: boolean; update?: boolean; startFromHead?: boolean; extraPath?: boolean; symlinkMode?: boolean; nestedHead?: boolean; repositoryId?: string; installationId?: string } = {}) {
  const repositoryIdValue = options.repositoryId ?? "repository";
  const root = await realpath(tmpdir()), directory = await mkdtemp(path.join(root, "automatecli-publisher-git-")), controlDirectory = path.join(directory, "control"), working = path.join(directory, "working"), sourceDirectory = path.join(directory, "objects.git"), remoteDirectory = path.join(directory, "remote.git");
  t.after(async () => { const resolved = await realpath(directory), relative = path.relative(root, resolved); if (!relative || relative.startsWith("..") || path.isAbsolute(relative) || !path.basename(resolved).startsWith("automatecli-publisher-git-")) throw Error("Unsafe disposable Git cleanup."); await rm(resolved, { recursive: true, force: true }); });
  const gitOptions = { controlDirectory, enabled: true };
  const run = async (args: string[], gitDir?: string) => { const result = await runTrustedGit(args, gitDir, gitOptions); assert.equal(result.code, 0, result.stderr); return result.stdout.trim(); };
  await run(["init", working]); await run(["-C", working, "config", "user.name", "Fixture Author"]); await run(["-C", working, "config", "user.email", "fixture@example.test"]);
  await mkdir(path.join(working, "src")); await writeFile(path.join(working, "src/index.ts"), "export const value = 1;\n"); await run(["-C", working, "add", "--", "src/index.ts"]); await run(["-C", working, "commit", "--no-gpg-sign", "-m", "fix: baseline"]);
  const baseSha = await run(["-C", working, "rev-parse", "HEAD"]), baseTree = await run(["-C", working, "rev-parse", "HEAD^{tree}"]);
  await writeFile(path.join(working, "src/index.ts"), "export const value = 2;\n"); await run(["-C", working, "add", "--", "src/index.ts"]); await run(["-C", working, "commit", "--no-gpg-sign", "-m", "fix: intermediate\n\nSigned-off-by: Fixture Author <fixture@example.test>"]); const middle = await run(["-C", working, "rev-parse", "HEAD"]);
  await writeFile(path.join(working, "src/index.ts"), "export const value = 3;\n"); await run(["-C", working, "add", "--", "src/index.ts"]);
  if (options.extraPath) { await writeFile(path.join(working, "outside.txt"), "Unapproved path."); await run(["-C", working, "add", "--", "outside.txt"]); }
  if (options.symlinkMode) { const blob = await run(["-C", working, "rev-parse", ":src/index.ts"]); await run(["-C", working, "update-index", "--cacheinfo", `120000,${blob},src/index.ts`]); }
  await run(["-C", working, "commit", "--no-gpg-sign", "-m", "fix: exact approved candidate\n\nSigned-off-by: Fixture Author <fixture@example.test>"]); const sha = await run(["-C", working, "rev-parse", "HEAD"]), treeHash = await run(["-C", working, "rev-parse", "HEAD^{tree}"]);
  await run(["init", "--bare", sourceDirectory]); await run(["init", "--bare", remoteDirectory]); await run(["-C", working, "push", "--no-verify", sourceDirectory, `${sha}:refs/heads/approved`]); await run(["-C", working, "push", "--no-verify", remoteDirectory, `${baseSha}:refs/heads/main`]);
  const expectedHead = options.head || options.update ? middle : null; if (expectedHead) await run(["-C", working, "push", "--no-verify", remoteDirectory, `${expectedHead}:refs/heads/repair`]);
  const template = buildJobTemplate({ tenantId: randomUUID(), workspaceId: randomUUID(), projectId: randomUUID() }), { job, authority } = template, scope = job.scope, now = new Date().toISOString();
  const policy = assessPolicy({ "CONTRIBUTING.md": "AI-assisted contributions are permitted." }); policy.digest = hash(Buffer.from("fixed fixture contribution policy")); policy.sourceSha = baseSha;
  const executionBase = options.startFromHead ? middle : baseSha;
  job.snapshot.baseSha = executionBase; job.snapshot.treeHash = options.startFromHead ? await run(["-C", working, "rev-parse", `${middle}^{tree}`]) : baseTree;
  job.policy.digest = policy.digest; authority.repositoryGrants = [{ id: "grant", repositoryId: repositoryIdValue, binding: scope }]; authority.jobDigest = protocolDigest(job);
  const lease = { id: randomUUID(), runnerId: job.assignment.runnerId, fencingToken: 1, issuedAt: now, expiresAt: new Date(Date.now() + 900000).toISOString() }, records: AuthorizedArtifact[] = [];
  const bytes = new Map<string, Buffer>();
  for (const role of ["diff", "check-log", "review-log", "integrity-report", "evidence"] as const) { const content = Buffer.from(`Synthetic ${role} evidence; no model was invoked.`), id = role; bytes.set(id, content); records.push({ descriptor: { id, objectKey: `fixture/${id}`, sha256: hash(content), bytes: content.length, role, mediaType: "text/plain" }, scope, status: "complete", origin: "runner", confirmedAt: now, runnerId: lease.runnerId, leaseId: lease.id, fencingToken: lease.fencingToken }); }
  let state = createExecutionState(job, authority); const context = (value: ExecutionState) => ({ jobAuthority: authority, stateRevision: value.revision, stateDigest: protocolDigest(value), currentLease: value.lease, now, artifacts: records });
  state = grantExecutionLease(state, lease, context(state));
  const apply = (payload: Record<string, unknown>) => { state = reduceExecutionEvent(state, { protocolVersion: 1, scope, runnerId: lease.runnerId, leaseId: lease.id, fencingToken: 1, sequence: state.lastSequence + 1, dedupId: randomUUID(), occurredAt: now, ...payload }, context(state)).state; };
  apply({ type: "started" }); apply({ type: "artifacts-committed", manifest: { protocolVersion: 1, scope, artifacts: records.map(record => record.descriptor) } });
  const evidence: CandidateEvidence = { protocolVersion: 1, policyVersion: 1, verificationVersion: 1, scope, candidate: { sha, baseSha: executionBase, treeHash }, policyDigest: job.policy.digest, checkPlanDigest: job.checkPlanDigest, modelRoute: job.settings.modelRoute, runtime: job.assignment, provenance: "customer-runner-reported", diffArtifactId: "diff", evidenceArtifactId: "evidence", checks: [{ command: job.settings.checkPlan.commands[0], candidateSha: sha, treeHash, state: "passed", exitCode: 0, outputExcerpt: "Fixture check receipt.", artifactId: "check-log", completedAt: now }], review: { reviewer: job.settings.reviewer, candidateSha: sha, treeHash, state: "passed", coverage: "complete", findings: [], artifactId: "review-log", completedAt: now }, integrity: { candidateSha: sha, baseSha: executionBase, treeHash, coverage: "complete", artifactId: "integrity-report", flags: [] } };
  apply({ type: "evidence-recorded", evidence }); apply({ type: "completed" }); assert.equal(state.verification.status, "verified");
  const headRef = options.nestedHead ? "feature/repair" : "repair";
  const target = { kind: "remote-pr" as const, repositoryId: repositoryIdValue, grantId: "grant", baseRef: "main", baseSha, headOwner: "owner", headRef, expectedHeadSha: expectedHead };
  const grant: RepositoryGrant = { id: "grant", tenantId: scope.tenantId, workspaceId: scope.workspaceId, projectId: scope.projectId, installationId: options.installationId ?? "installation", repositoryId: repositoryIdValue, headRepositoryId: repositoryIdValue, owner: "owner", name: "repository", private: false, revision: 1, status: "active", expiresAt: new Date(Date.now() + 3600000).toISOString(), snapshotDigest: "a".repeat(64), policy, snapshot: { installationId: options.installationId ?? "installation", accountId: "account", repositoryId: repositoryIdValue, headRepositoryId: repositoryIdValue, owner: "owner", name: "repository", private: false, thirdPartyFork: false, headProtected: false, permissions: { contents: "write", pullRequests: "write" }, baseRef: "main", baseSha, headOwner: "owner", headRef, headSha: expectedHead, policyFiles: {}, policyReadErrors: [], suspended: false, revoked: false } };
  const intent: PublicationIntent = { scope, jobId: randomUUID(), state, authority: structuredClone(authority), approval: { protocolVersion: 1, policyVersion: 1, verificationVersion: 1, scope, id: randomUUID(), userId: "owner", action: options.update ? "update-pr" : "draft-pr", candidate: evidence.candidate, evidenceDigest: protocolDigest(evidence), checkPlanDigest: job.checkPlanDigest, policyDigest: job.policy.digest, target, title: "Exact reviewed candidate", body: "Synthetic publication fixture. AI-assisted change; checks are fixture receipts.", issuedAt: now, expiresAt: new Date(Date.now() + 600000).toISOString() }, grant: structuredClone(grant), policy: structuredClone(policy), principal: { issuer: "https://identity.example.test", subject: "owner", sessionId: "session", expiresAt: new Date(Date.now() + 3600000).toISOString() }, ...(options.update ? { pullId: 1 } : {}) };
  let currentState = state;
  const authorityLoader = async (): Promise<CandidateAuthority> => { for (const record of records) if (hash(bytes.get(record.descriptor.id)!) !== record.descriptor.sha256) throw new PublicationError("approval_invalid"); return { state: currentState, authority, artifacts: records }; };
  const source = new CandidateObjectSource([{ scope, gitDir: sourceDirectory, qualification: "operator-local-bare" }], authorityLoader, gitOptions), transport = new LocalBareGitTransport([{ repositoryId: repositoryIdValue, headOwner: "owner", gitDir: remoteDirectory, qualification: "operator-local-bare" }], gitOptions);
  let stage: PublicationStage = "prepared", fence = 1, creates = 0, edits = 0, pushCount = 0; const observations: PublicationObservation[] = [];
  const claim = (): PublicationClaim => ({ operationId: "operation", leaseId: "publisher-lease", workerId: "publisher", fence, stage, observations: [...observations], expiresAt: new Date(Date.now() + 60000).toISOString(), intent });
  const ledger: PublisherLedger = { async assertCurrent(value) { if (value.fence !== fence || value.stage !== stage) throw new PublicationError("revision_conflict"); const observed = await transport.inspect(target); return { grant: { ...grant, snapshot: { ...grant.snapshot, baseSha: observed.baseSha, headSha: observed.headSha } }, policy }; }, async checkpoint(value, next, observation) { if (value.fence !== fence || value.stage !== stage) throw new PublicationError("revision_conflict"); stage = next; if (observation) observations.push(observation); }, async requireReconciliation(value) { if (value.fence === fence) stage = "reconciliation-required"; } };
  let pull: PublicationObservation["pull"] | undefined = options.update ? { id: 1, state: "open", draft: true, repositoryId: repositoryIdValue, headOwner: "owner", headRef: "repair", baseRef: "main", headSha: expectedHead!, title: "Original title", body: "Original body", url: "https://example.test/owner/repository/pull/1" } : undefined;
  const observe = async () => { const refs = await transport.inspect(target); return pull ? [{ ...refs, pull: { ...pull, headSha: refs.headSha! } }] : []; };
  const pulls: DraftPullProvider = { qualification: "local-fixture", inspect: observe, async createDraft(value) { creates++; pull = { id: 1, state: "open", draft: true, repositoryId: repositoryIdValue, headOwner: "owner", headRef: "repair", baseRef: "main", headSha: sha, title: value.approval.title, body: value.approval.body, url: "https://example.test/owner/repository/pull/1" }; return (await observe())[0]; }, async updateDraft(value, id) { edits++; assert.equal(id, pull?.id); pull = { ...pull!, title: value.approval.title, body: value.approval.body }; return (await observe())[0]; } };
  const counted: PublicationGitTransport = { inspect: transport.inspect.bind(transport), async pushExact(...args) { pushCount++; return transport.pushExact(...args); } };
  return { directory, controlDirectory, sourceDirectory, remoteDirectory, gitOptions, run, scope, baseSha, middle, sha, treeHash, source, transport, counted, intent, ledger, pulls, claim, records, bytes, get stage() { return stage; }, setStage(next: PublicationStage) { stage = next; }, nextFence() { fence++; }, counts: () => ({ creates, edits, pushes: pushCount }), setState(value: ExecutionState) { currentState = value; }, setPull(value: PublicationObservation["pull"]) { pull = value; }, getPull() { return pull; }, grant, policy };
}

test("approved exact native Git objects and candidate evidence stay immutable", async t => {
  const f = await fixture(t), verified = await f.source.verify(f.intent);
  assert.equal(verified.sha, f.sha); assert.equal(verified.treeHash, f.treeHash); assert.equal(verified.qualification, "operator-local-bare"); assert.equal(verified.executionProvenance, "customer-runner-reported");
  const result = await f.transport.pushExact(verified, f.intent.approval.target as never); assert.equal(result.headSha, f.sha); assert.equal(await f.run(["rev-parse", "repair^{tree}"], f.remoteDirectory), f.treeHash);
  await assert.rejects(f.transport.pushExact({ ...verified }, f.intent.approval.target as never), refusal("approval_invalid"));
});

test("runner handoff keeps a checksum-valid patch with the wrong tree in quarantine", async t => {
  const f = await fixture(t), state = structuredClone(f.intent.state);
  const commit = { version: 1 as const, authorDate: "1700000000 +0000", committerDate: "1700000000 +0000" };
  const evidence = state.evidence!;
  const raw = runnerCommitBytes(evidence.candidate, commit);
  const sha = createHash(f.sha.length === 40 ? "sha1" : "sha256").update(`commit ${raw.length}\0`).update(raw).digest("hex");
  evidence.candidate.sha = sha;
  evidence.review.candidateSha = sha;
  evidence.integrity.candidateSha = sha;
  for (const check of evidence.checks) check.candidateSha = sha;
  state.job.policy.sourceSharing = "approved-source";
  state.jobDigest = protocolDigest(state.job);
  const authority = { ...f.intent.authority, jobDigest: state.jobDigest };
  const originalPatch = `${await f.run(["diff", f.baseSha, f.sha, "--"], f.sourceDirectory)}\n`;
  const patchWithWrongTree = originalPatch.replace(/^index .*\r?\n/m, "").replace("+export const value = 3;", "+export const value = 4;");
  assert.notEqual(patchWithWrongTree, originalPatch);
  const registration = { binding: { tenantId: f.scope.tenantId, workspaceId: f.scope.workspaceId, projectId: f.scope.projectId },
    grantId: "grant", repositoryId: "repository", gitDir: f.remoteDirectory, qualification: "operator-local-base" as const };

  async function verify(patch: string) {
    const bytes = new Map([["diff", Buffer.from(patch)], ["evidence", Buffer.from(JSON.stringify({ evidence, commit }))]]);
    const records = f.records.map(record => {
      const content = bytes.get(record.descriptor.id);
      return content ? { ...record, descriptor: { ...record.descriptor, sha256: hash(content), bytes: content.length,
        mediaType: record.descriptor.id === "evidence" ? RUNNER_COMMIT_EVIDENCE_TYPE : "text/plain" } } : record;
    });
    const checked = { ...state, artifacts: records.map(record => record.descriptor) };
    const source = new CandidateObjectSource([registration], async () => ({ state: checked, authority, artifacts: records }),
      { ...f.gitOptions, async readArtifact(descriptor) { return bytes.get(descriptor.id)!; } });
    return source.verify({ ...f.intent, state: checked, authority, approval: { ...f.intent.approval, candidate: evidence.candidate, evidenceDigest: protocolDigest(evidence) } });
  }

  const before = await f.run(["count-objects", "-v"], f.remoteDirectory);
  await assert.rejects(verify(patchWithWrongTree), refusal("approval_invalid"));
  assert.equal(await f.run(["count-objects", "-v"], f.remoteDirectory), before);
  assert.deepEqual(await readdir(f.controlDirectory), ["empty-hooks"]);
  const result = await verify(originalPatch);
  assert.equal(result.sha, sha);
  assert.equal(await f.run(["rev-parse", `${sha}^{tree}`], f.remoteDirectory), f.treeHash);
  assert.equal(await f.run(["for-each-ref", "--format=%(refname)"], f.remoteDirectory), "refs/heads/main");
});

test("a feedback update can start at the confirmed draft head while fencing the upstream base", async t => {
  const f = await fixture(t, { update: true, startFromHead: true });
  const { target } = f.intent.approval;
  assert.equal(target.kind, "remote-pr");
  assert.equal(target.baseSha, f.baseSha);
  assert.equal(f.intent.approval.candidate.baseSha, f.middle);
  await assert.rejects(f.source.verify({ ...f.intent, approval: { ...f.intent.approval, target: { ...target, expectedHeadSha: f.baseSha } } }), refusal("approval_invalid"));
  const publisher = new TrustedPublisher(f.ledger, f.source, f.counted, f.pulls, { enabled: true });
  const result = await publisher.publish(f.claim());
  assert.equal(result.pull?.id, 1);
  assert.equal(result.baseSha, f.baseSha);
  assert.equal(result.headSha, f.sha);
  assert.deepEqual(f.counts(), { creates: 0, edits: 1, pushes: 1 });
  assert.equal(f.stage, "complete");
});
test("source substitution, corrupted objects and forged Verified labels cannot authorize publication", async t => {
  const f = await fixture(t);
  const wrong = new CandidateObjectSource([{ scope: { ...f.scope, tenantId: randomUUID() }, gitDir: f.sourceDirectory, qualification: "operator-local-bare" }], async () => ({ state: f.intent.state, authority: f.intent.authority, artifacts: f.records }), f.gitOptions);
  await assert.rejects(wrong.verify(f.intent), refusal("approval_invalid"));
  const fake = structuredClone(f.intent.state); fake.evidence!.checks[0].state = "failed"; fake.evidence!.checks[0].exitCode = 1; fake.verification.status = "verified"; f.setState(fake);
  const forged = { ...f.intent, state: fake, approval: { ...f.intent.approval, evidenceDigest: protocolDigest(fake.evidence) } };
  await assert.rejects(f.source.verify(forged), refusal("approval_invalid")); f.setState(f.intent.state);
  const object = path.join(f.sourceDirectory, "objects", f.sha.slice(0, 2), f.sha.slice(2)), saved = await readFile(object); await chmod(object, 0o600); await writeFile(object, "corrupt object");
  await assert.rejects(f.source.verify(f.intent), refusal("approval_invalid")); await writeFile(object, saved);
  f.bytes.set("review-log", Buffer.from("tampered confirmed bytes")); await assert.rejects(f.source.verify(f.intent), refusal("approval_invalid"));
});
test("old-SHA CAS rejects a head moved to an ancestor even though normal push would fast-forward", async t => {
  const f = await fixture(t, { head: true }), candidate = await f.source.verify(f.intent);
  const racing = new LocalBareGitTransport([{ repositoryId: "repository", headOwner: "owner", gitDir: f.remoteDirectory, qualification: "operator-local-bare" }], { ...f.gitOptions, async beforePush() { await f.run(["update-ref", "refs/heads/repair", f.baseSha, f.middle], f.remoteDirectory); } });
  await assert.rejects(racing.pushExact(candidate, f.intent.approval.target as never), refusal("revision_conflict"));
  assert.equal((await f.transport.inspect(f.intent.approval.target as never)).headSha, f.baseSha);
});
test("native base-ref movement after push intent requires reconciliation before draft delivery", async t => {
  const f = await fixture(t), racing = new LocalBareGitTransport([{ repositoryId: "repository", headOwner: "owner", gitDir: f.remoteDirectory, qualification: "operator-local-bare" }], { ...f.gitOptions, async beforePush() { await f.run(["-C", path.join(f.directory, "working"), "push", "--no-verify", f.remoteDirectory, `${f.middle}:refs/heads/main`]); } });
  let pushes = 0; const git: PublicationGitTransport = { inspect: f.transport.inspect.bind(f.transport), async pushExact(...args) { pushes++; return racing.pushExact(...args); } };
  await assert.rejects(new TrustedPublisher(f.ledger, f.source, git, f.pulls, { enabled: true }).publish(f.claim()), refusal("reconciliation_required"));
  const observed = await f.transport.inspect(f.intent.approval.target as never); assert.equal(observed.baseSha, f.middle); assert.equal(observed.headSha, f.sha); assert.equal(f.stage, "reconciliation-required"); assert.equal(pushes, 1); assert.equal(f.counts().creates, 0);
});
test("ambiguous native push reconciles an exact head without repeating the push", async t => {
  const f = await fixture(t); let pushes = 0; const git: PublicationGitTransport = { inspect: f.transport.inspect.bind(f.transport), async pushExact(...args) { pushes++; await f.transport.pushExact(...args); throw new PublicationError("provider_unavailable"); } };
  const publisher = new TrustedPublisher(f.ledger, f.source, git, f.pulls, { enabled: true }); await assert.rejects(publisher.publish(f.claim()), refusal("provider_unavailable")); assert.equal(f.stage, "reconciliation-required"); assert.equal((await f.transport.inspect(f.intent.approval.target as never)).headSha, f.sha);
  f.setStage("push-intent"); f.nextFence(); await publisher.publish(f.claim()); assert.equal(f.stage, "complete"); assert.equal(pushes, 1); assert.equal(f.counts().creates, 1);
});
test("native source and receive-pack canary hooks never execute", async t => {
  const f = await fixture(t), marker = path.join(f.directory, "UNTRUSTED_HOOK_RAN");
  for (const [root, name] of [[f.sourceDirectory, "pre-push"], [f.remoteDirectory, "pre-receive"]]) { const hook = path.join(root, "hooks", name); await writeFile(hook, `#!/bin/sh\necho ran > '${marker.replaceAll("\\", "/")}'\nexit 1\n`); await chmod(hook, 0o755); }
  const candidate = await f.source.verify(f.intent); await f.transport.pushExact(candidate, f.intent.approval.target as never); await assert.rejects(lstat(marker));
});
test("target ref and object-store junctions cannot redirect reads or publication writes", async t => {
  const f = await fixture(t, { nestedHead: true }), candidate = await f.source.verify(f.intent), outside = path.join(f.directory, "outside-ref-store"), heads = path.join(f.remoteDirectory, "refs/heads"), saved = path.join(f.remoteDirectory, "refs/saved-heads");
  await mkdir(outside); await rename(heads, saved); await symlink(saved, heads, process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(f.transport.inspect(f.intent.approval.target as never), refusal("approval_invalid")); await rm(heads); await rename(saved, heads);
  const nested = path.join(heads, "feature");
  const racing = new LocalBareGitTransport([{ repositoryId: "repository", headOwner: "owner", gitDir: f.remoteDirectory, qualification: "operator-local-bare" }], { ...f.gitOptions, async beforePush() { await symlink(outside, nested, process.platform === "win32" ? "junction" : "dir"); } });
  await assert.rejects(racing.pushExact(candidate, f.intent.approval.target as never), refusal("approval_invalid")); assert.deepEqual(await readdir(outside), []); await rm(nested);
  for (const relative of ["objects/info", "objects/pack"]) { const location = path.join(f.sourceDirectory, relative), original = `${location}-saved`; await rename(location, original); await symlink(original, location, process.platform === "win32" ? "junction" : "dir"); await assert.rejects(f.source.verify(f.intent), refusal("approval_invalid")); await rm(location); await rename(original, location); }
});
test("concurrent orchestrator calls make one exact push and one draft with durable stages", async t => {
  const f = await fixture(t), publisher = new TrustedPublisher(f.ledger, f.source, f.counted, f.pulls, { enabled: true }), claim = f.claim();
  const results = await Promise.all([publisher.publish(claim), publisher.publish(claim)]); assert.deepEqual(results[0], results[1]); assert.equal(f.stage, "complete"); assert.deepEqual(f.counts(), { pushes: 1, creates: 1, edits: 0 }); assert.equal(results[0].pull!.headSha, f.sha); assert.equal(results[0].pull!.body, f.intent.approval.body);
});
test("ambiguous create and temporarily absent PR observations never trigger another create", async t => {
  const f = await fixture(t), create = f.pulls.createDraft.bind(f.pulls); f.pulls.createDraft = async (...args) => { await create(...args); throw new PublicationError("provider_unavailable"); };
  const publisher = new TrustedPublisher(f.ledger, f.source, f.counted, f.pulls, { enabled: true }); await assert.rejects(publisher.publish(f.claim()), refusal("provider_unavailable")); assert.equal(f.stage, "reconciliation-required"); assert.equal(f.counts().creates, 1);
  f.setStage("pr-intent"); f.nextFence(); const inspect = f.pulls.inspect; f.pulls.inspect = async () => [];
  await assert.rejects(publisher.publish(f.claim()), refusal("reconciliation_required")); assert.equal(f.counts().creates, 1);
  f.pulls.inspect = inspect; f.setStage("pr-intent"); f.nextFence(); await publisher.publish(f.claim()); assert.equal(f.stage, "complete"); assert.equal(f.counts().creates, 1);
});
test("a stored push-intent with absent head never repeats a possibly active prior push", async t => {
  const f = await fixture(t); f.setStage("push-intent");
  await assert.rejects(new TrustedPublisher(f.ledger, f.source, f.counted, f.pulls, { enabled: true }).publish(f.claim()), refusal("reconciliation_required")); assert.deepEqual(f.counts(), { creates: 0, edits: 0, pushes: 0 });
});
test("closed/merged PRs refuse updates and reopened exact draft identity can be approved", async t => {
  const f = await fixture(t, { update: true });
  for (const state of ["closed", "merged"] as const) { f.setPull({ ...f.getPull()!, state }); f.setStage("prepared"); f.nextFence(); await assert.rejects(new TrustedPublisher(f.ledger, f.source, f.counted, f.pulls, { enabled: true }).publish(f.claim()), refusal("approval_invalid")); assert.equal(f.counts().pushes, 0); }
  f.setPull({ ...f.getPull()!, state: "open" }); f.setStage("prepared"); f.nextFence(); await new TrustedPublisher(f.ledger, f.source, f.counted, f.pulls, { enabled: true }).publish(f.claim()); assert.equal(f.stage, "complete"); assert.equal(f.counts().edits, 1);
});
test("revoked/protected grants, forks and invalid refs are refused before external effects", async t => {
  const f = await fixture(t), publisher = new TrustedPublisher(f.ledger, f.source, f.counted, f.pulls, { enabled: true });
  f.grant.snapshot.permissions.contents = "none"; await assert.rejects(publisher.publish(f.claim()), refusal("grant_revoked")); assert.equal(f.counts().pushes, 0);
  f.grant.snapshot.permissions.contents = "write"; f.setStage("prepared"); f.nextFence(); const fork = { ...f.intent, grant: { ...f.intent.grant, headRepositoryId: "other-repository" } }; await assert.rejects(f.source.verify(fork), refusal("access_denied"));
  await assert.rejects(f.transport.inspect({ ...f.intent.approval.target, headRef: "unsafe.lock" } as never), refusal("invalid_input"));
});
test("provider callbacks ignoring abort are bounded and default adapters remain disabled", { timeout: 10000 }, async t => {
  const f = await fixture(t), disabled = new TrustedPublisher(f.ledger, f.source, f.counted, f.pulls); await assert.rejects(disabled.publish(f.claim()), refusal("provider_unavailable"));
  f.pulls.inspect = async () => new Promise(() => {}); const claim = { ...f.claim(), expiresAt: new Date(Date.now() + 700).toISOString() };
  await assert.rejects(new TrustedPublisher(f.ledger, f.source, f.counted, f.pulls, { enabled: true }).publish(claim)); assert.equal(f.stage, "reconciliation-required"); assert.equal(f.counts().creates, 0);
});
test("operator-protected target branches reject exact fast-forward candidates before writing", async t => {
  const f = await fixture(t, { head: true }), target = f.intent.approval.target as Extract<PublicationIntent["approval"]["target"], { kind: "remote-pr" }>;
  const candidate = await f.source.verify(f.intent);
  const protectedTransport = new LocalBareGitTransport([{ repositoryId: target.repositoryId, headOwner: target.headOwner, gitDir: f.remoteDirectory, qualification: "operator-local-bare", protectedRefs: [target.headRef] }], f.gitOptions);
  await assert.rejects(protectedTransport.pushExact(candidate, target), refusal("access_denied"));
  assert.equal((await f.transport.inspect(target)).headSha, target.expectedHeadSha);
  (f.grant.snapshot as { headProtected: boolean }).headProtected = true;
  await assert.rejects(new TrustedPublisher(f.ledger, f.source, f.counted, f.pulls, { enabled: true }).publish(f.claim()), refusal("grant_revoked"));
  assert.equal(f.counts().pushes, 0); assert.equal(f.counts().creates, 0);
});
test("actual candidate path changes and symlink object modes cannot exceed execution scope", async t => {
  const outside = await fixture(t, { extraPath: true }); await assert.rejects(outside.source.verify(outside.intent), refusal("approval_invalid"));
  const link = await fixture(t, { symlinkMode: true }); await assert.rejects(link.source.verify(link.intent), refusal("approval_invalid"));
});


test("a live-mode publish pushes the exact candidate over HTTPS and opens one draft through the GitHub App", async t => {
  const f = await fixture(t, { repositoryId: "424242", installationId: "77" });
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const fake = await startFakeGitHub({ appId: "12345", publicKey: keys.publicKey,
    installation: { id: 77, accountId: 9001, permissions: { metadata: "read", contents: "write", pull_requests: "write" }, repositoryIds: [424242] },
    repositories: [{ id: 424242, owner: "owner", name: "repository", defaultBranch: "main", gitDir: f.remoteDirectory }] });
  t.after(() => fake.close());
  const connection = new GitHubAppConnection({ appId: "12345", privateKeyPem: keys.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    repositories: [{ installationId: "77", repositoryId: "424242", headRef: "repair" }] }, { apiBaseUrlForTests: fake.base, gitBaseUrlForTests: fake.base });
  const transport = new GitHubHttpsGitTransport(connection, { ...f.gitOptions, enabled: true }), pulls = new GitHubDraftPullProvider(connection);
  await assert.rejects(new TrustedPublisher(f.ledger, f.source, transport, pulls, { enabled: true }).publish(f.claim()), refusal("provider_unavailable"), "live providers need an explicit live flag");
  assert.equal(f.stage, "prepared");
  const result = await new TrustedPublisher(f.ledger, f.source, transport, pulls, { enabled: true, live: true }).publish(f.claim());
  assert.equal(result.pull?.id, 1);
  assert.equal(result.pull?.draft, true);
  assert.equal(result.headSha, f.sha);
  assert.equal(f.stage, "complete");
  assert.equal(await f.run(["rev-parse", "refs/heads/repair"], f.remoteDirectory), f.sha);
  assert.equal(fake.pulls.length, 1);
  assert.ok(fake.log.some(entry => entry.path.endsWith("/git-receive-pack") && entry.auth === "Basic"), "the push authenticated with the installation token");
  for (const entry of fake.log) assert.doesNotMatch(entry.path, /ghs_|x-access-token/);
});

test("the HTTPS transport refuses a moved branch, a missing token permission and an unauthenticated remote", async t => {
  const f = await fixture(t, { repositoryId: "424242", installationId: "77" });
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const permissions: Record<string, "read" | "write"> = { metadata: "read", contents: "write", pull_requests: "write" };
  const fake = await startFakeGitHub({ appId: "12345", publicKey: keys.publicKey, installation: { id: 77, accountId: 9001, permissions, repositoryIds: [424242] },
    repositories: [{ id: 424242, owner: "owner", name: "repository", defaultBranch: "main", gitDir: f.remoteDirectory }] });
  t.after(() => fake.close());
  const connection = () => new GitHubAppConnection({ appId: "12345", privateKeyPem: keys.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    repositories: [{ installationId: "77", repositoryId: "424242", headRef: "repair" }] }, { apiBaseUrlForTests: fake.base, gitBaseUrlForTests: fake.base });
  const verified = await f.source.verify(f.intent);
  await f.run(["push", "--no-verify", f.remoteDirectory, `${f.baseSha}:refs/heads/repair`], f.sourceDirectory);
  await assert.rejects(new GitHubHttpsGitTransport(connection(), { ...f.gitOptions, enabled: true }).pushExact(verified, f.intent.approval.target as never), refusal("revision_conflict"));
  await f.run(["update-ref", "-d", "refs/heads/repair"], f.remoteDirectory);
  permissions.contents = "read";
  await assert.rejects(new GitHubHttpsGitTransport(connection(), { ...f.gitOptions, enabled: true }).pushExact(await f.source.verify(f.intent), f.intent.approval.target as never), refusal("grant_revoked"));
  await assert.rejects(new GitHubHttpsGitTransport(connection(), { ...f.gitOptions, enabled: false }).inspect(f.intent.approval.target as never), refusal("provider_unavailable"), "the transport is off unless enabled");
  assert.equal(await f.run(["rev-parse", "--verify", "--quiet", "refs/heads/repair"], f.remoteDirectory).catch(() => ""), "");
});
