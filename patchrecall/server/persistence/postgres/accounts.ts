import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";

/** Operator-only account administration through the privileged migration connection.
 * Self-service signup does not exist: an account can sign in only after it is enrolled here. */
export type MembershipRole = "owner" | "member" | "viewer";
const issuer = z.url().refine(value => { const url = new URL(value); return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash; }, "issuer must be a plain HTTPS URL").pipe(z.string().max(2048));
const subject = z.string().min(1).max(256).refine(value => value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value), "subject contains control characters or padding");
const workspace = z.uuid(), role = z.enum(["owner", "member", "viewer"]), name = z.string().trim().min(1).max(200);
export class AccountAdministrationError extends Error { constructor(message: string) { super(message); this.name = "AccountAdministrationError"; } }
const parse = <T>(schema: z.ZodType<T>, value: unknown, label: string) => { const result = schema.safeParse(value); if (!result.success) throw new AccountAdministrationError(`Invalid ${label}.`); return result.data; };

async function transaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '5s'");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) { await client.query("ROLLBACK").catch(() => {}); throw error; }
  finally { client.release(); }
}

async function liveWorkspace(client: PoolClient, workspaceId: string) {
  const { rows: [row] } = await client.query("SELECT w.tenant_id, w.name, d.workspace_id IS NOT NULL AS deleting FROM automatecli.workspaces w LEFT JOIN automatecli.workspace_deletions d ON d.workspace_id=w.id WHERE w.id=$1 FOR SHARE OF w", [workspaceId]);
  if (!row) throw new AccountAdministrationError("The workspace does not exist.");
  if (row.deleting) throw new AccountAdministrationError("The workspace is being deleted; its membership cannot change.");
  return { tenantId: row.tenant_id as string, name: row.name as string };
}

export async function createWorkspace(pool: Pool, input: { name: string; tenantName?: string }) {
  const workspaceName = parse(name, input.name, "workspace name"), tenantName = parse(name, input.tenantName ?? input.name, "tenant name");
  const tenantId = randomUUID(), workspaceId = randomUUID();
  await transaction(pool, async client => {
    await client.query("INSERT INTO automatecli.tenants(id,name) VALUES($1,$2)", [tenantId, tenantName]);
    await client.query("INSERT INTO automatecli.workspaces(tenant_id,id,name) VALUES($1,$2,$3)", [tenantId, workspaceId, workspaceName]);
  });
  return { tenantId, workspaceId, name: workspaceName };
}

/** Creates the account if needed and grants or changes its role. A disabled account is never re-enabled implicitly. */
export async function enrollAccount(pool: Pool, input: { issuer: string; subject: string; workspaceId: string; role: MembershipRole }) {
  const values = { issuer: parse(issuer, input.issuer, "issuer"), subject: parse(subject, input.subject, "subject"), workspaceId: parse(workspace, input.workspaceId, "workspace ID"), role: parse(role, input.role, "role") };
  return transaction(pool, async client => {
    const target = await liveWorkspace(client, values.workspaceId);
    await client.query("INSERT INTO automatecli.accounts(id,issuer,subject) VALUES($1,$2,$3) ON CONFLICT (issuer,subject) DO NOTHING", [randomUUID(), values.issuer, values.subject]);
    const { rows: [account] } = await client.query("SELECT id, disabled_at FROM automatecli.accounts WHERE issuer=$1 AND subject=$2 FOR UPDATE", [values.issuer, values.subject]);
    if (account.disabled_at) throw new AccountAdministrationError("The account is disabled. Enable it before enrolling it again.");
    const { rows: [membership] } = await client.query(`INSERT INTO automatecli.memberships(tenant_id,workspace_id,account_id,role) VALUES($1,$2,$3,$4)
      ON CONFLICT (tenant_id,workspace_id,account_id) DO UPDATE SET role=EXCLUDED.role, revoked_at=NULL, revision=automatecli.memberships.revision+1
        WHERE automatecli.memberships.role IS DISTINCT FROM EXCLUDED.role OR automatecli.memberships.revoked_at IS NOT NULL
      RETURNING revision`, [target.tenantId, values.workspaceId, account.id, values.role]);
    return { accountId: account.id as string, workspaceId: values.workspaceId, workspace: target.name, role: values.role, changed: Boolean(membership) };
  });
}

/** Removes one membership. The account and its other memberships remain. */
export async function removeMembership(pool: Pool, input: { issuer: string; subject: string; workspaceId: string }) {
  const values = { issuer: parse(issuer, input.issuer, "issuer"), subject: parse(subject, input.subject, "subject"), workspaceId: parse(workspace, input.workspaceId, "workspace ID") };
  return transaction(pool, async client => {
    await liveWorkspace(client, values.workspaceId);
    const { rowCount } = await client.query(`UPDATE automatecli.memberships m SET revoked_at=clock_timestamp(), revision=m.revision+1 FROM automatecli.accounts a
      WHERE a.id=m.account_id AND a.issuer=$1 AND a.subject=$2 AND m.workspace_id=$3 AND m.revoked_at IS NULL`, [values.issuer, values.subject, values.workspaceId]);
    if (!rowCount) throw new AccountAdministrationError("No active membership matches that account and workspace.");
    return { workspaceId: values.workspaceId, removed: true };
  });
}

/** Disabling blocks every session at once and revokes the ones already registered. */
export async function setAccountDisabled(pool: Pool, input: { issuer: string; subject: string }, disabled: boolean) {
  const values = { issuer: parse(issuer, input.issuer, "issuer"), subject: parse(subject, input.subject, "subject") };
  return transaction(pool, async client => {
    const { rows: [account] } = await client.query("UPDATE automatecli.accounts SET disabled_at=CASE WHEN $3 THEN coalesce(disabled_at,clock_timestamp()) ELSE NULL END WHERE issuer=$1 AND subject=$2 RETURNING id", [values.issuer, values.subject, disabled]);
    if (!account) throw new AccountAdministrationError("No account matches that issuer and subject.");
    const revoked = disabled ? (await client.query("UPDATE automatecli.sessions SET revoked_at=clock_timestamp() WHERE account_id=$1 AND revoked_at IS NULL", [account.id])).rowCount ?? 0 : 0;
    return { accountId: account.id as string, disabled, sessionsRevoked: revoked };
  });
}

export async function listMembers(pool: Pool, workspaceId: string) {
  const id = parse(workspace, workspaceId, "workspace ID");
  const { rows } = await pool.query(`SELECT a.issuer, a.subject, m.role, CASE WHEN a.disabled_at IS NOT NULL THEN 'disabled' WHEN m.revoked_at IS NOT NULL THEN 'removed' ELSE 'active' END AS status
    FROM automatecli.memberships m JOIN automatecli.accounts a ON a.id=m.account_id WHERE m.workspace_id=$1 ORDER BY status, m.role, a.subject LIMIT 500`, [id]);
  return rows as { issuer: string; subject: string; role: MembershipRole; status: "active" | "removed" | "disabled" }[];
}
