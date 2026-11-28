import { randomUUID } from "node:crypto";
import type { PoolClient, QueryResultRow } from "pg";
import { z } from "zod";
import { createExecutionState, parseJobEnvelope, protocolDigest, identitySchema, scopeSchema, sha256Schema, type JobAuthority, type JobEnvelope, type RunEvent } from "../../protocol";
import { phaseSchema, reasonCodeSchema, runnerOutcomeSchema, verificationStatusSchema } from "../../protocol/schemas";
import { localRunnerTaskReference, runnerMayReceive } from "../../protocol/runner";
import { HostedPersistenceError, type HostedRun, type WorkspaceScope } from "./types";
import type { HostedJob, HostedJobEvent, HostedSchedulingTransaction, JobAdmission, JobSupportDetails, StagedRunPreview, SubmitJobInput } from "./scheduling-types";

const uuid = z.uuid();
const revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER - 1);
const supportEvent = z.object({
  cursor: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  type: z.enum(["started", "progress", "artifacts-committed", "evidence-recorded", "no-change", "completed", "failed", "cancelled"]),
  acceptedAt: z.iso.datetime({ offset: true }),
});
const terminalReason = z.enum(["execution-failed", "budget-exceeded", "deadline-exceeded", "cancelled-by-user"]);
const inputSchema = z.strictObject({ runId: uuid, expectedRunRevision: revision, idempotencyKey: z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/), executionMode: z.enum(["local", "cloud"]), deadlineSeconds: z.number().int().min(1).max(2_700).optional(), expectedTemplateRevision: revision.optional() });
const bindingSchema = z.strictObject({ tenantId: uuid, workspaceId: uuid, projectId: uuid });
const authoritySchema = z.strictObject({
  scope: scopeSchema, jobDigest: sha256Schema, reservationId: identitySchema,
  secretReferences: z.array(z.never()), artifacts: z.array(z.never()),
  toolGrants: z.array(z.strictObject({ id: identitySchema, runnerId: identitySchema, binding: bindingSchema })).max(40),
  repositoryGrants: z.array(z.strictObject({ id: identitySchema, repositoryId: identitySchema, binding: bindingSchema })).max(32),
  localAliases: z.array(z.strictObject({ alias: identitySchema, runnerId: identitySchema, binding: bindingSchema })).max(32),
});
export const jobProjectionColumns = `id, tenant_id AS "tenantId", workspace_id AS "workspaceId", project_id AS "projectId", run_id AS "runId",
  run_revision AS "runRevision", queue_status AS "queueStatus", execution_mode AS "executionMode", revision, attempt_count AS "attemptCount",
  current_attempt_id AS "currentAttemptId", cancellation_requested AS "cancellationRequested", workflow_phase AS "workflowPhase",
  state_json->'verification' AS verification, state_json->>'runnerOutcome' AS "runnerOutcome", event_cursor AS "lastEventCursor", deadline_at AS "deadlineAt", created_at AS "createdAt", updated_at AS "updatedAt"`;
const iso = (value: unknown) => (value instanceof Date ? value : new Date(String(value))).toISOString();
export function projectScheduledJob(row: QueryResultRow): HostedJob {
  const { runnerOutcome, ...projection } = row;
  const outcome = runnerOutcomeSchema.safeParse(runnerOutcome).data;
  return { ...projection, ...(outcome ? { runnerOutcome: outcome } : {}),
    runRevision: Number(row.runRevision), revision: Number(row.revision), attemptCount: Number(row.attemptCount), lastEventCursor: Number(row.lastEventCursor),
    currentAttemptId: row.currentAttemptId ?? null, workflowPhase: row.workflowPhase ?? null, createdAt: iso(row.createdAt), updatedAt: iso(row.updatedAt), deadlineAt: iso(row.deadlineAt) } as HostedJob;
}
/** Customer delivery uses a detached projection. Private artifact keys remain in
 * the trusted wire receipt, but never enter API history or exports. */
function omitPrivateArtifactKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(omitPrivateArtifactKeys);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([key]) => key !== "objectKey").map(([key, item]) => [key, omitPrivateArtifactKeys(item)]));
  return value;
}
export function projectAcceptedJobEvent(row: QueryResultRow): HostedJobEvent {
  const payload = row.payload as RunEvent;
  return { jobId: String(row.jobId), cursor: Number(row.cursor), attemptId: String(row.attemptId), sequence: Number(row.sequence), type: payload.type,
    payload: omitPrivateArtifactKeys(payload) as Readonly<Record<string, unknown>>, acceptedAt: iso(row.acceptedAt) };
}
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new HostedPersistenceError("invalid_input", "The scheduling request is invalid.");
  return result.data;
}
function configurationError(cause?: unknown) { return new HostedPersistenceError("execution_configuration_required", "Configure and authorize a local execution template before submitting this run.", { cause }); }
/** The application never accepts execution authority or raw commands on a job
 * request. It seals an operator-owned P2 template against the current run. */
export class ScopedScheduling implements HostedSchedulingTransaction {
  constructor(private readonly client: PoolClient, private readonly scope: WorkspaceScope, private readonly check: (write?: boolean) => void, private readonly readRun: (id: string) => Promise<HostedRun>) {}
  private get binding() { return [this.scope.tenantId, this.scope.workspaceId]; }
  private async template(projectId: string) {
    const result = await this.client.query("SELECT revision,job_json,authority_json FROM automatecli.project_execution_templates WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3 AND enabled", [...this.binding, projectId]);
    if (!result.rows[0]) throw configurationError();
    return result.rows[0];
  }
  private stagedPreview(run: HostedRun, template: QueryResultRow, job: JobEnvelope): StagedRunPreview {
    if (run.status !== "draft" || !localRunnerTaskReference.safeParse(run.task).success || job.task.text !== run.task || job.task.kind !== "change" ||
      job.scope.tenantId !== this.scope.tenantId || job.scope.workspaceId !== this.scope.workspaceId || job.scope.projectId !== run.projectId || job.scope.runId !== run.id ||
      job.assignment.mode !== "local" || job.snapshot.source.kind !== "local" || !runnerMayReceive(job) || job.settings.maxAttempts !== 1 || job.settings.setupPlan.length || job.policy.review !== "required") throw configurationError();
    return { templateRevision: parse(revision, Number(template.revision)), runnerId: job.assignment.runnerId, alias: job.snapshot.source.alias,
      baseSha: job.snapshot.baseSha, model: job.settings.modelRoute.model, sharing: job.policy.sourceSharing,
      deadlineSeconds: Math.min(2_700, job.settings.limits.maxRuntimeSeconds) };
  }
  async previewStagedRun(value: string) {
    this.check(true);
    const run = await this.readRun(parse(uuid, value));
    const template = await this.template(run.projectId);
    try { return this.stagedPreview(run, template, parseJobEnvelope(template.job_json, authoritySchema.parse(template.authority_json))); }
    catch (cause) { throw configurationError(cause); }
  }
  async getJob(value: string) {
    this.check(); const id = parse(uuid, value);
    const result = await this.client.query(`SELECT ${jobProjectionColumns} FROM automatecli.jobs WHERE tenant_id=$1 AND workspace_id=$2 AND id=$3`, [...this.binding, id]);
    if (!result.rows[0]) throw new HostedPersistenceError("not_found", "The job is unavailable in this workspace.");
    return projectScheduledJob(result.rows[0]);
  }
  async supportDetails(value: string): Promise<JobSupportDetails> {
    this.check();
    const id = parse(uuid, value);
    const { rows: [row] } = await this.client.query(`SELECT j.run_id,j.queue_status,j.execution_mode,j.attempt_count,j.cancellation_requested,
      j.workflow_phase,j.created_at,j.updated_at,j.deadline_at,j.event_cursor,
      j.state_json->'verification'->>'status' AS verification_status,
      j.state_json->'verification'->'reasonCodes' AS verification_reasons,
      j.state_json->>'runnerOutcome' AS runner_outcome,
      (SELECT coalesce(json_agg(event ORDER BY event.cursor),'[]'::json) FROM (
        SELECT e.cursor,e.created_at AS "acceptedAt",e.payload->>'type' AS type,
          CASE WHEN e.payload->>'type' IN ('failed','cancelled') THEN e.payload->>'reason' END AS reason,
          CASE WHEN e.payload->>'type'='progress' THEN e.payload->>'phase' END AS phase
        FROM automatecli.job_events e WHERE (e.tenant_id,e.workspace_id,e.job_id)=(j.tenant_id,j.workspace_id,j.id)
        ORDER BY e.cursor DESC LIMIT 20
      ) event) AS events
      FROM automatecli.jobs j WHERE j.tenant_id=$1 AND j.workspace_id=$2 AND j.id=$3`, [...this.binding, id]);
    if (!row) throw new HostedPersistenceError("not_found", "The job is unavailable in this workspace.");
    const events = (row.events as unknown[]).flatMap(item => {
      const event = supportEvent.safeParse(item);
      if (!event.success) return [];
      const fields = item as { phase?: unknown; reason?: unknown };
      const phase = event.data.type === "progress" ? phaseSchema.safeParse(fields.phase).data : undefined;
      const reason = event.data.type === "failed" || event.data.type === "cancelled" ? terminalReason.safeParse(fields.reason).data : undefined;
      return [{ ...event.data, acceptedAt: iso(event.data.acceptedAt), ...(phase && { phase }), ...(reason && { reason }) }];
    });
    const storedReasons: unknown = row.verification_reasons;
    const reasonCodes = Array.isArray(storedReasons)
      ? [...new Set(storedReasons.flatMap((code: unknown) => {
        const checked = reasonCodeSchema.safeParse(code);
        return checked.success ? [checked.data] : [];
      }))] : [];
    return { schemaVersion: 1, jobId: id, runId: uuid.parse(row.run_id),
      queueStatus: z.enum(["queued", "leased", "running", "cancel_requested", "reconciliation_required", "completed", "failed", "cancelled"]).parse(row.queue_status),
      executionMode: z.enum(["local", "cloud"]).parse(row.execution_mode), attemptCount: z.number().int().nonnegative().max(2).parse(row.attempt_count),
      cancellationRequested: z.boolean().parse(row.cancellation_requested),
      phase: phaseSchema.safeParse(row.workflow_phase).data ?? null,
      outcome: runnerOutcomeSchema.safeParse(row.runner_outcome).data ?? null,
      verification: { status: verificationStatusSchema.safeParse(row.verification_status).data ?? null, reasonCodes },
      createdAt: iso(row.created_at), updatedAt: iso(row.updated_at), deadlineAt: iso(row.deadline_at),
      omittedEvents: Number(row.event_cursor) - events.length, events };
  }
  async listJobs(value?: string) {
    this.check(); const runId = value === undefined ? null : parse(uuid, value);
    const result = await this.client.query(`SELECT ${jobProjectionColumns} FROM automatecli.jobs WHERE tenant_id=$1 AND workspace_id=$2 AND ($3::uuid IS NULL OR run_id=$3) ORDER BY created_at,id LIMIT 101`, [...this.binding, runId]);
    if (result.rows.length > 100) throw new HostedPersistenceError("invalid_input", "This job listing exceeds the bounded qualification limit.");
    return result.rows.map(projectScheduledJob);
  }
  async listJobEvents(jobValue: string, afterValue = 0, limitValue = 100): Promise<HostedJobEvent[]> {
    this.check(); const id = parse(uuid, jobValue), after = parse(z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), afterValue), limit = parse(z.number().int().min(1).max(100), limitValue);
    await this.getJob(id);
    const result = await this.client.query(`SELECT job_id AS "jobId",cursor,attempt_id AS "attemptId",sequence,payload,created_at AS "acceptedAt" FROM automatecli.job_events
      WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3 AND cursor>$4 ORDER BY cursor LIMIT $5`, [...this.binding, id, after, limit]);
    return result.rows.map(projectAcceptedJobEvent);
  }
  async submitJob(value: SubmitJobInput): Promise<JobAdmission> {
    this.check(true); const input = parse(inputSchema, value);
    if (input.executionMode !== "local") throw new HostedPersistenceError("execution_mode_unavailable", "Cloud and paid execution are disabled under the zero-spend operating cap.");
    const requestDigest = protocolDigest({ runId: input.runId, expectedRunRevision: input.expectedRunRevision, executionMode: input.executionMode, deadlineSeconds: input.deadlineSeconds ?? null,
      ...(input.expectedTemplateRevision === undefined ? {} : { expectedTemplateRevision: input.expectedTemplateRevision }) });
    const existing = await this.client.query("SELECT id,request_digest FROM automatecli.jobs WHERE tenant_id=$1 AND workspace_id=$2 AND idempotency_key=$3", [...this.binding, input.idempotencyKey]);
    if (existing.rows[0]) {
      if (existing.rows[0].request_digest !== requestDigest) throw new HostedPersistenceError("revision_conflict", "This idempotency key already identifies a different scheduling request.");
      return { job: await this.getJob(existing.rows[0].id), duplicate: true };
    }
    const run = await this.readRun(input.runId);
    if (run.revision !== input.expectedRunRevision || run.status !== "draft") throw new HostedPersistenceError("revision_conflict", "The run changed or was cancelled. Reload it before scheduling.");
    if (run.task.length < 3) throw new HostedPersistenceError("invalid_input", "Scheduling requires a task with at least three characters.");
    const template = await this.template(run.projectId);
    let job: JobEnvelope, authority: JobAuthority;
    try {
      const originalAuthority = authoritySchema.parse(template.authority_json);
      const original = parseJobEnvelope(template.job_json, originalAuthority);
      if (original.scope.tenantId !== this.scope.tenantId || original.scope.workspaceId !== this.scope.workspaceId || original.scope.projectId !== run.projectId ||
        original.assignment.mode !== "local" || original.snapshot.source.kind !== "local" || original.settings.modelRoute.provider !== "ollama" || original.budget.maxCostMicrounits !== 0 ||
        original.secretReferences.length || original.inputArtifacts.length || original.settings.modelRoute.secretRef || original.settings.maxAttempts > 2) throw configurationError();
      const deadlineSeconds = input.deadlineSeconds ?? Math.min(2_700, original.settings.limits.maxRuntimeSeconds);
      if (input.expectedTemplateRevision !== undefined) {
        const staged = this.stagedPreview(run, template, original);
        if (staged.templateRevision !== input.expectedTemplateRevision || staged.deadlineSeconds !== deadlineSeconds) throw new HostedPersistenceError("revision_conflict", "The reviewed execution configuration changed.");
      }
      if (deadlineSeconds > original.settings.limits.maxRuntimeSeconds) throw new HostedPersistenceError("invalid_input", "The requested deadline exceeds the operator-approved runtime limit.");
      const now = (await this.client.query("SELECT clock_timestamp() AS now")).rows[0].now as Date;
      const scope = { tenantId: this.scope.tenantId, workspaceId: this.scope.workspaceId, projectId: run.projectId, runId: run.id, attemptId: randomUUID() };
      const reservationId = randomUUID();
      job = { ...structuredClone(original), scope, task: { ...original.task, text: run.task }, budget: { ...original.budget, reservationId }, createdAt: now.toISOString(), deadlineAt: new Date(now.getTime() + deadlineSeconds * 1000).toISOString() };
      authority = { ...structuredClone(originalAuthority), scope, jobDigest: protocolDigest(job), reservationId };
      const state = createExecutionState(job, authority);
      const admitted = await this.client.query("SELECT * FROM automatecli.submit_job($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10::jsonb)", [run.id, input.expectedRunRevision, input.idempotencyKey, input.executionMode, deadlineSeconds, job.settings.maxAttempts, requestDigest, JSON.stringify(job), JSON.stringify(authority), JSON.stringify(state)]);
      if (!admitted.rows[0]?.id) throw new HostedPersistenceError("persistence_unavailable", "The scheduling ledger did not confirm admission.");
      if (input.expectedTemplateRevision !== undefined && Number(admitted.rows[0].template_revision) !== input.expectedTemplateRevision) throw new HostedPersistenceError("revision_conflict", "The reviewed execution configuration changed.");
      return { job: await this.getJob(admitted.rows[0].id), duplicate: admitted.rows[0].duplicate === true || admitted.rows[0].idempotency_key === input.idempotencyKey && admitted.rows[0].job_json?.scope?.attemptId !== scope.attemptId };
    } catch (error) {
      if (error instanceof HostedPersistenceError) throw error;
      if ((error as { code?: string })?.code && /^[0-9A-Z]{5}$/.test((error as { code: string }).code)) throw error;
      throw configurationError(error);
    }
  }
  async cancelJob(value: string, expectedValue: number) {
    this.check(true); const id = parse(uuid, value), expected = parse(revision, expectedValue);
    await this.getJob(id);
    await this.client.query("SELECT * FROM automatecli.cancel_job($1,$2)", [id, expected]);
    return this.getJob(id);
  }
}
