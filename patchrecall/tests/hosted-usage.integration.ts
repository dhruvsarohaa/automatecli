import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { PostgresPersistence, migrateHostedDatabase } from "../server/persistence/postgres";
import { HOSTED_MIGRATIONS } from "../server/persistence/postgres/migrate";
import { PostgresDispatcher } from "../server/dispatch";
import { PostgresUsageMeter } from "../server/hosted/usage";
import { seedHostedJobs } from "./fixtures/hosted-jobs";
import { startTestPostgres } from "./helpers/postgres";

const code = (expected: string) => (error: unknown) => (error as { code?: string }).code === expected;
const evidenceDigest = "a".repeat(64);

test("usage reserves and settles against the durable job ledger", { timeout: 120_000 }, async t => {
  const db = await startTestPostgres();
  t.after(() => db.close());
  await db.adminPool.query("CREATE TABLE public.automatecli_migrations(version integer PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT clock_timestamp())");
  for (const migration of HOSTED_MIGRATIONS.filter(record => record.version <= 5)) {
    const sql = await readFile(new URL(`../server/persistence/postgres/${migration.file}`, import.meta.url), "utf8");
    await db.adminPool.query(sql);
    await db.adminPool.query("INSERT INTO public.automatecli_migrations(version,checksum) VALUES($1,$2)", [migration.version, createHash("sha256").update(sql).digest("hex")]);
  }
  const fixture = await seedHostedJobs(db);
  const app = await db.createRolePool("usage_app");
  const worker = await db.createRolePool("usage_worker", "automatecli_worker");
  const persistence = new PostgresPersistence(app);
  const dispatcher = new PostgresDispatcher(worker);
  const a = fixture.principals.alice;
  const submit = (runId: string) => persistence.transaction(a, fixture.workspaceA,
    tx => tx.submitJob({ runId, expectedRunRevision: 0, idempotencyKey: runId, executionMode: "local", deadlineSeconds: 300 }));
  const budget = async (id: string) => (await db.adminPool.query(`SELECT closed,limit_microunits,pending_microunits,settled_microunits,exposure_microunits
    FROM automatecli.usage_reservations WHERE job_id=$1`, [id])).rows[0];
  const summary = (suffix: "A" | "B") => persistence.transaction(suffix === "A" ? a : fixture.principals.bob,
    fixture[`workspace${suffix}`], tx => tx.getWorkspaceUsage());
  const health = async () => (await worker.query("SELECT * FROM automatecli.budget_health()")).rows[0];
  const zeroJob = (await submit(fixture.runA)).job;
  await t.test("an existing zero-cost job is backfilled without replaying admission", async () => {
    await assert.rejects(persistence.assertApplicationRole(), /metering migration/);
    const upgraded = await migrateHostedDatabase(db.adminPool);
    assert.equal(upgraded.applied, true);
    assert.equal((await budget(zeroJob.id)).exposure_microunits, "0");
    const replay = await submit(fixture.runA);
    assert.equal(replay.duplicate, true);
    assert.equal(replay.job.id, zeroJob.id);
    await persistence.assertApplicationRole();
    assert.deepEqual(await summary("A"), { tenantCapMicrounits: "0", settledMicrounits: "0", reservedMicrounits: "0",
      unresolvedMaxMicrounits: "0", unresolvedOperations: "0", customerReportedOperations: "0" });
    await assert.rejects(app.query("SELECT * FROM automatecli.workspace_usage($1)", [fixture.workspaceA]), code("42501"));
    await assert.rejects(app.query("SELECT * FROM automatecli.budget_health()"), code("42501"));
    await assert.rejects(worker.query("SELECT * FROM automatecli.usage_budget_settings"), code("42501"));
    assert.deepEqual(await health(), { paidEnabled: false, capMicrounits: "0", exposureMicrounits: "0", settledMicrounits: "0",
      pendingMicrounits: "0", globalOverCap: false, tenantsOverCap: "0", unresolvedPlatformOperations: "0",
      unresolvedNeedsReconciliation: "0", operationOverruns: "0" });
    await assert.rejects(persistence.transaction(fixture.principals.viewer, fixture.workspaceA, tx => tx.getWorkspaceUsage()), code("access_denied"));
  });
  const usage = await db.createRolePool("usage_service", "automatecli_meter");
  const meter = await PostgresUsageMeter.connect(usage);
  await assert.rejects(usage.query("SELECT * FROM automatecli.budget_health()"), code("42501"));
  const claim = (await dispatcher.claim(fixture.workerId))!;
  assert.equal(claim.jobId, zeroJob.id);
  const freeCall = { operationId: randomUUID(), jobId: zeroJob.id, attemptId: claim.attemptId, leaseId: claim.lease.id, fence: claim.lease.fencingToken,
    kind: "model" as const, payer: "customer" as const, sourceId: "fixture-local-model", maximumMicrounits: 0 };

  await t.test("private service can account for a customer-funded exact lease, including ambiguous and repeated receipts", async () => {
    await assert.rejects(app.query("SELECT * FROM automatecli.usage_operations"), code("42501"));
    await assert.rejects(worker.query("SELECT * FROM automatecli.usage_operations"), code("42501"));
    await assert.rejects(usage.query("UPDATE automatecli.usage_budget_settings SET paid_enabled=true"), code("42501"));
    await assert.rejects(PostgresUsageMeter.connect(app));
    await assert.rejects(meter.begin({ ...freeCall, fence: freeCall.fence + 1 }), code("BG002"));
    await assert.rejects(meter.begin({ ...freeCall, sourceId: "other-model" }), code("BG002"));
    assert.deepEqual((await Promise.all(Array.from({ length: 4 }, () => meter.begin(freeCall)))).sort(), [false, false, false, true]);
    await assert.rejects(meter.begin({ ...freeCall, payer: "none" }), code("23505"));
    assert.equal((await meter.unresolved(zeroJob.id))[0].id, freeCall.operationId);
    assert.equal((await health()).unresolvedPlatformOperations, "0");
    assert.equal((await summary("A")).unresolvedOperations, "1");
    const proof = { outcome: "reported" as const, evidenceDigest, platformMicrounits: 0,
      usage: { kind: "model" as const, inputTokens: 0, outputTokens: 3 } };
    await assert.rejects(meter.settle(zeroJob.id, freeCall.operationId, { ...proof, platformMicrounits: 1 }), code("23514"));
    assert.deepEqual((await Promise.all([meter.settle(zeroJob.id, freeCall.operationId, proof), meter.settle(zeroJob.id, freeCall.operationId, proof)])).sort(), [false, true]);
    await assert.rejects(meter.settle(zeroJob.id, freeCall.operationId, { ...proof, evidenceDigest: "b".repeat(64) }), code("23505"));
    assert.deepEqual(await meter.unresolved(zeroJob.id), []);
    assert.equal((await summary("A")).customerReportedOperations, "1");
    assert.equal((await summary("B")).customerReportedOperations, "0");
  });

  // Fixture inserts emulate a future server-authorized paid envelope at the
  // database boundary. The production submit endpoint still admits local zero-only jobs.
  async function createPaidJob(suffix: "A" | "B", cost: number, currency = "USD") {
    const client = await db.adminPool.connect();
    const jobId = randomUUID(), runId = randomUUID(), attemptId = randomUUID(), reservationId = randomUUID(), leaseId = randomUUID();
    const scope = [fixture[`tenant${suffix}`], fixture[`workspace${suffix}`], fixture[`project${suffix}`]];
    const envelope = structuredClone(fixture.templates[suffix === "A" ? "a" : "b"].job);
    envelope.scope = { ...envelope.scope, runId, attemptId };
    envelope.budget = { ...envelope.budget, currency, maxCostMicrounits: cost, reservationId };
    try {
      await client.query("BEGIN");
      await client.query("INSERT INTO automatecli.runs(tenant_id,workspace_id,project_id,id,task) VALUES($1,$2,$3,$4,'Metered fixture')", [...scope, runId]);
      await client.query(`INSERT INTO automatecli.jobs(id,tenant_id,workspace_id,project_id,run_id,run_revision,template_revision,admitted_by,admitted_session_id,
        idempotency_key,request_digest,snapshot,execution_mode,queue_status,deadline_seconds,deadline_at,fencing_token,current_attempt_id,job_json,authority_json,state_json)
        VALUES($1,$2,$3,$4,$5,0,0,$6,$7,$1::uuid::text,$8,'{}','local','leased',300,clock_timestamp()+interval '5 minutes',1,$9,$10,'{}','{}')`,
      [jobId, ...scope, runId, suffix === "A" ? fixture.alice : fixture.bob, suffix === "A" ? a.sessionId : fixture.principals.bob.sessionId, evidenceDigest, attemptId, envelope]);
      await client.query(`INSERT INTO automatecli.job_attempts(id,tenant_id,workspace_id,job_id,number,worker_id,status,lease_id,fencing_token,issued_at,expires_at)
        VALUES($1,$2,$3,$4,1,$5,'leased',$6,1,clock_timestamp(),clock_timestamp()+interval '5 minutes')`, [attemptId, ...scope.slice(0, 2), jobId, fixture.workerId, leaseId]);
      await client.query("COMMIT");
      return { jobId, attemptId, leaseId, fence: 1 };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally { client.release(); }
  }
  const cancelFixture = (id: string) => db.adminPool.query("UPDATE automatecli.jobs SET queue_status='cancelled' WHERE id=$1", [id]);

  await t.test("zero is the default and concurrent starts share tenant and global caps", async () => {
    await assert.rejects(createPaidJob("A", 1), code("BG001"));
    const defaultSettings = (await db.adminPool.query("SELECT paid_enabled,cap_microunits FROM automatecli.usage_budget_settings")).rows[0];
    assert.deepEqual(defaultSettings, { paid_enabled: false, cap_microunits: "0" });
    await db.adminPool.query("UPDATE automatecli.usage_budget_settings SET paid_enabled=true,cap_microunits=100");
    await db.adminPool.query("INSERT INTO automatecli.usage_tenant_caps VALUES($1,60),($2,60)", [fixture.tenantA, fixture.tenantB]);
    await assert.rejects(createPaidJob("A", 5, "INR"), code("BG001"));
    const results = await Promise.allSettled([createPaidJob("A", 55), createPaidJob("A", 55), createPaidJob("B", 55)]);
    const winner = results.find(result => result.status === "fulfilled");
    assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
    for (const result of results) if (result.status === "rejected") assert.equal(result.reason.code, "BG001");
    assert.equal((await budget(winner!.value.jobId)).exposure_microunits, "55");
    await cancelFixture(winner!.value.jobId);
    assert.equal((await budget(winner!.value.jobId)).exposure_microunits, "0");
    const sameTenant = await Promise.allSettled([createPaidJob("A", 40), createPaidJob("A", 40)]);
    assert.equal(sameTenant.filter(result => result.status === "fulfilled").length, 1);
    await cancelFixture(sameTenant.find(result => result.status === "fulfilled")!.value.jobId);
  });

  await t.test("unknown calls retain exposure across cancellation and settle against the original attempt", async () => {
    const paid = await createPaidJob("B", 55);
    const started = { ...paid, operationId: randomUUID(), kind: "compute" as const, payer: "platform" as const, sourceId: "sandbox", maximumMicrounits: 40 };
    assert.equal(await meter.begin(started), true);
    await assert.rejects(meter.begin({ ...started, operationId: randomUUID(), maximumMicrounits: 16 }), code("BG001"));
    const retry = { ...started, operationId: randomUUID(), maximumMicrounits: 10 };
    assert.equal(await meter.begin(retry), true);
    assert.equal((await budget(paid.jobId)).pending_microunits, "50");
    const pending = await summary("B");
    assert.deepEqual(pending, { tenantCapMicrounits: "60", settledMicrounits: "0", reservedMicrounits: "5",
      unresolvedMaxMicrounits: "50", unresolvedOperations: "2", customerReportedOperations: "0" });
    assert.equal((await summary("A")).unresolvedMaxMicrounits, "0");
    assert.equal((await health()).unresolvedPlatformOperations, "2");
    assert.equal((await health()).unresolvedNeedsReconciliation, "0");
    const sibling = randomUUID();
    await db.adminPool.query("INSERT INTO automatecli.workspaces(tenant_id,id,name) VALUES($1,$2,'Same tenant')", [fixture.tenantB, sibling]);
    await db.adminPool.query("INSERT INTO automatecli.memberships(tenant_id,workspace_id,account_id,role) VALUES($1,$2,$3,'member')", [fixture.tenantB, sibling, fixture.bob]);
    assert.deepEqual(await persistence.transaction(fixture.principals.bob, sibling, tx => tx.getWorkspaceUsage()),
      { ...pending, reservedMicrounits: "0", unresolvedMaxMicrounits: "0", unresolvedOperations: "0" });
    await db.adminPool.query("UPDATE automatecli.jobs SET queue_status='reconciliation_required' WHERE id=$1", [paid.jobId]);
    assert.equal((await budget(paid.jobId)).closed, false);
    assert.equal((await health()).unresolvedNeedsReconciliation, "2");
    await cancelFixture(paid.jobId);
    assert.equal((await budget(paid.jobId)).exposure_microunits, "50");
    assert.equal((await health()).unresolvedNeedsReconciliation, "2");
    await assert.rejects(meter.begin({ ...started, operationId: randomUUID() }), code("BG002"));
    const receipt = { outcome: "reported" as const, evidenceDigest, platformMicrounits: 25,
      usage: { kind: "compute" as const, elapsedMilliseconds: 500 } };
    assert.equal(await meter.settle(paid.jobId, started.operationId, receipt), true);
    await assert.rejects(meter.settle(paid.jobId, retry.operationId, receipt), code("23505"));
    assert.equal((await budget(paid.jobId)).exposure_microunits, "35");
    assert.equal(await meter.settle(paid.jobId, retry.operationId, { outcome: "confirmed_no_charge", evidenceDigest: "c".repeat(64) }), true);
    assert.equal((await budget(paid.jobId)).exposure_microunits, "25");
    assert.deepEqual(await meter.unresolved(paid.jobId), []);
    assert.equal((await health()).unresolvedNeedsReconciliation, "0");
    assert.deepEqual(await summary("B"), { ...pending, settledMicrounits: "25", reservedMicrounits: "0",
      unresolvedMaxMicrounits: "0", unresolvedOperations: "0" });
  });

  await t.test("operator stop denies new paid calls and provider overrun records the full charge", async () => {
    const paid = await createPaidJob("A", 50);
    const transfer = { ...paid, operationId: randomUUID(), kind: "storage" as const, payer: "platform" as const, sourceId: "private-store", maximumMicrounits: 5 };
    await db.adminPool.query("UPDATE automatecli.usage_budget_settings SET paid_enabled=false");
    await assert.rejects(meter.begin(transfer), code("BG001"));
    await db.adminPool.query("UPDATE automatecli.usage_budget_settings SET paid_enabled=true");
    await meter.begin(transfer);
    await meter.settle(paid.jobId, transfer.operationId, { outcome: "reported", evidenceDigest, platformMicrounits: 60, usage: { kind: "storage", storedBytes: 2048 } });
    assert.equal((await budget(paid.jobId)).settled_microunits, "60");
    assert.equal((await budget(paid.jobId)).exposure_microunits, "60");
    assert.equal((await db.adminPool.query("SELECT paid_enabled FROM automatecli.usage_budget_settings")).rows[0].paid_enabled, false);
    await assert.rejects(createPaidJob("A", 1), code("BG001"));
    await db.adminPool.query("UPDATE automatecli.usage_budget_settings SET cap_microunits=80");
    await db.adminPool.query("UPDATE automatecli.usage_tenant_caps SET cap_microunits=59 WHERE tenant_id=$1", [fixture.tenantA]);
    const expected = { paidEnabled: false, capMicrounits: "80", exposureMicrounits: "85", settledMicrounits: "85", pendingMicrounits: "0",
      globalOverCap: true, tenantsOverCap: "1", unresolvedPlatformOperations: "0", unresolvedNeedsReconciliation: "0", operationOverruns: "1" };
    assert.deepEqual(await health(), expected);
    // Admission treats a missing tenant cap as zero, so settled exposure without a cap row is reported as over cap.
    const { rows: [capB] } = await db.adminPool.query("DELETE FROM automatecli.usage_tenant_caps WHERE tenant_id=$1 RETURNING cap_microunits", [fixture.tenantB]);
    assert.equal((await health()).tenantsOverCap, "2");
    await db.adminPool.query("INSERT INTO automatecli.usage_tenant_caps(tenant_id,cap_microunits) VALUES($1,$2)", [fixture.tenantB, capB.cap_microunits]);
    assert.deepEqual(await health(), expected);
    await cancelFixture(paid.jobId);
    const url = new URL(db.connectionString);
    url.username = worker.options.user!;
    url.password = worker.options.password as string;
    const output = await promisify(execFile)(process.execPath, ["--import", "tsx", "server/hosted/maintenance.ts", "--once"], {
      timeout: 15_000, windowsHide: true, env: { ...process.env, HOSTED_WORKER_DATABASE_URL: url.href },
    });
    const { timestamp: _timestamp, ...warning } = output.stderr.split(/\r?\n/).filter(Boolean)
      .map(line => JSON.parse(line)).find(event => event.event === "budget_attention");
    assert.deepEqual(warning, { level: "warn", event: "budget_attention", globalOverCap: true, tenantsOverCap: "1",
      unresolvedNeedsReconciliation: "0", operationOverruns: "1" });
    const { timestamp: _time, ...reported } = output.stdout.split(/\r?\n/).filter(Boolean)
      .map(line => JSON.parse(line)).find(event => event.event === "budget_health");
    assert.deepEqual(reported, { event: "budget_health", level: "info", ...expected });
  });
});
