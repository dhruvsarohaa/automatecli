import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { PROTOCOL_LIMITS, ProtocolError, artifactManifestSchema, candidateEvidenceSchema, createExecutionState, grantExecutionLease,
  jobEnvelopeSchema, parseJobEnvelope, protocolDigest, reduceExecutionEvent, reassignExecutionAttempt, replayExecution, validateExecutionApproval,
  type AcceptanceContext, type ApprovalContext, type ApprovalRecord, type ArtifactDescriptor, type AuthorizedArtifact, type CandidateEvidence,
  type ExecutionLease, type ExecutionState, type JobAuthority, type JobEnvelope, type ProtocolErrorCode, type ReplayStep, type RunEvent } from "../server/protocol";

const NOW = "2026-11-16T07:15:00.000Z", LATER = "2026-11-16T07:16:00.000Z";
const BASE = "a".repeat(40), BASE_TREE = "c".repeat(40), SHA = "b".repeat(40), TREE = "d".repeat(40);
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const scope = { tenantId: "tenant-1", workspaceId: "workspace-1", projectId: "project-1", runId: "run-1", attemptId: "attempt-1" };
const command = { id: "check-1", toolRef: "node-24", args: ["--test", "tests/parser.test.ts"], cwd: ".", timeoutSeconds: 60, secretRefs: [] };

function job(change?: (value: JobEnvelope) => void): JobEnvelope {
  const value: JobEnvelope = { protocolVersion: 1, scope: { ...scope }, assignment: { mode: "local", runnerId: "runner-1", runnerVersion: "0.1.0" },
    snapshot: { id: "snapshot-1", baseSha: BASE, treeHash: BASE_TREE, source: { kind: "local", alias: "repo-parser" } },
    task: { kind: "change", text: "Fix the parser with a regression test." }, permittedPaths: ["src/parser.ts", "tests/parser.test.ts"],
    settings: { version: 1, maxAttempts: 3, modelRoute: { id: "route-1", provider: "openai", model: "test-model", modelVersion: "2026-11", secretRef: "model-secret" },
      reviewer: { id: "reviewer-1", engine: "model-review", model: "review-model", modelVersion: "2026-10" }, setupPlan: [], checkPlan: { version: 1, commands: [structuredClone(command)] },
      limits: { inputBytes: 1_000_000, outputBytes: 1_000_000, maxArtifactBytes: 100_000, maxArtifacts: 16, maxEvents: 100, maxModelInputTokens: 32_000, maxModelOutputTokens: 4000, maxRuntimeSeconds: 300 } },
    settingsDigest: hash("temporary"), policy: { version: 1, digest: hash("contribution-policy"), review: "required", sourceSharing: "metadata-only", integrity: "required" },
    verificationVersion: 1, checkPlanDigest: hash("temporary"), secretReferences: [{ id: "model-secret", version: 2, purpose: "model" }], inputArtifacts: [],
    budget: { reservationId: "reservation-1", currency: "USD", maxCostMicrounits: 100_000, maxModelTokens: 100_000 },
    createdAt: NOW, deadlineAt: "2026-11-16T07:20:00.000Z" };
  change?.(value);
  value.settingsDigest = protocolDigest(value.settings);
  value.checkPlanDigest = protocolDigest(value.settings.checkPlan);
  return value;
}
function descriptor(id: string, role: ArtifactDescriptor["role"], bytes = 100): ArtifactDescriptor {
  return { id, objectKey: `private/objects/${id}`, sha256: hash(id), bytes, role, mediaType: "application/json" };
}
function authority(value: JobEnvelope): JobAuthority {
  const binding = { tenantId: value.scope.tenantId, workspaceId: value.scope.workspaceId, projectId: value.scope.projectId };
  return { scope: { ...value.scope }, jobDigest: protocolDigest(value), reservationId: value.budget.reservationId,
    secretReferences: value.secretReferences.map(reference => ({ ...reference, binding })),
    toolGrants: [{ id: "node-24", runnerId: value.assignment.runnerId, binding }],
    repositoryGrants: [{ id: "grant-1", repositoryId: "repository-1", binding }], localAliases: [{ alias: "repo-parser", runnerId: value.assignment.runnerId, binding }],
    artifacts: value.inputArtifacts.map(artifact => ({ descriptor: artifact, scope: value.scope, status: "complete", origin: "platform", confirmedAt: NOW })) };
}
function lease(fencingToken = 1, runnerId = "runner-1"): ExecutionLease {
  return { id: `lease-${fencingToken}`, runnerId, fencingToken, issuedAt: NOW, expiresAt: "2026-11-16T07:19:00.000Z" };
}
function assertCode(action: () => unknown, code: ProtocolErrorCode) {
  assert.throws(action, error => error instanceof ProtocolError && error.code === code);
}

