import { randomUUID } from "node:crypto";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { z } from "zod";
import { identitySchema, protocolDigest, grantExecutionLease, renewExecutionLease, reduceExecutionEvent, reassignExecutionAttempt, cancelExecutionState,
  ProtocolError, type AcceptanceContext, type AuthorizedArtifact, type ExecutionLease, type ExecutionState, type JobAuthority, type JobEnvelope, type RunEvent } from "../protocol";
import { localRunnerTaskReference, runnerMayReceive } from "../protocol/runner";

export type DispatchClaim = Readonly<{ jobId: string; attemptId: string; job: JobEnvelope; state: ExecutionState; lease: ExecutionLease; heartbeatSeconds: number }>;
type DispatchIdentity = Pick<DispatchClaim, "jobId" | "attemptId"> & { lease: Pick<ExecutionLease, "id" | "runnerId" | "fencingToken"> };
type DispatchDelivery = DispatchClaim & { eventCursor: number };
export type RunnerDispatchAccess = Readonly<{ workspaceId: string; deviceId: string; protocolVersion: number; credentialDigest: string }>;
export type OutboxMessage = Readonly<{ id: string; jobId: string; topic: string; payload: Record<string, unknown>; deliveryCount: number }>;
export class DispatcherError extends Error {
  constructor(readonly code: "invalid_input" | "worker_denied" | "lease_stale" | "cancel_requested" | "reconciliation_invalid" | "job_not_found" | "persistence_unavailable", message: string) { super(message); this.name = "DispatcherError"; }
}
type Settings = { global_slots: number; global_queue_limit: number; active_count: number; heartbeat_seconds: number; lease_seconds: number; next_fence: string };
type Row = QueryResultRow & { id: string; tenant_id: string; workspace_id: string; project_id: string; queue_status: string; revision: string; current_attempt_id: string; attempt_count: number; max_attempts: number; cancellation_requested: boolean; retry_authorized: boolean; deadline_at: Date; event_cursor: string; job_json: JobEnvelope; authority_json: JobAuthority; state_json: ExecutionState };
const integer = (value: unknown) => z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).parse(Number(value));
const iso = (value: unknown) => (value instanceof Date ? value : new Date(String(value))).toISOString();
const boundedReason = (value: string) => z.string().min(1).max(4000).refine(text => Buffer.byteLength(text) <= 4000 && !text.includes("\0")).parse(value);
function error(error: unknown): never {
  if (error instanceof DispatcherError || (error instanceof Error && error.name === "ProtocolError")) throw error;
  if ((error as { code?: string })?.code === "42501") throw new DispatcherError("worker_denied", "The dispatcher database identity is not authorized.");
  throw new DispatcherError("persistence_unavailable", "Durable dispatcher persistence is unavailable.");
}

/** Trusted service-side database adapter. Never give this pool or its credentials to an executor/runner. */
export class PostgresDispatcher {
  constructor(private readonly pool: Pool, private readonly options: { resolveArtifacts?: (claim: DispatchClaim) => Promise<readonly AuthorizedArtifact[]> } = {}) {}

  async assertWorkerRole(): Promise<void> {
    const result = await this.pool.query(`SELECT r.rolsuper,r.rolbypassrls,r.rolcreatedb,r.rolcreaterole,r.rolreplication,
      pg_has_role(current_user,'automatecli_worker','MEMBER') AS worker,
      pg_has_role(current_user,'automatecli_app','MEMBER') AS app,
      pg_has_role(current_user,'automatecli_control','MEMBER') AS control,
      EXISTS(SELECT FROM pg_roles p WHERE p.rolname IN ('automatecli_secrets','automatecli_artifacts','automatecli_publisher','automatecli_meter','automatecli_runner') AND pg_has_role(current_user,p.oid,'MEMBER')) AS sensitive_service,
      EXISTS(SELECT FROM pg_roles p WHERE (p.rolsuper OR p.rolbypassrls OR p.rolcreatedb OR p.rolcreaterole OR p.rolreplication OR p.rolname IN ('pg_read_server_files','pg_write_server_files','pg_execute_server_program','pg_read_all_data','pg_write_all_data','pg_signal_backend','pg_checkpoint','pg_maintain')) AND pg_has_role(current_user,p.oid,'MEMBER')) AS unsafe,
      EXISTS(SELECT FROM pg_namespace n WHERE n.nspname='automatecli' AND (pg_has_role(current_user,n.nspowner,'MEMBER') OR has_schema_privilege(current_user,n.oid,'CREATE'))) AS owns_schema,
      EXISTS(SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='automatecli' AND pg_has_role(current_user,c.relowner,'MEMBER')) AS owns_table,
      EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='automatecli' AND pg_has_role(current_user,p.proowner,'MEMBER')) AS owns_function
      FROM pg_roles r WHERE r.rolname=current_user`);
    const role = result.rows[0];
    if (!role?.worker || role.app || role.control || role.sensitive_service || role.rolsuper || role.rolbypassrls || role.rolcreatedb || role.rolcreaterole || role.rolreplication || role.unsafe || role.owns_schema || role.owns_table || role.owns_function) throw new DispatcherError("worker_denied", "The dispatcher requires a separate restricted worker login.");
    const protection = await this.pool.query("SELECT count(*)::int AS count FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='automatecli' AND c.relname IN ('scheduling_settings','scheduling_tenants','dispatcher_workers','project_execution_templates','jobs','job_attempts','job_reservations','job_events','dispatch_outbox') AND c.relrowsecurity AND c.relforcerowsecurity");
    if (protection.rows[0]?.count !== 9) throw new DispatcherError("worker_denied", "The durable dispatcher schema is not protected.");
  }

