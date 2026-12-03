import { createHash } from "node:crypto";
import { z } from "zod";
import { approvalRecordSchema, artifactDescriptorSchema, candidateEvidenceSchema, jobEnvelopeSchema, leaseSchema, runEventSchema, scopeSchema, timestampSchema,
  WIRE_PROTOCOL_VERSION, type ApprovalRecord, type ArtifactDescriptor, type CandidateEvidence, type ExecutionLease, type JobEnvelope, type JobLifecycle, type ProtocolReasonCode, type ProtocolScope, type RunEvent, type RunnerOutcome, type VerificationStatus } from "./schemas";
import { isPrivateRunnerTask } from "./runner";

export type ProtocolErrorCode = "wire-invalid" | "version-unsupported" | "scope-mismatch" | "attempt-stale" | "job-mismatch" | "context-invalid" | "state-mismatch" | "lease-stale" | "lease-expired" | "sequence-gap" | "duplicate-conflict" | "transition-invalid" | "artifact-forged" | "artifact-undeclared" | "evidence-mismatch" | "approval-invalid" | "limits-exceeded" | "reassignment-invalid";
export class ProtocolError extends Error {
  constructor(readonly code: ProtocolErrorCode, message: string) { super(message); this.name = "ProtocolError"; }
}
function reject(code: ProtocolErrorCode, message: string): never { throw new ProtocolError(code, message); }
function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
}
export function protocolDigest(value: unknown): string { return createHash("sha256").update(canonical(value)).digest("hex"); }
function equal(left: unknown, right: unknown) { return protocolDigest(left) === protocolDigest(right); }
function freeze<T>(value: T): T { if (value && typeof value === "object") { for (const item of Object.values(value)) freeze(item); Object.freeze(value); } return value; }
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  if (value && typeof value === "object" && "protocolVersion" in value && value.protocolVersion !== WIRE_PROTOCOL_VERSION) reject("version-unsupported", "Unsupported execution wire protocol version.");
  const result = schema.safeParse(value);
  if (!result.success) reject("wire-invalid", result.error.issues.slice(0, 8).map(issue => `${issue.path.join(".") || "payload"}: ${issue.message}`).join("; "));
  return result.data;
}
const time = (value: string) => Date.parse(parse(timestampSchema, value));
type ProjectBinding = Pick<ProtocolScope, "tenantId" | "workspaceId" | "projectId">;
type Bound<T> = T & { binding: ProjectBinding };
export type AuthorizedArtifact = {
  descriptor: ArtifactDescriptor; scope: ProtocolScope; status: "complete"; origin: "platform" | "runner";
  confirmedAt: string; runnerId?: string; leaseId?: string; fencingToken?: number;
};
/** Loaded from authenticated server records, never constructed from an event's
 * claimed identity, path prefix, checksum or purported authorization. */
export type JobAuthority = {
  scope: ProtocolScope; jobDigest: string; reservationId: string;
  secretReferences: readonly Bound<JobEnvelope["secretReferences"][number]>[];
  toolGrants: readonly Bound<{ id: string; runnerId: string }>[];
  repositoryGrants: readonly Bound<{ id: string; repositoryId: string }>[];
  localAliases: readonly Bound<{ alias: string; runnerId: string }>[];
  artifacts: readonly AuthorizedArtifact[];
};
export type VerificationResult = { status: VerificationStatus; reasonCodes: ProtocolReasonCode[] };
type EventReceipt = { sequence: number; dedupId: string; digest: string; fencingToken: number };
type ArchivedAttempt = { scope: ProtocolScope; lifecycle: JobLifecycle; verification: VerificationResult; lastSequence: number; fencingToken: number; evidenceDigest?: string; artifacts: ArtifactDescriptor[] };
export type ExecutionState = {
  protocolVersion: typeof WIRE_PROTOCOL_VERSION; job: JobEnvelope; jobDigest: string; revision: number; lifecycle: JobLifecycle;
  verification: VerificationResult; lease: ExecutionLease | null; lastSequence: number; lastAcceptedAt?: string;
  runnerOutcome?: RunnerOutcome;
  receipts: EventReceipt[]; artifacts: ArtifactDescriptor[]; evidence?: CandidateEvidence;
  progress?: { phase: Extract<RunEvent, { type: "progress" }>["phase"]; message: string }; archivedAttempts: ArchivedAttempt[];
};
/** State digest/revision, current lease and completed object records come from
 * the authoritative ledger. A runner cannot supply this context over the wire. */