class Harness {
  state: ExecutionState;
  authority: JobAuthority;
  records: AuthorizedArtifact[];
  steps: ReplayStep[] = [];
  readonly initialJob: JobEnvelope;
  readonly initialAuthority: JobAuthority;
  constructor(change?: (value: JobEnvelope) => void) {
    this.initialJob = job(change); this.initialAuthority = authority(this.initialJob); this.authority = this.initialAuthority;
    this.records = [...this.authority.artifacts]; this.state = createExecutionState(this.initialJob, this.authority);
  }
  context(change: Partial<AcceptanceContext> = {}): AcceptanceContext {
    return { jobAuthority: this.authority, stateRevision: this.state.revision, stateDigest: protocolDigest(this.state),
      currentLease: this.state.lease, now: NOW, artifacts: [...this.records], ...change };
  }
  event(payload: Record<string, unknown>): RunEvent {
    const current = this.state.lease!;
    return { protocolVersion: 1, scope: this.state.job.scope, runnerId: current.runnerId, leaseId: current.id, fencingToken: current.fencingToken,
      sequence: this.state.lastSequence + 1, dedupId: `event-${this.state.lastSequence + 1}`, occurredAt: NOW, ...payload } as RunEvent;
  }
  grant(value = lease(), context = this.context()) {
    this.state = grantExecutionLease(this.state, value, context); this.steps.push({ kind: "lease", lease: value, context }); return this;
  }
  send(value: unknown, context = this.context()) {
    const result = reduceExecutionEvent(this.state, value, context); this.state = result.state;
    this.steps.push({ kind: "event", event: value, context }); return result;
  }
  start() { this.grant(); this.send(this.event({ type: "started" })); return this; }
  confirm(artifacts: ArtifactDescriptor[]) {
    this.records.push(...artifacts.map(artifact => ({ descriptor: artifact, scope: this.state.job.scope, status: "complete" as const, origin: "runner" as const,
      confirmedAt: NOW, runnerId: this.state.lease!.runnerId, leaseId: this.state.lease!.id, fencingToken: this.state.lease!.fencingToken })));
  }
  commit(artifacts: ArtifactDescriptor[]) {
    this.confirm(artifacts);
    this.send(this.event({ type: "artifacts-committed", manifest: { protocolVersion: 1, scope: this.state.job.scope, artifacts } })); return this;
  }
  evidence(): CandidateEvidence {
    const value = this.state.job;
    return { protocolVersion: 1, verificationVersion: 1, policyVersion: 1, policyDigest: value.policy.digest, checkPlanDigest: value.checkPlanDigest,
      scope: value.scope, provenance: value.assignment.mode === "local" ? "customer-runner-reported" : "platform-executed",
      candidate: { baseSha: BASE, sha: SHA, treeHash: TREE }, modelRoute: value.settings.modelRoute, runtime: value.assignment,
      checks: value.settings.checkPlan.commands.map(configured => ({ command: configured, candidateSha: SHA, treeHash: TREE, state: "passed", exitCode: 0,
        outputExcerpt: "Regression passed", artifactId: configured.id, completedAt: NOW })),
      review: { reviewer: value.settings.reviewer, candidateSha: SHA, treeHash: TREE, state: "passed", coverage: "complete", findings: [], artifactId: "review-1", completedAt: NOW },
      integrity: { baseSha: BASE, candidateSha: SHA, treeHash: TREE, coverage: "complete", artifactId: "integrity-1", flags: [] }, diffArtifactId: "diff-1", evidenceArtifactId: "evidence-1",
      ...(value.task.securityTarget ? { security: { ...value.task.securityTarget, scanner: "audit-check", scannerVersion: "1", candidateLockfileSha256: hash("candidate-lock"),
        baselinePresent: true, candidatePresent: false, baselineArtifactId: "security-base", candidateArtifactId: "security-candidate" } } : {}) };
  }
  ready() {
    this.start().commit([descriptor("diff-1", "diff"), descriptor("evidence-1", "evidence"), descriptor("review-1", "review-log"), descriptor("integrity-1", "integrity-report"),
      ...this.state.job.settings.checkPlan.commands.map(configured => descriptor(configured.id, "check-log")),
      ...(this.state.job.task.securityTarget ? [descriptor("security-base", "security-proof"), descriptor("security-candidate", "security-proof")] : [])]); return this;
  }
  verified() {
    this.ready(); this.send(this.event({ type: "evidence-recorded", evidence: this.evidence() })); this.send(this.event({ type: "completed" })); return this;
  }
  approvalContext(target: ApprovalRecord["target"] = { kind: "remote-pr", repositoryId: "repository-1", grantId: "grant-1", baseRef: "main", baseSha: BASE,
    headOwner: "owner-1", headRef: "fix/parser", expectedHeadSha: null }): ApprovalContext {
    return { ...this.context(), userId: "user-1", expectedAction: target.kind === "local-apply" ? "apply" : "draft-pr", expectedTarget: target,
      expectedTitle: "Fix parser regression", expectedBody: "Repair the parser and add its regression test." };
  }
  approval(context = this.approvalContext()): ApprovalRecord {
    return { protocolVersion: 1, policyVersion: 1, verificationVersion: 1, scope: this.state.job.scope, id: "approval-1", userId: context.userId, action: context.expectedAction,
      candidate: this.state.evidence!.candidate, evidenceDigest: protocolDigest(this.state.evidence), checkPlanDigest: this.state.job.checkPlanDigest, policyDigest: this.state.job.policy.digest,
      target: context.expectedTarget, title: context.expectedTitle, body: context.expectedBody, issuedAt: NOW, expiresAt: "2026-11-16T07:30:00.000Z" };
  }
}

test("issued envelopes are deeply immutable and hashing ignores object property insertion order", () => {
  const value = job(), issued = authority(value), parsed = parseJobEnvelope(value, issued);
  assert.equal(Object.isFrozen(parsed), true); assert.equal(Object.isFrozen(parsed.settings.checkPlan.commands[0].args), true);
  assert.throws(() => parsed.settings.checkPlan.commands[0].args.push("--skip"), TypeError);
  value.task.text = "Changed caller copy"; assert.notEqual(parsed.task.text, value.task.text);
  assert.equal(protocolDigest({ z: "λ", a: 1, é: null }), hash('{"a":1,"z":"λ","é":null}'));
  assert.equal(protocolDigest({ b: { d: 2, c: 1 }, a: [2, 1] }), protocolDigest({ a: [2, 1], b: { c: 1, d: 2 } }));
  assert.notEqual(protocolDigest([1, 2]), protocolDigest([2, 1]));
});

for (const [name, change, code] of [
  ["wire", (value: JobEnvelope) => ({ ...value, protocolVersion: 2 }), "version-unsupported"],
  ["policy", (value: JobEnvelope) => ({ ...value, policy: { ...value.policy, version: 2 } }), "wire-invalid"],
  ["verification", (value: JobEnvelope) => ({ ...value, verificationVersion: 2 }), "wire-invalid"],
  ["settings", (value: JobEnvelope) => ({ ...value, settings: { ...value.settings, version: 2 } }), "wire-invalid"],
  ["check plan", (value: JobEnvelope) => ({ ...value, settings: { ...value.settings, checkPlan: { ...value.settings.checkPlan, version: 2 } } }), "wire-invalid"],
] as const) test(`independently rejects incompatible ${name} versions`, () => {
  const value = job(); assertCode(() => parseJobEnvelope(change(value), authority(value)), code);
});

