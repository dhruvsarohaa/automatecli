import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { startTestPostgres } from "./helpers/postgres";
import { seedHostedJobs, buildJobTemplate } from "./fixtures/hosted-jobs";
import { PostgresPersistence, HostedPersistenceError, migrateHostedDatabase, type HostedTransaction, type HostedJob } from "../server/persistence/postgres";
import { createExecutionState, protocolDigest } from "../server/protocol";

const rejected = (code: string) => (error: unknown) => error instanceof HostedPersistenceError && error.code === code;

test("durable tenant admission, idempotency, immutable configuration and cancellation use real PostgreSQL", { timeout: 120_000 }, async t => {
  const database = await startTestPostgres();
  t.after(() => database.close());
  await migrateHostedDatabase(database.adminPool);
  const fixture = await seedHostedJobs(database);
  const appPool = await database.createRolePool("job_admission_test_app");
  const persistence = new PostgresPersistence(appPool);
  await persistence.assertApplicationRole();
  const a = <T>(operation: (tx: HostedTransaction) => Promise<T>) => persistence.transaction(fixture.principals.alice, fixture.workspaceA, operation);
  const b = <T>(operation: (tx: HostedTransaction) => Promise<T>) => persistence.transaction(fixture.principals.bob, fixture.workspaceB, operation);
  const viewer = <T>(operation: (tx: HostedTransaction) => Promise<T>) => persistence.transaction(fixture.principals.viewer, fixture.workspaceA, operation);
  const submit = (runId: string, idempotencyKey: string = randomUUID()) => a(tx => tx.submitJob({ runId, expectedRunRevision: 0, idempotencyKey, executionMode: "local", deadlineSeconds: 300 }));
  const newRun = (task = "Synthetic bounded test task.") => a(tx => tx.createRun({ projectId: fixture.projectA, task }));
  async function pendingCounts() {
    const global = (await database.adminPool.query("SELECT pending_count,active_count FROM automatecli.scheduling_settings WHERE id=1")).rows[0];
    const tenant = (await database.adminPool.query("SELECT pending_count,active_count FROM automatecli.scheduling_tenants WHERE tenant_id=$1", [fixture.tenantA])).rows[0] ?? { pending_count: 0, active_count: 0 };
    return { global, tenant };
  }
  async function cancelQueued() {
    for (const job of await a(tx => tx.listJobs())) if (job.queueStatus === "queued") await a(tx => tx.cancelJob(job.id, job.revision));
  }
  let originalJob: HostedJob;

  await t.test("missing or invalid execution templates refuse admission without creating work", async () => {
    await database.adminPool.query("UPDATE automatecli.project_execution_templates SET enabled=false WHERE project_id=$1", [fixture.projectA]);
    await assert.rejects(submit(fixture.runA), rejected("execution_configuration_required"));
    assert.equal((await database.adminPool.query("SELECT count(*)::int AS count FROM automatecli.jobs")).rows[0].count, 0);
    await database.adminPool.query("UPDATE automatecli.project_execution_templates SET enabled=true,authority_json=jsonb_set(authority_json,'{jobDigest}',to_jsonb($2::text)) WHERE project_id=$1", [fixture.projectA, "0".repeat(64)]);
    await assert.rejects(submit(fixture.runA), rejected("execution_configuration_required"));
    await database.adminPool.query("UPDATE automatecli.project_execution_templates SET authority_json=$2::jsonb WHERE project_id=$1", [fixture.projectA, JSON.stringify(fixture.templates.a.authority)]);
    assert.deepEqual((await pendingCounts()).global, { pending_count: 0, active_count: 0 });
  });
  await t.test("admission seals the complete P2 job and transactionally writes intent, attempt and reservation", async () => {
    const admitted = await submit(fixture.runA, "original-request");
    assert.equal(admitted.duplicate, false);
    originalJob = admitted.job;
    assert.equal(originalJob.queueStatus, "queued");
    assert.equal(originalJob.attemptCount, 1);
    assert.deepEqual(originalJob.verification, { status: "pending", reasonCodes: ["evidence-missing"] });
    const row = (await database.adminPool.query("SELECT * FROM automatecli.jobs WHERE id=$1", [originalJob.id])).rows[0];
    assert.equal(row.snapshot.task, "Synthetic tenant A repair request.");
    assert.deepEqual(row.job_json.scope, { tenantId: fixture.tenantA, workspaceId: fixture.workspaceA, projectId: fixture.projectA, runId: fixture.runA, attemptId: row.current_attempt_id });
    assert.equal(row.job_json.task.text, row.snapshot.task);
    assert.equal(protocolDigest(row.job_json), row.authority_json.jobDigest);
    assert.deepEqual(row.state_json, createExecutionState(row.job_json, row.authority_json));
    assert.equal((await database.adminPool.query("SELECT count(*)::int AS count FROM automatecli.job_attempts WHERE job_id=$1", [originalJob.id])).rows[0].count, 1);
    assert.equal((await database.adminPool.query("SELECT state FROM automatecli.job_reservations WHERE job_id=$1", [originalJob.id])).rows[0].state, "pending");
    assert.equal((await database.adminPool.query("SELECT count(*)::int AS count FROM automatecli.dispatch_outbox WHERE job_id=$1 AND message_key='admission'", [originalJob.id])).rows[0].count, 1);
    assert.deepEqual((await pendingCounts()).global, { pending_count: 1, active_count: 0 });
    const output = JSON.stringify(originalJob);
    for (const privateValue of ["jobs-alice", "fixture-tool", "localAliases", "job_json", "authority_json"]) assert.ok(!output.includes(privateValue));
  });
  await t.test("same request replays one logical job; changed request/key cannot create another attempt", async () => {
    const duplicate = await submit(fixture.runA, "original-request");
    assert.equal(duplicate.duplicate, true);
    assert.deepEqual(duplicate.job, originalJob);
    await database.adminPool.query("UPDATE automatecli.project_execution_templates SET enabled=false WHERE project_id=$1", [fixture.projectA]);
    try { assert.deepEqual((await submit(fixture.runA, "original-request")).job, originalJob); }
    finally { await database.adminPool.query("UPDATE automatecli.project_execution_templates SET enabled=true WHERE project_id=$1", [fixture.projectA]); }
    await assert.rejects(a(tx => tx.submitJob({ runId: fixture.runA, expectedRunRevision: 0, idempotencyKey: "original-request", executionMode: "local", deadlineSeconds: 301 })), rejected("revision_conflict"));
    await assert.rejects(submit(fixture.runA, "different-key"), rejected("revision_conflict"));
    assert.equal((await database.adminPool.query("SELECT count(*)::int AS count FROM automatecli.job_attempts WHERE job_id=$1", [originalJob.id])).rows[0].count, 1);
  });
  await t.test("concurrent same-key deliveries converge on a single persisted job", async () => {
    const run = await newRun();
    const results = await Promise.all(Array.from({ length: 6 }, () => submit(run.id, "concurrent-request")));
    assert.equal(new Set(results.map(result => result.job.id)).size, 1);
    assert.equal(results.filter(result => !result.duplicate).length, 1);
    assert.equal((await database.adminPool.query("SELECT count(*)::int AS count FROM automatecli.jobs WHERE run_id=$1", [run.id])).rows[0].count, 1);
    assert.equal((await database.adminPool.query("SELECT count(*)::int AS count FROM automatecli.dispatch_outbox WHERE job_id=$1 AND message_key='admission'", [results[0].job.id])).rows[0].count, 1);
  });
  await t.test("outer transaction failure rolls back jobs, attempts, reservations, outbox and quotas together", async () => {
    const run = await newRun(), before = await pendingCounts();
    await assert.rejects(a(async tx => { await tx.submitJob({ runId: run.id, expectedRunRevision: 0, idempotencyKey: "rollback-request", executionMode: "local" }); throw new Error("Injected outer transaction failure"); }), /Injected outer transaction failure/);
    assert.equal((await a(tx => tx.listJobs(run.id))).length, 0);
    assert.deepEqual(await pendingCounts(), before);
    assert.equal((await database.adminPool.query("SELECT count(*)::int AS count FROM automatecli.jobs WHERE run_id=$1", [run.id])).rows[0].count, 0);
  });
  await t.test("pending quotas are atomic under concurrent starts and failed admission consumes no capacity", async () => {
    await cancelQueued();
    await database.adminPool.query("UPDATE automatecli.scheduling_tenants SET max_pending=2 WHERE tenant_id=$1", [fixture.tenantA]);
    const runs = await Promise.all(Array.from({ length: 6 }, () => newRun()));
    const results = await Promise.allSettled(runs.map(run => submit(run.id)));
    assert.equal(results.filter(result => result.status === "fulfilled").length, 2);
    const refused = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    assert.equal(refused.length, 4);
    assert.ok(refused.every(result => rejected("queue_limit_exceeded")(result.reason)));
    assert.deepEqual(await pendingCounts(), { global: { pending_count: 2, active_count: 0 }, tenant: { pending_count: 2, active_count: 0 } });
    const otherTenant = await b(tx => tx.submitJob({ runId: fixture.runB, expectedRunRevision: 0, idempotencyKey: "other-tenant-capacity", executionMode: "local" }));
    assert.equal((await pendingCounts()).global.pending_count, 3);
    await b(tx => tx.cancelJob(otherTenant.job.id, otherTenant.job.revision));
    await cancelQueued();
    assert.deepEqual((await pendingCounts()).global, { pending_count: 0, active_count: 0 });
    await database.adminPool.query("UPDATE automatecli.scheduling_tenants SET max_pending=8 WHERE tenant_id=$1", [fixture.tenantA]);
    await database.adminPool.query("UPDATE automatecli.scheduling_settings SET global_queue_limit=2 WHERE id=1");
    const globalRuns = await Promise.all(Array.from({ length: 6 }, () => newRun()));
    const globalResults = await Promise.allSettled(globalRuns.map(run => submit(run.id)));
    assert.equal(globalResults.filter(result => result.status === "fulfilled").length, 2);
    assert.ok(globalResults.filter((result): result is PromiseRejectedResult => result.status === "rejected").every(result => rejected("queue_limit_exceeded")(result.reason)));
    assert.equal((await pendingCounts()).global.pending_count, 2);
    await cancelQueued();
    await database.adminPool.query("UPDATE automatecli.scheduling_settings SET global_queue_limit=32 WHERE id=1");
  });
  await t.test("workspace selection scopes idempotency, reads and exports even for the same account/tenant", async () => {
    const workspace = randomUUID(), project = randomUUID(), run = randomUUID();
    await database.adminPool.query("INSERT INTO automatecli.workspaces(tenant_id,id,name) VALUES($1,$2,'Second workspace')", [fixture.tenantA, workspace]);
    await database.adminPool.query("INSERT INTO automatecli.memberships(tenant_id,workspace_id,account_id,role) VALUES($1,$2,$3,'owner')", [fixture.tenantA, workspace, fixture.alice]);
    await database.adminPool.query("INSERT INTO automatecli.projects(tenant_id,workspace_id,id,name) VALUES($1,$2,$3,'Second project')", [fixture.tenantA, workspace, project]);
    await database.adminPool.query("INSERT INTO automatecli.runs(tenant_id,workspace_id,project_id,id,task) VALUES($1,$2,$3,$4,'Synthetic second workspace task.')", [fixture.tenantA, workspace, project, run]);
    const template = buildJobTemplate({ tenantId: fixture.tenantA, workspaceId: workspace, projectId: project }, fixture.workerId);
    await database.adminPool.query("INSERT INTO automatecli.project_execution_templates(tenant_id,workspace_id,project_id,job_json,authority_json) VALUES($1,$2,$3,$4::jsonb,$5::jsonb)", [fixture.tenantA, workspace, project, JSON.stringify(template.job), JSON.stringify(template.authority)]);
    const second = <T>(operation: (tx: HostedTransaction) => Promise<T>) => persistence.transaction(fixture.principals.alice, workspace, operation);
    await assert.rejects(second(tx => tx.getJob(originalJob.id)), rejected("not_found"));
    const admitted = await second(tx => tx.submitJob({ runId: run, expectedRunRevision: 0, idempotencyKey: "original-request", executionMode: "local" }));
    assert.equal(admitted.job.workspaceId, workspace);
    assert.notEqual(admitted.job.id, originalJob.id);
    await assert.rejects(a(tx => tx.getJob(admitted.job.id)), rejected("not_found"));
    assert.ok(!(await a(tx => tx.exportMetadata())).jobs.some(job => job.id === admitted.job.id));
    await second(tx => tx.cancelJob(admitted.job.id, admitted.job.revision));
  });
  await t.test("new service/pool instances recover queued jobs and idempotent requests after restart", async () => {
    const run = await newRun(), admitted = await submit(run.id, "restart-request");
    const reopenedPool = await database.createRolePool("job_reopened_app");
    const reopened = new PostgresPersistence(reopenedPool);
    await reopened.assertApplicationRole();
    const result = await reopened.transaction(fixture.principals.alice, fixture.workspaceA, tx => tx.submitJob({ runId: run.id, expectedRunRevision: 0, idempotencyKey: "restart-request", executionMode: "local", deadlineSeconds: 300 }));
    assert.equal(result.duplicate, true);
    assert.deepEqual(result.job, admitted.job);
  });
  await t.test("unrelated accounts cannot inspect/cancel/export jobs and viewers cannot mutate them", async () => {
    await assert.rejects(b(tx => tx.getJob(originalJob.id)), rejected("not_found"));
    await assert.rejects(b(tx => tx.listJobEvents(originalJob.id)), rejected("not_found"));
    await assert.rejects(b(tx => tx.cancelJob(originalJob.id, originalJob.revision)), rejected("not_found"));
    await assert.rejects(b(tx => tx.submitJob({ runId: fixture.runA, expectedRunRevision: 0, idempotencyKey: "foreign-run", executionMode: "local" })), rejected("not_found"));
    const exportedB = await b(tx => tx.exportMetadata());
    assert.ok(exportedB.jobs.some(job => job.runId === fixture.runB));
    assert.ok(exportedB.jobs.every(job => job.tenantId === fixture.tenantB && job.workspaceId === fixture.workspaceB));
    assert.ok(!exportedB.jobs.some(job => job.id === originalJob.id));
    assert.equal((await viewer(tx => tx.getJob(originalJob.id))).id, originalJob.id);
    await assert.rejects(viewer(tx => tx.submitJob({ runId: fixture.runA, expectedRunRevision: 0, idempotencyKey: "viewer-request", executionMode: "local" })), rejected("access_denied"));
    await assert.rejects(viewer(tx => tx.cancelJob(originalJob.id, originalJob.revision)), rejected("access_denied"));
    const exported = await a(tx => tx.exportMetadata());
    assert.ok(exported.jobs.some(job => job.id === originalJob.id));
    assert.ok(!JSON.stringify(exported).includes("authority_json") && !JSON.stringify(exported).includes("jobs-alice"));
  });
  await t.test("admission prevents task edits and metadata cancellation also cancels its durable queued job", async () => {
    const run = await newRun("Immutable admitted task."), admitted = await submit(run.id);
    await assert.rejects(a(tx => tx.updateRun(run.id, 0, { task: "Changed task cannot replace admission." })), rejected("revision_conflict"));
    const cancelled = await a(tx => tx.updateRun(run.id, 0, { status: "cancelled" }));
    assert.equal(cancelled.status, "cancelled"); assert.equal(cancelled.task, run.task);
    const job = await a(tx => tx.getJob(admitted.job.id));
    assert.equal(job.queueStatus, "cancelled");
    assert.equal((await database.adminPool.query("SELECT state FROM automatecli.job_reservations WHERE job_id=$1", [job.id])).rows[0].state, "released");
    const before = await pendingCounts();
    assert.deepEqual(await a(tx => tx.cancelJob(job.id, job.revision)), job);
    assert.deepEqual(await pendingCounts(), before);
  });
  await t.test("an edit waiting behind admission cannot mutate its frozen task after commit", async () => {
    const run = await newRun("Task sealed during concurrent admission.");
    let entered!: () => void, release!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; }), gate = new Promise<void>(resolve => { release = resolve; });
    const admission = a(async tx => { const job = await tx.submitJob({ runId: run.id, expectedRunRevision: 0, idempotencyKey: "admission-edit-race", executionMode: "local" }); entered(); await gate; return job; });
    await started;
    const update = a(tx => tx.updateRun(run.id, 0, { task: "Unsafe concurrent replacement." }));
    const denied = assert.rejects(update, rejected("revision_conflict"));
    try { await database.adminPool.query("SELECT pg_sleep(0.05)"); } finally { release(); }
    await admission; await denied;
    assert.equal((await a(tx => tx.getRun(run.id))).task, run.task);
  });
  await t.test("cloud, oversized deadlines, changed revisions and caller authority are refused", async () => {
    const run = await newRun();
    await assert.rejects(a(tx => tx.submitJob({ runId: run.id, expectedRunRevision: 0, idempotencyKey: "cloud-refusal", executionMode: "cloud" })), rejected("execution_mode_unavailable"));
    await assert.rejects(a(tx => tx.submitJob({ runId: run.id, expectedRunRevision: 0, idempotencyKey: "long-deadline", executionMode: "local", deadlineSeconds: 2701 })), rejected("invalid_input"));
    await assert.rejects(a(tx => tx.submitJob({ runId: run.id, expectedRunRevision: 1, idempotencyKey: "stale-run", executionMode: "local" })), rejected("revision_conflict"));
    await assert.rejects(a(tx => tx.submitJob({ runId: run.id, expectedRunRevision: 0, idempotencyKey: "scope-forgery", executionMode: "local", tenantId: fixture.tenantB } as never)), rejected("invalid_input"));
    assert.equal((await a(tx => tx.listJobs(run.id))).length, 0);
  });
  await t.test("session expiry before commit rolls back newly admitted intent and quota changes", async () => {
    const run = await newRun(), before = await pendingCounts();
    const principal = { ...fixture.principals.alice, expiresAt: new Date(Date.now() + 150).toISOString() };
    await assert.rejects(persistence.transaction(principal, fixture.workspaceA, async tx => { await tx.submitJob({ runId: run.id, expectedRunRevision: 0, idempotencyKey: "expiry-rollback", executionMode: "local" }); await database.adminPool.query("SELECT pg_sleep(0.2)"); }), rejected("access_denied"));
    assert.equal((await a(tx => tx.listJobs(run.id))).length, 0);
    assert.deepEqual(await pendingCounts(), before);
  });
});
