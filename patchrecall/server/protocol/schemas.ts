import { z } from "zod";

export const WIRE_PROTOCOL_VERSION = 1 as const;
export const POLICY_VERSION = 1 as const;
export const VERIFICATION_VERSION = 1 as const;
export const SETTINGS_VERSION = 1 as const;
export const CHECK_PLAN_VERSION = 1 as const;

export const PROTOCOL_LIMITS = Object.freeze({ taskBytes: 12_000, pathBytes: 512, permittedPaths: 256, commands: 32, arguments: 60,
  argumentBytes: 4_000, commandBytes: 32_000, artifacts: 64, artifactBytes: 64 * 1024 * 1024, artifactTotalBytes: 256 * 1024 * 1024,
  eventBytes: 512 * 1024, events: 10_000, findings: 100, messageBytes: 4_000, approvalBodyBytes: 20_000 });
export const utf8Bytes = (value: string) => Buffer.byteLength(value, "utf8");
const text = (bytes: number, minimum = 0) => z.string().min(minimum).max(bytes).refine(value => utf8Bytes(value) <= bytes && !value.includes("\0"), `Text exceeds ${bytes} UTF-8 bytes or contains NUL`);
export const identitySchema = text(128, 1).regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/);
export const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
export const gitShaSchema = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
export const timestampSchema = z.iso.datetime({ offset: false });
const count = (max = Number.MAX_SAFE_INTEGER) => z.number().int().min(0).max(max);
const positive = (max = Number.MAX_SAFE_INTEGER) => count(max).min(1);
const version = (value: number) => z.literal(value);
const object = <T extends z.ZodRawShape>(shape: T) => z.strictObject(shape);
const unique = <T>(items: T[], key: (value: T) => string) => new Set(items.map(key)).size === items.length;
export const relativePathSchema = text(PROTOCOL_LIMITS.pathBytes, 1).refine(value => !value.startsWith("/") && !value.includes("\\") && !value.includes(":") && !value.split("/").some(part => !part || part === "." || part === ".."), "Use a repository-relative path without traversal");

export const scopeSchema = object({ tenantId: identitySchema, workspaceId: identitySchema, projectId: identitySchema, runId: identitySchema, attemptId: identitySchema });
export const secretReferenceSchema = object({ id: identitySchema, version: positive(), purpose: z.enum(["model", "repository", "check"]) });
export const repositorySourceSchema = z.discriminatedUnion("kind", [
  object({ kind: z.literal("local"), alias: identitySchema }),
  object({ kind: z.literal("remote"), provider: z.literal("github"), repositoryId: identitySchema, grantId: identitySchema }),
]);
export const assignmentSchema = object({ mode: z.enum(["local", "cloud"]), runnerId: identitySchema, runnerVersion: text(128, 1) });
export const commandSchema = object({ id: identitySchema, toolRef: identitySchema, args: z.array(text(PROTOCOL_LIMITS.argumentBytes)).max(PROTOCOL_LIMITS.arguments), cwd: z.union([z.literal("."), relativePathSchema]), timeoutSeconds: positive(1800), secretRefs: z.array(identitySchema).max(16) })
  .refine(value => unique(value.secretRefs, id => id) && utf8Bytes(JSON.stringify(value)) <= PROTOCOL_LIMITS.commandBytes, "Command exceeds its byte budget or repeats a secret reference");
export const checkPlanSchema = object({ version: version(CHECK_PLAN_VERSION), commands: z.array(commandSchema).max(PROTOCOL_LIMITS.commands) })
  .refine(value => unique(value.commands, command => command.id), "Check command IDs must be unique");
