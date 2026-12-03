import { randomBytes, randomUUID } from "node:crypto";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { z } from "zod";
import type { AuthPrincipal } from "../../hosted/auth/types";
import { ScopedScheduling, jobProjectionColumns, projectScheduledJob, projectAcceptedJobEvent } from "./scheduling-admission";
import type { SubmitJobInput } from "./scheduling-types";
import { digestRunnerSecret, runnerLabel } from "../../protocol/runner";
import { HostedPersistenceError, type HostedPersistence, type HostedTransaction, type HostedProject, type HostedRun, type HostedArtifact, type HostedAuditEvent,
  type WorkspaceScope, type WorkspaceDirectory, type WorkspaceMembership, type WorkspaceUsage, type WorkspaceDeletion, type WorkspaceDeletionRecord,
  type ProjectInput, type ProjectUpdate, type RunInput, type RunUpdate, type MetadataExport, type HostedRunnerDevice } from "./types";

const uuid = z.uuid();
const bounded = (max: number, min = 0) => z.string().min(min).max(max).refine(value => !value.includes("\0") && Buffer.byteLength(value) <= max, "Invalid text byte size");
const projectInput = z.strictObject({ id: uuid.optional(), name: bounded(200, 1).refine(value => value.trim().length > 0), description: bounded(4000).optional() });
const projectUpdate = z.strictObject({ name: bounded(200, 1).refine(value => value.trim().length > 0).optional(), description: bounded(4000).optional() }).refine(value => Object.values(value).some(item => item !== undefined));
const runInput = z.strictObject({ id: uuid.optional(), projectId: uuid, task: bounded(12000, 1).refine(value => value.trim().length > 0) });
const runUpdate = z.strictObject({ task: bounded(12000, 1).refine(value => value.trim().length > 0).optional(), status: z.literal("cancelled").optional() }).refine(value => Object.values(value).some(item => item !== undefined));
const principalSchema = z.strictObject({ issuer: bounded(2048, 1), subject: bounded(256, 1), sessionId: bounded(256, 1), expiresAt: z.iso.datetime({ offset: true }) });
const projectColumns = 'id, tenant_id AS "tenantId", workspace_id AS "workspaceId", name, description, revision, created_at AS "createdAt", updated_at AS "updatedAt"';
const runColumns = 'id, tenant_id AS "tenantId", workspace_id AS "workspaceId", project_id AS "projectId", task, status, revision, created_at AS "createdAt", updated_at AS "updatedAt"';
const artifactColumns = 'id, tenant_id AS "tenantId", workspace_id AS "workspaceId", project_id AS "projectId", run_id AS "runId", object_key AS "objectKey", sha256, bytes, status, created_at AS "createdAt"';
const auditColumns = 'id, actor_id AS "actorId", action, resource_type AS "resourceType", resource_id AS "resourceId", revision, created_at AS "createdAt"';
const jobEventColumns = 'job_id AS "jobId",cursor,attempt_id AS "attemptId",sequence,payload,created_at AS "acceptedAt"';
const exportRowLimit = 1000;
// Only internal table, column and order literals are used. The bound workspace
// identifiers remain parameters in every subquery.
function exportRows(table: string, columns: string, order = "created_at,id") {
  return `(SELECT coalesce(json_agg(record),'[]'::json) FROM (
    SELECT ${columns} FROM automatecli.${table} WHERE tenant_id=$1 AND workspace_id=$2
    ORDER BY ${order} LIMIT ${exportRowLimit + 1}
  ) record)`;
}
function parse<T>(schema: z.ZodType<T>, value: unknown): T { const parsed = schema.safeParse(value); if (!parsed.success) throw new HostedPersistenceError("invalid_input", "The requested metadata is invalid."); return parsed.data; }
function iso(value: unknown) { return (value instanceof Date ? value : new Date(String(value))).toISOString(); }
function project(row: QueryResultRow): HostedProject { return { ...row, revision: Number(row.revision), createdAt: iso(row.createdAt), updatedAt: iso(row.updatedAt) } as HostedProject; }
function run(row: QueryResultRow): HostedRun { return { ...row, revision: Number(row.revision), createdAt: iso(row.createdAt), updatedAt: iso(row.updatedAt) } as HostedRun; }
function artifact(row: QueryResultRow): HostedArtifact { return { ...row, bytes: Number(row.bytes), createdAt: iso(row.createdAt) } as HostedArtifact; }
function audit(row: QueryResultRow): HostedAuditEvent { return { ...row, revision: Number(row.revision), createdAt: iso(row.createdAt) } as HostedAuditEvent; }
async function setPrincipal(client: PoolClient, principal: AuthPrincipal, workspaceId = "") {
  await client.query(`SELECT set_config('automatecli.issuer',$1,true), set_config('automatecli.subject',$2,true), set_config('automatecli.session_id',$3,true),
    set_config('automatecli.principal_expires',$4,true), set_config('automatecli.workspace_id',$5,true), set_config('automatecli.tenant_id','',true)`,
  [principal.issuer, principal.subject, principal.sessionId, principal.expiresAt, workspaceId]);
}
function translate(error: unknown): Error {
  if (error instanceof HostedPersistenceError) return error;
  const code = (error as { code?: string })?.code;
  if (code === "23505") return new HostedPersistenceError("revision_conflict", "The resource already exists. Reload before retrying.");
  if (code === "23503") return new HostedPersistenceError("not_found", "The related resource is unavailable in this workspace.");
  if (code === "42501") return new HostedPersistenceError("access_denied", "This session cannot access the requested workspace.");
  if (code === "QL001") return new HostedPersistenceError("queue_limit_exceeded", "The bounded job queue is full. Retry after work settles.");
  if (code === "RD001") return new HostedPersistenceError("queue_limit_exceeded", "This workspace reached its runner enrollment limit.");
  if (code === "EC001") return new HostedPersistenceError("execution_configuration_required", "A current authorized local execution template is required.");
  if (code === "EM001") return new HostedPersistenceError("execution_mode_unavailable", "Cloud and paid execution are disabled.");
  if (code === "23514" || code === "22P02" || code === "22001" || code === "22023") return new HostedPersistenceError("invalid_input", "The requested metadata is invalid.");
  return new HostedPersistenceError("persistence_unavailable", "Workspace persistence is unavailable. Retry after recovery.", { cause: error });
}