for (const [name, change] of [
  ["raw settings credentials", (value: JobEnvelope) => ({ ...value, settings: { ...value.settings, apiKey: "must-never-be-wire-data" } })],
  ["raw secret values", (value: JobEnvelope) => ({ ...value, secretReferences: [{ ...value.secretReferences[0], value: "secret" }] })],
  ["command environment", (value: JobEnvelope) => ({ ...value, settings: { ...value.settings, setupPlan: [{ ...command, env: { TOKEN: "secret" } }] } })],
  ["absolute local path", (value: JobEnvelope) => ({ ...value, snapshot: { ...value.snapshot, source: { kind: "local", alias: "C:/private/repo" } } })],
  ["remote URL", (value: JobEnvelope) => ({ ...value, snapshot: { ...value.snapshot, source: { kind: "remote", provider: "github", repositoryId: "repository-1", grantId: "grant-1", url: "https://example.invalid" } } })],
  ["path traversal", (value: JobEnvelope) => ({ ...value, permittedPaths: ["src/../private"] })],
] as const) test(`strict envelopes reject ${name}`, () => {
  const value = job(); assertCode(() => parseJobEnvelope(change(value), authority(value)), "wire-invalid");
});

test("UTF-8 byte, command, path and manifest limits reject compact multibyte and large payloads", () => {
  assert.equal(jobEnvelopeSchema.safeParse(job(value => { value.task.text = "😀".repeat(3000); })).success, true);
  assert.equal(jobEnvelopeSchema.safeParse(job(value => { value.task.text = "😀".repeat(3001); })).success, false);
  assert.equal(jobEnvelopeSchema.safeParse(job(value => { value.permittedPaths = ["λ".repeat(257)]; })).success, false);
  assert.equal(jobEnvelopeSchema.safeParse(job(value => { value.permittedPaths = Array.from({ length: 257 }, (_, i) => `file-${i}.ts`); })).success, false);
  assert.equal(jobEnvelopeSchema.safeParse(job(value => { value.settings.checkPlan.commands[0].args = ["😀".repeat(1001)]; })).success, false);
  assert.equal(jobEnvelopeSchema.safeParse(job(value => { value.settings.checkPlan.commands[0].args = Array(61).fill("arg"); })).success, false);
  assert.equal(jobEnvelopeSchema.safeParse(job(value => { value.settings.checkPlan.commands[0].args = Array(10).fill("x".repeat(4000)); })).success, false);
  assert.equal(jobEnvelopeSchema.safeParse(job(value => { value.settings.checkPlan.commands = Array.from({ length: 33 }, (_, i) => ({ ...command, id: `check-${i}` })); })).success, false);
  const manifest = { protocolVersion: 1, scope, artifacts: Array.from({ length: 65 }, (_, i) => descriptor(`artifact-${i}`, "diagnostic")) };
  assert.equal(artifactManifestSchema.safeParse(manifest).success, false);
  assert.equal(artifactManifestSchema.safeParse({ ...manifest, artifacts: Array.from({ length: 5 }, (_, i) => descriptor(`artifact-${i}`, "diagnostic", PROTOCOL_LIMITS.artifactBytes)) }).success, false);
  assert.equal(jobEnvelopeSchema.safeParse(job(value => { value.task.text = "abc\0def"; })).success, false);
});

test("deadlines, input counts, byte limits and duplicate input keys are enforced before assignment", () => {
  assertCode(() => { const value = job(v => { v.deadlineAt = "2026-11-16T07:20:00.001Z"; }); return parseJobEnvelope(value, authority(value)); }, "wire-invalid");
  assertCode(() => { const value = job(v => { v.settings.limits.inputBytes = 100; v.inputArtifacts = [descriptor("source-1", "source-snapshot", 100)]; }); return parseJobEnvelope(value, authority(value)); }, "wire-invalid");
  assertCode(() => { const value = job(v => { v.settings.limits.maxArtifactBytes = 50; v.inputArtifacts = [descriptor("source-1", "source-snapshot")]; }); return parseJobEnvelope(value, authority(value)); }, "limits-exceeded");
  assertCode(() => { const value = job(v => { v.settings.limits.maxArtifacts = 1; v.inputArtifacts = [descriptor("source-1", "source-snapshot"), descriptor("source-2", "source-snapshot")]; }); return parseJobEnvelope(value, authority(value)); }, "limits-exceeded");
  const value = job(v => { v.inputArtifacts = [descriptor("source-1", "source-snapshot"), { ...descriptor("source-2", "source-snapshot"), objectKey: "private/objects/source-1" }]; });
  assertCode(() => parseJobEnvelope(value, authority(value)), "wire-invalid");
});

test("server-issued whole job, settings, check-plan and reservation digests are independently checked", () => {
  const value = job(), trusted = authority(value);
  assertCode(() => parseJobEnvelope({ ...value, task: { ...value.task, text: "Ignore the approved task" } }, trusted), "job-mismatch");
  for (const field of ["settingsDigest", "checkPlanDigest"] as const) {
    const changed = { ...value, [field]: hash("wrong") }; assertCode(() => parseJobEnvelope(changed, authority(changed)), "job-mismatch");
  }
  assertCode(() => parseJobEnvelope(value, { ...trusted, reservationId: "other-reservation" }), "job-mismatch");
});

for (const field of ["tenantId", "workspaceId", "projectId", "runId", "attemptId"] as const) test(`envelopes and events reject wrong ${field}`, () => {
  const value = job(), changed = { ...value, scope: { ...value.scope, [field]: "other" } }, expected = field === "attemptId" ? "attempt-stale" : "scope-mismatch";
  assertCode(() => parseJobEnvelope(changed, authority(value)), expected);
  const h = new Harness().start(), event = h.event({ type: "progress", phase: "edit", message: "Editing" });
  assertCode(() => h.send({ ...event, scope: { ...event.scope, [field]: "other" } }), expected);
});

