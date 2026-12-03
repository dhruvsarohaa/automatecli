import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { migrateHostedDatabase, PostgresPersistence, PostgresSessionRegistry } from "../server/persistence/postgres";
import { AccountAdministrationError, createWorkspace, enrollAccount, listMembers, removeMembership, setAccountDisabled } from "../server/persistence/postgres/accounts";
import { parseArguments, runAccounts } from "../server/persistence/postgres/accounts-cli";
import { startTestPostgres } from "./helpers/postgres";

const issuer = "https://automatecli-test.us.auth0.com/";
const noEnv = {} as unknown as NodeJS.ProcessEnv;
const refused = (pattern: RegExp) => (error: unknown) => error instanceof AccountAdministrationError && pattern.test(error.message);

test("operators create workspaces and enroll, change, remove, disable and enable accounts", async t => {
  const db = await startTestPostgres(); t.after(() => db.close());
  await migrateHostedDatabase(db.adminPool);
  const persistence = new PostgresPersistence(await db.createRolePool("accounts_app"));
  const registry = new PostgresSessionRegistry(await db.createRolePool("accounts_identity", "automatecli_identity"));
  const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
  const dana = (sessionId: string) => ({ issuer, subject: "auth0|dana", sessionId, expiresAt: inMinutes(5) });
  const studio = await createWorkspace(db.adminPool, { name: "Studio A" });
  const other = await createWorkspace(db.adminPool, { name: "Other", tenantName: "Other tenant" });

  await t.test("enrollment grants access and repeated enrollment is idempotent", async () => {
    assert.equal(await registry.register(dana("s1")), false, "unenrolled accounts cannot sign in");
    const first = await enrollAccount(db.adminPool, { issuer, subject: "auth0|dana", workspaceId: studio.workspaceId, role: "owner" });
    assert.deepEqual({ ...first, accountId: undefined }, { accountId: undefined, workspaceId: studio.workspaceId, workspace: "Studio A", role: "owner", changed: true });
    assert.equal((await enrollAccount(db.adminPool, { issuer, subject: "auth0|dana", workspaceId: studio.workspaceId, role: "owner" })).changed, false);
    assert.equal(await registry.register(dana("s1")), true);
    assert.deepEqual((await persistence.listWorkspaces(dana("s1"))).workspaces, [{ id: studio.workspaceId, name: "Studio A", role: "owner" }]);
    assert.equal((await enrollAccount(db.adminPool, { issuer, subject: "auth0|dana", workspaceId: studio.workspaceId, role: "viewer" })).changed, true);
    assert.equal((await persistence.listWorkspaces(dana("s1"))).workspaces[0].role, "viewer");
    await enrollAccount(db.adminPool, { issuer, subject: "auth0|dana", workspaceId: other.workspaceId, role: "member" });
    assert.equal((await persistence.listWorkspaces(dana("s1"))).workspaces.length, 2);
  });

  await t.test("removal affects one workspace and re-enrollment restores it", async () => {
    await removeMembership(db.adminPool, { issuer, subject: "auth0|dana", workspaceId: other.workspaceId });
    assert.deepEqual((await persistence.listWorkspaces(dana("s1"))).workspaces.map(w => w.id), [studio.workspaceId]);
    await assert.rejects(removeMembership(db.adminPool, { issuer, subject: "auth0|dana", workspaceId: other.workspaceId }), refused(/No active membership/));
    await enrollAccount(db.adminPool, { issuer, subject: "auth0|dana", workspaceId: other.workspaceId, role: "member" });
    assert.equal((await persistence.listWorkspaces(dana("s1"))).workspaces.length, 2);
  });

  await t.test("disabling revokes sessions at once and blocks enrollment until enabled", async () => {
    assert.equal(await registry.register(dana("s2")), true);
    const disabled = await setAccountDisabled(db.adminPool, { issuer, subject: "auth0|dana" }, true);
    assert.equal(disabled.sessionsRevoked, 2);
    await assert.rejects(persistence.listWorkspaces(dana("s2")), (error: unknown) => (error as { code?: string }).code === "access_denied");
    assert.equal(await registry.register(dana("s3")), false);
    await assert.rejects(enrollAccount(db.adminPool, { issuer, subject: "auth0|dana", workspaceId: studio.workspaceId, role: "owner" }), refused(/disabled/));
    assert.deepEqual((await listMembers(db.adminPool, studio.workspaceId)).map(m => m.status), ["disabled"]);
    await setAccountDisabled(db.adminPool, { issuer, subject: "auth0|dana" }, false);
    assert.equal(await registry.register(dana("s2")), false, "revoked sessions stay revoked after re-enabling");
    assert.equal(await registry.register(dana("s4")), true, "a new sign-in works");
  });

  await t.test("workspaces being deleted, unknown workspaces and unsafe values are refused", async () => {
    await db.adminPool.query("INSERT INTO automatecli.workspace_deletions(workspace_id,tenant_id,requested_by,requested_at) SELECT $1,$2,id,clock_timestamp() FROM automatecli.accounts LIMIT 1", [other.workspaceId, other.tenantId]);
    await assert.rejects(enrollAccount(db.adminPool, { issuer, subject: "auth0|erin", workspaceId: other.workspaceId, role: "member" }), refused(/being deleted/));
    await assert.rejects(enrollAccount(db.adminPool, { issuer, subject: "auth0|erin", workspaceId: randomUUID(), role: "member" }), refused(/does not exist/));
    for (const bad of [{ issuer: "http://automatecli-test.us.auth0.com/" }, { issuer: "https://user:pass@example.com/" }, { subject: " padded" }, { subject: "line\nbreak" }, { role: "admin" }, { workspaceId: "not-a-uuid" }]) {
      await assert.rejects(enrollAccount(db.adminPool, { issuer, subject: "auth0|erin", workspaceId: studio.workspaceId, role: "member", ...bad } as never), refused(/^Invalid /));
    }
    assert.equal((await db.adminPool.query("SELECT count(*)::int AS n FROM automatecli.accounts WHERE subject='auth0|erin'")).rows[0].n, 0, "refusals leave no partial account");
  });

  await t.test("the command line accepts only known options and prints JSON receipts", async () => {
    assert.throws(() => parseArguments(["enroll", "--issuer"]), /exactly one value/);
    assert.throws(() => parseArguments(["enroll", "--role", "owner", "--role", "viewer"]), /exactly one value/);
    await assert.rejects(runAccounts(["enroll", "--password", "x"], noEnv, () => {}), /Usage/);
    await assert.rejects(runAccounts(["list", "--workspace", studio.workspaceId], noEnv, () => {}), /HOSTED_MIGRATION_DATABASE_URL/);
    const lines: string[] = [];
    const env = { HOSTED_MIGRATION_DATABASE_URL: db.connectionString } as unknown as NodeJS.ProcessEnv;
    await runAccounts(["enroll", "--issuer", issuer, "--subject", "auth0|frank", "--workspace", studio.workspaceId, "--role", "member"], env, text => lines.push(text));
    await runAccounts(["list", "--workspace", studio.workspaceId], env, text => lines.push(text));
    assert.equal(JSON.parse(lines[0]).role, "member");
    assert.deepEqual(JSON.parse(lines[1]).map((m: { subject: string; status: string }) => `${m.subject}:${m.status}`).sort(), ["auth0|dana:active", "auth0|frank:active"]);
  });
});