export type AcceptanceContext = { jobAuthority: JobAuthority; stateRevision: number; stateDigest: string; currentLease: ExecutionLease | null; now: string; artifacts: readonly AuthorizedArtifact[] };
function sameProject(left: ProjectBinding, right: ProjectBinding) { return left.tenantId === right.tenantId && left.workspaceId === right.workspaceId && left.projectId === right.projectId; }
function assertScope(actual: ProtocolScope, expected: ProtocolScope) {
  if (!sameProject(actual, expected) || actual.runId !== expected.runId) reject("scope-mismatch", "Tenant, workspace, project or run does not match the authoritative job.");
  if (actual.attemptId !== expected.attemptId) reject("attempt-stale", "The event belongs to another execution attempt.");
}
function authorizedArtifact(descriptor: ArtifactDescriptor, scope: ProtocolScope, artifacts: readonly AuthorizedArtifact[], now?: string) {
  parse(artifactDescriptorSchema, descriptor);
  const matches = artifacts.filter(artifact => artifact.descriptor.id === descriptor.id && equal(artifact.scope, scope));
  if (matches.length !== 1 || matches[0].status !== "complete" || !equal(matches[0].descriptor, descriptor)) reject("artifact-forged", "Artifact key, checksum, size, role or scope differs from an independently completed object record.");
  const record = matches[0];
  if (now && time(record.confirmedAt) > time(now)) reject("artifact-forged", "The object had not been confirmed at acceptance time.");
  if (record.origin !== "platform" && record.origin !== "runner") reject("artifact-forged", "The artifact origin is unavailable.");
  return record;
}
export function parseJobEnvelope(value: unknown, authority: JobAuthority): JobEnvelope {
  const job = parse(jobEnvelopeSchema, value);
  parse(scopeSchema, authority.scope); assertScope(job.scope, authority.scope);
  if (protocolDigest(job) !== authority.jobDigest || authority.reservationId !== job.budget.reservationId) reject("job-mismatch", "Job content or budget differs from its server-issued immutable record.");
  if (protocolDigest(job.settings) !== job.settingsDigest || protocolDigest(job.settings.checkPlan) !== job.checkPlanDigest) reject("job-mismatch", "Settings or configured check plan has an incorrect digest.");
  const source = job.snapshot.source;
  if (source.kind === "remote") {
    const grants = authority.repositoryGrants.filter(grant => grant.id === source.grantId && grant.repositoryId === source.repositoryId && sameProject(grant.binding, job.scope));
    if (grants.length !== 1) reject("job-mismatch", "The repository grant is unavailable for this tenant, workspace and project.");
  } else {
    const aliases = authority.localAliases.filter(alias => alias.alias === source.alias && alias.runnerId === job.assignment.runnerId && sameProject(alias.binding, job.scope));
    if (aliases.length !== 1 || job.assignment.mode !== "local") reject("job-mismatch", "The local repository alias is unavailable on its assigned local runner.");
  }
  for (const reference of job.secretReferences) {
    const matches = authority.secretReferences.filter(secret => secret.id === reference.id && secret.version === reference.version && secret.purpose === reference.purpose && sameProject(secret.binding, job.scope));
    if (matches.length !== 1) reject("job-mismatch", "A secret reference is not granted to this tenant, workspace and project.");
  }
  for (const command of [...job.settings.setupPlan, ...job.settings.checkPlan.commands]) {
    if (authority.toolGrants.filter(tool => tool.id === command.toolRef && tool.runnerId === job.assignment.runnerId && sameProject(tool.binding, job.scope)).length !== 1) reject("job-mismatch", "A command tool reference is not available to the assigned runner.");
    if (command.secretRefs.some(id => !job.secretReferences.some(secret => secret.id === id && secret.purpose === "check"))) reject("job-mismatch", "A command names an unspecified check-secret reference.");
  }
  if (job.settings.modelRoute.secretRef && !job.secretReferences.some(secret => secret.id === job.settings.modelRoute.secretRef && secret.purpose === "model")) reject("job-mismatch", "The model route names an unspecified model-secret reference.");
  if (job.inputArtifacts.length > job.settings.limits.maxArtifacts || job.inputArtifacts.some(artifact => artifact.bytes > job.settings.limits.maxArtifactBytes)) reject("limits-exceeded", "Input artifacts exceed immutable job limits.");
  for (const descriptor of job.inputArtifacts) if (authorizedArtifact(descriptor, job.scope, authority.artifacts, job.createdAt).origin !== "platform") reject("artifact-forged", "Input artifacts must come from a platform snapshot completed before job issuance.");
  return freeze(job);
}
export function createExecutionState(value: unknown, authority: JobAuthority): ExecutionState {
  const job = parseJobEnvelope(value, authority);
  return freeze({ protocolVersion: WIRE_PROTOCOL_VERSION, job, jobDigest: authority.jobDigest, revision: 0, lifecycle: "queued", verification: { status: "pending", reasonCodes: ["evidence-missing"] }, lease: null, lastSequence: 0, receipts: [], artifacts: [...job.inputArtifacts], archivedAttempts: [] } as ExecutionState);
}
function assertState(state: ExecutionState, context: AcceptanceContext) {
  if (context.stateRevision !== state.revision || protocolDigest(state) !== context.stateDigest) reject("state-mismatch", "Stored execution revision or digest differs from authoritative state.");
  const job = parseJobEnvelope(state.job, context.jobAuthority);
  if (state.jobDigest !== context.jobAuthority.jobDigest || !equal(job, state.job) || !equal(state.lease, context.currentLease)) reject("state-mismatch", "State job or lease differs from its authoritative records.");
  const now = time(context.now);
  if (state.lastAcceptedAt && now < time(state.lastAcceptedAt)) reject("context-invalid", "Authoritative acceptance time moved backward.");
  return now;
}
/** Trusted control-plane operation: the caller issues this lease after checking
 * runner membership and persists the returned state through ledger CAS. Do not
 * expose this operation as a runner-supplied event or accept its context on wire. */