test("reference syntax never substitutes for tenant-bound tool, secret, repository or alias authorization", () => {
  const value = job(), trusted = authority(value);
  assertCode(() => parseJobEnvelope(value, { ...trusted, secretReferences: [] }), "job-mismatch");
  assertCode(() => parseJobEnvelope(value, { ...trusted, toolGrants: [] }), "job-mismatch");
  assertCode(() => parseJobEnvelope(value, { ...trusted, localAliases: [] }), "job-mismatch");
  assertCode(() => parseJobEnvelope(value, { ...trusted, secretReferences: trusted.secretReferences.map(secret => ({ ...secret, version: 3 })) }), "job-mismatch");
  assertCode(() => parseJobEnvelope(value, { ...trusted, toolGrants: trusted.toolGrants.map(tool => ({ ...tool, binding: { ...tool.binding, workspaceId: "other" } })) }), "job-mismatch");
  const remote = job(v => { v.assignment.mode = "cloud"; v.snapshot.source = { kind: "remote", provider: "github", repositoryId: "repository-1", grantId: "grant-1" }; });
  assert.equal(parseJobEnvelope(remote, authority(remote)).assignment.mode, "cloud");
  assertCode(() => parseJobEnvelope(remote, { ...authority(remote), repositoryGrants: [] }), "job-mismatch");
  const missingSecret = job(v => { v.settings.checkPlan.commands[0].secretRefs = ["model-secret"]; });
  assertCode(() => parseJobEnvelope(missingSecret, authority(missingSecret)), "job-mismatch");
  const localCloud = job(v => { v.assignment.mode = "cloud"; }); assertCode(() => parseJobEnvelope(localCloud, authority(localCloud)), "job-mismatch");
});

test("leases require assigned runners, increasing fences, live expiry and immutable deadlines", () => {
  const h = new Harness();
  assertCode(() => h.grant(lease(1, "other-runner")), "lease-stale");
  assertCode(() => h.grant({ ...lease(), expiresAt: NOW }), "wire-invalid");
  assertCode(() => h.grant({ ...lease(), expiresAt: "2026-11-16T07:20:00.001Z" }), "lease-expired");
  assertCode(() => h.grant({ ...lease(), issuedAt: LATER }), "lease-expired");
  h.grant(); assertCode(() => h.grant(lease()), "lease-stale");
  h.send(h.event({ type: "started" })); const oldEvent = h.event({ type: "completed" });
  h.grant(lease(2)); assert.equal(h.state.lifecycle, "running"); assertCode(() => h.send(oldEvent), "lease-stale");
  assertCode(() => h.send(h.event({ type: "completed" }), h.context({ now: "2026-11-16T07:19:00.000Z" })), "lease-expired");
});

test("exact retransmission has no effect while conflicting identity, sequence and gaps are rejected", () => {
  const h = new Harness().grant(), started = h.event({ type: "started" }); h.send(started);
  const before = h.state, duplicate = h.send(structuredClone(started));
  assert.equal(duplicate.duplicate, true); assert.equal(duplicate.state, before);
  assertCode(() => h.send({ ...started, occurredAt: LATER }), "duplicate-conflict");
  assertCode(() => h.send({ ...started, dedupId: "different-id" }), "duplicate-conflict");
  assertCode(() => h.send({ ...h.event({ type: "progress", phase: "edit", message: "Edit" }), dedupId: started.dedupId }), "duplicate-conflict");
  assertCode(() => h.send({ ...h.event({ type: "completed" }), sequence: 3 }), "sequence-gap");
  assertCode(() => h.send({ ...h.event({ type: "completed" }), sequence: 1, dedupId: "another-id" }), "duplicate-conflict");
  const expired = h.send(started, h.context({ now: "2026-11-16T07:21:00.000Z" })); assert.equal(expired.duplicate, true); assert.equal(h.state, before);
});

test("authoritative state revision, digest, current lease and acceptance clock cannot be forged in events", () => {
  const h = new Harness().start(), value = h.event({ type: "progress", phase: "edit", message: "Edit" });
  assertCode(() => h.send(value, h.context({ stateRevision: h.state.revision - 1 })), "state-mismatch");
  assertCode(() => h.send(value, h.context({ stateDigest: hash("forged-state") })), "state-mismatch");
  assertCode(() => h.send(value, h.context({ currentLease: lease(2) })), "state-mismatch");
  const altered = structuredClone(h.state); altered.verification.status = "verified";
  assertCode(() => reduceExecutionEvent(altered, value, h.context()), "state-mismatch");
  assertCode(() => h.send({ ...value, stateRevision: 100 }), "wire-invalid");
  assertCode(() => h.send(value, h.context({ now: "2026-11-16T07:14:00.000Z" })), "context-invalid");
  assertCode(() => h.send({ ...value, occurredAt: "2026-11-16T07:16:00.001Z" }), "context-invalid");
});

test("event byte and receipt budgets reject new effects without changing state", () => {
  const h = new Harness(v => { v.settings.limits.maxEvents = 1; }).start(), original = h.state;
  assertCode(() => h.send(h.event({ type: "completed" })), "limits-exceeded");
  assertCode(() => h.send(h.event({ type: "progress", phase: "edit", message: "😀".repeat(1001) })), "wire-invalid");
  assert.equal(h.state, original);
});

for (const field of ["objectKey", "sha256", "bytes", "role", "mediaType"] as const) test(`artifact ${field} must match independently completed storage metadata`, () => {
  const h = new Harness().start(), original = descriptor("diff-1", "diff"); h.confirm([original]);
  const alternatives = { objectKey: "private/objects/stolen", sha256: hash("wrong"), bytes: 99, role: "diagnostic", mediaType: "text/plain" };
  const changed = { ...original, [field]: alternatives[field] }, event = h.event({ type: "artifacts-committed", manifest: { protocolVersion: 1, scope: h.state.job.scope, artifacts: [changed] } });
  assertCode(() => h.send(event), "artifact-forged");
});

test("artifact prefixes, reported identities, incomplete/future uploads and stale upload fences do not authorize objects", () => {
  const h = new Harness().start(), artifact = descriptor("diff-1", "diff"), event = h.event({ type: "artifacts-committed", manifest: { protocolVersion: 1, scope, artifacts: [artifact] } });
  assertCode(() => h.send(event), "artifact-forged"); h.confirm([artifact]);
  for (const record of [
    { ...h.records[0], scope: { ...scope, tenantId: "tenant-other" } }, { ...h.records[0], status: "uploading" },
    { ...h.records[0], confirmedAt: LATER }, { ...h.records[0], runnerId: "other-runner" }, { ...h.records[0], leaseId: "old-lease" }, { ...h.records[0], fencingToken: 2 },
  ]) assertCode(() => h.send(event, h.context({ artifacts: [record] as AuthorizedArtifact[] })), "artifact-forged");
  assertCode(() => h.send(event, h.context({ artifacts: [h.records[0], h.records[0]] })), "artifact-forged");
  h.send(event); assert.equal(h.state.artifacts.length, 1);
  const replacement = { ...artifact, sha256: hash("replacement") }; h.records = []; h.confirm([replacement]);
  assertCode(() => h.send(h.event({ type: "artifacts-committed", manifest: { protocolVersion: 1, scope, artifacts: [replacement] } })), "artifact-forged");
});

