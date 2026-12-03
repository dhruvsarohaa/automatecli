import { z } from "zod";
import type { StoreData } from "./types";

const text = z.string();
const nonempty = text.min(1);
const identity = nonempty.regex(/^[\w-]+$/);
const count = z.number().int().nonnegative();
const number = z.number().finite();
const strings = z.array(text);
const object = <T extends z.ZodRawShape>(shape: T) => z.object(shape).passthrough();
const sha256 = text.regex(/^[a-f0-9]{64}$/i), revision = text.regex(/^[a-f0-9]{40,64}$/i);
const runnerCapability = object({ id: z.literal("npm-advisory-check"), version: z.literal(1), package: nonempty, source: object({ lockfile: z.literal("package-lock.json"), lockfileSha256: sha256, manifestSha256: sha256, revision: revision.optional(), capturedAt: text }), snapshot: object({ sha256, reportSha256: sha256, capturedAt: text, reportVersion: z.literal(2), advisories: z.array(object({ id: text, package: text, range: text, title: text, severity: text, url: text.optional() })), packages: z.record(text, strings) }) });
export const commandSchema = object({ command: nonempty.refine(value => value.trim().length > 0 && !value.includes("\0"), "Invalid executable"), args: z.array(text.refine(value => !value.includes("\0"), "Invalid command argument")), restartPolicy: z.enum(["rerun", "manual"]).optional(), runnerCapability: runnerCapability.optional() });
const commandList = z.array(commandSchema);
const connection = object({ mode: z.enum(["api", "local", "account"]), provider: z.enum(["openai", "anthropic", "gemini", "openrouter", "compatible", "ollama"]), baseUrl: text.optional(), tool: z.enum(["codex", "claude", "antigravity"]).optional(), executable: commandSchema.optional() });
const settings = object({
  aider: commandSchema.optional(), greptile: commandSchema.optional(), python: commandSchema.optional(),
  model: text.optional(), memoryProvider: z.enum(["gemini", "openai", "compatible"]).optional(),
  memoryModel: text.optional(), embeddingModel: text.optional(), rerankerModel: text.optional(), memoryBaseUrl: text.optional(), embeddingBaseUrl: text.optional(),
  maxAttempts: z.number().int().positive().optional(), timeoutSeconds: z.number().positive().finite().optional(),
  phaseTimeoutSeconds: z.record(text, z.number().positive().finite()).optional(),
  modelCapacity: z.strictObject({ contextTokens: count.positive().max(1048576).optional(), outputTokens: count.positive().max(1048576).optional(), queueTimeoutSeconds: number.positive().max(1800).optional() }).optional(),
  engineRegistry: object({ repair: text.optional(), review: text.optional(), memory: text.optional() }).optional(),
  codingConnection: connection.optional(), accountExecutables: z.record(z.enum(["codex", "claude", "antigravity"]), commandSchema.optional()).optional(),
  memoryMode: z.enum(["local", "hybrid"]).optional(), graphRecall: z.boolean().optional(), planningModel: text.optional(), reviewMode: z.enum(["selected-model", "greptile"]).optional(),
  aiderArchitect: z.boolean().optional(), editorModel: text.optional(), reviewPolicy: z.enum(["required", "best_effort"]).optional(), codingBaseUrl: text.optional(),
  modelReview: object({ baseUrl: text, model: text }).optional(), memoryPolicy: z.enum(["required", "optional", "local_only"]).optional(), learning: object({ enabled: z.boolean() }).optional(),
});
const runtime = object({ mode: z.enum(["host", "container"]), image: text.optional(), toolchain: text, requirements: strings, notes: strings });
const capability = object({ status: z.enum(["ready", "needs_action", "not_checked", "unavailable"]), detail: text, action: z.enum(["check", "settings", "engines"]).optional() });
const readiness = object({ checkedAt: text, ready: z.boolean(), items: z.array(object({ id: nonempty, name: text, status: z.enum(["ready", "warning", "action_required", "not_checked"]), detail: text, action: text.optional(), url: text.optional() })), scope: z.enum(["inspection", "repair"]).optional(), inspection: object({ ready: z.boolean(), revision: text.optional() }).optional(), policy: object({ review: z.enum(["required", "best_effort", "skipped"]), memory: z.enum(["required", "transient_fallback", "optional", "local_only"]) }).optional() });
const project = object({
  revision: count.max(Number.MAX_SAFE_INTEGER).optional(),
  id: identity, name: text, path: nonempty, namespace: nonempty, baseBranch: nonempty, language: text, setup: commandList, checks: commandList, createdAt: text,
  sourceUrl: text.optional(), managed: z.boolean().optional(), autoConfigure: z.boolean().optional(), runtime: runtime.optional(), readiness: readiness.optional(),
  pinnedMemories: strings.optional(), visibility: z.enum(["public", "private", "unknown"]).optional(), contextPolicy: z.enum(["local-only", "scoped", "public"]).optional(), contextPaths: strings.optional(), allowHostedReview: z.boolean().optional(), smartContext: z.boolean().optional(),
  source: object({ kind: z.enum(["local_git", "remote_git", "local_folder"]), location: nonempty, ownership: z.enum(["user", "application", "unknown"]), provider: z.literal("github").optional(), initialRevision: text.optional() }).optional(),
  capabilities: object({ inspection: capability, repair: capability, review: capability, memory: capability, publication: capability }).optional(),
  folder: object({ rootIdentity: nonempty, snapshotId: nonempty, snapshots: z.array(object({ id: identity, path: nonempty, manifestPath: nonempty, revision: text, fingerprint: text, createdAt: text })) }).optional(),
});
const phaseId = z.enum(["prepare", "diagnose", "recall", "plan", "edit", "validate", "review", "remember"]);
const phase = object({ id: phaseId, status: z.enum(["pending", "running", "done", "failed", "skipped"]), detail: text });
const check = object({ command: commandSchema, code: z.number().int().nullable(), output: text, at: text, error: text.optional(), commitSha: text.optional(), treeHash: text.optional(), observations: z.array(object({ message: text, file: text.optional(), line: count.optional(), column: count.optional(), outputLine: count, sourceText: text })).optional() });
const integrityFlag = object({ file: text, kind: z.enum(["test_deleted", "test_renamed", "assertions_removed", "tests_skipped", "test_config_changed"]), reason: text });
const operationStats = object({ calls: count, failed: count, cancelled: count, totalMs: number.nonnegative(), maxMs: number.nonnegative(), lastMs: number.nonnegative() });
const category = z.enum(["context", "model", "apply", "validation", "fallback", "persistence", "review", "agent"]);
const capacity = z.strictObject({ effectiveContextTokens: count.positive(), advertisedContextTokens: count.positive().optional(), runtimeContextTokens: count.positive().optional(), operatorContextCap: count.positive().optional(), outputTokens: count.positive(), estimatedInputTokens: count, inputBudgetTokens: z.number().int(), safetyTokens: count, estimator: z.literal("utf8-bytes-conservative"), source: z.enum(["loaded-runtime", "requested-local-context", "conservative-default"]), runtimeVerified: z.boolean(), observedAt: z.iso.datetime(), metadataUnavailable: z.boolean().optional() });
const modelCall = z.strictObject({ version: z.literal(1), endpoint: text, model: text, step: text.optional(), startedAt: z.iso.datetime(), completedAt: z.iso.datetime(), queueMs: number.nonnegative(), metadataMs: number.nonnegative(), requestMs: number.nonnegative(), retryWaitMs: number.nonnegative(), attempts: count, outcome: z.enum(["answered", "failed", "cancelled", "busy"]), capacity: capacity.optional() });
const metrics = object({ version: z.literal(1), startedAt: text, updatedAt: text, durationMs: number.nonnegative(), sessions: count, active: z.boolean(), incomplete: z.boolean().optional(), outcome: z.enum(["running", "candidate-ready", "findings", "completed", "no-change", "blocked", "cancelled"]), operations: z.record(category, operationStats.optional()), counters: object({ editExecutions: count, corrections: count, fallbacks: count, retries: count.optional(), retriesByCause: z.record(text, count).optional() }), modelCalls: z.array(modelCall).max(60).optional(), samples: z.array(object({ category, purpose: text.optional(), phase: count.optional(), attempt: count, ms: number.nonnegative(), status: z.enum(["ok", "failed", "cancelled"]), at: text })) });
const implementationStatus = z.enum(["pending", "building", "completed", "applied", "validating", "verified", "failed", "cancelled", "no-change-needed"]);
const implementationPhase = object({ id: nonempty.optional(), number: count, title: text, description: text, status: implementationStatus, dependencies: strings.optional(), acceptanceCriteria: strings.optional(), permittedFiles: strings.optional(), error: text.optional(), attempts: z.array(object({ attempt: count, operation: z.enum(["direct", "format-correction"]), status: implementationStatus, startedAt: text, finishedAt: text.optional(), elapsedMs: number.nonnegative().optional(), error: text.optional(), reason: text.optional(), files: strings.optional() })).optional(), validation: object({ candidateSha: text, checks: count, passed: z.boolean(), at: text }).optional(), executions: z.array(object({ id: identity, phase: count, attempt: count, startedAt: text, deadlineAt: text, budgetMs: number.positive(), status: z.enum(["running", "succeeded", "failed", "cancelled", "timed-out"]), stage: text, finishedAt: text.optional(), elapsedMs: number.nonnegative().optional(), reason: text.optional(), snapshot: text.optional(), outputs: strings, captureError: text.optional(), resumeBlocked: text.optional(), admissionSha256: sha256.optional(), beforeIdentity: sha256.optional(), afterIdentity: sha256.optional() })).optional() });
const contributionStatus = object({ checkedAt: text, state: z.enum(["draft", "open", "merged", "closed"]), ci: object({ state: z.enum(["passing", "failing", "pending", "none"]), failing: strings, total: count }), reviewDecision: text, feedback: z.array(object({ id: nonempty, kind: z.enum(["review", "inline", "comment"]), author: text, bot: z.boolean(), body: text, file: text.optional(), line: count.optional(), verdict: text.optional(), at: text, stale: z.boolean().optional(), resolved: z.boolean().optional(), commitSha: text.optional() })), headSha: text.optional(), baseSha: text.optional(), headBranch: text.optional(), headOwner: text.optional() });
const contribution = object({ url: nonempty, number: z.number().int().positive(), upstream: nonempty, head: nonempty, sha: nonempty, openedAt: text, draft: z.boolean(), title: text.optional(), status: contributionStatus.optional(), updates: z.array(object({ sha: nonempty, at: text, runId: identity, message: text })).optional() });
const run = object({
  id: identity, projectId: identity, projectName: text, task: text, createdAt: text, updatedAt: text,
  status: z.enum(["running", "awaiting_fix", "awaiting_memory", "completed", "blocked", "failed", "cancelled"]), phases: z.array(phase), attempt: count, branch: text, worktree: text,
  baseSha: text, candidateSha: text, reviewedSha: text, settings,
  facts: z.array(object({ uuid: nonempty, fact: text, source: strings, validAt: text.optional(), invalidAt: text.optional(), kind: z.enum(["accepted", "checked", "diagnostic", "context", "test", "preference", "intent"]).optional(), commitSha: text.optional(), acceptance: z.enum(["explicit_user_acceptance", "automatic_candidate_check"]).optional() })), findings: z.array(object({ id: nonempty, file: text, line: count.optional(), severity: text, body: text })), checks: z.array(check), diff: text, changedFiles: strings,
  events: z.array(object({ at: text, phase: phaseId, message: text })),
  metrics: metrics.optional(), revision: count.optional(), snapshotRevision: count.optional(), sourceSnapshotId: text.optional(), kind: z.enum(["change", "ask", "verify"]).optional(),
  contribution: contribution.optional(), followUpOf: identity.optional(), publicationOf: identity.optional(), contributionUpdate: object({ sha: nonempty, at: text }).optional(), validationSetup: commandList.optional(),
  integrity: object({ baseSha: text, candidateSha: text, flags: z.array(integrityFlag) }).optional(),
  verify: object({ headRef: text, baseRef: text.optional(), diffSha256: text.optional(), integrity: z.array(integrityFlag), reviewEngine: text.optional(), reviewerKind: z.enum(["local", "hosted", "saved-settings"]).optional(), reviewer: object({ kind: z.enum(["local", "hosted", "saved-settings"]), engine: text.nullable(), model: text.nullable(), endpointHost: text.nullable() }).optional(), reviewHint: text.optional(), reviewerUnavailable: z.boolean().optional(), verdict: object({ status: z.enum(["verified", "needs_attention", "blocked"]), reasons: strings }).optional() }).optional(),
  answer: text.optional(), reviewEvidence: object({ engine: text, model: text.optional(), endpoint: text.optional(), commit: text, coverage: z.enum(["complete", "incomplete"]), files: strings, summary: text.optional(), reason: text.optional(), modelCall: modelCall.optional() }).optional(), recallStatus: z.enum(["recalled", "unavailable", "disabled"]).optional(),
  error: text.optional(), reviewError: text.optional(), memoryNote: text.optional(), comparisonBranch: text.optional(), originalDirty: z.boolean().optional(), memoryReceipts: z.array(object({ id: identity, kind: z.enum(["outcome", "accepted", "diagnostic"]), status: z.enum(["local", "pending", "synced", "local_only"]), createdAt: text, attempts: count, episodeId: text.optional(), error: text.optional(), nextRetryAt: text.optional() })).optional(),
  baseline: object({ startedAt: text, completedAt: text.optional(), checks: z.array(check), plan: commandList }).optional(), validationRuntime: runtime.optional(), snapshotId: text.optional(), implementationPlan: text.optional(), implementationPhases: z.array(implementationPhase).optional(), phaseResume: object({ index: count, attempt: count, identity: text, receiptId: identity }).optional(), executionRecovery: z.strictObject({ version: z.literal(1), decision: z.enum(["available", "blocked"]), stage: z.enum(["prepare", "setup", "baseline", "context", "edit", "commit", "validate", "review"]), operationId: text, attempt: count, identity: sha256.optional(), setupIndex: count.optional(), phaseIndex: count.optional(), reason: text, at: z.iso.datetime() }).optional(), currentPhaseIndex: count.optional(),
  contextPacket: object({ text, files: strings, characters: count, policy: text, checks: object({ passed: count, failed: count }), createdAt: text }).optional(),
  folderApply: object({ status: z.enum(["applied", "conflict", "partial", "restored"]), candidateSha: text, snapshotId: text, at: text, applied: strings, conflicts: z.array(object({ path: text, reason: text })), backupDirectory: text.optional() }).optional(),
});
const store = object({ schemaVersion: count.optional(), settings, projects: z.array(project), runs: z.array(run), tombstones: z.array(object({ uuid: nonempty, namespace: nonempty, deletedAt: text })).optional(), imports: z.array(object({ id: identity, source: object({ path: text.optional(), url: text.optional() }), status: z.enum(["running", "completed", "cancelled", "failed", "interrupted"]), startedAt: text, updatedAt: text, projectId: identity.optional(), error: text.optional(), staging: object({ path: nonempty, ownership: z.literal("application") }).optional() })).optional(), revision: count.optional(), persistence: object({ status: z.enum(["healthy", "error"]), error: text.optional(), lastSavedAt: text.optional(), measurements: operationStats.optional() }).optional() });

/** Validation never transforms a historical record or drops unknown fields. */
export function storeSchemaIssues(value: unknown): string[] {
  const result = store.safeParse(value);
  if (!result.success) return result.error.issues.slice(0, 12).map(issue => `${issue.path.join(".") || "state"}: ${issue.message}`);
  for (const key of ["projects", "runs", "imports"] as const) {
    const records = result.data[key] || [];
    if (new Set(records.map(record => record.id)).size !== records.length) return [`${key}: duplicate record identity`];
  }
  return [];
}
export function validateStoreSchema(value: unknown): value is StoreData { return storeSchemaIssues(value).length === 0; }