export const modelRouteSchema = object({ id: identitySchema, provider: z.enum(["ollama", "openai", "anthropic", "gemini", "openrouter", "compatible"]), model: text(200, 1), modelVersion: text(200, 1), secretRef: identitySchema.optional() });
export const reviewerSchema = object({ id: identitySchema, engine: text(128, 1), model: text(200, 1), modelVersion: text(200, 1) });
export const policySchema = object({ version: version(POLICY_VERSION), digest: sha256Schema, review: z.enum(["required", "best-effort"]), sourceSharing: z.enum(["metadata-only", "approved-source"]), integrity: z.literal("required") });
export const limitsSchema = object({ inputBytes: positive(PROTOCOL_LIMITS.artifactTotalBytes), outputBytes: positive(PROTOCOL_LIMITS.artifactTotalBytes), maxArtifactBytes: positive(PROTOCOL_LIMITS.artifactBytes), maxArtifacts: positive(PROTOCOL_LIMITS.artifacts), maxEvents: positive(PROTOCOL_LIMITS.events), maxModelInputTokens: positive(2_000_000), maxModelOutputTokens: positive(100_000), maxRuntimeSeconds: positive(86_400) });
export const settingsSnapshotSchema = object({ version: version(SETTINGS_VERSION), maxAttempts: positive(5), modelRoute: modelRouteSchema, reviewer: reviewerSchema, setupPlan: z.array(commandSchema).max(8), checkPlan: checkPlanSchema, limits: limitsSchema });
export const artifactRoleSchema = z.enum(["source-snapshot", "diff", "check-log", "review-log", "integrity-report", "security-proof", "evidence", "answer", "diagnostic"]);
export const artifactDescriptorSchema = object({ id: identitySchema, objectKey: text(1024, 1).refine(value => !value.startsWith("/") && !value.includes("\\") && !value.includes(":") && !value.split("/").some(part => !part || part === "." || part === ".."), "Invalid private artifact object key"), sha256: sha256Schema, bytes: count(PROTOCOL_LIMITS.artifactBytes), role: artifactRoleSchema, mediaType: text(128, 1).regex(/^[\w.+-]+\/[\w.+-]+$/) });
export const artifactManifestSchema = object({ protocolVersion: version(WIRE_PROTOCOL_VERSION), scope: scopeSchema, artifacts: z.array(artifactDescriptorSchema).min(1).max(PROTOCOL_LIMITS.artifacts) })
  .refine(value => unique(value.artifacts, artifact => artifact.id) && unique(value.artifacts, artifact => artifact.objectKey) && value.artifacts.reduce((sum, artifact) => sum + artifact.bytes, 0) <= PROTOCOL_LIMITS.artifactTotalBytes, "Artifact manifest repeats identities/keys or exceeds its total byte limit");
export const candidateIdentitySchema = object({ baseSha: gitShaSchema, sha: gitShaSchema, treeHash: gitShaSchema });
export const securityTargetSchema = object({ findingId: identitySchema, package: text(200, 1), advisorySnapshotSha256: sha256Schema, baselineLockfileSha256: sha256Schema });
export const jobEnvelopeSchema = object({ protocolVersion: version(WIRE_PROTOCOL_VERSION), scope: scopeSchema, assignment: assignmentSchema,
  snapshot: object({ id: identitySchema, baseSha: gitShaSchema, treeHash: gitShaSchema, source: repositorySourceSchema }),
  task: object({ kind: z.enum(["change", "security-change", "verify", "ask"]), text: text(PROTOCOL_LIMITS.taskBytes, 3), securityTarget: securityTargetSchema.optional(), verifyTarget: candidateIdentitySchema.optional() }),
  permittedPaths: z.array(relativePathSchema).min(1).max(PROTOCOL_LIMITS.permittedPaths), settings: settingsSnapshotSchema, settingsDigest: sha256Schema,
  policy: policySchema, verificationVersion: version(VERIFICATION_VERSION), checkPlanDigest: sha256Schema,
  secretReferences: z.array(secretReferenceSchema).max(32), inputArtifacts: z.array(artifactDescriptorSchema).max(PROTOCOL_LIMITS.artifacts),
  budget: object({ reservationId: identitySchema, currency: z.string().regex(/^[A-Z]{3}$/), maxCostMicrounits: count(), maxModelTokens: positive(10_000_000) }),
  createdAt: timestampSchema, deadlineAt: timestampSchema,
}).superRefine((value, context) => {
  if ((value.task.kind === "security-change") !== Boolean(value.task.securityTarget)) context.addIssue({ code: "custom", path: ["task", "securityTarget"], message: "Security changes require their pinned finding; other tasks cannot carry one" });
  if ((value.task.kind === "verify") !== Boolean(value.task.verifyTarget)) context.addIssue({ code: "custom", path: ["task", "verifyTarget"], message: "Verify requires its pinned candidate; other tasks cannot carry one" });
  if (value.task.verifyTarget && value.task.verifyTarget.baseSha !== value.snapshot.baseSha) context.addIssue({ code: "custom", path: ["task", "verifyTarget", "baseSha"], message: "Verify target must use the comparison snapshot base" });
  if (!unique(value.permittedPaths, item => item) || !unique(value.secretReferences, item => item.id) || !unique(value.inputArtifacts, item => item.id) || !unique(value.inputArtifacts, item => item.objectKey)) context.addIssue({ code: "custom", message: "Job paths, secrets, artifact identities and object keys must be unique" });
  const duration = Date.parse(value.deadlineAt) - Date.parse(value.createdAt);
  if (duration <= 0 || duration > value.settings.limits.maxRuntimeSeconds * 1000) context.addIssue({ code: "custom", path: ["deadlineAt"], message: "Deadline exceeds the immutable runtime budget" });
  if (utf8Bytes(value.task.text) + value.inputArtifacts.reduce((sum, artifact) => sum + artifact.bytes, 0) > value.settings.limits.inputBytes) context.addIssue({ code: "custom", message: "Job inputs exceed the byte limit" });
  if (utf8Bytes(JSON.stringify(value)) > PROTOCOL_LIMITS.eventBytes) context.addIssue({ code: "custom", message: "Job metadata exceeds its UTF-8 byte limit" });
});
export const leaseSchema = object({ id: identitySchema, runnerId: identitySchema, fencingToken: positive(), issuedAt: timestampSchema, expiresAt: timestampSchema })
  .refine(value => Date.parse(value.expiresAt) > Date.parse(value.issuedAt), "Lease expiry must follow issuance");