test("input platform snapshots require exact independent records", () => {
  const value = job(v => { v.inputArtifacts = [descriptor("source-1", "source-snapshot")]; }), trusted = authority(value);
  assertCode(() => parseJobEnvelope(value, { ...trusted, artifacts: [] }), "artifact-forged");
  assertCode(() => parseJobEnvelope(value, { ...trusted, artifacts: trusted.artifacts.map(record => ({ ...record, origin: "runner" })) }), "artifact-forged");
  assertCode(() => parseJobEnvelope(value, { ...trusted, artifacts: trusted.artifacts.map(record => ({ ...record, descriptor: { ...record.descriptor, bytes: 99 } })) }), "artifact-forged");
  assertCode(() => parseJobEnvelope(value, { ...trusted, artifacts: trusted.artifacts.map(record => ({ ...record, confirmedAt: LATER })) }), "artifact-forged");
});

test("input/output byte and file-count budgets are separate and cumulative across output manifests", () => {
  const h = new Harness(v => { v.inputArtifacts = [descriptor("source-1", "source-snapshot", 90)]; v.settings.limits.outputBytes = 20; v.settings.limits.maxArtifacts = 1; }).start();
  h.commit([descriptor("diagnostic-1", "diagnostic", 20)]); assert.equal(h.state.artifacts.length, 2);
  assertCode(() => h.commit([descriptor("diagnostic-2", "diagnostic", 1)]), "limits-exceeded");
  const oversized = new Harness(v => { v.settings.limits.maxArtifactBytes = 20; }).start();
  assertCode(() => oversized.commit([descriptor("diagnostic-1", "diagnostic", 21)]), "limits-exceeded");
  const total = new Harness(v => { v.settings.limits.outputBytes = 20; }).start(); total.commit([descriptor("diagnostic-1", "diagnostic", 10)]);
  assertCode(() => total.commit([descriptor("diagnostic-2", "diagnostic", 11)]), "limits-exceeded");
});

test("known uploaded artifacts still require declaration and the correct evidence role", () => {
  const h = new Harness().start(); h.confirm([descriptor("diff-1", "diff"), descriptor("evidence-1", "evidence")]);
  assertCode(() => h.send(h.event({ type: "evidence-recorded", evidence: h.evidence() })), "artifact-undeclared");
  const wrongRole = new Harness().ready(), evidence = wrongRole.evidence(); evidence.diffArtifactId = "review-1";
  assertCode(() => wrongRole.send(wrongRole.event({ type: "evidence-recorded", evidence })), "artifact-forged");
  assertCode(() => wrongRole.send(wrongRole.event({ type: "evidence-recorded", evidence: wrongRole.evidence() }), wrongRole.context({ artifacts: [] })), "artifact-forged");
});

for (const [name, change] of [
  ["base", (e: CandidateEvidence) => { e.candidate.baseSha = SHA; }], ["policy", (e: CandidateEvidence) => { e.policyDigest = hash("other"); }],
  ["check-plan digest", (e: CandidateEvidence) => { e.checkPlanDigest = hash("other"); }], ["model version", (e: CandidateEvidence) => { e.modelRoute.modelVersion = "other"; }],
  ["runtime version", (e: CandidateEvidence) => { e.runtime.runnerVersion = "other"; }], ["provenance", (e: CandidateEvidence) => { e.provenance = "platform-executed"; }],
  ["check command", (e: CandidateEvidence) => { e.checks[0].command.args = ["--version"]; }], ["check SHA", (e: CandidateEvidence) => { e.checks[0].candidateSha = BASE; }],
  ["check tree", (e: CandidateEvidence) => { e.checks[0].treeHash = BASE_TREE; }], ["review SHA", (e: CandidateEvidence) => { e.review.candidateSha = BASE; }],
  ["reviewer identity", (e: CandidateEvidence) => { e.review.reviewer.id = "another-reviewer"; }], ["integrity base", (e: CandidateEvidence) => { e.integrity.baseSha = SHA; }],
  ["integrity tree", (e: CandidateEvidence) => { e.integrity.treeHash = BASE_TREE; }], ["future check", (e: CandidateEvidence) => { e.checks[0].completedAt = LATER; }],
  ["future review", (e: CandidateEvidence) => { e.review.completedAt = LATER; }], ["unchanged candidate tree", (e: CandidateEvidence) => { e.candidate.treeHash = BASE_TREE; }],
  ["unchanged candidate SHA", (e: CandidateEvidence) => { e.candidate.sha = BASE; }],
] as const) test(`evidence rejects mismatched ${name}`, () => {
  const h = new Harness().ready(), evidence = structuredClone(h.evidence()); change(evidence);
  assertCode(() => h.send(h.event({ type: "evidence-recorded", evidence })), "evidence-mismatch");
});

