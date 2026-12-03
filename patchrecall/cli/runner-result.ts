import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { candidateEvidenceSchema, protocolDigest, sha256Schema, timestampSchema, type ArtifactDescriptor, type JobEnvelope } from "../server/protocol";
import { runnerArtifactUploadRequest, RUNNER_ARTIFACT_MAX_BYTES, type RunnerBinding, type RunnerLeaseIdentity, type RunnerResultEvent } from "../server/protocol/runner";
import { readRunnerCommitHandoff, RUNNER_COMMIT_EVIDENCE_TYPE } from "../server/protocol/runner-commit";
import { redact } from "../server/process";
import type { Run } from "../server/types";
import { candidateEligibility } from "../server/verification";
import type { RunnerClient } from "./runner-client";
import { RunnerPolicyError } from "./runner-local-files";
import { runnerGit, runnerGitBytes } from "./runner-policy";

const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const packetSchema = z.strictObject({ request: runnerArtifactUploadRequest, content: z.base64() });
const eventHeader = z.strictObject({ dedupId: z.uuid(), occurredAt: timestampSchema });
export const preparedResultSchema = z.strictObject({
  jobDigest: sha256Schema, leaseId: z.uuid(), fence: z.number().int().positive(),
  manifestEvent: eventHeader, evidenceEvent: eventHeader, completionEvent: eventHeader,
  evidence: candidateEvidenceSchema, packets: z.array(packetSchema).min(5).max(10),
});
export const PREPARED_RESULT_MAX_BYTES = 2 * RUNNER_ARTIFACT_MAX_BYTES;
type PreparedResult = z.infer<typeof preparedResultSchema>;

function packet(idempotencyKey: string, role: z.infer<typeof runnerArtifactUploadRequest>["role"], bytes: Buffer, mediaType = "application/json") {
  return { request: { idempotencyKey, role, sha256: sha256(bytes), bytes: bytes.length, mediaType }, content: bytes.toString("base64") };
}

/** Project only the completed workflow's exact evidence and content selected for sharing. */
export async function prepareRunnerResult(run: Run, job: JobEnvelope, lease: RunnerLeaseIdentity, git: string, directory: string, signal: AbortSignal) {
  if (!run.integrity || !candidateEligibility(run).eligible || job.policy.sourceSharing !== "approved-source" || run.baseSha !== job.snapshot.baseSha) {
    throw new RunnerPolicyError("Only a verified candidate from the staged Git base can be shared.");
  }
  if (await runnerGit(git, run.worktree, ["rev-parse", "HEAD^{commit}"], signal, directory) !== run.candidateSha) {
    throw new RunnerPolicyError("The checked candidate changed before sharing.");
  }
  const treeHash = await runnerGit(git, run.worktree, ["rev-parse", `${run.candidateSha}^{tree}`], signal, directory);
  const diff = await runnerGitBytes(git, run.worktree, ["diff", "--no-color", "--no-ext-diff", "--no-textconv", run.baseSha, run.candidateSha, "--"], directory, signal);
  const patch = new TextDecoder("utf-8", { fatal: true }).decode(diff);
  if (!patch.trim() || patch.trim() !== run.diff.trim() || /^Binary files .* differ\r?$/m.test(patch) || redact(patch) !== patch) {
    throw new RunnerPolicyError("The candidate diff changed, contains binary changes or matches credential redaction rules. Its evidence stayed local.");
  }

  const packets = [packet("diff", "diff", diff, "text/plain")];
  const commands = job.settings.checkPlan.commands;
  if (run.checks.length !== commands.length) throw new RunnerPolicyError("The candidate did not run the complete staged check plan.");
  const checks = commands.map((command, index) => {
    const check = run.checks[index];
    if (check.code !== 0 || check.error || check.commitSha !== run.candidateSha || check.treeHash !== treeHash ||
      check.command.command !== process.execPath || protocolDigest(check.command.args) !== protocolDigest(command.args)) {
      throw new RunnerPolicyError("A local check differs from the approved plan or exact candidate.");
    }
    const artifactId = `check-${index + 1}`;
    const record = { command, candidateSha: check.commitSha, treeHash: check.treeHash, state: "passed" as const,
      exitCode: check.code, outputExcerpt: "", completedAt: check.at, artifactId };
    packets.push(packet(artifactId, "check-log", Buffer.from(JSON.stringify({ ...record, outputSha256: sha256(check.output) }))));
    return record;
  });
  const observedAt = new Date().toISOString();
  const evidence = candidateEvidenceSchema.parse({ protocolVersion: job.protocolVersion, verificationVersion: job.verificationVersion,
    policyVersion: job.policy.version, policyDigest: job.policy.digest, checkPlanDigest: job.checkPlanDigest, scope: job.scope,
    provenance: "customer-runner-reported", candidate: { baseSha: run.baseSha, sha: run.candidateSha, treeHash },
    modelRoute: job.settings.modelRoute, runtime: job.assignment, checks,
    review: { reviewer: job.settings.reviewer, candidateSha: run.reviewedSha, treeHash, state: "passed", coverage: "complete",
      findings: run.findings, artifactId: "review", completedAt: observedAt },
    integrity: { baseSha: run.integrity.baseSha, candidateSha: run.integrity.candidateSha, treeHash, coverage: "complete", flags: run.integrity.flags, artifactId: "integrity" },
    diffArtifactId: "diff", evidenceArtifactId: "evidence",
  });
  const commit = readRunnerCommitHandoff(await runnerGitBytes(git, run.worktree, ["cat-file", "commit", run.candidateSha], directory, signal), evidence.candidate);
  if (!commit) throw new RunnerPolicyError("The exact candidate commit does not match the private, single-parent sharing profile.");
  for (const [key, role, data] of [["review", "review-log", evidence.review], ["integrity", "integrity-report", evidence.integrity]] as const) {
    packets.push(packet(key, role, Buffer.from(JSON.stringify(data))));
  }
  packets.push(packet("evidence", "evidence", Buffer.from(JSON.stringify({ evidence, commit })), RUNNER_COMMIT_EVIDENCE_TYPE));
  const event = () => ({ dedupId: randomUUID(), occurredAt: observedAt });
  const prepared = preparedResultSchema.parse({ jobDigest: protocolDigest(job), leaseId: lease.leaseId, fence: lease.fence, manifestEvent: event(),
    evidenceEvent: event(), completionEvent: event(), evidence, packets });
  assertPreparedResult(prepared, job, lease);
  return prepared;
}