/** Every operation uses a fresh transaction and current database authority.
 * There is no process-wide tenant cache and no replacement Store JSON document. */
export class PostgresPersistence implements HostedPersistence {
  constructor(private readonly pool: Pool, private readonly replicateDeletion?: (record: WorkspaceDeletionRecord) => Promise<void>) {}
  async assertApplicationRole(): Promise<void> {
    const client = await this.pool.connect();
    try {
      const result = await client.query(`SELECT r.rolsuper, r.rolbypassrls, r.rolcreatedb, r.rolcreaterole, r.rolreplication,
        pg_has_role(current_user, 'automatecli_app', 'MEMBER') AS member,
        EXISTS(SELECT 1 FROM pg_roles service WHERE service.rolname IN ('automatecli_worker','automatecli_control','automatecli_secrets','automatecli_artifacts','automatecli_publisher','automatecli_meter','automatecli_runner','automatecli_identity') AND pg_has_role(current_user,service.oid,'MEMBER')) AS dispatcher_membership,
        EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace ns ON ns.oid=c.relnamespace WHERE ns.nspname='automatecli' AND c.relname IN ('secret_versions','artifact_transfers','artifact_confirmations','publication_installations','publication_repository_grants','publication_previews','publication_approvals','publication_operations','publication_webhook_deliveries','publication_repository_revocations','publication_audit_events','publication_settings')
          AND (has_table_privilege(current_user,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER') OR has_any_column_privilege(current_user,c.oid,'INSERT') OR has_any_column_privilege(current_user,c.oid,'UPDATE') OR (c.relname IN ('secret_versions','publication_repository_revocations') AND has_any_column_privilege(current_user,c.oid,'SELECT')))) AS sensitive_authority_access,
        EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace ns ON ns.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
          WHERE ns.nspname='automatecli' AND c.relname IN ('publication_installations','publication_repository_grants','publication_previews','publication_approvals','publication_operations')
          AND a.attname IN ('repository_ids','private_qualified','fork_qualified','snapshot_digest','snapshot_json','policy_json','target_json','input_json','state_digest','policy_digest','grant_revision','approval_json','intent_json','intent_digest','observation_json','lease_id','worker_id','fencing_token','lease_expires_at')
          AND has_column_privilege(current_user,c.oid,a.attname,'SELECT')) AS publication_private_access,
        EXISTS (SELECT 1 FROM pg_roles dangerous WHERE (dangerous.rolsuper OR dangerous.rolbypassrls OR dangerous.rolcreaterole OR dangerous.rolcreatedb OR dangerous.rolreplication)
          AND pg_has_role(current_user, dangerous.oid, 'MEMBER')) AS privileged_membership,
        EXISTS (SELECT 1 FROM pg_roles dangerous WHERE dangerous.rolname IN ('pg_execute_server_program','pg_read_server_files','pg_write_server_files','pg_read_all_data','pg_write_all_data','pg_signal_backend','pg_checkpoint','pg_maintain')
          AND pg_has_role(current_user, dangerous.oid, 'MEMBER')) AS server_file_privileges,
        has_schema_privilege(current_user,n.oid,'CREATE') AS schema_create,
        EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace ns ON ns.oid=c.relnamespace WHERE ns.nspname='automatecli'
          AND c.relname IN ('accounts','sessions','memberships','artifacts') AND (has_table_privilege(current_user,c.oid,'INSERT,DELETE,TRUNCATE,TRIGGER')
          OR has_any_column_privilege(current_user,c.oid,'INSERT') OR has_any_column_privilege(current_user,c.oid,'UPDATE'))) AS private_authority_write,
        EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace ns ON ns.oid=c.relnamespace WHERE ns.nspname='automatecli'
          AND c.relkind IN ('r','p','v','m','f') AND pg_has_role(current_user,c.relowner,'MEMBER')) AS owns_relation,
        EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace ns ON ns.oid=p.pronamespace WHERE ns.nspname='automatecli'
          AND pg_has_role(current_user,p.proowner,'MEMBER')) AS owns_function,
        pg_has_role(current_user, n.nspowner, 'MEMBER') AS owns_schema
        FROM pg_roles r JOIN pg_namespace n ON n.nspname = 'automatecli' WHERE r.rolname = current_user`);
      const row = result.rows[0];
      if (!row || !row.member || row.dispatcher_membership || row.sensitive_authority_access || row.publication_private_access || row.rolsuper || row.rolbypassrls || row.rolcreatedb || row.rolcreaterole || row.rolreplication || row.privileged_membership || row.server_file_privileges || row.schema_create || row.private_authority_write || row.owns_schema || row.owns_relation || row.owns_function) throw new HostedPersistenceError("persistence_unavailable", "The hosted application database role must be restricted and separate from private services and the migration owner.");
      const protection = await client.query("SELECT count(*)::integer AS count FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'automatecli' AND c.relname IN ('projects','runs','artifacts','audit_events','jobs','job_attempts','job_reservations','job_events','dispatch_outbox','project_execution_templates','secrets','secret_audit_events','publication_installations','publication_repository_grants','publication_previews','publication_approvals','publication_operations','publication_audit_events') AND c.relrowsecurity AND c.relforcerowsecurity");
      if (protection.rows[0]?.count !== 18) throw new HostedPersistenceError("persistence_unavailable", "The hosted database tenant protections are incomplete.");
      const metering = await client.query(`SELECT
        (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='automatecli'
          AND c.relname IN ('usage_budget_settings','usage_tenant_caps','usage_reservations','usage_operations') AND c.relrowsecurity AND c.relforcerowsecurity
          AND NOT has_any_column_privilege(current_user,c.oid,'SELECT') AND NOT has_any_column_privilege(current_user,c.oid,'INSERT') AND NOT has_any_column_privilege(current_user,c.oid,'UPDATE')) AS private_tables,
        (SELECT count(*)::int FROM pg_trigger WHERE tgrelid='automatecli.jobs'::regclass AND tgname IN ('meter_admit_job','meter_close_job') AND tgenabled IN ('O','A')) AS enabled_triggers,
        (SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='automatecli'
          AND p.proname IN ('begin_usage_operation','settle_usage_operation') AND NOT has_function_privilege(current_user,p.oid,'EXECUTE')) AS private_functions`);
      const meter = metering.rows[0];
      if (meter?.private_tables !== 4 || meter.enabled_triggers !== 2 || meter.private_functions !== 2) {
        throw new HostedPersistenceError("persistence_unavailable", "The hosted metering migration or its permissions are incomplete.");
      }
      const usage = await client.query(`SELECT EXISTS (
        SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='automatecli' AND p.oid=to_regprocedure('automatecli.workspace_usage(uuid)')
        AND p.prosecdef AND p.proowner='automatecli_control'::regrole AND has_function_privilege(current_user,p.oid,'EXECUTE')
      ) AS ready`);
      if (!usage.rows[0]?.ready) throw new HostedPersistenceError("persistence_unavailable", "Workspace usage permissions are incomplete.");
      const runner = await client.query(`SELECT
        (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='automatecli'
          AND c.relname='runner_devices' AND c.relrowsecurity AND c.relforcerowsecurity AND NOT has_any_column_privilege(current_user,c.oid,'SELECT')
          AND NOT has_any_column_privilege(current_user,c.oid,'INSERT') AND NOT has_any_column_privilege(current_user,c.oid,'UPDATE')
          AND NOT has_table_privilege(current_user,c.oid,'DELETE,TRUNCATE,TRIGGER')) AS private_table,
        (SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='automatecli'
          AND p.proname IN ('inspect_runner_pairing','consume_runner_pairing','runner_device_status','authorize_runner_dispatch') AND NOT has_function_privilege(current_user,p.oid,'EXECUTE')) AS private_functions`);
      if (runner.rows[0]?.private_table !== 1 || runner.rows[0]?.private_functions !== 4) {
        throw new HostedPersistenceError("persistence_unavailable", "The hosted runner migration or its permissions are incomplete.");
      }
      const directory = await client.query(`SELECT has_function_privilege(current_user,'automatecli.list_current_workspaces(uuid)','EXECUTE')
        AND NOT has_any_column_privilege(current_user,'automatecli.workspaces','SELECT')
        AND NOT has_any_column_privilege(current_user,'automatecli.tenants','SELECT') AS restricted`);
      if (!directory.rows[0]?.restricted) throw new HostedPersistenceError("persistence_unavailable", "Workspace directory permissions are incomplete.");
      const lifecycle = await client.query(`SELECT EXISTS (
        SELECT 1 FROM pg_class c WHERE c.oid=to_regclass('automatecli.workspace_deletions')
        AND c.relrowsecurity AND c.relforcerowsecurity
        AND NOT has_any_column_privilege(current_user,c.oid,'SELECT')
        AND NOT has_any_column_privilege(current_user,c.oid,'INSERT')
        AND NOT has_any_column_privilege(current_user,c.oid,'UPDATE')
        AND NOT has_table_privilege(current_user,c.oid,'DELETE,TRUNCATE')
        AND has_function_privilege(current_user,to_regprocedure('automatecli.request_workspace_deletion(uuid,text)'),'EXECUTE')
        AND has_function_privilege(current_user,to_regprocedure('automatecli.workspace_deletion_receipt(uuid)'),'EXECUTE')
        AND has_function_privilege(current_user,to_regprocedure('automatecli.workspace_purge_status(uuid)'),'EXECUTE')
        AND has_function_privilege(current_user,to_regprocedure('automatecli.workspace_deletion_journal_record(uuid)'),'EXECUTE')
        AND has_function_privilege(current_user,to_regprocedure('automatecli.deletion_journal_current(jsonb)'),'EXECUTE')
        AND NOT has_function_privilege(current_user,to_regprocedure('automatecli.apply_workspace_deletion(uuid,uuid,uuid,timestamptz)'),'EXECUTE')
        AND NOT has_function_privilege(current_user,to_regprocedure('automatecli.finish_workspace_purge(uuid,text[])'),'EXECUTE')
      ) AS ready`);
      if (!lifecycle.rows[0]?.ready) throw new HostedPersistenceError("persistence_unavailable", "Workspace deletion permissions are incomplete.");
      const sessions = await client.query(`SELECT has_function_privilege(current_user,to_regprocedure('automatecli.revoke_current_session()'),'EXECUTE')
        AND NOT has_function_privilege(current_user,to_regprocedure('automatecli.register_verified_session(text,text,text,timestamptz)'),'EXECUTE') AS ready`);
      if (!sessions.rows[0]?.ready) throw new HostedPersistenceError("persistence_unavailable", "The verified-session migration or its permissions are incomplete.");
    } catch (error) { throw translate(error); } finally { client.release(); }
  }
  async workspaceDeletion(principalValue: AuthPrincipal, selectedWorkspace: string, confirmationName?: string): Promise<WorkspaceDeletion> {
    const principal = parse(principalSchema, principalValue), workspaceId = parse(uuid, selectedWorkspace);
    const confirmation = confirmationName === undefined ? undefined : parse(bounded(2048, 1), confirmationName);
    let client: PoolClient;
    try { client = await this.pool.connect(); } catch (error) { throw translate(error); }
    let receipt: WorkspaceDeletion;
    let replication: WorkspaceDeletionRecord | undefined;
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL statement_timeout = '10s'");
      await client.query("SET LOCAL lock_timeout = '5s'");
      await setPrincipal(client, principal, workspaceId);
      const response = confirmation === undefined
        ? await client.query("SELECT automatecli.workspace_deletion_receipt($1) AS requested", [workspaceId])
        : await client.query("SELECT automatecli.request_workspace_deletion($1,$2) AS requested", [workspaceId, confirmation]);
      const requested = response.rows[0]?.requested;
      if (!requested) throw new HostedPersistenceError("access_denied", "The deletion receipt is unavailable.");
      const { rows: [progress] } = await client.query<{ status: WorkspaceDeletion["status"] | null }>(
        "SELECT automatecli.workspace_purge_status($1) AS status", [workspaceId]);
      if (!progress?.status) throw new HostedPersistenceError("access_denied", "The deletion receipt is unavailable.");
      receipt = { workspaceId, requestedAt: iso(requested), status: progress.status };
      if (this.replicateDeletion) {
        const { rows: [binding] } = await client.query<{ tenantId: string; requestedBy: string }>(
          'SELECT tenant_id AS "tenantId",requested_by AS "requestedBy" FROM automatecli.workspace_deletion_journal_record($1)', [workspaceId]);
        if (!binding) throw new HostedPersistenceError("access_denied", "The deletion receipt is unavailable.");
        replication = { ...binding, workspaceId, requestedAt: receipt.requestedAt };
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw translate(error);
    } finally { client.release(); }
    if (replication) {
      try { await this.replicateDeletion?.(replication); }
      catch (cause) { throw new HostedPersistenceError("persistence_unavailable", "The deletion journal has not confirmed replication. Retry the receipt.", { cause }); }
    }
    return receipt;
  }
  async assertDeletionJournalCurrent(records: readonly WorkspaceDeletionRecord[]) {
    for (let offset = 0; offset < records.length; offset += 250) {
      const { rows: [result] } = await this.pool.query("SELECT automatecli.deletion_journal_current($1::jsonb) AS current", [JSON.stringify(records.slice(offset, offset + 250))]);
      if (!result?.current) throw new HostedPersistenceError("persistence_unavailable", "Replay the independent workspace deletion journal before serving the recovered database.");
    }
  }
  async listWorkspaces(principalValue: AuthPrincipal, after?: string): Promise<WorkspaceDirectory> {
    const principal = parse(principalSchema, principalValue), cursor = after === undefined ? null : parse(uuid, after);
    let client: PoolClient;
    try { client = await this.pool.connect(); } catch (error) { throw translate(error); }
    try {
      await client.query("BEGIN READ ONLY");
      await client.query("SET LOCAL statement_timeout = '10s'");
      await setPrincipal(client, principal);
      const { rows } = await client.query<({ id: null; name: null; role: null } | WorkspaceMembership) & { active: boolean }>(`SELECT identity.active, w.id, w.name, w.role
        FROM (SELECT automatecli.current_account_id() IS NOT NULL AS active) identity
        LEFT JOIN automatecli.list_current_workspaces($1) w ON identity.active ORDER BY w.id`, [cursor]);
      if (!rows[0]?.active || Date.parse(principal.expiresAt) <= Date.now()) throw new HostedPersistenceError("access_denied", "This session cannot access the workspace directory.");
      const workspaces = rows.slice(0, 100).flatMap(({ id, name, role }) => id === null ? [] : [{ id, name, role }]);
      await client.query("COMMIT");
      return { workspaces, nextCursor: rows.length > 100 ? workspaces[99].id : null };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw translate(error);
    } finally { client.release(); }
  }
  async revokeCurrentSession(principalValue: AuthPrincipal): Promise<void> {
    const principal = parse(principalSchema, principalValue);
    let client: PoolClient;
    try { client = await this.pool.connect(); } catch (error) { throw translate(error); }
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL statement_timeout = '10s'");
      await setPrincipal(client, principal);
      const { rows } = await client.query<{ revoked: boolean }>("SELECT automatecli.revoke_current_session() AS revoked");
      if (!rows[0]?.revoked) throw new HostedPersistenceError("access_denied", "This session is not active.");
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw translate(error);
    } finally { client.release(); }
  }
  async transaction<T>(principalValue: AuthPrincipal, selectedWorkspace: string, operation: (transaction: HostedTransaction) => Promise<T>): Promise<T> {
    const principal = parse(principalSchema, principalValue), workspaceId = parse(uuid, selectedWorkspace);
    if (Date.parse(principal.expiresAt) <= Date.now()) throw new HostedPersistenceError("access_denied", "This session has expired.");
    let client: PoolClient;
    try { client = await this.pool.connect(); } catch (error) { throw translate(error); }
    let transaction: ScopedTransaction | undefined;
    let callbackFailed = false;
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL statement_timeout = '10s'");
      await client.query("SET LOCAL lock_timeout = '5s'");
      await client.query("SET LOCAL idle_in_transaction_session_timeout = '15s'");
      await setPrincipal(client, principal, workspaceId);
      const membership = await client.query('SELECT account_id AS "accountId", tenant_id AS "tenantId", workspace_id AS "workspaceId", role FROM automatecli.authorize_workspace($1)', [workspaceId]);
      if (membership.rows.length !== 1) throw new HostedPersistenceError("access_denied", "This session cannot access the requested workspace.");
      const scope: WorkspaceScope = Object.freeze({ ...membership.rows[0], sessionId: principal.sessionId }) as WorkspaceScope;
      await client.query("SELECT set_config('automatecli.tenant_id',$1,true)", [scope.tenantId]);
      transaction = new ScopedTransaction(client, scope);
      let result: T;
      try { result = await operation(transaction); } catch (error) { callbackFailed = true; throw error; }
      // A slow callback must not commit writes after session expiry. Revocation
      // transactions serialize against the authority-row share locks above.
      const current = await client.query("SELECT account_id, role FROM automatecli.authorize_workspace($1)", [workspaceId]);
      if (current.rows.length !== 1 || current.rows[0].account_id !== scope.accountId || current.rows[0].role !== scope.role) throw new HostedPersistenceError("access_denied", "Workspace authority changed before the transaction completed.");
      transaction.finish();
      await client.query("COMMIT");
      return result;
    } catch (error) {
      transaction?.finish();
      await client.query("ROLLBACK").catch(() => {});
      // Domain/HTTP callbacks own their errors. Only SQL failures are translated;
      // otherwise an intentional refused feature would become a fake DB outage.
      const code = (error as { code?: unknown })?.code;
      if (callbackFailed && !(error instanceof HostedPersistenceError) && !(typeof code === "string" && /^[0-9A-Z]{5}$/.test(code))) throw error;
      throw translate(error);
    } finally { client.release(); }
  }
}