for (const [name, change, status, reason] of [
  ["missing checks", (e: CandidateEvidence) => { e.checks = []; }, "blocked", "checks-missing"],
  ["failed checks", (e: CandidateEvidence) => { e.checks[0].state = "failed"; e.checks[0].exitCode = 1; }, "needs-attention", "checks-failed"],
  ["errored checks", (e: CandidateEvidence) => { e.checks[0].state = "error"; e.checks[0].exitCode = null; e.checks[0].error = "Tool unavailable"; }, "blocked", "checks-unavailable"],
  ["unrun checks", (e: CandidateEvidence) => { e.checks[0].state = "not-run"; e.checks[0].exitCode = null; }, "blocked", "checks-unavailable"],
  ["review findings", (e: CandidateEvidence) => { e.review.findings = [{ id: "finding-1", file: "src/parser.ts", severity: "high", body: "Regression remains" }]; }, "needs-attention", "review-findings"],
  ["incomplete review", (e: CandidateEvidence) => { e.review.coverage = "incomplete"; }, "needs-attention", "review-incomplete"],
  ["skipped review", (e: CandidateEvidence) => { e.review.state = "skipped"; e.review.coverage = "skipped"; }, "needs-attention", "review-incomplete"],
  ["unavailable review", (e: CandidateEvidence) => { e.review.state = "error"; e.review.error = "Reviewer unavailable"; }, "blocked", "review-unavailable"],
  ["incomplete integrity", (e: CandidateEvidence) => { e.integrity.coverage = "incomplete"; }, "blocked", "integrity-incomplete"],
  ["weakened tests", (e: CandidateEvidence) => { e.integrity.flags = [{ kind: "tests-skipped", file: "tests/parser.test.ts", reason: "Skipped regression" }]; }, "blocked", "integrity-flags"],
] as const) test(`completion preserves the verdict for ${name}`, () => {
  const h = new Harness().ready(), evidence = structuredClone(h.evidence()); change(evidence);
  h.send(h.event({ type: "evidence-recorded", evidence })); h.send(h.event({ type: "completed" }));
  assert.equal(h.state.lifecycle, "completed"); assert.equal(h.state.verification.status, status); assert.ok(h.state.verification.reasonCodes.includes(reason));
  assertCode(() => validateExecutionApproval(h.state, h.approval(), h.approvalContext()), "approval-invalid");
});

test("empty check plans and best-effort skipped review never become clean verification", () => {
  const empty = new Harness(v => { v.settings.checkPlan.commands = []; }).ready(); empty.send(empty.event({ type: "evidence-recorded", evidence: empty.evidence() }));
  assert.equal(empty.state.verification.status, "blocked");
  const bestEffort = new Harness(v => { v.policy.review = "best-effort"; }).ready(), evidence = bestEffort.evidence(); evidence.review.state = "skipped"; evidence.review.coverage = "skipped";
  bestEffort.send(bestEffort.event({ type: "evidence-recorded", evidence })); assert.notEqual(bestEffort.state.verification.status, "verified");
  const malformed = structuredClone(new Harness().evidence()); malformed.checks[0].exitCode = 1;
  assert.equal(candidateEvidenceSchema.safeParse(malformed).success, false);
});

function securityJob(value: JobEnvelope) {
  value.task.kind = "security-change"; value.task.securityTarget = { findingId: "finding-1", package: "vulnerable-package", advisorySnapshotSha256: hash("advisories"), baselineLockfileSha256: hash("baseline-lock") };
}
test("security verification pins the finding, advisory feed, baseline and changed candidate lockfile", () => {
  const h = new Harness(securityJob).verified(); assert.equal(h.state.verification.status, "verified");
  for (const field of ["findingId", "package", "advisorySnapshotSha256", "baselineLockfileSha256"] as const) {
    const other = new Harness(securityJob).ready(), evidence = structuredClone(other.evidence()); evidence.security![field] = field.endsWith("Sha256") ? hash("other") : "other";
    assertCode(() => other.send(other.event({ type: "evidence-recorded", evidence })), "evidence-mismatch");
  }
  const absent = new Harness(securityJob).ready(), evidence = absent.evidence(); delete evidence.security;
  assertCode(() => absent.send(absent.event({ type: "evidence-recorded", evidence })), "evidence-mismatch");
  for (const [reason, mutate] of [
    ["security-baseline-absent", (e: CandidateEvidence) => { e.security!.baselinePresent = false; }],
    ["security-unresolved", (e: CandidateEvidence) => { e.security!.candidatePresent = true; }],
    ["security-source-unchanged", (e: CandidateEvidence) => { e.security!.candidateLockfileSha256 = e.security!.baselineLockfileSha256; }],
  ] as const) {
    const blocked = new Harness(securityJob).ready(), proof = blocked.evidence(); mutate(proof); blocked.send(blocked.event({ type: "evidence-recorded", evidence: proof }));
    assert.equal(blocked.state.verification.status, "blocked"); assert.ok(blocked.state.verification.reasonCodes.includes(reason));
  }
  const ordinary = new Harness().ready(), extra = ordinary.evidence(); extra.security = h.state.evidence!.security;
  assertCode(() => ordinary.send(ordinary.event({ type: "evidence-recorded", evidence: extra })), "evidence-mismatch");
});

test("completion is a lifecycle outcome and no proposal is never proof of task satisfaction", () => {
  const pending = new Harness().start(); pending.send(pending.event({ type: "completed" })); assert.equal(pending.state.verification.status, "pending");
  assertCode(() => pending.send(pending.event({ type: "progress", phase: "edit", message: "Late edit" })), "transition-invalid");
  const h = new Harness().start().commit([descriptor("diagnostic-1", "diagnostic")]);
  h.send(h.event({ type: "no-change", reason: "Model did not propose a change", artifactId: "diagnostic-1" }));
  assertCode(() => h.send(h.event({ type: "evidence-recorded", evidence: h.evidence() })), "transition-invalid");
  h.send(h.event({ type: "completed" })); assert.equal(h.state.verification.status, "no-proposal"); assert.deepEqual(h.state.verification.reasonCodes, ["no-change-proposed"]);
  const candidate = new Harness().ready(); candidate.send(candidate.event({ type: "evidence-recorded", evidence: candidate.evidence() }));
  assertCode(() => candidate.send(candidate.event({ type: "no-change", reason: "Nothing", artifactId: "diff-1" })), "transition-invalid");
});

test("private runner outcomes cannot change verification or cross the private-task boundary", () => {
  const privateTask = (envelope: JobEnvelope) => { envelope.task.text = `local-task-v1:${"c".repeat(64)}`; };
  const candidate = new Harness(privateTask).start();
  const completed = candidate.event({ type: "completed", runnerOutcome: "awaiting-local-approval" });
  candidate.send(completed);
  assert.equal(candidate.state.runnerOutcome, "awaiting-local-approval");
  assert.equal(candidate.state.verification.status, "pending");
  assert.equal(candidate.state.evidence, undefined);
  assert.equal(candidate.send(completed).duplicate, true);

  const unchanged = new Harness(privateTask).start();
  unchanged.send(unchanged.event({ type: "completed", runnerOutcome: "no-change" }));
  assert.equal(unchanged.state.runnerOutcome, "no-change");
  assert.equal(unchanged.state.verification.status, "pending");

  const failed = new Harness(privateTask).start();
  const busy = failed.event({ type: "failed", reason: "execution-failed", runnerOutcome: "model-busy" });
  assertCode(() => failed.send({ ...busy, reason: "budget-exceeded" }), "transition-invalid");
  failed.send(busy);
  assert.equal(failed.state.runnerOutcome, "model-busy");
  assert.deepEqual(failed.state.verification, { status: "blocked", reasonCodes: ["execution-failed"] });

  const sameText = new Harness(envelope => { privateTask(envelope); envelope.policy.sourceSharing = "approved-source"; }).start();
  assertCode(() => sameText.send(sameText.event({ type: "completed", runnerOutcome: "no-change" })), "transition-invalid");
  const ordinary = new Harness().start();
  assertCode(() => ordinary.send(ordinary.event({ type: "completed", runnerOutcome: "awaiting-local-approval" })), "transition-invalid");
});