function assertPreparedResult(prepared: PreparedResult, job: JobEnvelope, lease: RunnerLeaseIdentity) {
  if (job.policy.sourceSharing !== "approved-source" || prepared.jobDigest !== protocolDigest(job) || prepared.leaseId !== lease.leaseId || prepared.fence !== lease.fence ||
    prepared.packets.length > job.settings.limits.maxArtifacts || prepared.packets.some(item => item.request.bytes > job.settings.limits.maxArtifactBytes) ||
    prepared.packets.reduce((total, item) => total + item.request.bytes, 0) > job.settings.limits.outputBytes ||
    Buffer.byteLength(JSON.stringify(prepared)) > PREPARED_RESULT_MAX_BYTES) {
    throw new RunnerPolicyError("The evidence differs from the staged lease or exceeds its artifact limits.");
  }
  const { evidence, packets } = prepared;
  const expected = new Map([[evidence.diffArtifactId, "diff"], [evidence.evidenceArtifactId, "evidence"],
    [evidence.review.artifactId, "review-log"], [evidence.integrity.artifactId, "integrity-report"],
    ...evidence.checks.map(check => [check.artifactId, "check-log"] as const)]);
  if (expected.size !== evidence.checks.length + 4 || packets.length !== expected.size ||
    new Set(packets.map(item => item.request.idempotencyKey)).size !== expected.size ||
    packets.some(({ request }) => expected.get(request.idempotencyKey) !== request.role)) {
    throw new RunnerPolicyError("The local evidence packet references changed before transfer.");
  }
  for (const { request, content } of prepared.packets) {
    const bytes = Buffer.from(content, "base64");
    if (bytes.length !== request.bytes || sha256(bytes) !== request.sha256) throw new RunnerPolicyError("The local evidence changed before transfer.");
  }
}

export async function sendPreparedResult(prepared: PreparedResult, job: JobEnvelope, lease: RunnerLeaseIdentity, client: RunnerClient, binding: RunnerBinding,
  credential: string, send: (event: RunnerResultEvent) => Promise<unknown>, signal: AbortSignal) {
  assertPreparedResult(prepared, job, lease);
  const artifacts = new Map<string, ArtifactDescriptor>();
  for (const { request, content } of prepared.packets) {
    const grant = await client.issueArtifactUpload(binding, credential, lease, request, signal);
    const descriptor = await client.uploadArtifact(binding, credential, grant, request, Buffer.from(content, "base64"), signal);
    artifacts.set(request.idempotencyKey, descriptor);
  }
  const id = (key: string) => {
    const artifact = artifacts.get(key);
    if (!artifact) throw new RunnerPolicyError("The local evidence is missing an artifact.");
    return artifact.id;
  };
  const evidence = prepared.evidence;
  await send({ ...prepared.manifestEvent, type: "artifacts-committed", sequence: 2, scope: job.scope,
    manifest: { protocolVersion: job.protocolVersion, scope: job.scope, artifacts: [...artifacts.values()] } });
  await send({ ...prepared.evidenceEvent, type: "evidence-recorded", sequence: 3, scope: job.scope, evidence: {
    ...evidence, diffArtifactId: id(evidence.diffArtifactId), evidenceArtifactId: id(evidence.evidenceArtifactId),
    checks: evidence.checks.map(check => ({ ...check, artifactId: id(check.artifactId) })),
    review: { ...evidence.review, artifactId: id(evidence.review.artifactId) }, integrity: { ...evidence.integrity, artifactId: id(evidence.integrity.artifactId) },
  } });
  return { ...prepared.completionEvent, type: "completed" as const, sequence: 4, scope: job.scope };
}
