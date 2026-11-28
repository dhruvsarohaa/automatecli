import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { PoolClient } from "pg";
import { startTestPostgres } from "./helpers/postgres";
import { PostgresPersistence, migrateHostedDatabase, HostedPersistenceError, type HostedTransaction } from "../server/persistence/postgres";
import type { AuthPrincipal } from "../server/hosted/auth/types";

const denied = (error: unknown) => error instanceof HostedPersistenceError && error.code === "access_denied";
const missing = (error: unknown) => error instanceof HostedPersistenceError && error.code === "not_found";
const conflict = (error: unknown) => error instanceof HostedPersistenceError && error.code === "revision_conflict";
const invalid = (error: unknown) => error instanceof HostedPersistenceError && error.code === "invalid_input";
const issuer = "https://identity.test";
const principal = (subject: string): AuthPrincipal => ({ issuer, subject, sessionId: `session-${subject}`, expiresAt: new Date(Date.now() + 3600_000).toISOString() });

test("real PostgreSQL tenant persistence, transactions and database-role protections", { timeout: 120_000 }, async t => {
  const database = await startTestPostgres();
  t.after(() => database.close());
  const migration = await migrateHostedDatabase(database.adminPool);
  const appPool = await database.createRolePool("persistence_test_app");
  const persistence = new PostgresPersistence(appPool);
  const ids = { alice: randomUUID(), bob: randomUUID(), viewer: randomUUID(), stranger: randomUUID(), tenantA: randomUUID(), tenantB: randomUUID(), workspaceA: randomUUID(), workspaceA2: randomUUID(), workspaceB: randomUUID(), sharedProject: randomUUID(), sharedRun: randomUUID(), sharedArtifact: randomUUID(), bOnly: randomUUID() };
  for (const account of ["alice", "bob", "viewer", "stranger"] as const) {
    await database.adminPool.query("INSERT INTO automatecli.accounts(id,issuer,subject) VALUES($1,$2,$3)", [ids[account], issuer, account]);
    await database.adminPool.query("INSERT INTO automatecli.sessions(account_id,provider_session_id,expires_at) VALUES($1,$2,$3)", [ids[account], `session-${account}`, principal(account).expiresAt]);
  }
  for (const [tenant, name] of [[ids.tenantA, "Tenant A"], [ids.tenantB, "Tenant B"]]) await database.adminPool.query("INSERT INTO automatecli.tenants(id,name) VALUES($1,$2)", [tenant, name]);
  for (const [tenant, workspace, name] of [[ids.tenantA, ids.workspaceA, "A"], [ids.tenantA, ids.workspaceA2, "A2"], [ids.tenantB, ids.workspaceB, "B"]]) {
    await database.adminPool.query("INSERT INTO automatecli.workspaces(tenant_id,id,name) VALUES($1,$2,$3)", [tenant, workspace, name]);
    await database.adminPool.query("INSERT INTO automatecli.memberships(tenant_id,workspace_id,account_id,role) VALUES($1,$2,$3,'owner')", [tenant, workspace, workspace === ids.workspaceA ? ids.alice : ids.bob]);
    await database.adminPool.query("INSERT INTO automatecli.projects(tenant_id,workspace_id,id,name,description) VALUES($1,$2,$3,$4,'shared-search-needle')", [tenant, workspace, ids.sharedProject, `private-${name}`]);
    await database.adminPool.query("INSERT INTO automatecli.runs(tenant_id,workspace_id,project_id,id,task) VALUES($1,$2,$3,$4,$5)", [tenant, workspace, ids.sharedProject, ids.sharedRun, `private-${name}-task shared-search-needle`]);
    await database.adminPool.query("INSERT INTO automatecli.artifacts(tenant_id,workspace_id,project_id,run_id,id,object_key,sha256,bytes,status) VALUES($1,$2,$3,$4,$5,$6,$7,7,'complete')", [tenant, workspace, ids.sharedProject, ids.sharedRun, ids.sharedArtifact, `private/${name}/blob`, "a".repeat(64)]);
  }
  await database.adminPool.query("INSERT INTO automatecli.memberships(tenant_id,workspace_id,account_id,role) VALUES($1,$2,$3,'viewer')", [ids.tenantA, ids.workspaceA, ids.viewer]);
  await database.adminPool.query("INSERT INTO automatecli.projects(tenant_id,workspace_id,id,name) VALUES($1,$2,$3,'only-B')", [ids.tenantB, ids.workspaceB, ids.bOnly]);
  const a = <T>(operation: (tx: HostedTransaction) => Promise<T>) => persistence.transaction(principal("alice"), ids.workspaceA, operation);
  const b = <T>(operation: (tx: HostedTransaction) => Promise<T>) => persistence.transaction(principal("bob"), ids.workspaceB, operation);
  async function manualContext(client: PoolClient, tenantId = ids.tenantA, workspaceId = ids.workspaceA) {
    await client.query("BEGIN");
    await client.query("SELECT set_config('automatecli.issuer',$1,true),set_config('automatecli.subject','alice',true),set_config('automatecli.session_id','session-alice',true),set_config('automatecli.principal_expires',$2,true),set_config('automatecli.tenant_id',$3,true),set_config('automatecli.workspace_id',$4,true)", [issuer, principal("alice").expiresAt, tenantId, workspaceId]);
  }

  await t.test("migration history is pinned; application rejects migration-owner connections", async () => {
    assert.equal(database.version, "18.6");
    assert.equal(migration.applied, true);
    assert.deepEqual(await migrateHostedDatabase(database.adminPool), { ...migration, applied: false });
    await persistence.assertApplicationRole();
    await assert.rejects(new PostgresPersistence(database.adminPool).assertApplicationRole(), error => error instanceof HostedPersistenceError && error.code === "persistence_unavailable");
    const protections = await database.adminPool.query("SELECT relname,relrowsecurity,relforcerowsecurity FROM pg_class c JOIN pg_namespace n ON c.relnamespace=n.oid WHERE n.nspname='automatecli' AND relname IN ('projects','runs','artifacts','audit_events')");
    assert.equal(protections.rows.length, 4);
    assert.ok(protections.rows.every(row => row.relrowsecurity && row.relforcerowsecurity));
  });

  await t.test("raw application role has no rows without context and cannot alter authority or bypass RLS", async () => {
    const client = await appPool.connect();
    try {
      for (const table of ["projects", "runs", "artifacts", "audit_events", "accounts", "sessions", "memberships"]) assert.equal((await client.query(`SELECT * FROM automatecli.${table}`)).rowCount, 0);
      await assert.rejects(client.query("SET ROLE postgres"), error => (error as { code: string }).code === "42501");
      await assert.rejects(client.query("UPDATE automatecli.memberships SET revoked_at=NULL"), error => (error as { code: string }).code === "42501");
      await assert.rejects(client.query("ALTER TABLE automatecli.projects DISABLE ROW LEVEL SECURITY"), error => (error as { code: string }).code === "42501");
      await manualContext(client, ids.tenantB, ids.workspaceB);
      assert.equal((await client.query("SELECT * FROM automatecli.projects")).rowCount, 0);
      await assert.rejects(client.query("INSERT INTO automatecli.projects(tenant_id,workspace_id,id,name) VALUES($1,$2,$3,'intrusion')", [ids.tenantB, ids.workspaceB, randomUUID()]), error => (error as { code: string }).code === "42501");
      await client.query("ROLLBACK");
    } finally { await client.query("ROLLBACK").catch(() => {}); client.release(); }
  });

  await t.test("startup refuses dangerous inherited roles, private write grants and individual table/function ownership", async () => {
    const unsafePool = await database.createRolePool("persistence_unsafe_role");
    const unsafe = new PostgresPersistence(unsafePool);
    const unavailable = (error: unknown) => error instanceof HostedPersistenceError && error.code === "persistence_unavailable";
    await unsafe.assertApplicationRole();
    await database.adminPool.query("GRANT pg_read_server_files TO persistence_unsafe_role");
    await assert.rejects(unsafe.assertApplicationRole(), unavailable);
    await database.adminPool.query("REVOKE pg_read_server_files FROM persistence_unsafe_role");
    await database.adminPool.query("GRANT UPDATE(expires_at) ON automatecli.sessions TO persistence_unsafe_role");
    await assert.rejects(unsafe.assertApplicationRole(), unavailable);
    await database.adminPool.query("REVOKE UPDATE(expires_at) ON automatecli.sessions FROM persistence_unsafe_role");
    const owner = (await database.adminPool.query("SELECT current_user AS owner")).rows[0].owner as string;
    assert.match(owner, /^[a-z_][a-z0-9_]*$/);
    await database.adminPool.query("ALTER TABLE automatecli.projects OWNER TO persistence_unsafe_role");
    await assert.rejects(unsafe.assertApplicationRole(), unavailable);
    await database.adminPool.query(`ALTER TABLE automatecli.projects OWNER TO ${owner}`);
    await database.adminPool.query("ALTER FUNCTION automatecli.can_access(uuid,uuid,boolean) OWNER TO persistence_unsafe_role");
    await assert.rejects(unsafe.assertApplicationRole(), unavailable);
    await database.adminPool.query(`ALTER FUNCTION automatecli.can_access(uuid,uuid,boolean) OWNER TO ${owner}`);
    await unsafe.assertApplicationRole();
  });

  await t.test("identical resource IDs resolve only within authenticated workspace membership", async () => {
    assert.equal((await a(tx => tx.getProject(ids.sharedProject))).name, "private-A");
    assert.equal((await b(tx => tx.getProject(ids.sharedProject))).name, "private-B");
    assert.equal((await a(tx => tx.getRun(ids.sharedRun))).task, "private-A-task shared-search-needle");
    assert.equal((await b(tx => tx.getArtifact(ids.sharedArtifact))).objectKey, "private/B/blob");
    await assert.rejects(a(tx => tx.getProject(ids.bOnly)), missing);
    await assert.rejects(a(tx => tx.updateProject(ids.bOnly, 0, { name: "intrusion" })), missing);
    await assert.rejects(a(tx => tx.createRun({ projectId: ids.bOnly, task: "intrusion" })), missing);
    await assert.rejects(persistence.transaction(principal("alice"), ids.workspaceB, tx => tx.listProjects()), denied);
    await assert.rejects(persistence.transaction(principal("alice"), ids.workspaceA2, tx => tx.listProjects()), denied);
    await assert.rejects(persistence.transaction(principal("stranger"), ids.workspaceA, tx => tx.listProjects()), denied);
  });

  await t.test("list, literal search and metadata export contain only owned rows and omit storage/session identifiers", async () => {
    const result = await a(tx => tx.search("shared-search-needle"));
    assert.equal(result.projects.length, 1); assert.equal(result.runs.length, 1);
    assert.ok([...result.projects, ...result.runs].every(row => row.workspaceId === ids.workspaceA));
    assert.deepEqual(await a(tx => tx.search("%_' OR TRUE --")), { projects: [], runs: [] });
    const exported = await a(tx => tx.exportMetadata());
    assert.equal(exported.projects.length, 1); assert.equal(exported.runs.length, 1); assert.equal(exported.artifacts.length, 1);
    const bytes = JSON.stringify(exported);
    assert.ok(!bytes.includes("private-B") && !bytes.includes("private-A2") && !bytes.includes("private/A/blob") && !bytes.includes("session-alice"));
    assert.ok(!("objectKey" in exported.artifacts[0]) && !("sessionId" in exported.scope));
    for (let i = 0; i < 6; i++) {
      assert.equal((await a(tx => tx.getArtifact(ids.sharedArtifact))).objectKey, "private/A/blob");
      assert.equal((await b(tx => tx.getArtifact(ids.sharedArtifact))).objectKey, "private/B/blob");
    }
  });

  await t.test("export collections share one snapshot across a concurrent commit", async () => {
    const setup = await a(async tx => {
      const project = await tx.createProject({ name: "Export snapshot", description: "before" });
      const run = await tx.createRun({ projectId: project.id, task: "before" });
      return { projectId: project.id, runId: run.id };
    });
    const locker = await database.adminPool.connect();
    try {
      await locker.query("BEGIN");
      await locker.query("LOCK TABLE automatecli.runs IN ACCESS EXCLUSIVE MODE");
      const exporting = a(tx => tx.exportMetadata());
      void exporting.catch(() => {});
      for (let attempt = 0; ; attempt++) {
        const waiting = await database.adminPool.query(`SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity WHERE pid<>pg_backend_pid() AND wait_event_type='Lock' AND query LIKE '%FROM automatecli.runs%'
        ) AS blocked`);
        if (waiting.rows[0].blocked) break;
        assert.ok(attempt < 150, "The export did not wait on the controlled PostgreSQL lock.");
        await delay(15);
      }
      await locker.query("UPDATE automatecli.projects SET description='after' WHERE tenant_id=$1 AND workspace_id=$2 AND id=$3", [ids.tenantA, ids.workspaceA, setup.projectId]);
      await locker.query("UPDATE automatecli.runs SET task='after' WHERE tenant_id=$1 AND workspace_id=$2 AND id=$3", [ids.tenantA, ids.workspaceA, setup.runId]);
      await locker.query("COMMIT");
      const receipt = await exporting;
      const description = receipt.projects.find(row => row.id === setup.projectId)?.description;
      assert.ok(description === "before" || description === "after");
      assert.equal(description, receipt.runs.find(row => row.id === setup.runId)?.task);
    } finally {
      await locker.query("ROLLBACK").catch(() => {});
      await locker.query("DELETE FROM automatecli.runs WHERE tenant_id=$1 AND workspace_id=$2 AND id=$3", [ids.tenantA, ids.workspaceA, setup.runId]);
      await locker.query("DELETE FROM automatecli.projects WHERE tenant_id=$1 AND workspace_id=$2 AND id=$3", [ids.tenantA, ids.workspaceA, setup.projectId]);
      await locker.query("DELETE FROM automatecli.audit_events WHERE tenant_id=$1 AND workspace_id=$2 AND resource_id IN ($3,$4)", [ids.tenantA, ids.workspaceA, setup.runId, setup.projectId]);
      locker.release();
    }
  });

  await t.test("composite foreign keys reject cross-project ownership even in raw SQL with valid caller context", async () => {
    const client = await appPool.connect();
    try {
      await manualContext(client);
      await assert.rejects(client.query("INSERT INTO automatecli.runs(tenant_id,workspace_id,project_id,id,task) VALUES($1,$2,$3,$4,'cross-project')", [ids.tenantA, ids.workspaceA, ids.bOnly, randomUUID()]), error => (error as { code: string }).code === "23503");
      await client.query("ROLLBACK");
      await manualContext(client);
      await assert.rejects(client.query("UPDATE automatecli.projects SET tenant_id=$1 WHERE id=$2", [ids.tenantB, ids.sharedProject]), error => (error as { code: string }).code === "42501");
    } finally { await client.query("ROLLBACK").catch(() => {}); client.release(); }
    await assert.rejects(database.adminPool.query("INSERT INTO automatecli.artifacts(tenant_id,workspace_id,project_id,run_id,id,object_key,sha256,bytes,status) VALUES($1,$2,$3,$4,$5,'bad-key',$6,1,'complete')", [ids.tenantA, ids.workspaceA, ids.bOnly, ids.sharedRun, randomUUID(), "a".repeat(64)]), error => (error as { code: string }).code === "23503");
  });

  await t.test("concurrent unrelated writers both persist; stale competing entity writers have one winner", async () => {
    const one = await a(tx => tx.createProject({ name: "Concurrent one" }));
    const two = await a(tx => tx.createProject({ name: "Concurrent two" }));
    const outputs = await Promise.allSettled([
      a(tx => tx.updateProject(one.id, 0, { name: "Winner one" })),
      a(tx => tx.updateProject(one.id, 0, { description: "Competing description" })),
      a(tx => tx.updateProject(two.id, 0, { name: "Independent two" })),
    ]);
    assert.equal(outputs.filter(output => output.status === "fulfilled").length, 2);
    assert.equal(outputs.filter(output => output.status === "rejected" && conflict(output.reason)).length, 1);
    assert.equal((await a(tx => tx.getProject(one.id))).revision, 1);
    assert.equal((await a(tx => tx.getProject(two.id))).name, "Independent two");
    const audit = await a(tx => tx.listAudit());
    assert.equal(audit.filter(event => event.resourceId === one.id && event.action === "project.updated").length, 1);
    assert.equal(audit.filter(event => event.resourceId === two.id && event.action === "project.updated").length, 1);
  });

  await t.test("entity changes and audit events rollback together when a later transaction step fails", async () => {
    const projectId = randomUUID(), runId = randomUUID();
    const countBefore = (await a(tx => tx.listAudit())).length;
    await assert.rejects(a(async tx => { await tx.createProject({ id: projectId, name: "Rolled back" }); await tx.createRun({ id: runId, projectId, task: "Rolled back task" }); throw Error("Injected failure after both inserts"); }), /Injected failure after both inserts/);
    await assert.rejects(a(tx => tx.getProject(projectId)), missing);
    await assert.rejects(a(tx => tx.getRun(runId)), missing);
    assert.equal((await a(tx => tx.listAudit())).length, countBefore);
  });

  await t.test("draft cancellation is atomic and cancelled runs cannot be edited or resumed", async () => {
    const draft = await a(tx => tx.createRun({ projectId: ids.sharedProject, task: "Cancel me" }));
    assert.equal(draft.status, "draft"); assert.equal(draft.revision, 0);
    const cancelled = await a(tx => tx.updateRun(draft.id, 0, { status: "cancelled" }));
    assert.equal(cancelled.status, "cancelled"); assert.equal(cancelled.revision, 1);
    await assert.rejects(a(tx => tx.updateRun(draft.id, 1, { task: "Resume" })), conflict);
    await assert.rejects(a(tx => tx.updateRun(draft.id, 1, { status: "draft" } as never)), invalid);
    const events = await a(tx => tx.listAudit());
    assert.equal(events.filter(event => event.resourceId === draft.id && event.action === "run.cancelled").length, 1);
  });

  await t.test("viewer membership can read but neither service calls nor RLS can mutate", async () => {
    const view = <T>(operation: (tx: HostedTransaction) => Promise<T>) => persistence.transaction(principal("viewer"), ids.workspaceA, operation);
    assert.equal((await view(tx => tx.getProject(ids.sharedProject))).name, "private-A");
    await assert.rejects(view(tx => tx.createProject({ name: "Viewer intrusion" })), denied);
    await assert.rejects(view(tx => tx.updateRun(ids.sharedRun, 0, { status: "cancelled" })), denied);
    const client = await appPool.connect();
    try {
      await manualContext(client);
      await client.query("SELECT set_config('automatecli.subject','viewer',true),set_config('automatecli.session_id','session-viewer',true)");
      assert.equal((await client.query("UPDATE automatecli.projects SET name='intrusion' WHERE id=$1", [ids.sharedProject])).rowCount, 0);
    } finally { await client.query("ROLLBACK").catch(() => {}); client.release(); }
  });

  await t.test("retained transaction facades cannot read or write after the scoped transaction ends", async () => {
    let retained: HostedTransaction | undefined;
    await a(async tx => { retained = tx; await tx.getProject(ids.sharedProject); });
    await assert.rejects(retained!.getProject(ids.sharedProject), denied);
    await assert.rejects(retained!.createProject({ name: "Late mutation" }), denied);
  });

  await t.test("byte bounds, strict keys and invalid revisions reject input before database writes", async () => {
    await assert.rejects(a(tx => tx.createProject({ name: "界".repeat(100) })), invalid);
    await assert.rejects(a(tx => tx.createProject({ name: " ", tenantId: ids.tenantB } as never)), invalid);
    await assert.rejects(a(tx => tx.updateProject(ids.sharedProject, -1, { name: "Bad revision" })), invalid);
    await assert.rejects(a(tx => tx.updateProject(ids.sharedProject, 0, { name: undefined })), invalid);
    await assert.rejects(a(tx => tx.getProject("not-a-uuid")), invalid);
  });

  await t.test("expired or revoked provider sessions and revoked memberships deny access immediately", async () => {
    await assert.rejects(persistence.transaction({ ...principal("alice"), expiresAt: new Date(Date.now() - 1000).toISOString() }, ids.workspaceA, tx => tx.listProjects()), denied);
    await database.adminPool.query("UPDATE automatecli.sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE account_id=$1", [ids.alice]);
    await assert.rejects(a(tx => tx.listProjects()), denied);
    await database.adminPool.query("UPDATE automatecli.sessions SET expires_at=clock_timestamp()+interval '1 hour',revoked_at=clock_timestamp() WHERE account_id=$1", [ids.alice]);
    await assert.rejects(a(tx => tx.exportMetadata()), denied);
    await database.adminPool.query("UPDATE automatecli.sessions SET revoked_at=NULL WHERE account_id=$1", [ids.alice]);
    await database.adminPool.query("UPDATE automatecli.memberships SET revoked_at=clock_timestamp(),revision=revision+1 WHERE account_id=$1", [ids.alice]);
    await assert.rejects(a(tx => tx.getArtifact(ids.sharedArtifact)), denied);
    await database.adminPool.query("UPDATE automatecli.memberships SET revoked_at=NULL WHERE account_id=$1", [ids.alice]);
    assert.equal((await a(tx => tx.getProject(ids.sharedProject))).name, "private-A");
  });

  await t.test("authority locks serialize membership revocation with in-flight writes; later requests are denied", async () => {
    let release: () => void = () => {}, entered: () => void = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; }), started = new Promise<void>(resolve => { entered = resolve; });
    const write = a(async tx => { const created = await tx.createProject({ name: "Before revoke" }); entered(); await gate; return created; });
    await started;
    const revoker = await database.adminPool.connect();
    const revokerPid = (await revoker.query("SELECT pg_backend_pid() AS pid")).rows[0].pid as number;
    await revoker.query("BEGIN");
    const revoke = revoker.query("UPDATE automatecli.memberships SET revoked_at=clock_timestamp(),revision=revision+1 WHERE account_id=$1 AND workspace_id=$2", [ids.alice, ids.workspaceA]);
    try {
      const waiting = await database.adminPool.query("SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1", [revokerPid]);
      // PostgreSQL exposes the lock wait independently of JavaScript timing.
      if (waiting.rows[0]?.wait_event_type !== "Lock") {
        await database.adminPool.query("SELECT pg_sleep(0.05)");
        assert.equal((await database.adminPool.query("SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1", [revokerPid])).rows[0]?.wait_event_type, "Lock");
      }
      release(); await write; await revoke; await revoker.query("COMMIT");
      await assert.rejects(a(tx => tx.listProjects()), denied);
    } finally { release(); await revoker.query("ROLLBACK").catch(() => {}); revoker.release(); await database.adminPool.query("UPDATE automatecli.memberships SET revoked_at=NULL WHERE account_id=$1", [ids.alice]); }
  });

  await t.test("session expiry before commit rolls back a write admitted while the session was live", async () => {
    const id = randomUUID();
    const short = { ...principal("alice"), expiresAt: new Date(Date.now() + 150).toISOString() };
    await assert.rejects(persistence.transaction(short, ids.workspaceA, async tx => { await tx.createProject({ id, name: "Expired before commit" }); await database.adminPool.query("SELECT pg_sleep(0.2)"); }), denied);
    await assert.rejects(a(tx => tx.getProject(id)), missing);
    assert.ok(!(await a(tx => tx.listAudit())).some(event => event.resourceId === id));
  });
});