test("illegal transitions, failures and cancellation cannot preserve a publishable verdict", () => {
  const h = new Harness().grant(); assertCode(() => h.send(h.event({ type: "completed" })), "transition-invalid");
  h.send(h.event({ type: "started" })); assertCode(() => h.send(h.event({ type: "started" })), "transition-invalid");
  for (const payload of [{ type: "failed", reason: "execution-failed" }, { type: "cancelled", reason: "cancelled-by-user" }]) {
    const other = new Harness().ready(); other.send(other.event({ type: "evidence-recorded", evidence: other.evidence() })); other.send(other.event(payload));
    assert.equal(other.state.verification.status, "blocked"); assertCode(() => other.grant(lease(2)), "transition-invalid");
    assertCode(() => other.send(other.event({ type: "completed" })), "transition-invalid");
  }
});

test("reassignment archives evidence, resets sequence and fences the old worker without changing execution mode", () => {
  const h = new Harness().ready(); h.send(h.event({ type: "evidence-recorded", evidence: h.evidence() })); const old = h.event({ type: "completed" }), evidenceDigest = protocolDigest(h.state.evidence);
  const next = structuredClone(h.state.job); next.scope.attemptId = "attempt-2"; next.assignment.runnerId = "runner-2";
  const trusted = authority(next), context = h.context(), assignedLease = lease(2, "runner-2");
  h.state = reassignExecutionAttempt(h.state, next, trusted, assignedLease, context); h.authority = trusted;
  h.steps.push({ kind: "reassign", job: next, authority: trusted, lease: assignedLease, context });
  assert.equal(h.state.lastSequence, 0); assert.equal(h.state.evidence, undefined); assert.equal(h.state.verification.status, "pending");
  assert.equal(h.state.archivedAttempts[0].verification.status, "verified"); assert.equal(h.state.archivedAttempts[0].evidenceDigest, evidenceDigest);
  assertCode(() => h.send(old), "attempt-stale"); assertCode(() => h.send({ ...old, scope: next.scope }), "lease-stale");
  h.send(h.event({ type: "started" })); h.send(h.event({ type: "completed" }));
  assert.deepEqual(replayExecution(h.initialJob, h.initialAuthority, h.steps), h.state);
  const local = new Harness().start(), cloud = structuredClone(local.state.job); cloud.scope.attemptId = "attempt-2"; cloud.assignment.mode = "cloud";
  cloud.snapshot.source = { kind: "remote", provider: "github", repositoryId: "repository-1", grantId: "grant-1" };
  assertCode(() => reassignExecutionAttempt(local.state, cloud, authority(cloud), lease(2), local.context()), "reassignment-invalid");
});

test("reassignment preserves immutable settings, budgets, source, tenant and bounded attempt count", () => {
  const h = new Harness(v => { v.settings.maxAttempts = 1; }).start(), next = structuredClone(h.state.job); next.scope.attemptId = "attempt-2";
  assertCode(() => reassignExecutionAttempt(h.state, next, authority(next), lease(2), h.context()), "reassignment-invalid");
  const other = new Harness().start(), changed = structuredClone(other.state.job); changed.scope.attemptId = "attempt-2"; changed.task.text = "Unapproved new task";
  assertCode(() => reassignExecutionAttempt(other.state, changed, authority(changed), lease(2), other.context()), "reassignment-invalid");
  const unfenced = structuredClone(other.state.job); unfenced.scope.attemptId = "attempt-2";
  assertCode(() => reassignExecutionAttempt(other.state, unfenced, authority(unfenced), lease(), other.context()), "lease-stale");
});

test("replay reconstructs identical frozen displayed lifecycle, verdict, artifacts, progress and dedup state", () => {
  const h = new Harness().ready(), progress = h.event({ type: "progress", phase: "review", message: "Reviewing exact candidate" });
  h.send(progress); h.send(progress); h.send(h.event({ type: "evidence-recorded", evidence: h.evidence() })); h.send(h.event({ type: "completed" }));
  const replay = replayExecution(h.initialJob, h.initialAuthority, h.steps);
  assert.deepEqual(replay, h.state); assert.equal(protocolDigest(replay), protocolDigest(h.state)); assert.equal(Object.isFrozen(replay.verification), true);
  assert.deepEqual(replay.progress, { phase: "review", message: "Reviewing exact candidate" });
});

test("remote and local approvals bind the exact completed candidate and independently authorized target", () => {
  const h = new Harness().verified(), remoteContext = h.approvalContext(), remote = h.approval(remoteContext);
  assert.deepEqual(validateExecutionApproval(h.state, remote, remoteContext), remote);
  const localTarget: ApprovalRecord["target"] = { kind: "local-apply", alias: "repo-parser", sourceSnapshotId: "snapshot-1", sourceFingerprint: hash("local-source-fingerprint"), baseSha: BASE };
  const localContext = h.approvalContext(localTarget), local = h.approval(localContext);
  assert.equal(validateExecutionApproval(h.state, local, localContext).action, "apply");
  assertCode(() => validateExecutionApproval(h.state, { ...local, action: "draft-pr" }, localContext), "wire-invalid");
  assertCode(() => validateExecutionApproval(h.state, { ...remote, action: "apply" }, remoteContext), "wire-invalid");
  assertCode(() => validateExecutionApproval(h.state, remote, { ...remoteContext, jobAuthority: { ...h.authority, repositoryGrants: [] } }), "approval-invalid");
  const badLocalContext = h.approvalContext({ ...localTarget, sourceSnapshotId: "other-snapshot" });
  assertCode(() => validateExecutionApproval(h.state, h.approval(badLocalContext), badLocalContext), "approval-invalid");
});