export function grantExecutionLease(state: ExecutionState, value: unknown, context: AcceptanceContext): ExecutionState {
  const now = assertState(state, context), lease = parse(leaseSchema, value);
  if (!["queued", "leased", "running"].includes(state.lifecycle)) reject("transition-invalid", "A settled execution cannot receive a lease.");
  if (lease.runnerId !== state.job.assignment.runnerId || lease.fencingToken <= (state.lease?.fencingToken ?? 0)) reject("lease-stale", "Lease runner or fencing token is not a new authorized assignment.");
  if (time(lease.issuedAt) > now || time(lease.expiresAt) <= now || time(lease.expiresAt) > time(state.job.deadlineAt)) reject("lease-expired", "Lease is not live within the immutable job deadline.");
  return freeze({ ...state, lease, lifecycle: state.lifecycle === "running" ? "running" : "leased", revision: state.revision + 1, lastAcceptedAt: context.now });
}
/** A heartbeat extends the same live lease. It never changes its identity/fence,
 * grants authority to a new runner, or revives work after expiry. */
export function renewExecutionLease(state: ExecutionState, value: unknown, context: AcceptanceContext): ExecutionState {
  const now = assertState(state, context), lease = parse(leaseSchema, value), current = state.lease;
  if (!current || !["leased", "running"].includes(state.lifecycle)) reject("transition-invalid", "Only an active leased execution can renew its lease.");
  if (now >= time(current.expiresAt) || now >= time(state.job.deadlineAt)) reject("lease-expired", "An expired lease cannot be renewed.");
  if (lease.id !== current.id || lease.runnerId !== current.runnerId || lease.fencingToken !== current.fencingToken || lease.issuedAt !== current.issuedAt) reject("lease-stale", "Renewal must preserve the current lease identity, runner, issuance and fencing token.");
  if (time(lease.expiresAt) < time(current.expiresAt) || time(lease.expiresAt) > time(state.job.deadlineAt)) reject("lease-expired", "Renewal cannot shorten its lease or extend beyond the immutable deadline.");
  if (equal(lease, current)) return state;
  return freeze({ ...state, lease, revision: state.revision + 1, lastAcceptedAt: context.now });
}
/** Trusted control-plane cancellation. The caller separately proves stop when
 * releasing capacity; this pure transition never performs an external effect. */