class ScopedTransaction implements HostedTransaction {
  private active = true;
  private readonly scheduling: ScopedScheduling;
  constructor(private readonly client: PoolClient, readonly scope: WorkspaceScope) { this.scheduling = new ScopedScheduling(client, scope, write => this.check(write), id => this.getRun(id)); }
  finish() { this.active = false; }
  private check(write = false) {
    if (!this.active) throw new HostedPersistenceError("access_denied", "The workspace transaction has ended.");
    if (write && this.scope.role === "viewer") throw new HostedPersistenceError("access_denied", "This workspace membership is read-only.");
  }
  private get binding() { return [this.scope.tenantId, this.scope.workspaceId]; }
  async getWorkspaceUsage(): Promise<WorkspaceUsage> {
    this.check(true);
    const result = await this.client.query<WorkspaceUsage>(`SELECT
      tenant_cap AS "tenantCapMicrounits", settled AS "settledMicrounits", reserved AS "reservedMicrounits",
      unresolved_max AS "unresolvedMaxMicrounits", unresolved_operations AS "unresolvedOperations",
      customer_reported_operations AS "customerReportedOperations" FROM automatecli.workspace_usage($1)`, [this.scope.workspaceId]);
    return result.rows[0];
  }
  async createRunnerPairing(value: string) {
    this.check(true);
    const label = parse(runnerLabel, value), deviceId = randomUUID(), secret = randomBytes(32).toString("hex");
    const result = await this.client.query("SELECT automatecli.create_runner_pairing($1,$2,$3,$4) AS expires_at", [this.scope.workspaceId, deviceId, label, digestRunnerSecret("pairing", secret)]);
    return { workspaceId: this.scope.workspaceId, deviceId, pairingCode: `${deviceId}.${secret}`, expiresAt: iso(result.rows[0].expires_at) };
  }
  async listRunnerDevices(): Promise<HostedRunnerDevice[]> {
    this.check();
    const result = await this.client.query(`SELECT d.*, CASE WHEN d.state<>'paired' THEN d.state
      WHEN d.last_seen_at>clock_timestamp()-interval '45 seconds' THEN 'online' ELSE 'offline' END AS connection
      FROM automatecli.list_runner_devices($1) d`, [this.scope.workspaceId]);
    return result.rows.map(row => ({ id: row.id, label: row.label, protocolVersion: row.protocol_version, state: row.state,
      connection: row.connection,
      createdAt: iso(row.created_at), pairedAt: row.paired_at ? iso(row.paired_at) : null, lastSeenAt: row.last_seen_at ? iso(row.last_seen_at) : null,
      expiresAt: iso(row.expires_at), revokedAt: row.revoked_at ? iso(row.revoked_at) : null }));
  }
  async revokeRunnerDevice(deviceId: string) {
    this.check(true);
    const result = await this.client.query("SELECT automatecli.revoke_runner_device($1,$2) AS revoked", [this.scope.workspaceId, parse(uuid, deviceId)]);
    if (!result.rows[0].revoked) throw new HostedPersistenceError("not_found", "The runner is unavailable in this workspace.");
    return { revoked: true as const };
  }
  private async event(action: string, resourceType: "project" | "run", resourceId: string, revision: number) {
    await this.client.query("INSERT INTO automatecli.audit_events(tenant_id,workspace_id,id,actor_id,action,resource_type,resource_id,revision) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
      [...this.binding, randomUUID(), this.scope.accountId, action, resourceType, resourceId, revision]);
  }
  async listProjects() { this.check(); const result = await this.client.query(`SELECT ${projectColumns} FROM automatecli.projects WHERE tenant_id=$1 AND workspace_id=$2 ORDER BY created_at,id LIMIT 101`, this.binding); if (result.rows.length > 100) throw new HostedPersistenceError("invalid_input", "This metadata listing exceeds the local qualification limit."); return result.rows.map(project); }
  async getProject(idValue: string) { this.check(); const id = parse(uuid, idValue); const result = await this.client.query(`SELECT ${projectColumns} FROM automatecli.projects WHERE tenant_id=$1 AND workspace_id=$2 AND id=$3`, [...this.binding, id]); if (!result.rows[0]) throw new HostedPersistenceError("not_found", "The project is unavailable in this workspace."); return project(result.rows[0]); }
  async createProject(value: ProjectInput) {
    this.check(true); const input = parse(projectInput, value), id = input.id ?? randomUUID();
    const result = await this.client.query(`INSERT INTO automatecli.projects(tenant_id,workspace_id,id,name,description) VALUES($1,$2,$3,$4,$5) RETURNING ${projectColumns}`, [...this.binding, id, input.name, input.description ?? ""]);
    await this.event("project.created", "project", id, 0); return project(result.rows[0]);
  }
  async updateProject(idValue: string, expectedRevision: number, value: ProjectUpdate) {
    this.check(true); const id = parse(uuid, idValue), input = parse(projectUpdate, value); parse(z.number().int().min(0).max(Number.MAX_SAFE_INTEGER - 1), expectedRevision);
    const result = await this.client.query(`UPDATE automatecli.projects SET name=COALESCE($5,name),description=COALESCE($6,description),revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND id=$3 AND revision=$4 RETURNING ${projectColumns}`, [...this.binding, id, expectedRevision, input.name ?? null, input.description ?? null]);
    if (!result.rows[0]) { await this.getProject(id); throw new HostedPersistenceError("revision_conflict", "The project changed. Reload before retrying."); }
    await this.event("project.updated", "project", id, expectedRevision + 1); return project(result.rows[0]);
  }
  async listRuns(projectValue?: string) { this.check(); const projectId = projectValue === undefined ? null : parse(uuid, projectValue); const result = await this.client.query(`SELECT ${runColumns} FROM automatecli.runs WHERE tenant_id=$1 AND workspace_id=$2 AND ($3::uuid IS NULL OR project_id=$3) ORDER BY created_at,id LIMIT 101`, [...this.binding, projectId]); if (result.rows.length > 100) throw new HostedPersistenceError("invalid_input", "This metadata listing exceeds the local qualification limit."); return result.rows.map(run); }
  async getRun(idValue: string) { this.check(); const id = parse(uuid, idValue); const result = await this.client.query(`SELECT ${runColumns} FROM automatecli.runs WHERE tenant_id=$1 AND workspace_id=$2 AND id=$3`, [...this.binding, id]); if (!result.rows[0]) throw new HostedPersistenceError("not_found", "The run is unavailable in this workspace."); return run(result.rows[0]); }
  async createRun(value: RunInput) {
    this.check(true); const input = parse(runInput, value), id = input.id ?? randomUUID();
    await this.getProject(input.projectId);
    const result = await this.client.query(`INSERT INTO automatecli.runs(tenant_id,workspace_id,project_id,id,task) VALUES($1,$2,$3,$4,$5) RETURNING ${runColumns}`, [...this.binding, input.projectId, id, input.task]);
    await this.event("run.created", "run", id, 0); return run(result.rows[0]);
  }
  async updateRun(idValue: string, expectedRevision: number, value: RunUpdate) {
    this.check(true); const id = parse(uuid, idValue), input = parse(runUpdate, value); parse(z.number().int().min(0).max(Number.MAX_SAFE_INTEGER - 1), expectedRevision);
    await this.client.query("SELECT automatecli.lock_scheduling_settings()");
    const scheduled = await this.scheduling.listJobs(id);
    if (scheduled.length) {
      if (input.task !== undefined) throw new HostedPersistenceError("revision_conflict", "A scheduled run keeps its immutable admission task. Create a new run for changed work.");
      const current = await this.getRun(id);
      if (current.revision !== expectedRevision || current.status !== "draft") throw new HostedPersistenceError("revision_conflict", "The run changed. Reload before cancellation.");
      if (input.status === "cancelled") await this.scheduling.cancelJob(scheduled[0].id, scheduled[0].revision);
    }
    const result = await this.client.query(`UPDATE automatecli.runs SET task=COALESCE($5,task),status=COALESCE($6,status),revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND id=$3 AND revision=$4 AND status='draft' RETURNING ${runColumns}`, [...this.binding, id, expectedRevision, input.task ?? null, input.status ?? null]);
    if (!result.rows[0]) { await this.getRun(id); throw new HostedPersistenceError("revision_conflict", "The run changed or is already cancelled. Reload before retrying."); }
    await this.event(input.status === "cancelled" ? "run.cancelled" : "run.updated", "run", id, expectedRevision + 1); return run(result.rows[0]);
  }
  async search(queryValue: string) {
    this.check(); const query = parse(bounded(200, 1).refine(value => value.trim().length > 0), queryValue);
    const projects = await this.client.query(`SELECT ${projectColumns} FROM automatecli.projects WHERE tenant_id=$1 AND workspace_id=$2 AND (strpos(lower(name),lower($3))>0 OR strpos(lower(description),lower($3))>0) ORDER BY created_at,id LIMIT 50`, [...this.binding, query]);
    const runs = await this.client.query(`SELECT ${runColumns} FROM automatecli.runs WHERE tenant_id=$1 AND workspace_id=$2 AND strpos(lower(task),lower($3))>0 ORDER BY created_at,id LIMIT 50`, [...this.binding, query]);
    return { projects: projects.rows.map(project), runs: runs.rows.map(run) };
  }
  async getArtifact(idValue: string) { this.check(); const id = parse(uuid, idValue); const result = await this.client.query(`SELECT ${artifactColumns} FROM automatecli.artifacts WHERE tenant_id=$1 AND workspace_id=$2 AND id=$3`, [...this.binding, id]); if (!result.rows[0]) throw new HostedPersistenceError("not_found", "The artifact is unavailable in this workspace."); return artifact(result.rows[0]); }
  async listAudit() { this.check(); const result = await this.client.query(`SELECT ${auditColumns} FROM automatecli.audit_events WHERE tenant_id=$1 AND workspace_id=$2 ORDER BY created_at,id LIMIT 1001`, this.binding); if (result.rows.length > 1000) throw new HostedPersistenceError("invalid_input", "This audit listing exceeds the local qualification limit."); return result.rows.map(audit); }
  async exportMetadata(): Promise<MetadataExport> {
    this.check();
    // One SELECT gives all collections the same MVCC snapshot.
    const { rows: [records] } = await this.client.query<Record<"projects" | "runs" | "artifacts" | "jobs" | "jobEvents" | "audit", QueryResultRow[]>>(`SELECT
      ${exportRows("projects", projectColumns)} AS projects,
      ${exportRows("runs", runColumns)} AS runs,
      ${exportRows("artifacts", artifactColumns)} AS artifacts,
      ${exportRows("jobs", jobProjectionColumns)} AS jobs,
      ${exportRows("job_events", jobEventColumns, "job_id,cursor")} AS "jobEvents",
      ${exportRows("audit_events", auditColumns)} AS audit`, this.binding);
    if (Object.values(records).some(collection => collection.length > exportRowLimit)) throw new HostedPersistenceError("invalid_input", "This metadata export exceeds the local qualification limit.");
    const { projects, runs, artifacts, jobs, jobEvents, audit: auditRecords } = records;
    const { sessionId: _, ...scope } = this.scope;
    return { schemaVersion: 1, scope, projects: projects.map(project), runs: runs.map(run),
      artifacts: artifacts.map(row => { const { objectKey: _, ...metadata } = artifact(row); return metadata; }),
      audit: auditRecords.map(audit), jobs: jobs.map(projectScheduledJob), jobEvents: jobEvents.map(projectAcceptedJobEvent) };
  }
  submitJob(input: SubmitJobInput) { return this.scheduling.submitJob(input); }
  previewStagedRun(id: string) { return this.scheduling.previewStagedRun(id); }
  getJob(id: string) { return this.scheduling.getJob(id); }
  listJobs(runId?: string) { return this.scheduling.listJobs(runId); }
  listJobEvents(jobId: string, afterCursor?: number, limit?: number) { return this.scheduling.listJobEvents(jobId, afterCursor, limit); }
  supportDetails(jobId: string) { return this.scheduling.supportDetails(jobId); }
  cancelJob(id: string, expectedRevision: number) { return this.scheduling.cancelJob(id, expectedRevision); }
}
