import test from "node:test";
import assert from "node:assert/strict";
import { createExecutionState, grantExecutionLease, renewExecutionLease, cancelExecutionState, protocolDigest, reduceExecutionEvent, replayExecution, ProtocolError,
  type AcceptanceContext, type ExecutionState, type JobAuthority, type JobEnvelope } from "../server/protocol";

const now = "2026-11-17T00:00:00.000Z";
function fixture() {
  const scope = { tenantId: "tenant", workspaceId: "workspace", projectId: "project", runId: "run", attemptId: "attempt" };
  const job: JobEnvelope = { protocolVersion: 1, scope, assignment: { mode: "local", runnerId: "worker", runnerVersion: "1" },
    snapshot: { id: "snapshot", baseSha: "a".repeat(40), treeHash: "b".repeat(40), source: { kind: "local", alias: "repository" } },
    task: { kind: "change", text: "Bounded lease test" }, permittedPaths: ["src/index.ts"],
    settings: { version: 1, maxAttempts: 2, modelRoute: { id: "model", provider: "ollama", model: "fixture", modelVersion: "1" }, reviewer: { id: "reviewer", engine: "fixture", model: "fixture", modelVersion: "1" }, setupPlan: [], checkPlan: { version: 1, commands: [] }, limits: { inputBytes: 10000, outputBytes: 10000, maxArtifactBytes: 1000, maxArtifacts: 4, maxEvents: 20, maxModelInputTokens: 1000, maxModelOutputTokens: 1000, maxRuntimeSeconds: 300 } },
    settingsDigest: "", policy: { version: 1, digest: "c".repeat(64), review: "required", sourceSharing: "metadata-only", integrity: "required" }, verificationVersion: 1, checkPlanDigest: "", secretReferences: [], inputArtifacts: [], budget: { reservationId: "capacity", currency: "USD", maxCostMicrounits: 0, maxModelTokens: 2000 }, createdAt: now, deadlineAt: "2026-11-17T00:05:00.000Z" };
  job.settingsDigest = protocolDigest(job.settings); job.checkPlanDigest = protocolDigest(job.settings.checkPlan);
  const authority: JobAuthority = { scope, jobDigest: protocolDigest(job), reservationId: "capacity", secretReferences: [], toolGrants: [], repositoryGrants: [], localAliases: [{ alias: "repository", runnerId: "worker", binding: { tenantId: scope.tenantId, workspaceId: scope.workspaceId, projectId: scope.projectId } }], artifacts: [] };
  const context = (state: ExecutionState, at = now): AcceptanceContext => ({ jobAuthority: authority, stateRevision: state.revision, stateDigest: protocolDigest(state), currentLease: state.lease, now: at, artifacts: [] });
  const initial = createExecutionState(job, authority);
  const lease = { id: "lease", runnerId: "worker", fencingToken: 1, issuedAt: now, expiresAt: "2026-11-17T00:01:30.000Z" };
  const state = grantExecutionLease(initial, lease, context(initial));
  return { job, authority, initial, state, lease, context };
}
const rejects = (action: () => unknown, code: string) => assert.throws(action, error => error instanceof ProtocolError && error.code === code);

test("heartbeat renewal extends the live lease without rotating authority and replays exactly", () => {
  const f = fixture(), changed = { ...f.lease, expiresAt: "2026-11-17T00:02:00.000Z" }, at = "2026-11-17T00:00:30.000Z";
  const renewed = renewExecutionLease(f.state, changed, f.context(f.state, at));
  assert.equal(renewed.lease!.fencingToken, f.lease.fencingToken);
  assert.equal(renewed.lease!.id, f.lease.id);
  assert.equal(renewed.revision, f.state.revision + 1);
  assert.equal(f.state.lease!.expiresAt, f.lease.expiresAt);
  assert.ok(Object.isFrozen(renewed));
  assert.deepEqual(replayExecution(f.job, f.authority, [ { kind: "lease", lease: f.lease, context: f.context(f.initial) }, { kind: "renew", lease: changed, context: f.context(f.state, at) } ]), renewed);
});
test("renewal cannot revive expired work or change its runner, lease, fence or issuance", () => {
  const f = fixture(), extended = { ...f.lease, expiresAt: "2026-11-17T00:02:00.000Z" };
  rejects(() => renewExecutionLease(f.state, extended, f.context(f.state, f.lease.expiresAt)), "lease-expired");
  for (const patch of [{ id: "another" }, { runnerId: "another" }, { fencingToken: 2 }, { issuedAt: "2026-11-17T00:00:01.000Z" }]) rejects(() => renewExecutionLease(f.state, { ...extended, ...patch }, f.context(f.state)), "lease-stale");
  rejects(() => renewExecutionLease(f.state, { ...extended, expiresAt: "2026-11-17T00:01:00.000Z" }, f.context(f.state)), "lease-expired");
  rejects(() => renewExecutionLease(f.state, { ...extended, expiresAt: "2026-11-17T00:05:01.000Z" }, f.context(f.state)), "lease-expired");
  rejects(() => renewExecutionLease(f.initial, extended, f.context(f.initial)), "transition-invalid");
});
test("equal clipped expiry is idempotent and settled executions cannot renew", () => {
  const f = fixture();
  assert.equal(renewExecutionLease(f.state, f.lease, f.context(f.state, "2026-11-17T00:00:30.000Z")), f.state);
  const event = { protocolVersion: 1, scope: f.job.scope, runnerId: "worker", leaseId: "lease", fencingToken: 1, sequence: 1, dedupId: "failure", occurredAt: now, type: "failed", reason: "execution-failed" };
  const failed = reduceExecutionEvent(f.state, event, f.context(f.state)).state;
  rejects(() => renewExecutionLease(failed, f.lease, f.context(failed)), "transition-invalid");
});
test("trusted cancellation blocks expired or queued work without altering immutable evidence or settled outcomes", () => {
  const f = fixture(), at = "2026-11-17T00:03:00.000Z";
  const cancelled = cancelExecutionState(f.state, f.context(f.state, at));
  assert.equal(cancelled.lifecycle, "cancelled");
  assert.deepEqual(cancelled.verification, { status: "blocked", reasonCodes: ["cancelled-by-user"] });
  assert.equal(cancelled.job, f.state.job); assert.equal(cancelled.receipts, f.state.receipts);
  assert.deepEqual(replayExecution(f.job, f.authority, [{ kind: "lease", lease: f.lease, context: f.context(f.initial) }, { kind: "cancel", context: f.context(f.state, at) }]), cancelled);
  assert.equal(cancelExecutionState(cancelled, f.context(cancelled, at)), cancelled);
  assert.equal(cancelExecutionState(f.initial, f.context(f.initial)).lifecycle, "cancelled");
  rejects(() => cancelExecutionState(f.state, { ...f.context(f.state), stateDigest: "0".repeat(64) }), "state-mismatch");
  const failed = reduceExecutionEvent(f.state, { protocolVersion: 1, scope: f.job.scope, runnerId: "worker", leaseId: "lease", fencingToken: 1, sequence: 1, dedupId: "failure", occurredAt: now, type: "failed", reason: "execution-failed" }, f.context(f.state)).state;
  rejects(() => cancelExecutionState(failed, f.context(failed)), "transition-invalid");
});
