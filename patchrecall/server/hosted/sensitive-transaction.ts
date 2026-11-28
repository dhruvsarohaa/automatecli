import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import type { AuthPrincipal } from "./auth/types";
import { HostedPersistenceError, type WorkspaceScope } from "../persistence/postgres/types";

const text = (maximum: number) => z.string().min(1).max(maximum).refine(value => !value.includes("\0") && Buffer.byteLength(value) <= maximum);
const principalSchema = z.strictObject({ issuer: text(2048), subject: text(256), sessionId: text(256), expiresAt: z.iso.datetime({ offset: true }) });
export type SensitiveCheck = (write?: boolean) => void;

/** Trusted sensitive-service pool only. Identity comes from the verified API,
 * never from a client body or an executor's claimed tenant. */
export async function runSensitiveTransaction<T>(pool: Pool, principalValue: AuthPrincipal, workspaceValue: string,
  operation: (client: PoolClient, scope: WorkspaceScope, check: SensitiveCheck) => Promise<T>): Promise<T> {
  const principal = principalSchema.safeParse(principalValue), workspace = z.uuid().safeParse(workspaceValue);
  if (!principal.success || !workspace.success) throw new HostedPersistenceError("invalid_input", "The sensitive-service identity or workspace is invalid.");
  if (Date.parse(principal.data.expiresAt) <= Date.now()) throw new HostedPersistenceError("access_denied", "This session has expired.");
  let client: PoolClient;
  try { client = await pool.connect(); } catch { throw new HostedPersistenceError("persistence_unavailable", "Sensitive-service persistence is unavailable."); }
  let active = true, callbackFailed = false;
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL statement_timeout='10s'");
    await client.query("SET LOCAL lock_timeout='5s'");
    await client.query("SET LOCAL idle_in_transaction_session_timeout='15s'");
    await client.query(`SELECT set_config('automatecli.issuer',$1,true),set_config('automatecli.subject',$2,true),set_config('automatecli.session_id',$3,true),
      set_config('automatecli.principal_expires',$4,true),set_config('automatecli.workspace_id',$5,true),set_config('automatecli.tenant_id','',true)`,
      [principal.data.issuer, principal.data.subject, principal.data.sessionId, principal.data.expiresAt, workspace.data]);
    const membership = await client.query('SELECT account_id AS "accountId",tenant_id AS "tenantId",workspace_id AS "workspaceId",role FROM automatecli.authorize_workspace($1)', [workspace.data]);
    if (membership.rows.length !== 1) throw new HostedPersistenceError("access_denied", "This session cannot access the requested workspace.");
    const scope = Object.freeze({ ...membership.rows[0], sessionId: principal.data.sessionId }) as WorkspaceScope;
    await client.query("SELECT set_config('automatecli.tenant_id',$1,true)", [scope.tenantId]);
    const check: SensitiveCheck = (write = false) => {
      if (!active || Date.parse(principal.data.expiresAt) <= Date.now()) throw new HostedPersistenceError("access_denied", "The sensitive-service transaction is no longer authorized.");
      if (write && scope.role === "viewer") throw new HostedPersistenceError("access_denied", "This workspace membership is read-only.");
    };
    let result: T;
    try { result = await operation(client, scope, check); } catch (error) { callbackFailed = true; throw error; }
    check();
    const current = await client.query("SELECT account_id,role FROM automatecli.authorize_workspace($1)", [workspace.data]);
    if (current.rows.length !== 1 || current.rows[0].account_id !== scope.accountId || current.rows[0].role !== scope.role) throw new HostedPersistenceError("access_denied", "Workspace authority changed before the sensitive transaction completed.");
    active = false;
    await client.query("COMMIT");
    return result;
  } catch (error) {
    active = false;
    await client.query("ROLLBACK").catch(() => {});
    if (error instanceof HostedPersistenceError) throw error;
    const code = (error as { code?: unknown })?.code;
    if (callbackFailed && !(typeof code === "string" && /^[0-9A-Z]{5}$/.test(code))) throw error;
    if (code === "42501") throw new HostedPersistenceError("access_denied", "Sensitive-service access was denied.");
    if (code === "23505") throw new HostedPersistenceError("revision_conflict", "The sensitive resource changed. Reload before retrying.");
    if (code === "23503") throw new HostedPersistenceError("not_found", "The related resource is unavailable in this workspace.");
    if (["23514","22P02","22001","22023"].includes(String(code))) throw new HostedPersistenceError("invalid_input", "The sensitive resource is invalid.");
    throw new HostedPersistenceError("persistence_unavailable", "Sensitive-service persistence is unavailable.");
  } finally { active = false; client.release(); }
}

/** A private service login is distinct from API/dispatcher/operator credentials. */
export async function assertSensitiveRole(pool: Pool, group: "automatecli_secrets" | "automatecli_artifacts" | "automatecli_publisher" | "automatecli_meter" | "automatecli_runner", tables: readonly string[]): Promise<void> {
  const result = await pool.query(`SELECT r.rolsuper,r.rolbypassrls,r.rolcreatedb,r.rolcreaterole,r.rolreplication,
    EXISTS(SELECT FROM pg_roles p WHERE p.rolname=$1 AND pg_has_role(current_user,p.oid,'MEMBER')) AS required_group,
    EXISTS(SELECT FROM pg_roles p WHERE p.rolname<>$1 AND p.rolname IN ('automatecli_app','automatecli_worker','automatecli_control','automatecli_secrets','automatecli_artifacts','automatecli_publisher','automatecli_meter','automatecli_runner') AND pg_has_role(current_user,p.oid,'MEMBER')) AS mixed_service,
    EXISTS(SELECT FROM pg_roles p WHERE (p.rolsuper OR p.rolbypassrls OR p.rolcreatedb OR p.rolcreaterole OR p.rolreplication OR p.rolname IN ('pg_read_server_files','pg_write_server_files','pg_execute_server_program','pg_read_all_data','pg_write_all_data','pg_signal_backend','pg_checkpoint','pg_maintain')) AND pg_has_role(current_user,p.oid,'MEMBER')) AS unsafe,
    EXISTS(SELECT FROM pg_namespace n WHERE n.nspname='automatecli' AND (pg_has_role(current_user,n.nspowner,'MEMBER') OR has_schema_privilege(current_user,n.oid,'CREATE'))) AS owns_schema,
    EXISTS(SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='automatecli' AND pg_has_role(current_user,c.relowner,'MEMBER')) AS owns_relation,
    EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='automatecli' AND pg_has_role(current_user,p.proowner,'MEMBER')) AS owns_function
    FROM pg_roles r WHERE r.rolname=current_user`, [group]);
  const role = result.rows[0];
  if (!role?.required_group || role.mixed_service || role.rolsuper || role.rolbypassrls || role.rolcreatedb || role.rolcreaterole || role.rolreplication || role.unsafe || role.owns_schema || role.owns_relation || role.owns_function) throw new HostedPersistenceError("persistence_unavailable", "A separate restricted sensitive-service database login is required.");
  const protectedTables = await pool.query("SELECT count(*)::int AS count FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='automatecli' AND c.relname=ANY($1::text[]) AND c.relrowsecurity AND c.relforcerowsecurity", [tables]);
  if (!tables.length || protectedTables.rows[0]?.count !== new Set(tables).size) throw new HostedPersistenceError("persistence_unavailable", "Sensitive-service row protections are incomplete.");
}