  private async transaction<T>(operation: (client: PoolClient, settings: Settings, now: string) => Promise<T>): Promise<T> {
    let client: PoolClient;
    try { client = await this.pool.connect(); } catch (cause) { return error(cause); }
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL statement_timeout='10s'"); await client.query("SET LOCAL lock_timeout='5s'"); await client.query("SET LOCAL idle_in_transaction_session_timeout='15s'");
      const settings = (await client.query<Settings & QueryResultRow>("SELECT * FROM automatecli.scheduling_settings WHERE id=1 FOR UPDATE")).rows[0];
      if (!settings) throw new DispatcherError("persistence_unavailable", "Scheduling configuration is missing.");
      const now = iso((await client.query("SELECT clock_timestamp() AS now")).rows[0].now);
      const result = await operation(client, settings, now);
      await client.query("COMMIT"); return result;
    } catch (cause) { await client.query("ROLLBACK").catch(() => {}); return error(cause); } finally { client.release(); }
  }
  private async worker(client: PoolClient, workerId: string) {
    const allowed = await client.query("SELECT automatecli.worker_authority_current($1) AS allowed", [workerId]);
    if (!allowed.rows[0]?.allowed) throw new DispatcherError("worker_denied", "The registered dispatcher worker is unavailable or revoked.");
    return (await client.query("SELECT version,protocol_version,max_active,active_count FROM automatecli.dispatcher_workers WHERE id=$1", [workerId])).rows[0];
  }
  private assignment(worker: QueryResultRow, job: JobEnvelope) {
    if (worker.version !== job.assignment.runnerVersion || integer(worker.protocol_version) !== job.protocolVersion) throw new DispatcherError("worker_denied", "The registered worker version or protocol no longer matches this immutable assignment.");
  }
  private async lockedJob(client: PoolClient, jobId: string, workspaceId?: string): Promise<Row> {
    z.uuid().parse(jobId);
    const found = (await client.query<Row>("SELECT * FROM automatecli.jobs WHERE id=$1 AND ($2::uuid IS NULL OR workspace_id=$2)", [jobId, workspaceId ?? null])).rows[0];
    if (!found) throw new DispatcherError("job_not_found", "The job is unavailable.");
    await client.query("SELECT tenant_id FROM automatecli.scheduling_tenants WHERE tenant_id=$1 FOR UPDATE", [found.tenant_id]);
    return (await client.query<Row>("SELECT * FROM automatecli.jobs WHERE id=$1 FOR UPDATE", [jobId])).rows[0];
  }
  private async authority(client: PoolClient, row: Row) {
    if (!(await client.query("SELECT automatecli.job_authority_current($1) AS allowed", [row.id])).rows[0]?.allowed) throw new DispatcherError("worker_denied", "Job admission authority or execution configuration was revoked.");
  }
  private async runnerAuthority(client: PoolClient, workerId: string, access: RunnerDispatchAccess): Promise<number> {
    if (workerId !== access.deviceId) throw new DispatcherError("worker_denied", "The device did not authorize this worker.");
    const result = await client.query("SELECT automatecli.authorize_runner_dispatch($1,$2,$3,$4) AS expires_at",
      [access.deviceId, access.workspaceId, access.credentialDigest, access.protocolVersion]);
    if (!result.rows[0]?.expires_at) throw new DispatcherError("worker_denied", "The runner device is unavailable or revoked.");
    return Date.parse(iso(result.rows[0].expires_at));
  }
  private runnerJob(row: Row, access: RunnerDispatchAccess) {
    const job = row.job_json;
    if (row.workspace_id !== access.workspaceId || job.assignment.runnerId !== access.deviceId || !runnerMayReceive(job)) {
      throw new DispatcherError("worker_denied", "This job cannot be delivered to the requested runner.");
    }
  }
  private async clock(client: PoolClient) { return iso((await client.query("SELECT clock_timestamp() AS now")).rows[0].now); }
  private async ensureLiveAtCommit(client: PoolClient, row: Row, lease: ExecutionLease) {
    await this.authority(client, row);
    const at = await this.clock(client);
    if (Date.parse(at) >= Date.parse(lease.expiresAt) || Date.parse(at) >= Date.parse(row.job_json.deadlineAt)) throw new ProtocolError("lease-expired", "The lease or job deadline expired before its transaction committed.");
  }
  private async current(client: PoolClient, row: Row, claim: DispatchIdentity, settings: Settings): Promise<DispatchDelivery> {
    const attempt = (await client.query("SELECT * FROM automatecli.job_attempts WHERE id=$1 AND job_id=$2 FOR UPDATE", [row.current_attempt_id, row.id])).rows[0];
    if (!attempt?.lease_id || claim.attemptId !== attempt.id || claim.lease.id !== attempt.lease_id || claim.lease.runnerId !== attempt.worker_id || claim.lease.fencingToken !== integer(attempt.fencing_token) || claim.lease.fencingToken !== integer(row.fencing_token)) throw new DispatcherError("lease_stale", "This attempt does not hold the current dispatcher lease.");
    const lease: ExecutionLease = { id: attempt.lease_id, runnerId: attempt.worker_id, fencingToken: integer(attempt.fencing_token), issuedAt: iso(attempt.issued_at), expiresAt: iso(attempt.expires_at) };
    return { jobId: row.id, attemptId: attempt.id, job: row.job_json, state: row.state_json, lease, heartbeatSeconds: settings.heartbeat_seconds, eventCursor: integer(row.event_cursor) };
  }
  private context(row: Row, lease: ExecutionLease | null, now: string, artifacts: readonly AuthorizedArtifact[] = row.authority_json.artifacts): AcceptanceContext {
    return { jobAuthority: row.authority_json, stateRevision: row.state_json.revision, stateDigest: protocolDigest(row.state_json), currentLease: lease, now, artifacts };
  }
  private async state(client: PoolClient, row: Row, state: ExecutionState, queueStatus: string) {
    const changed = await client.query("UPDATE automatecli.jobs SET state_json=$3,job_json=$4,queue_status=$5,last_sequence=$6,workflow_phase=$7,revision=revision+1,updated_at=clock_timestamp() WHERE id=$1 AND revision=$2", [row.id, row.revision, JSON.stringify(state), JSON.stringify(state.job), queueStatus, state.lastSequence, state.progress?.phase ?? null]);
    if (changed.rowCount !== 1) throw new DispatcherError("lease_stale", "The scheduling revision changed.");
  }
  private async outbox(client: PoolClient, row: Row, topic: string, key: string, payload: Record<string, unknown>) {
    await client.query("INSERT INTO automatecli.dispatch_outbox(id,tenant_id,workspace_id,job_id,topic,message_key,payload) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(job_id,message_key) DO NOTHING", [randomUUID(), row.tenant_id, row.workspace_id, row.id, topic, key, JSON.stringify(payload)]);
  }
  private async release(client: PoolClient, row: Row, settlePending: boolean) {
    const reservation = (await client.query("SELECT state,worker_id FROM automatecli.job_reservations WHERE job_id=$1 FOR UPDATE", [row.id])).rows[0];
    if (reservation?.state === "held") {
      await client.query("UPDATE automatecli.scheduling_settings SET active_count=active_count-1 WHERE id=1");
      await client.query("UPDATE automatecli.scheduling_tenants SET active_count=active_count-1 WHERE tenant_id=$1", [row.tenant_id]);
      await client.query("UPDATE automatecli.dispatcher_workers SET active_count=active_count-1 WHERE id=$1", [reservation.worker_id]);
    }
    if (reservation && reservation.state !== "released") await client.query("UPDATE automatecli.job_reservations SET state='released',released_at=clock_timestamp() WHERE job_id=$1", [row.id]);
    if (settlePending && !["completed", "failed", "cancelled"].includes(row.queue_status)) {
      await client.query("UPDATE automatecli.scheduling_settings SET pending_count=pending_count-1 WHERE id=1");
      await client.query("UPDATE automatecli.scheduling_tenants SET pending_count=pending_count-1 WHERE tenant_id=$1", [row.tenant_id]);
    }
  }

  async claim(workerId: string, supports: (job: JobEnvelope) => boolean = () => true, access?: RunnerDispatchAccess): Promise<DispatchDelivery | null> {
    identitySchema.parse(workerId);
    return this.transaction(async (client, settings, now) => {
      const deviceDeadline = access ? await this.runnerAuthority(client, workerId, access) : Infinity;
      const worker = await this.worker(client, workerId);
      if (access && worker.max_active !== 1) throw new DispatcherError("worker_denied", "Customer devices require a single worker slot.");
      if (access && worker.active_count > 0) {
        const active = (await client.query(`SELECT j.id,a.id AS attempt_id,a.lease_id,a.fencing_token FROM automatecli.jobs j
          JOIN automatecli.job_attempts a ON a.id=j.current_attempt_id AND a.job_id=j.id
          JOIN automatecli.job_reservations r ON r.job_id=j.id AND r.attempt_id=a.id
          WHERE a.worker_id=$1 AND j.workspace_id=$2 AND r.state='held' AND j.queue_status IN ('leased','running')`, [workerId, access.workspaceId])).rows[0];
        if (!active) return null;
        const row = await this.lockedJob(client, active.id);
        this.runnerJob(row, access); this.assignment(worker, row.job_json);
        if (!supports(row.job_json)) return null;
        const current = await this.current(client, row, { jobId: row.id, attemptId: active.attempt_id,
          lease: { id: active.lease_id, runnerId: workerId, fencingToken: integer(active.fencing_token) } }, settings);
        await this.ensureLiveAtCommit(client, row, current.lease);
        await this.runnerAuthority(client, workerId, access);
        return current;
      }
      if (settings.active_count >= settings.global_slots || worker.active_count >= worker.max_active) return null;
      let cursor: { assignedAt: string; tenantId: string; createdAt: string; jobId: string } | undefined;
      let scanned = 0;
      while (scanned < settings.global_queue_limit) {
        const candidates = await client.query<Row>(`SELECT j.*,j.created_at::text AS created_order,coalesce(t.last_assigned_at,'-infinity'::timestamptz)::text AS assigned_order FROM automatecli.jobs j JOIN automatecli.scheduling_tenants t ON t.tenant_id=j.tenant_id
          WHERE j.queue_status='queued' AND j.deadline_at>$2 AND t.active_count<t.max_active AND j.job_json#>>'{assignment,runnerId}'=$1
            AND j.job_json#>>'{assignment,runnerVersion}'=$3 AND (j.job_json->>'protocolVersion')::int=$4 AND ($10::uuid IS NULL OR j.workspace_id=$10)
            AND ($5::timestamptz IS NULL OR (coalesce(t.last_assigned_at,'-infinity'::timestamptz),t.tenant_id,j.created_at,j.id)>($5::timestamptz,$6::uuid,$7::timestamptz,$8::uuid))
          ORDER BY coalesce(t.last_assigned_at,'-infinity'::timestamptz),t.tenant_id,j.created_at,j.id LIMIT $9`, [workerId, now, worker.version, worker.protocol_version,
            cursor?.assignedAt ?? null, cursor?.tenantId ?? null, cursor?.createdAt ?? null, cursor?.jobId ?? null, Math.min(100, settings.global_queue_limit - scanned), access?.workspaceId ?? null]);
        for (const candidate of candidates.rows) {
          if ((access && !runnerMayReceive(candidate.job_json)) || !supports(candidate.job_json)) continue;
          const row = await this.lockedJob(client, candidate.id);
          if (access) this.runnerJob(row, access);
          await this.authority(client, row);
          if (row.queue_status !== "queued") continue;
          const fence = integer((await client.query("UPDATE automatecli.scheduling_settings SET next_fence=next_fence+1 WHERE id=1 RETURNING next_fence")).rows[0].next_fence);
          const lease: ExecutionLease = { id: randomUUID(), runnerId: workerId, fencingToken: fence, issuedAt: now,
            expiresAt: new Date(Math.min(Date.parse(now) + settings.lease_seconds * 1000, Date.parse(row.job_json.deadlineAt), deviceDeadline)).toISOString() };
          let state: ExecutionState, authority = row.authority_json, attemptId = row.current_attempt_id;
          if (row.retry_authorized) {
            if (row.attempt_count >= row.max_attempts) throw new DispatcherError("reconciliation_invalid", "The immutable attempt limit is exhausted.");
            attemptId = randomUUID();
            const job = structuredClone(row.job_json); job.scope.attemptId = attemptId;
            authority = structuredClone(row.authority_json); authority.scope = job.scope; authority.jobDigest = protocolDigest(job);
            authority.artifacts = authority.artifacts.map(record => ({ ...record, scope: job.scope }));
            state = reassignExecutionAttempt(row.state_json, job, authority, lease, this.context(row, row.state_json.lease, now));
            await client.query("INSERT INTO automatecli.job_attempts(id,tenant_id,workspace_id,job_id,number,worker_id,lease_id,fencing_token,issued_at,expires_at,last_heartbeat_at,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$9,'leased')", [attemptId, row.tenant_id, row.workspace_id, row.id, row.attempt_count + 1, workerId, lease.id, fence, now, lease.expiresAt]);
          } else {
            state = grantExecutionLease(row.state_json, lease, this.context(row, null, now));
            await client.query("UPDATE automatecli.job_attempts SET lease_id=$2,fencing_token=$3,issued_at=$4,expires_at=$5,last_heartbeat_at=$4,status='leased' WHERE id=$1 AND status='queued'", [attemptId, lease.id, fence, now, lease.expiresAt]);
          }
          await client.query("UPDATE automatecli.scheduling_settings SET active_count=active_count+1 WHERE id=1");
          await client.query("UPDATE automatecli.scheduling_tenants SET active_count=active_count+1,last_assigned_at=$2 WHERE tenant_id=$1", [row.tenant_id, now]);
          await client.query("UPDATE automatecli.dispatcher_workers SET active_count=active_count+1 WHERE id=$1", [workerId]);
          await client.query("UPDATE automatecli.job_reservations SET state='held',attempt_id=$2,held_at=$3,worker_id=$4,released_at=NULL WHERE job_id=$1", [row.id, attemptId, now, workerId]);
          await this.state(client, row, state, "leased");
          await client.query("UPDATE automatecli.jobs SET current_attempt_id=$2,fencing_token=$3,authority_json=$4,attempt_count=attempt_count+$5,retry_authorized=false WHERE id=$1", [row.id, attemptId, fence, JSON.stringify(authority), row.retry_authorized ? 1 : 0]);
          await this.outbox(client, row, "lease-granted", `lease:${attemptId}:${fence}`, { jobId: row.id, attemptId, fencingToken: fence });
          await this.ensureLiveAtCommit(client, row, lease);
          if (access) await this.runnerAuthority(client, workerId, access);
          return { jobId: row.id, attemptId, job: state.job, state, lease, heartbeatSeconds: settings.heartbeat_seconds, eventCursor: integer(row.event_cursor) };
        }
        if (!candidates.rows.length) break;
        scanned += candidates.rows.length;
        const last = candidates.rows[candidates.rows.length - 1];
        cursor = { assignedAt: String(last.assigned_order), tenantId: last.tenant_id, createdAt: String(last.created_order), jobId: last.id };
      }
      return null;
    });
  }

  async heartbeat(claim: DispatchIdentity | DispatchClaim, access?: RunnerDispatchAccess): Promise<DispatchDelivery> {
    return this.transaction(async (client, settings, now) => {
      const deviceDeadline = access ? await this.runnerAuthority(client, claim.lease.runnerId, access) : Infinity;
      const worker = await this.worker(client, claim.lease.runnerId);
      const row = await this.lockedJob(client, claim.jobId, access?.workspaceId);
      if (access) this.runnerJob(row, access);
      await this.authority(client, row);
      const current = await this.current(client, row, claim, settings);
      this.assignment(worker, current.job);
      if (row.cancellation_requested || row.queue_status === "cancel_requested") throw new DispatcherError("cancel_requested", "The worker must stop this cancelled assignment.");
      if (!["leased", "running"].includes(row.queue_status)) throw new DispatcherError("lease_stale", "The assignment is no longer active.");
      const lease = { ...current.lease, expiresAt: new Date(Math.min(Math.max(Date.parse(current.lease.expiresAt), Date.parse(now) + settings.lease_seconds * 1000), Date.parse(row.job_json.deadlineAt), deviceDeadline)).toISOString() };
      const state = renewExecutionLease(row.state_json, lease, this.context(row, current.lease, await this.clock(client)));
      await this.state(client, row, state, row.queue_status);
      await client.query("UPDATE automatecli.job_attempts SET expires_at=$2,last_heartbeat_at=$3 WHERE id=$1", [current.attemptId, lease.expiresAt, now]);
      await this.ensureLiveAtCommit(client, row, lease);
      if (access) await this.runnerAuthority(client, claim.lease.runnerId, access);
      return { ...current, lease, state };
    });
  }

  async appendEvent(claim: DispatchIdentity | DispatchClaim, event: RunEvent, access?: RunnerDispatchAccess): Promise<{ state: ExecutionState; duplicate: boolean; eventCursor: number }> {
    return this.transaction(async (client, settings, now) => {
      if (access) await this.runnerAuthority(client, claim.lease.runnerId, access);
      const worker = await this.worker(client, claim.lease.runnerId);
      const row = await this.lockedJob(client, claim.jobId, access?.workspaceId);
      if (access) this.runnerJob(row, access);
      await this.authority(client, row);
      const current = await this.current(client, row, claim, settings);
      this.assignment(worker, current.job);
      if (!access && (event.type === "completed" || event.type === "failed") && event.runnerOutcome) {
        throw new DispatcherError("worker_denied", "Runner outcomes require authenticated customer-runner transport.");
      }
      const approvedSource = current.job.policy.sourceSharing === "approved-source";
      const reportsResult = event.type === "artifacts-committed" || event.type === "evidence-recorded";
      const completesResult = approvedSource && event.type === "completed";
      const resolveArtifacts = this.options.resolveArtifacts;
      if (access && ((reportsResult && !approvedSource) || ((reportsResult || completesResult) && !resolveArtifacts))) {
        throw new DispatcherError("worker_denied", "Runner results require an approved-source lease and independent artifact verification.");
      }
      if (access && event.type === "completed") {
        if (approvedSource && !current.state.evidence) throw new DispatcherError("worker_denied", "Report candidate evidence before completing the approved-source lease.");
        if (!approvedSource && !localRunnerTaskReference.safeParse(current.job.task.text).success) throw new DispatcherError("worker_denied", "A private completion receipt requires a metadata-only task reference.");
      }
      if (row.cancellation_requested && event.type !== "cancelled") throw new DispatcherError("cancel_requested", "Only a stopped cancellation acknowledgement may be accepted.");
      const records = !access || reportsResult || completesResult ? await resolveArtifacts?.(current) ?? [] : [];
      if (access && completesResult) {
        const confirmed = new Set(records.map(record => protocolDigest(record.descriptor)));
        if (current.state.artifacts.some(artifact => !confirmed.has(protocolDigest(artifact)))) {
          throw new DispatcherError("worker_denied", "Declared result artifacts must remain independently confirmed at completion.");
        }
      }
      await this.authority(client, row);
      const result = reduceExecutionEvent(row.state_json, event, this.context(row, current.lease, await this.clock(client), [...row.authority_json.artifacts, ...records]));
      if (result.duplicate) return { state: result.state, duplicate: true, eventCursor: integer(row.event_cursor) };
      if (!["leased", "running", "cancel_requested"].includes(row.queue_status)) throw new DispatcherError("lease_stale", "This scheduling attempt cannot accept new effects.");
      const state = result.state, terminal = ["completed", "failed", "cancelled"].includes(state.lifecycle), cursor = integer(row.event_cursor) + 1;
      if (terminal) await this.release(client, row, true);
      await this.state(client, row, state, state.lifecycle);
      await client.query("UPDATE automatecli.jobs SET event_cursor=$2 WHERE id=$1", [row.id, cursor]);
      await client.query("UPDATE automatecli.job_attempts SET status=$2,finished_at=CASE WHEN $3 THEN clock_timestamp() ELSE finished_at END WHERE id=$1", [current.attemptId, state.lifecycle, terminal]);
      await client.query("INSERT INTO automatecli.job_events(id,tenant_id,workspace_id,job_id,attempt_id,sequence,cursor,dedup_id,digest,payload) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)", [randomUUID(), row.tenant_id, row.workspace_id, row.id, current.attemptId, event.sequence, cursor, event.dedupId, protocolDigest(event), JSON.stringify(event)]);
      await this.outbox(client, row, "run-event", `event:${current.attemptId}:${event.dedupId}`, { jobId: row.id, attemptId: current.attemptId, cursor, type: event.type });
      await this.ensureLiveAtCommit(client, row, current.lease);
      if (access) await this.runnerAuthority(client, claim.lease.runnerId, access);
      return { state, duplicate: false, eventCursor: cursor };
    });
  }

  async sweepExpired(limit = 100): Promise<number> {
    z.number().int().min(1).max(100).parse(limit);
    return this.transaction(async (client, _settings, now) => {
      const candidates = await client.query<Row>(`SELECT j.* FROM automatecli.jobs j JOIN automatecli.job_attempts a ON a.id=j.current_attempt_id JOIN automatecli.dispatcher_workers w ON w.id=a.worker_id
        WHERE j.queue_status IN ('queued','leased','running','cancel_requested') AND (j.deadline_at<=$1 OR (j.queue_status<>'queued' AND a.expires_at IS NOT NULL AND a.expires_at<=$1) OR NOT automatecli.job_authority_current(j.id) OR NOT automatecli.worker_authority_current(a.worker_id)
          OR w.version IS DISTINCT FROM j.job_json#>>'{assignment,runnerVersion}' OR w.protocol_version IS DISTINCT FROM (j.job_json->>'protocolVersion')::int) ORDER BY j.created_at,j.id LIMIT $2`, [now, limit]);
      for (const candidate of candidates.rows) {
        const row = await this.lockedJob(client, candidate.id);
        if (row.queue_status === "queued" && (!row.state_json.lease || row.retry_authorized)) {
          await this.release(client, row, true);
          const cancelled = ["queued", "leased", "running", "cancelled"].includes(row.state_json.lifecycle) ? cancelExecutionState(row.state_json, this.context(row, row.state_json.lease, now)) : row.state_json;
          await this.state(client, row, cancelled, "cancelled");
          await client.query("UPDATE automatecli.job_attempts SET status='cancelled',finished_at=$2,reconciliation_reason='Admission authority or deadline expired before assignment.' WHERE id=$1", [row.current_attempt_id, now]);
        } else {
          await client.query("UPDATE automatecli.jobs SET queue_status='reconciliation_required',revision=revision+1,reconciliation_reason='Lease, deadline or authority expired; process and external effects require reconciliation.',updated_at=$2 WHERE id=$1", [row.id, now]);
          await client.query("UPDATE automatecli.job_attempts SET status='reconciliation_required' WHERE id=$1", [row.current_attempt_id]);
        }
        await this.outbox(client, row, "reconciliation-required", `expiry:${row.current_attempt_id}`, { jobId: row.id, attemptId: row.current_attempt_id });
      }
      return candidates.rows.length;
    });
  }

  async acknowledgeStopped(claim: DispatchClaim, confirmation: { reason: string }): Promise<void> {
    const reason = boundedReason(confirmation.reason);
    return this.transaction(async (client, settings, now) => {
      await this.worker(client, claim.lease.runnerId);
      const row = await this.lockedJob(client, claim.jobId); await this.current(client, row, claim, settings);
      if (!["cancel_requested", "reconciliation_required", "cancelled"].includes(row.queue_status)) throw new DispatcherError("reconciliation_invalid", "Stop acknowledgement requires a stopped/reconciling assignment.");
      const cancel = row.cancellation_requested || row.queue_status === "cancelled";
      await this.release(client, row, cancel);
      if (cancel && ["queued", "leased", "running", "cancelled"].includes(row.state_json.lifecycle)) await this.state(client, row, cancelExecutionState(row.state_json, this.context(row, row.state_json.lease, now)), "cancelled");
      else await client.query("UPDATE automatecli.jobs SET revision=revision+1,reconciliation_reason=$2,updated_at=$3 WHERE id=$1", [row.id, reason, now]);
      await client.query("UPDATE automatecli.job_attempts SET status=$2,reconciliation_reason=$3,finished_at=$4 WHERE id=$1", [row.current_attempt_id, cancel ? "cancelled" : "reconciled", reason, now]);
      await this.outbox(client, row, "worker-stopped", `stopped:${row.current_attempt_id}`, { jobId: row.id, attemptId: row.current_attempt_id });
    });
  }

  async requireReconciliation(claim: DispatchClaim, reasonText: string): Promise<void> {
    const reason = boundedReason(reasonText);
    return this.transaction(async (client, settings, now) => {
      await this.worker(client, claim.lease.runnerId);
      const row = await this.lockedJob(client, claim.jobId); await this.current(client, row, claim, settings);
      if (["completed", "failed", "cancelled"].includes(row.queue_status)) return;
      if (row.queue_status === "queued") throw new DispatcherError("lease_stale", "A superseded assignment cannot change authorized queued work.");
      await client.query("UPDATE automatecli.jobs SET queue_status='reconciliation_required',retry_authorized=false,reconciliation_reason=$2,revision=revision+1,updated_at=$3 WHERE id=$1", [row.id, reason, now]);
      await client.query("UPDATE automatecli.job_attempts SET status='reconciliation_required',reconciliation_reason=$2 WHERE id=$1", [row.current_attempt_id, reason]);
      await this.outbox(client, row, "reconciliation-required", `uncertain:${row.current_attempt_id}:${row.revision}`, { jobId: row.id, attemptId: row.current_attempt_id });
    });
  }

  async reconcile(jobId: string, input: { expectedRevision: number; decision: "retry" | "abort"; confirmedStopped: boolean; effectsSafe: boolean; reason: string }): Promise<void> {
    const reason = boundedReason(input.reason);
    return this.transaction(async (client, _settings, now) => {
      const row = await this.lockedJob(client, jobId);
      if (integer(row.revision) !== integer(input.expectedRevision) || !["reconciliation_required", "cancel_requested"].includes(row.queue_status) || input.confirmedStopped !== true || input.effectsSafe !== true) throw new DispatcherError("reconciliation_invalid", "Reconciliation requires the current revision and independent stop/effect confirmation.");
      if (input.decision === "retry") {
        await this.authority(client, row);
        if (row.cancellation_requested || row.attempt_count >= row.max_attempts || Date.parse(now) >= Date.parse(row.job_json.deadlineAt) || !["leased", "running", "failed"].includes(row.state_json.lifecycle)) throw new DispatcherError("reconciliation_invalid", "This execution cannot safely begin another bounded attempt.");
        await this.release(client, row, false);
        await client.query("UPDATE automatecli.jobs SET queue_status='queued',retry_authorized=true,reconciliation_reason=$2,revision=revision+1,updated_at=$3 WHERE id=$1", [row.id, reason, now]);
      } else {
        await this.release(client, row, true);
        const state = ["queued", "leased", "running", "cancelled"].includes(row.state_json.lifecycle) ? cancelExecutionState(row.state_json, this.context(row, row.state_json.lease, now)) : row.state_json;
        await this.state(client, row, state, "cancelled");
      }
      await client.query("UPDATE automatecli.job_attempts SET status='reconciled',reconciliation_reason=$2,finished_at=$3 WHERE id=$1", [row.current_attempt_id, reason, now]);
      await this.outbox(client, row, "reconciled", `reconcile:${row.id}:${row.revision}`, { jobId: row.id, decision: input.decision });
    });
  }

  async deliverOutbox(handler: (message: OutboxMessage, signal: AbortSignal) => Promise<void>, options: { limit?: number; timeoutMilliseconds?: number } = {}): Promise<number> {
    const limit = z.number().int().min(1).max(100).parse(options.limit ?? 32), timeout = z.number().int().min(100).max(10000).parse(options.timeoutMilliseconds ?? 5000);
    const leaseId = randomUUID();
    const messages = await this.transaction(async (client, _settings, now) => {
      const rows = await client.query("SELECT id,job_id,topic,payload,delivery_count FROM automatecli.dispatch_outbox WHERE delivered_at IS NULL AND available_at<=$1 AND (delivery_expires_at IS NULL OR delivery_expires_at<=$1) ORDER BY created_at,id LIMIT $2 FOR UPDATE SKIP LOCKED", [now, limit]);
      for (const row of rows.rows) await client.query("UPDATE automatecli.dispatch_outbox SET delivery_lease_id=$2,delivery_expires_at=$3,delivery_count=delivery_count+1 WHERE id=$1", [row.id, leaseId, new Date(Date.parse(now) + 30000).toISOString()]);
      return rows.rows.map(row => ({ id: row.id, jobId: row.job_id, topic: row.topic, payload: row.payload, deliveryCount: row.delivery_count + 1 } as OutboxMessage));
    });
    let delivered = 0;
    for (const message of messages) {
      const controller = new AbortController(); let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const owned = await this.pool.query("SELECT 1 FROM automatecli.dispatch_outbox WHERE id=$1 AND delivery_lease_id=$2 AND delivered_at IS NULL AND delivery_expires_at>clock_timestamp()", [message.id, leaseId]);
        if (!owned.rowCount) continue;
        await Promise.race([handler(message, controller.signal), new Promise<never>((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new DispatcherError("persistence_unavailable", "Outbox delivery exceeded its bounded acknowledgement deadline.")); }, timeout); })]);
        const ack = await this.pool.query("UPDATE automatecli.dispatch_outbox SET delivered_at=clock_timestamp(),delivery_lease_id=NULL,delivery_expires_at=NULL WHERE id=$1 AND delivery_lease_id=$2 AND delivered_at IS NULL AND delivery_expires_at>clock_timestamp()", [message.id, leaseId]);
        delivered += ack.rowCount ?? 0;
      } catch (cause) {
        await this.pool.query("UPDATE automatecli.dispatch_outbox SET delivery_lease_id=NULL,delivery_expires_at=NULL WHERE delivery_lease_id=$1 AND delivered_at IS NULL", [leaseId]).catch(() => {});
        throw cause;
      } finally { if (timer) clearTimeout(timer); }
    }
    return delivered;
  }
}