export function cancelExecutionState(state: ExecutionState, context: AcceptanceContext): ExecutionState {
  assertState(state, context);
  if (state.lifecycle === "cancelled") return state;
  if (!["queued", "leased", "running"].includes(state.lifecycle)) reject("transition-invalid", "Cancellation cannot rewrite a settled execution outcome.");
  return freeze({ ...state, lifecycle: "cancelled", verification: { status: "blocked", reasonCodes: ["cancelled-by-user"] }, revision: state.revision + 1, lastAcceptedAt: context.now });
}
function declaredArtifact(state: ExecutionState, id: string, role: ArtifactDescriptor["role"], context: AcceptanceContext) {
  const descriptor = state.artifacts.find(artifact => artifact.id === id);
  if (!descriptor) reject("artifact-undeclared", "Evidence references an artifact absent from the accepted manifest.");
  if (descriptor.role !== role) reject("artifact-forged", "The artifact role does not match this evidence reference.");
  const record = authorizedArtifact(descriptor, state.job.scope, context.artifacts, context.now);
  if (record.origin === "runner" && (record.runnerId !== state.job.assignment.runnerId || !record.leaseId || !Number.isSafeInteger(record.fencingToken) || record.fencingToken! < 1 || record.fencingToken! > state.lease!.fencingToken)) reject("artifact-forged", "Artifact origin does not belong to an accepted runner lease.");
  return descriptor;
}
function evidenceVerdict(state: ExecutionState, value: CandidateEvidence, context: AcceptanceContext): VerificationResult {
  const evidence = parse(candidateEvidenceSchema, value), job = state.job;
  assertScope(evidence.scope, job.scope);
  if (evidence.candidate.baseSha !== job.snapshot.baseSha || evidence.policyDigest !== job.policy.digest || evidence.checkPlanDigest !== job.checkPlanDigest || !equal(evidence.modelRoute, job.settings.modelRoute) || !equal(evidence.runtime, job.assignment)) reject("evidence-mismatch", "Candidate baseline, policy, check plan or model/runtime differs from the immutable job.");
  if (evidence.provenance !== (job.assignment.mode === "local" ? "customer-runner-reported" : "platform-executed")) reject("evidence-mismatch", "Evidence provenance does not match the assigned execution boundary.");
  if (job.task.kind === "verify" && !equal(evidence.candidate, job.task.verifyTarget)) reject("evidence-mismatch", "Verify evidence does not identify the immutable server-selected candidate SHA and tree.");
  if (["change", "security-change"].includes(job.task.kind) && (evidence.candidate.sha === job.snapshot.baseSha || evidence.candidate.treeHash === job.snapshot.treeHash)) reject("evidence-mismatch", "A change task must identify a changed candidate tree; no proposed change is a separate outcome.");
  const exact = (sha: string, tree: string) => sha === evidence.candidate.sha && tree === evidence.candidate.treeHash;
  if (!exact(evidence.review.candidateSha, evidence.review.treeHash) || !exact(evidence.integrity.candidateSha, evidence.integrity.treeHash) || evidence.integrity.baseSha !== job.snapshot.baseSha || !equal(evidence.review.reviewer, job.settings.reviewer)) reject("evidence-mismatch", "Review or integrity inspection does not identify the exact candidate and reviewer.");
  declaredArtifact(state, evidence.diffArtifactId, "diff", context); declaredArtifact(state, evidence.evidenceArtifactId, "evidence", context);
  declaredArtifact(state, evidence.review.artifactId, "review-log", context); declaredArtifact(state, evidence.integrity.artifactId, "integrity-report", context);
  const reasons: ProtocolReasonCode[] = [], commands = job.settings.checkPlan.commands;
  for (const check of evidence.checks) {
    const configured = commands.find(command => command.id === check.command.id);
    if (!configured || !equal(configured, check.command) || !exact(check.candidateSha, check.treeHash)) reject("evidence-mismatch", "A check command or revision differs from the approved exact candidate check plan.");
    if (time(check.completedAt) > time(context.now)) reject("evidence-mismatch", "A check is reported complete in the future.");
    declaredArtifact(state, check.artifactId, "check-log", context);
  }
  if (evidence.checks.length !== commands.length || !commands.length) reasons.push("checks-missing");
  if (evidence.checks.some(check => ["error", "not-run"].includes(check.state))) reasons.push("checks-unavailable");
  if (evidence.checks.some(check => check.state === "failed")) reasons.push("checks-failed");
  if (time(evidence.review.completedAt) > time(context.now)) reject("evidence-mismatch", "Review is reported complete in the future.");
  if (evidence.review.state === "error") reasons.push("review-unavailable");
  if (evidence.review.coverage !== "complete" || evidence.review.state === "skipped") reasons.push("review-incomplete");
  if (evidence.review.findings.length || evidence.review.state === "failed") reasons.push("review-findings");
  if (evidence.integrity.coverage !== "complete") reasons.push("integrity-incomplete");
  if (evidence.integrity.flags.length) reasons.push("integrity-flags");
  if (job.task.kind === "security-change") {
    const proof = evidence.security, target = job.task.securityTarget!;
    if (!proof || proof.findingId !== target.findingId || proof.package !== target.package || proof.advisorySnapshotSha256 !== target.advisorySnapshotSha256 || proof.baselineLockfileSha256 !== target.baselineLockfileSha256) reject("evidence-mismatch", "Security evidence does not use the pinned baseline finding and advisory snapshot.");
    declaredArtifact(state, proof.baselineArtifactId, "security-proof", context); declaredArtifact(state, proof.candidateArtifactId, "security-proof", context);
    if (!proof.baselinePresent) reasons.push("security-baseline-absent");
    if (proof.candidatePresent) reasons.push("security-unresolved");
    if (proof.candidateLockfileSha256 === proof.baselineLockfileSha256) reasons.push("security-source-unchanged");
  } else if (evidence.security) reject("evidence-mismatch", "Unspecified security evidence cannot change this task's verification contract.");
  const blocked = reasons.some(reason => ["checks-missing", "checks-unavailable", "review-unavailable", "integrity-incomplete", "integrity-flags", "security-baseline-absent", "security-unresolved", "security-source-unchanged"].includes(reason));
  return { status: !reasons.length ? "verified" : blocked ? "blocked" : "needs-attention", reasonCodes: reasons };
}
export function reduceExecutionEvent(state: ExecutionState, value: unknown, context: AcceptanceContext): { state: ExecutionState; duplicate: boolean } {
  const now = assertState(state, context), event = parse(runEventSchema, value), job = state.job;
  if ((event.type === "completed" || event.type === "failed") && event.runnerOutcome &&
    (!isPrivateRunnerTask(job) || event.type === "failed" && (event.reason !== "execution-failed" || event.artifactId))) {
    reject("transition-invalid", "Runner outcomes require a private customer-runner task and a matching terminal event.");
  }
  assertScope(event.scope, job.scope);
  const lease = state.lease;
  if (!lease || event.runnerId !== lease.runnerId || event.runnerId !== job.assignment.runnerId || event.leaseId !== lease.id || event.fencingToken !== lease.fencingToken) reject("lease-stale", "Runner event does not hold the current server-issued fencing token.");
  const digest = protocolDigest(event), existing = state.receipts.find(receipt => receipt.dedupId === event.dedupId || receipt.sequence === event.sequence);
  if (existing) {
    if (existing.dedupId !== event.dedupId || existing.sequence !== event.sequence || existing.digest !== digest) reject("duplicate-conflict", "Sequence or deduplication identity was reused with different content.");
    return { state, duplicate: true };
  }
  if (now >= time(lease.expiresAt) || now >= time(job.deadlineAt)) reject("lease-expired", "New effects require a live lease within the job deadline.");
  if (time(event.occurredAt) > now + 60_000 || time(event.occurredAt) < time(lease.issuedAt) - 60_000) reject("context-invalid", "Runner timestamp is outside the bounded clock-skew allowance.");
  if (event.sequence !== state.lastSequence + 1) reject("sequence-gap", "Events must arrive in monotonically increasing contiguous sequence order.");
  if (event.sequence > job.settings.limits.maxEvents) reject("limits-exceeded", "The job's event receipt limit is exhausted.");
  const next: ExecutionState = structuredClone(state);
  switch (event.type) {
    case "started":
      if (state.lifecycle !== "leased") reject("transition-invalid", "Only a leased execution can start.");
      next.lifecycle = "running"; break;
    case "progress":
      if (state.lifecycle !== "running") reject("transition-invalid", "Only a running execution can report progress.");
      next.progress = { phase: event.phase, message: event.message }; break;
    case "artifacts-committed": {
      if (!["leased", "running"].includes(state.lifecycle)) reject("transition-invalid", "Settled executions cannot commit new artifact manifests.");
      assertScope(event.manifest.scope, job.scope);
      for (const descriptor of event.manifest.artifacts) {
        const record = authorizedArtifact(descriptor, job.scope, context.artifacts, context.now);
        if (record.origin !== "runner" || record.runnerId !== event.runnerId || record.leaseId !== event.leaseId || record.fencingToken !== event.fencingToken) reject("artifact-forged", "Artifact upload confirmation does not hold this lease's fencing token.");
        const previous = next.artifacts.find(artifact => artifact.id === descriptor.id || artifact.objectKey === descriptor.objectKey);
        if (previous && !equal(previous, descriptor)) reject("artifact-forged", "An artifact identity or object key was reused for different contents.");
        if (!previous) next.artifacts.push(descriptor);
      }
      const outputs = next.artifacts.filter(artifact => !job.inputArtifacts.some(input => input.id === artifact.id));
      if (outputs.length > job.settings.limits.maxArtifacts || outputs.some(artifact => artifact.bytes > job.settings.limits.maxArtifactBytes) || outputs.reduce((sum, artifact) => sum + artifact.bytes, 0) > job.settings.limits.outputBytes) reject("limits-exceeded", "Output artifacts exceed immutable byte or file-count limits.");
      break;
    }
    case "evidence-recorded":
      if (state.lifecycle !== "running" || state.verification.status === "no-proposal") reject("transition-invalid", "Candidate evidence requires a running execution that proposed a change.");
      next.verification = evidenceVerdict(state, event.evidence, context); next.evidence = event.evidence; break;
    case "no-change":
      if (state.lifecycle !== "running" || state.evidence) reject("transition-invalid", "An execution with a candidate cannot claim that it proposed no change.");
      declaredArtifact(state, event.artifactId, "diagnostic", context); next.verification = { status: "no-proposal", reasonCodes: ["no-change-proposed"] }; break;
    case "completed":
      if (state.lifecycle !== "running") reject("transition-invalid", "Only a running execution can complete.");
      if (event.runnerOutcome) next.runnerOutcome = event.runnerOutcome;
      next.lifecycle = "completed"; break;
    case "failed":
      if (!["leased", "running"].includes(state.lifecycle)) reject("transition-invalid", "Only an assigned active execution can fail.");
      if (event.artifactId) declaredArtifact(state, event.artifactId, "diagnostic", context);
      if (event.runnerOutcome) next.runnerOutcome = event.runnerOutcome;
      next.lifecycle = "failed"; next.verification = { status: "blocked", reasonCodes: [event.reason] }; break;
    case "cancelled":
      if (!["leased", "running"].includes(state.lifecycle)) reject("transition-invalid", "Only an assigned active execution can acknowledge cancellation.");
      next.lifecycle = "cancelled"; next.verification = { status: "blocked", reasonCodes: [event.reason] }; break;
  }
  next.receipts.push({ sequence: event.sequence, dedupId: event.dedupId, digest, fencingToken: event.fencingToken });
  next.lastSequence = event.sequence; next.revision++; next.lastAcceptedAt = context.now;
  return { state: freeze(next), duplicate: false };
}
/** Trusted control-plane operation, subject to the same ledger CAS as leases. */
export function reassignExecutionAttempt(state: ExecutionState, nextValue: unknown, nextAuthority: JobAuthority, leaseValue: unknown, context: AcceptanceContext): ExecutionState {
  const now = assertState(state, context), job = parseJobEnvelope(nextValue, nextAuthority), lease = parse(leaseSchema, leaseValue);
  if (!["leased", "running", "failed"].includes(state.lifecycle) || !state.lease || job.scope.attemptId === state.job.scope.attemptId || state.archivedAttempts.some(attempt => attempt.scope.attemptId === job.scope.attemptId)) reject("reassignment-invalid", "Only an unsettled leased attempt can be replaced by a new attempt identity.");
  const invariant = (value: JobEnvelope) => ({ ...value, scope: { ...value.scope, attemptId: "attempt" }, assignment: { ...value.assignment, runnerId: "runner", runnerVersion: "version" } });
  if (!equal(invariant(job), invariant(state.job)) || state.archivedAttempts.length + 2 > job.settings.maxAttempts) reject("reassignment-invalid", "A reassignment cannot change job policy, source, execution mode, budgets or attempt limits.");
  if (lease.runnerId !== job.assignment.runnerId || lease.fencingToken <= state.lease.fencingToken) reject("lease-stale", "Reassignment requires a strictly increasing fencing token for its authorized runner.");
  if (time(lease.issuedAt) > now || time(lease.expiresAt) <= now || time(lease.expiresAt) > time(job.deadlineAt)) reject("lease-expired", "Reassignment lease is not live within the immutable deadline.");
  const archived: ArchivedAttempt = { scope: state.job.scope, lifecycle: state.lifecycle, verification: state.verification, lastSequence: state.lastSequence, fencingToken: state.lease.fencingToken, evidenceDigest: state.evidence ? protocolDigest(state.evidence) : undefined, artifacts: state.artifacts };
  return freeze({ ...createExecutionState(job, nextAuthority), revision: state.revision + 1, lifecycle: "leased", lease, lastAcceptedAt: context.now, archivedAttempts: [...state.archivedAttempts, archived] });
}
export type ApprovalContext = AcceptanceContext & { userId: string; expectedAction: ApprovalRecord["action"]; expectedTarget: ApprovalRecord["target"]; expectedTitle: string; expectedBody: string };
/** A draft update can use the inspected pull head as its execution base. The upstream base remains an independent target fence. */
export function approvalMatchesExecutionBase(action: ApprovalRecord["action"], target: ApprovalRecord["target"], baseSha: string) {
  if (action === "update-pr") return target.kind === "remote-pr" && target.expectedHeadSha !== null && (baseSha === target.expectedHeadSha || baseSha === target.baseSha);
  return baseSha === target.baseSha;
}
export function validateExecutionApproval(state: ExecutionState, value: unknown, context: ApprovalContext): ApprovalRecord {
  const now = assertState(state, context), approval = parse(approvalRecordSchema, value);
  assertScope(approval.scope, state.job.scope);
  if (state.job.task.kind === "ask" || state.lifecycle !== "completed" || state.verification.status !== "verified" || !state.evidence || state.evidence.candidate.sha === state.job.snapshot.baseSha || state.evidence.candidate.treeHash === state.job.snapshot.treeHash) reject("approval-invalid", "Publication approval requires a completed eligible changed candidate and a separately authorized approval action.");
  if (approval.userId !== context.userId || approval.action !== context.expectedAction || !equal(approval.target, context.expectedTarget) || approval.title !== context.expectedTitle || approval.body !== context.expectedBody) reject("approval-invalid", "Approving user, action, exact text or target differs from authenticated server context.");
  const target = approval.target;
  if (target.kind === "remote-pr") {
    const grants = context.jobAuthority.repositoryGrants.filter(grant => grant.id === target.grantId && grant.repositoryId === target.repositoryId && sameProject(grant.binding, state.job.scope));
    if (grants.length !== 1) reject("approval-invalid", "The publication repository grant is unavailable in this workspace.");
  } else {
    const aliases = context.jobAuthority.localAliases.filter(alias => alias.alias === target.alias && alias.runnerId === state.job.assignment.runnerId && sameProject(alias.binding, state.job.scope));
    if (aliases.length !== 1 || state.job.snapshot.source.kind !== "local" || target.alias !== state.job.snapshot.source.alias || target.sourceSnapshotId !== state.job.snapshot.id) reject("approval-invalid", "Local apply does not bind the assigned repository alias and source snapshot.");
  }
  if (!approvalMatchesExecutionBase(approval.action, target, state.evidence.candidate.baseSha) || !equal(approval.candidate, state.evidence.candidate) || approval.evidenceDigest !== protocolDigest(state.evidence) || approval.policyDigest !== state.job.policy.digest || approval.checkPlanDigest !== state.job.checkPlanDigest) reject("approval-invalid", "Approval does not bind authorized repository, base, policy, check plan and immutable evidence.");
  if (state.job.task.kind === "verify" && !equal(approval.candidate, state.job.task.verifyTarget)) reject("approval-invalid", "Verify publication approval does not bind the immutable server-selected candidate.");
  if (time(approval.issuedAt) > now || time(approval.expiresAt) <= now) reject("approval-invalid", "Approval has expired or has not been issued yet.");
  return freeze(approval);
}
export type ReplayStep = { kind: "lease"; lease: unknown; context: AcceptanceContext } | { kind: "renew"; lease: unknown; context: AcceptanceContext } | { kind: "cancel"; context: AcceptanceContext } | { kind: "event"; event: unknown; context: AcceptanceContext } | { kind: "reassign"; job: unknown; authority: JobAuthority; lease: unknown; context: AcceptanceContext };
/** Replay consumes the server's original accepted contexts, not runner-supplied
 * claims or today's clock. It reconstructs state; it performs no external effects. */
export function replayExecution(job: unknown, authority: JobAuthority, steps: readonly ReplayStep[]): ExecutionState {
  let state = createExecutionState(job, authority);
  for (const step of steps) state = step.kind === "lease" ? grantExecutionLease(state, step.lease, step.context) : step.kind === "renew" ? renewExecutionLease(state, step.lease, step.context) : step.kind === "cancel" ? cancelExecutionState(state, step.context) : step.kind === "event" ? reduceExecutionEvent(state, step.event, step.context).state : reassignExecutionAttempt(state, step.job, step.authority, step.lease, step.context);
  return state;
}