export const checkResultSchema = object({ command: commandSchema, candidateSha: gitShaSchema, treeHash: gitShaSchema, state: z.enum(["passed", "failed", "error", "not-run"]), exitCode: z.number().int().min(-128).max(255).nullable(), error: text(PROTOCOL_LIMITS.messageBytes, 1).optional(), outputExcerpt: text(PROTOCOL_LIMITS.messageBytes), artifactId: identitySchema, completedAt: timestampSchema })
  .refine(value => value.state === "passed" ? value.exitCode === 0 && !value.error : value.state === "failed" ? value.exitCode !== null && value.exitCode !== 0 && !value.error : value.state === "error" ? Boolean(value.error) && value.exitCode === null : value.exitCode === null && !value.error, "Check exit/error state contradicts its result");
export const reviewResultSchema = object({ reviewer: reviewerSchema, candidateSha: gitShaSchema, treeHash: gitShaSchema, state: z.enum(["passed", "failed", "error", "skipped"]), coverage: z.enum(["complete", "incomplete", "skipped"]), findings: z.array(object({ id: identitySchema, file: relativePathSchema, line: positive(10_000_000).optional(), severity: z.enum(["info", "low", "medium", "high", "critical"]), body: text(2000, 1) })).max(PROTOCOL_LIMITS.findings), error: text(PROTOCOL_LIMITS.messageBytes, 1).optional(), artifactId: identitySchema, completedAt: timestampSchema })
  .refine(value => value.state === "error" ? Boolean(value.error) : !value.error, "Review errors must be explicit");
export const integrityResultSchema = object({ candidateSha: gitShaSchema, baseSha: gitShaSchema, treeHash: gitShaSchema, coverage: z.enum(["complete", "incomplete"]), artifactId: identitySchema, flags: z.array(object({ kind: z.enum(["test-deleted", "test-renamed", "assertions-removed", "tests-skipped", "test-config-changed"]), file: relativePathSchema, reason: text(1000, 1) })).max(100) });
export const securityProofSchema = object({ findingId: identitySchema, package: text(200, 1), scanner: text(128, 1), scannerVersion: text(128, 1), advisorySnapshotSha256: sha256Schema, baselineLockfileSha256: sha256Schema, candidateLockfileSha256: sha256Schema, baselinePresent: z.boolean(), candidatePresent: z.boolean(), baselineArtifactId: identitySchema, candidateArtifactId: identitySchema });
export const candidateEvidenceSchema = object({ protocolVersion: version(WIRE_PROTOCOL_VERSION), verificationVersion: version(VERIFICATION_VERSION), policyVersion: version(POLICY_VERSION), policyDigest: sha256Schema, checkPlanDigest: sha256Schema,
  scope: scopeSchema, provenance: z.enum(["platform-executed", "customer-runner-reported"]), candidate: candidateIdentitySchema, modelRoute: modelRouteSchema, runtime: assignmentSchema,
  checks: z.array(checkResultSchema).max(PROTOCOL_LIMITS.commands), review: reviewResultSchema, integrity: integrityResultSchema,
  diffArtifactId: identitySchema, evidenceArtifactId: identitySchema, security: securityProofSchema.optional(),
}).refine(value => unique(value.checks, check => check.command.id), "Evidence check IDs must be unique");