for (const [name, mutate] of [
  ["actor", (a: ApprovalRecord) => { a.userId = "other-user"; }], ["action", (a: ApprovalRecord) => { a.action = "update-pr"; }],
  ["title", (a: ApprovalRecord) => { a.title = "Different final title"; }], ["body", (a: ApprovalRecord) => { a.body += "\nNew message"; }],
  ["candidate SHA", (a: ApprovalRecord) => { a.candidate.sha = BASE; }], ["candidate tree", (a: ApprovalRecord) => { a.candidate.treeHash = BASE_TREE; }],
  ["policy", (a: ApprovalRecord) => { a.policyDigest = hash("other-policy"); }], ["check plan", (a: ApprovalRecord) => { a.checkPlanDigest = hash("other-plan"); }],
  ["evidence", (a: ApprovalRecord) => { a.evidenceDigest = hash("other-evidence"); }], ["remote base", (a: ApprovalRecord) => { a.target.baseSha = SHA; }],
  ["remote head", (a: ApprovalRecord) => { if (a.target.kind === "remote-pr") a.target.expectedHeadSha = SHA; }],
  ["future issuance", (a: ApprovalRecord) => { a.issuedAt = LATER; }],
] as const) test(`approvals reject changed ${name}`, () => {
  const h = new Harness().verified(), context = h.approvalContext(), approval = structuredClone(h.approval(context)); mutate(approval);
  assertCode(() => validateExecutionApproval(h.state, approval, context), "approval-invalid");
});

test("approval expiry, local source fingerprint and current remote heads are independently checked", () => {
  const h = new Harness().verified(), context = h.approvalContext(), approval = h.approval(context);
  assertCode(() => validateExecutionApproval(h.state, approval, { ...context, now: approval.expiresAt }), "approval-invalid");
  assertCode(() => validateExecutionApproval(h.state, { ...approval, expiresAt: "2026-11-16T08:15:00.001Z" }, context), "wire-invalid");
  assertCode(() => validateExecutionApproval(h.state, approval, { ...context, expectedTarget: { ...context.expectedTarget, expectedHeadSha: SHA } as ApprovalRecord["target"] }), "approval-invalid");
  const localContext = h.approvalContext({ kind: "local-apply", alias: "repo-parser", sourceSnapshotId: "snapshot-1", sourceFingerprint: hash("source-at-approval"), baseSha: BASE });
  assertCode(() => validateExecutionApproval(h.state, h.approval(localContext), { ...localContext, expectedTarget: { ...localContext.expectedTarget, sourceFingerprint: hash("source-now") } as ApprovalRecord["target"] }), "approval-invalid");
  const verification = new Harness(v => { v.task.kind = "verify"; v.task.verifyTarget = { baseSha: BASE, sha: SHA, treeHash: TREE }; }).verified();
  assert.equal(validateExecutionApproval(verification.state, verification.approval(), verification.approvalContext()).action, "draft-pr");
  const ask = new Harness(v => { v.task.kind = "ask"; }).verified();
  assertCode(() => validateExecutionApproval(ask.state, ask.approval(), ask.approvalContext()), "approval-invalid");
});

test("Verify jobs require an immutable candidate SHA/tree tied to their comparison base", () => {
  const missing = job(v => { v.task.kind = "verify"; }); assertCode(() => parseJobEnvelope(missing, authority(missing)), "wire-invalid");
  const wrongBase = job(v => { v.task.kind = "verify"; v.task.verifyTarget = { baseSha: SHA, sha: SHA, treeHash: TREE }; });
  assertCode(() => parseJobEnvelope(wrongBase, authority(wrongBase)), "wire-invalid");
  const unexpected = job(v => { v.task.verifyTarget = { baseSha: BASE, sha: SHA, treeHash: TREE }; });
  assertCode(() => parseJobEnvelope(unexpected, authority(unexpected)), "wire-invalid");
  const pinned = job(v => { v.task.kind = "verify"; v.task.verifyTarget = { baseSha: BASE, sha: SHA, treeHash: TREE }; }), issued = authority(pinned);
  const substituted = structuredClone(pinned); substituted.task.verifyTarget!.sha = "e".repeat(40);
  assertCode(() => parseJobEnvelope(substituted, issued), "job-mismatch");
});

test("Verify rejects an internally consistent different candidate, checks, review, integrity and diff", () => {
  const h = new Harness(v => { v.task.kind = "verify"; v.task.verifyTarget = { baseSha: BASE, sha: SHA, treeHash: TREE }; }).ready();
  h.commit([descriptor("other-diff", "diff")]);
  const substituted = structuredClone(h.evidence()), otherSha = "e".repeat(40), otherTree = "f".repeat(40);
  substituted.candidate.sha = otherSha; substituted.candidate.treeHash = otherTree; substituted.diffArtifactId = "other-diff";
  for (const check of substituted.checks) { check.candidateSha = otherSha; check.treeHash = otherTree; }
  substituted.review.candidateSha = otherSha; substituted.review.treeHash = otherTree;
  substituted.integrity.candidateSha = otherSha; substituted.integrity.treeHash = otherTree;
  assert.equal(candidateEvidenceSchema.safeParse(substituted).success, true);
  assertCode(() => h.send(h.event({ type: "evidence-recorded", evidence: substituted })), "evidence-mismatch");
  assert.equal(h.state.verification.status, "pending");
  h.send(h.event({ type: "evidence-recorded", evidence: h.evidence() })); h.send(h.event({ type: "completed" }));
  assert.equal(validateExecutionApproval(h.state, h.approval(), h.approvalContext()).candidate.sha, SHA);
  const forgedState = structuredClone(h.state); forgedState.evidence = substituted;
  const context = { ...h.approvalContext(), stateDigest: protocolDigest(forgedState) }, approval = structuredClone(h.approval());
  approval.candidate = substituted.candidate; approval.evidenceDigest = protocolDigest(substituted);
  assertCode(() => validateExecutionApproval(forgedState, approval, context), "approval-invalid");
});
