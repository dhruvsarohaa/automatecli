import { z } from "zod";
import { createHash } from "node:crypto";
import type { StagedFeedbackSource } from "./publication-feedback";
import { artifactManifestSchema, candidateEvidenceSchema, identitySchema, jobEnvelopeSchema, leaseSchema, phaseSchema, runnerCompletionOutcome,
  runnerFailureOutcome, scopeSchema, timestampSchema, type JobEnvelope } from "./schemas";

export const RUNNER_PROTOCOL_VERSION = 1;
export const RUNNER_OUTCOME_HEADER = "x-automatecli-runner-outcome";
export const RUNNER_ARTIFACT_GRANT_HEADER = "x-automatecli-artifact-grant";
export const RUNNER_WORKSPACE_HEADER = "x-automatecli-workspace";
export const RUNNER_ARTIFACT_MAX_BYTES = 1_048_576;
export const runnerSecret = z.string().regex(/^[a-f0-9]{64}$/);
export const runnerPairingCode = z.string().regex(/^[a-f0-9-]{36}\.[a-f0-9]{64}$/);
export const runnerLabel = z.string().trim().min(1).max(120).refine(label => Buffer.byteLength(label) <= 120 && !/[\p{C}\p{Zl}\p{Zp}]/u.test(label));
export const runnerBinding = z.strictObject({ workspaceId: z.uuid(), deviceId: z.uuid() });
export const runnerDeviceRequest = z.strictObject({ workspaceId: z.uuid(), protocolVersion: z.number().int().min(1).max(2_147_483_647) });
export const runnerPullRequest = runnerDeviceRequest.extend({ localTasksOnly: z.literal(true).optional(), approvedTasksOnly: z.literal(true).optional() })
  .refine(value => !(value.localTasksOnly && value.approvedTasksOnly));
export const redeemRunnerPairing = runnerDeviceRequest.extend({ credential: runnerSecret });
export const runnerPairingIdentity = runnerBinding.extend({ workspaceName: z.string(), expiresAt: z.iso.datetime() });
export const runnerDeviceStatus = runnerBinding.extend({ label: runnerLabel, protocolVersion: z.literal(RUNNER_PROTOCOL_VERSION),
  expiresAt: z.iso.datetime(), lastSeenAt: z.iso.datetime() });

export type RunnerBinding = z.infer<typeof runnerBinding>;
export type RunnerPairingIdentity = z.infer<typeof runnerPairingIdentity>;
export type RunnerDeviceStatus = z.infer<typeof runnerDeviceStatus>;

const counter = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const runnerLeaseIdentity = z.strictObject({ jobId: z.uuid(), attemptId: z.uuid(), leaseId: z.uuid(), fence: counter.min(1) });
export const runnerArtifactUploadRequest = z.strictObject({
  idempotencyKey: z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  bytes: z.number().int().min(0).max(RUNNER_ARTIFACT_MAX_BYTES),
  role: z.enum(["diff", "check-log", "review-log", "integrity-report", "security-proof", "evidence", "answer", "diagnostic"]),
  mediaType: z.string().min(3).max(128).regex(/^[\w.+-]+\/[\w.+-]+$/),
});
export const runnerArtifactGrant = z.strictObject({
  id: z.uuid(), credential: z.string().regex(/^[a-f0-9-]{36}\.[A-Za-z0-9_-]{43}$/), artifactId: z.uuid(), expiresAt: z.iso.datetime(),
}).refine(grant => grant.credential.startsWith(`${grant.id}.`));
export type RunnerArtifactUploadRequest = z.infer<typeof runnerArtifactUploadRequest>;
export type RunnerArtifactGrant = z.infer<typeof runnerArtifactGrant>;
export const runnerLeaseReceipt = z.strictObject({ jobId: z.uuid(), attemptId: z.uuid(), lease: leaseSchema, lastSequence: counter, eventCursor: counter,
  heartbeatSeconds: z.number().int().min(1).max(300) });
export const runnerLeaseDelivery = runnerLeaseReceipt.extend({ job: jobEnvelopeSchema });
export const runnerPullResponse = z.strictObject({ delivery: runnerLeaseDelivery.nullable() });
const eventIdentity = { scope: scopeSchema, sequence: counter.min(1), dedupId: identitySchema, occurredAt: timestampSchema };
export const runnerControlEvent = z.discriminatedUnion("type", [
  z.strictObject({ ...eventIdentity, type: z.literal("started") }),
  z.strictObject({ ...eventIdentity, type: z.literal("progress"), phase: phaseSchema }),
  z.strictObject({ ...eventIdentity, type: z.literal("completed"), runnerOutcome: runnerCompletionOutcome.optional() }),
  z.strictObject({ ...eventIdentity, type: z.literal("failed"), reason: z.enum(["execution-failed", "budget-exceeded", "deadline-exceeded"]), runnerOutcome: runnerFailureOutcome.optional() }),
]);
export const runnerResultEvent = z.discriminatedUnion("type", [
  z.strictObject({ ...eventIdentity, type: z.literal("artifacts-committed"), manifest: artifactManifestSchema }),
  z.strictObject({ ...eventIdentity, type: z.literal("evidence-recorded"), evidence: candidateEvidenceSchema }),
]);
export const runnerEventReceipt = z.strictObject({ duplicate: z.boolean(), lastSequence: counter, eventCursor: counter });
export type RunnerLeaseIdentity = z.infer<typeof runnerLeaseIdentity>;
export type RunnerLeaseDelivery = z.infer<typeof runnerLeaseDelivery>;
export type RunnerControlEvent = z.infer<typeof runnerControlEvent>;
export type RunnerResultEvent = z.infer<typeof runnerResultEvent>;
export const localRunnerTaskReference = z.string().regex(/^local-task-v1:[a-f0-9]{64}$/);

export function isPrivateRunnerTask(job: JobEnvelope) {
  return job.assignment.mode === "local" && job.snapshot.source.kind === "local" && job.policy.sourceSharing === "metadata-only" &&
    job.task.kind === "change" && localRunnerTaskReference.safeParse(job.task.text).success;
}

export function runnerMayReceive(job: JobEnvelope) {
  return job.assignment.mode === "local" && job.snapshot.source.kind === "local" && job.settings.modelRoute.provider === "ollama"
    && (job.policy.sourceSharing === "approved-source" || isPrivateRunnerTask(job))
    && job.budget.maxCostMicrounits === 0 && !job.secretReferences.length && !job.inputArtifacts.length
    && !job.settings.modelRoute.secretRef && [...job.settings.setupPlan, ...job.settings.checkPlan.commands].every(command => !command.secretRefs.length);
}

export function runnerTaskReference(input: { runId: string; workspaceId: string; deviceId: string; projectId: string; policyDigest: string; baseSha: string; nonce: string; task: string; shareCandidate?: true; feedback?: StagedFeedbackSource }) {
  const review = input.feedback;
  return `local-task-v1:${createHash("sha256").update(JSON.stringify([input.runId, input.workspaceId, input.deviceId, input.projectId,
    input.policyDigest, input.baseSha, input.nonce, input.task, ...(input.shareCandidate ? ["approved-source"] : []),
    ...(review ? [[review.publicationId, review.grantId, review.repositoryId, review.pullNumber, review.headSha, review.ids]] : [])])).digest("hex")}`;
}

export function digestRunnerSecret(purpose: "pairing" | "device", value: string) {
  return createHash("sha256").update(`automatecli-runner:${purpose}:`).update(runnerSecret.parse(value)).digest("hex");
}