export const lifecycleSchema = z.enum(["queued", "leased", "running", "completed", "failed", "cancelled"]);
export const verificationStatusSchema = z.enum(["pending", "verified", "needs-attention", "blocked", "no-proposal"]);
export const reasonCodeSchema = z.enum(["evidence-missing", "checks-missing", "checks-failed", "checks-unavailable", "review-findings", "review-incomplete", "review-unavailable", "integrity-incomplete", "integrity-flags", "security-baseline-absent", "security-unresolved", "security-source-unchanged", "no-change-proposed", "execution-failed", "budget-exceeded", "deadline-exceeded", "cancelled-by-user"]);
export const phaseSchema = z.enum(["prepare", "diagnose", "recall", "plan", "edit", "validate", "review", "remember"]);
export const runnerCompletionOutcome = z.enum(["awaiting-local-approval", "no-change"]);
export const runnerFailureOutcome = z.enum(["model-busy", "model-unavailable"]);
export const runnerOutcomeSchema = z.union([runnerCompletionOutcome, runnerFailureOutcome]);
export type RunnerFailureOutcome = z.infer<typeof runnerFailureOutcome>;
export type RunnerOutcome = z.infer<typeof runnerOutcomeSchema>;
const eventHeader = { protocolVersion: version(WIRE_PROTOCOL_VERSION), scope: scopeSchema, runnerId: identitySchema, leaseId: identitySchema, fencingToken: positive(), sequence: positive(PROTOCOL_LIMITS.events), dedupId: identitySchema, occurredAt: timestampSchema };
export const runEventSchema = z.discriminatedUnion("type", [
  object({ ...eventHeader, type: z.literal("started") }),
  object({ ...eventHeader, type: z.literal("progress"), phase: phaseSchema, message: text(PROTOCOL_LIMITS.messageBytes) }),
  object({ ...eventHeader, type: z.literal("artifacts-committed"), manifest: artifactManifestSchema }),
  object({ ...eventHeader, type: z.literal("evidence-recorded"), evidence: candidateEvidenceSchema }),
  object({ ...eventHeader, type: z.literal("no-change"), reason: text(PROTOCOL_LIMITS.messageBytes, 1), artifactId: identitySchema }),
  object({ ...eventHeader, type: z.literal("completed"), runnerOutcome: runnerCompletionOutcome.optional() }),
  object({ ...eventHeader, type: z.literal("failed"), reason: z.enum(["execution-failed", "budget-exceeded", "deadline-exceeded"]), artifactId: identitySchema.optional(), runnerOutcome: runnerFailureOutcome.optional() }),
  object({ ...eventHeader, type: z.literal("cancelled"), reason: z.literal("cancelled-by-user") }),
]).refine(value => utf8Bytes(JSON.stringify(value)) <= PROTOCOL_LIMITS.eventBytes, "Event exceeds its UTF-8 byte limit");

const gitRef = text(300, 1).refine(value => !/\s|\.\.|@\{|\\|[~^:?*\[]/.test(value) && !value.startsWith("-") && !value.startsWith("/") && !value.endsWith("/") && !value.endsWith(".") && !value.includes("//"), "Invalid Git publication ref");
export const publicationTargetSchema = z.discriminatedUnion("kind", [
  object({ kind: z.literal("remote-pr"), repositoryId: identitySchema, grantId: identitySchema, baseRef: gitRef, baseSha: gitShaSchema, headOwner: identitySchema, headRef: gitRef, expectedHeadSha: gitShaSchema.nullable() }),
  object({ kind: z.literal("local-apply"), alias: identitySchema, sourceSnapshotId: identitySchema, sourceFingerprint: sha256Schema, baseSha: gitShaSchema }),
]);
export const approvalRecordSchema = object({ protocolVersion: version(WIRE_PROTOCOL_VERSION), policyVersion: version(POLICY_VERSION), verificationVersion: version(VERIFICATION_VERSION), scope: scopeSchema,
  id: identitySchema, userId: identitySchema, action: z.enum(["apply", "draft-pr", "update-pr"]), candidate: candidateIdentitySchema,
  evidenceDigest: sha256Schema, checkPlanDigest: sha256Schema, policyDigest: sha256Schema, target: publicationTargetSchema,
  title: text(200, 5), body: text(PROTOCOL_LIMITS.approvalBodyBytes), issuedAt: timestampSchema, expiresAt: timestampSchema,
}).refine(value => Date.parse(value.expiresAt) > Date.parse(value.issuedAt) && Date.parse(value.expiresAt) - Date.parse(value.issuedAt) <= 3600_000, "Approval expires within one hour of issuance")
  .refine(value => value.action === "apply" ? value.target.kind === "local-apply" : value.target.kind === "remote-pr", "Approval action and target kind differ");

export type ProtocolScope = z.infer<typeof scopeSchema>;
export type JobEnvelope = z.infer<typeof jobEnvelopeSchema>;
export type ExecutionLease = z.infer<typeof leaseSchema>;
export type ArtifactDescriptor = z.infer<typeof artifactDescriptorSchema>;
export type CandidateEvidence = z.infer<typeof candidateEvidenceSchema>;
export type RunEvent = z.infer<typeof runEventSchema>;
export type ApprovalRecord = z.infer<typeof approvalRecordSchema>;
export type JobLifecycle = z.infer<typeof lifecycleSchema>;
export type VerificationStatus = z.infer<typeof verificationStatusSchema>;
export type ProtocolReasonCode = z.infer<typeof reasonCodeSchema>;
