import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { DurableWorker } from "../server/dispatch/worker";
import { PostgresDispatcher, DispatcherError, type DispatchClaim } from "../server/dispatch/dispatcher";
import { PostgresPersistence, migrateHostedDatabase, type HostedTransaction } from "../server/persistence/postgres";
import { type RunEvent, ProtocolError } from "../server/protocol";
import { startTestPostgres } from "./helpers/postgres";
import { seedHostedJobs } from "./fixtures/hosted-jobs";

function event(claim: DispatchClaim, type: "started" | "completed" | "progress" | "failed", sequence = claim.state.lastSequence + 1): RunEvent {
  const header = { protocolVersion: 1 as const, scope: claim.job.scope, runnerId: claim.lease.runnerId, leaseId: claim.lease.id, fencingToken: claim.lease.fencingToken, sequence, dedupId: randomUUID(), occurredAt: new Date().toISOString() };
  return type === "progress" ? { ...header, type, phase: "edit", message: "Synthetic progress; no model invoked." } : type === "failed" ? { ...header, type, reason: "execution-failed" } : { ...header, type };
}
const code = (expected: string) => (error: unknown) => (error instanceof DispatcherError || error instanceof ProtocolError) && error.code === expected;

test("real PostgreSQL dispatch leases, fencing, cancellation, fairness and reconciliation", { timeout: 120_000 }, async t => {
  const db = await startTestPostgres(); t.after(() => db.close());
  await migrateHostedDatabase(db.adminPool);
  const fixture = await seedHostedJobs(db), appPool = await db.createRolePool("dispatch_test_app"), workerPool = await db.createRolePool("dispatch_test_worker", "automatecli_worker");
  const persistence = new PostgresPersistence(appPool), dispatcher = new PostgresDispatcher(workerPool), secondDispatcher = new PostgresDispatcher(workerPool);
  const scope = <T>(suffix: "A" | "B", fn: (tx: HostedTransaction) => Promise<T>) => persistence.transaction(suffix === "A" ? fixture.principals.alice : fixture.principals.bob, suffix === "A" ? fixture.workspaceA : fixture.workspaceB, fn);
  async function submit(suffix: "A" | "B") {
    return scope(suffix, async tx => {
      const run = await tx.createRun({ projectId: suffix === "A" ? fixture.projectA : fixture.projectB, task: "Synthetic scheduling request." });
      return (await tx.submitJob({ runId: run.id, expectedRunRevision: run.revision, idempotencyKey: randomUUID(), executionMode: "local", deadlineSeconds: 900 })).job;
    });
  }
  const raw = async (id: string) => (await db.adminPool.query("SELECT * FROM automatecli.jobs WHERE id=$1", [id])).rows[0];
  const capacity = async () => ({ global: (await db.adminPool.query("SELECT active_count FROM automatecli.scheduling_settings")).rows[0].active_count, worker: (await db.adminPool.query("SELECT active_count FROM automatecli.dispatcher_workers WHERE id=$1", [fixture.workerId])).rows[0].active_count });
  async function finish(claim: DispatchClaim) { const started = await dispatcher.appendEvent(claim, event(claim, "started")); return dispatcher.appendEvent({ ...claim, state: started.state }, event({ ...claim, state: started.state }, "failed")); }
  async function expire(claim: DispatchClaim) {
    const expired = new Date(Date.parse(claim.lease.issuedAt) + 1).toISOString();
    await db.adminPool.query("UPDATE automatecli.job_attempts SET expires_at=$2 WHERE id=$1", [claim.attemptId, expired]);
    await db.adminPool.query("UPDATE automatecli.jobs SET state_json=jsonb_set(state_json,'{lease,expiresAt}',to_jsonb($2::text)) WHERE id=$1", [claim.jobId, expired]);
  }

  await t.test("only a separate restricted worker login can dispatch", async () => {
    await dispatcher.assertWorkerRole();
    await assert.rejects(new PostgresDispatcher(appPool).assertWorkerRole(), code("worker_denied"));
    await assert.rejects(new PostgresDispatcher(db.adminPool).assertWorkerRole(), code("worker_denied"));
    await assert.rejects(new PostgresDispatcher(appPool).claim(fixture.workerId), code("worker_denied"));
  });
  let claim: DispatchClaim;
  await t.test("concurrent delivery assigns one logical attempt and reserves worker/global/tenant capacity", async () => {
    const admitted = await submit("A");
    const results = await Promise.all([dispatcher.claim(fixture.workerId), secondDispatcher.claim(fixture.workerId)]);
    assert.equal(results.filter(Boolean).length, 1); claim = results.find(Boolean)!;
    assert.equal(claim.jobId, admitted.id); assert.equal((await raw(claim.jobId)).attempt_count, 1);
    assert.deepEqual(await capacity(), { global: 1, worker: 1 });
    assert.equal((await db.adminPool.query("SELECT count(*)::int AS count FROM automatecli.job_attempts WHERE job_id=$1", [claim.jobId])).rows[0].count, 1);
  });
  await t.test("full protocol state handles renewals, replay, sequence gaps and forged artifact refusal", async () => {
    const started = event(claim, "started"); await dispatcher.appendEvent(claim, started);
    const duplicate = await dispatcher.appendEvent(claim, started); assert.equal(duplicate.duplicate, true);
    await assert.rejects(dispatcher.appendEvent(claim, { ...event(claim, "completed", started.sequence), dedupId: started.dedupId }), code("duplicate-conflict"));
    await assert.rejects(dispatcher.appendEvent(claim, event(claim, "completed", 3)), code("sequence-gap"));
    claim = await dispatcher.heartbeat(claim); assert.equal(claim.state.lifecycle, "running"); assert.equal(claim.lease.fencingToken, started.fencingToken);
    const progress = event(claim, "progress"); const changed = await dispatcher.appendEvent(claim, progress); claim = { ...claim, state: changed.state };
    const forged = { ...event(claim, "completed"), type: "artifacts-committed", manifest: { protocolVersion: 1, scope: claim.job.scope, artifacts: [{ id: "forged", objectKey: "private/forged", sha256: "a".repeat(64), bytes: 1, role: "evidence", mediaType: "application/json" }] } };
    await assert.rejects(dispatcher.appendEvent(claim, forged as RunEvent), code("artifact-forged"));
    const completed = event(claim, "completed"); const result = await dispatcher.appendEvent(claim, completed);
    assert.equal(result.state.lifecycle, "completed"); assert.equal(result.state.verification.status, "pending");
    assert.equal((await dispatcher.appendEvent(claim, completed)).duplicate, true);
    assert.deepEqual(await capacity(), { global: 0, worker: 0 });
  });
  await t.test("one machine cannot take another job and fairness selects the other tenant after release", async () => {
    const a = await submit("A"), b = await submit("B");
    const next = await dispatcher.claim(fixture.workerId); assert.ok(next); assert.equal(next.jobId, b.id);
    assert.equal(await dispatcher.claim(fixture.workerId), null);
    await finish(next);
    const remaining = await dispatcher.claim(fixture.workerId); assert.ok(remaining); assert.equal(remaining.jobId, a.id); await finish(remaining);
  });
  await t.test("unsupported jobs beyond the first queue page cannot starve a compatible tenant", async () => {
    const settings = (await db.adminPool.query("SELECT global_queue_limit FROM automatecli.scheduling_settings WHERE id=1")).rows[0];
    const tenants = (await db.adminPool.query("SELECT tenant_id,max_pending,last_assigned_at FROM automatecli.scheduling_tenants WHERE tenant_id=ANY($1::uuid[])", [[fixture.tenantA, fixture.tenantB]])).rows;
    const admitted: Array<{ id: string; tenant: "A" | "B" }> = [];
    let selected: DispatchClaim | null = null;
    try {
      await db.adminPool.query("UPDATE automatecli.scheduling_settings SET global_queue_limit=200 WHERE id=1");
      await db.adminPool.query("UPDATE automatecli.scheduling_tenants SET max_pending=150,last_assigned_at='2000-01-01T00:00:00Z' WHERE tenant_id=$1", [fixture.tenantA]);
      await db.adminPool.query("UPDATE automatecli.scheduling_tenants SET last_assigned_at='2001-01-01T00:00:00Z' WHERE tenant_id=$1", [fixture.tenantB]);
      for (let index = 0; index < 100; index++) admitted.push({ id: (await submit("A")).id, tenant: "A" });
      const compatible = await submit("B"); admitted.push({ id: compatible.id, tenant: "B" });
      selected = await dispatcher.claim(fixture.workerId, job => job.scope.tenantId === fixture.tenantB);
      assert.ok(selected, "The compatible tenant remains reachable after 100 unsupported front jobs.");
      assert.equal(selected.jobId, compatible.id);
      await finish(selected);
    } finally {
      if (selected && ["leased", "running"].includes((await raw(selected.jobId)).queue_status)) {
        await dispatcher.requireReconciliation(selected, "Disposable scheduling fixture stopped before repository/model execution.");
        await dispatcher.reconcile(selected.jobId, { expectedRevision: Number((await raw(selected.jobId)).revision), decision: "abort", confirmedStopped: true, effectsSafe: true, reason: "No executor was started by the paging fixture." });
      }
      for (const item of admitted) {
        if (["completed", "failed", "cancelled"].includes((await raw(item.id)).queue_status)) continue;
        await scope(item.tenant, async tx => { const current = await tx.getJob(item.id); return tx.cancelJob(item.id, current.revision); });
      }
      for (const tenant of tenants) await db.adminPool.query("UPDATE automatecli.scheduling_tenants SET max_pending=$2,last_assigned_at=$3 WHERE tenant_id=$1", [tenant.tenant_id, tenant.max_pending, tenant.last_assigned_at]);
      await db.adminPool.query("UPDATE automatecli.scheduling_settings SET global_queue_limit=$1 WHERE id=1", [settings.global_queue_limit]);
    }
    assert.deepEqual(await capacity(), { global: 0, worker: 0 });
  });
  await t.test("registration version and protocol changes fence active work while allowing verified stop receipts", async () => {
    for (const change of [{ version: "2.0.0", protocol: 1 }, { version: "1.0.0", protocol: 2 }]) {
      const admitted = await submit("A"), active = (await dispatcher.claim(fixture.workerId))!;
      await dispatcher.appendEvent(active, event(active, "started"));
      try {
        await db.adminPool.query("UPDATE automatecli.dispatcher_workers SET version=$2,protocol_version=$3 WHERE id=$1", [fixture.workerId, change.version, change.protocol]);
        await assert.rejects(dispatcher.heartbeat(active), code("worker_denied"));
        await assert.rejects(dispatcher.appendEvent(active, event(active, "completed", 2)), code("worker_denied"));
        assert.equal(await dispatcher.sweepExpired(), 1);
        assert.deepEqual(await capacity(), { global: 1, worker: 1 });
        await dispatcher.acknowledgeStopped(active, { reason: "Disposable executor confirms stop after registration compatibility changed." });
        assert.deepEqual(await capacity(), { global: 0, worker: 0 });
        await dispatcher.reconcile(admitted.id, { expectedRevision: Number((await raw(admitted.id)).revision), decision: "abort", confirmedStopped: true, effectsSafe: true, reason: "Immutable runtime registration no longer matches; fixture had no external effects." });
      } finally {
        await db.adminPool.query("UPDATE automatecli.dispatcher_workers SET version='1.0.0',protocol_version=1 WHERE id=$1", [fixture.workerId]);
      }
    }
  });
  await t.test("claim expiry before commit rolls back its lease, fence, capacity and outbox grant", async () => {
    const admitted = await scope("A", async tx => {
      const run = await tx.createRun({ projectId: fixture.projectA, task: "Disposable short-deadline scheduling fixture." });
      return (await tx.submitJob({ runId: run.id, expectedRunRevision: run.revision, idempotencyKey: randomUUID(), executionMode: "local", deadlineSeconds: 1 })).job;
    });
    const fence = (await db.adminPool.query("SELECT next_fence FROM automatecli.scheduling_settings WHERE id=1")).rows[0].next_fence;
    await db.adminPool.query("CREATE FUNCTION automatecli.test_delay_lease_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(1.1); RETURN NEW; END $$");
    try {
      await db.adminPool.query("CREATE TRIGGER test_delay_lease_update BEFORE UPDATE ON automatecli.jobs FOR EACH ROW WHEN (OLD.queue_status='queued' AND NEW.queue_status='leased') EXECUTE FUNCTION automatecli.test_delay_lease_update()");
      await assert.rejects(dispatcher.claim(fixture.workerId), code("lease-expired"));
      const persisted = await raw(admitted.id);
      assert.equal(persisted.queue_status, "queued"); assert.equal(persisted.state_json.lease, null);
      assert.equal((await db.adminPool.query("SELECT lease_id FROM automatecli.job_attempts WHERE id=$1", [persisted.current_attempt_id])).rows[0].lease_id, null);
      assert.equal((await db.adminPool.query("SELECT next_fence FROM automatecli.scheduling_settings WHERE id=1")).rows[0].next_fence, fence);
      assert.equal((await db.adminPool.query("SELECT count(*)::int AS count FROM automatecli.dispatch_outbox WHERE job_id=$1 AND topic='lease-granted'", [admitted.id])).rows[0].count, 0);
      assert.deepEqual(await capacity(), { global: 0, worker: 0 });
    } finally {
      await db.adminPool.query("DROP TRIGGER IF EXISTS test_delay_lease_update ON automatecli.jobs");
      await db.adminPool.query("DROP FUNCTION automatecli.test_delay_lease_update()");
    }
    assert.equal(await dispatcher.sweepExpired(), 1);
    assert.equal((await raw(admitted.id)).queue_status, "cancelled");
  });
  await t.test("expired workers cannot finalize or reacquire capacity until stop and effect reconciliation", async () => {
    await submit("A"); let old = (await dispatcher.claim(fixture.workerId))!;
    const started = await dispatcher.appendEvent(old, event(old, "started")); old = { ...old, state: started.state };
    const edited = await dispatcher.appendEvent(old, event(old, "progress")); old = { ...old, state: edited.state };
    await expire(old);
    await assert.rejects(dispatcher.heartbeat(old), code("lease-expired"));
    await assert.rejects(dispatcher.appendEvent(old, event(old, "completed")), code("lease-expired"));
    assert.equal(await dispatcher.sweepExpired(), 1); assert.deepEqual(await capacity(), { global: 1, worker: 1 });
    assert.equal(await dispatcher.claim(fixture.workerId), null); assert.equal((await raw(old.jobId)).attempt_count, 1);
    const revision = Number((await raw(old.jobId)).revision);
    await assert.rejects(dispatcher.reconcile(old.jobId, { expectedRevision: revision, decision: "retry", confirmedStopped: false, effectsSafe: true, reason: "Unconfirmed stop." }), code("reconciliation_invalid"));
    await dispatcher.acknowledgeStopped(old, { reason: "Test-owned executor is stopped." }); assert.deepEqual(await capacity(), { global: 0, worker: 0 });
    await dispatcher.reconcile(old.jobId, { expectedRevision: Number((await raw(old.jobId)).revision), decision: "retry", confirmedStopped: true, effectsSafe: true, reason: "Synthetic effect scope inspected and safe." });
    assert.equal(await dispatcher.sweepExpired(), 0, "The old expired lease must not undo a safely authorized retry before SDK polling.");
    const retried = await dispatcher.claim(fixture.workerId); assert.ok(retried); assert.notEqual(retried.attemptId, old.attemptId); assert.ok(retried.lease.fencingToken > old.lease.fencingToken);
    assert.equal(retried.state.archivedAttempts.length, 1); assert.equal((await raw(old.jobId)).attempt_count, 2);
    await assert.rejects(dispatcher.appendEvent(old, event(old, "completed")), code("lease_stale"));
    await finish(retried);
  });
  await t.test("active cancellation retains capacity, rejects completion and releases only after matched stopped acknowledgement", async () => {
    const admitted = await submit("A"), active = (await dispatcher.claim(fixture.workerId))!;
    await dispatcher.appendEvent(active, event(active, "started"));
    await scope("A", async tx => { const current = await tx.getJob(admitted.id); return tx.cancelJob(admitted.id, current.revision); });
    assert.deepEqual(await capacity(), { global: 1, worker: 1 });
    await assert.rejects(dispatcher.heartbeat(active), code("cancel_requested"));
    await assert.rejects(dispatcher.appendEvent(active, event(active, "completed", 2)), code("cancel_requested"));
    await dispatcher.acknowledgeStopped(active, { reason: "Actual executor adapter would verify owned-process exit before this receipt." });
    assert.deepEqual(await capacity(), { global: 0, worker: 0 }); assert.equal((await raw(admitted.id)).state_json.lifecycle, "cancelled");
    await dispatcher.acknowledgeStopped(active, { reason: "Duplicate stop receipt." }); assert.deepEqual(await capacity(), { global: 0, worker: 0 });
  });
  await t.test("revoked templates block heartbeats/finalization and hold uncertain work for trusted abort", async () => {
    const admitted = await submit("A"), active = (await dispatcher.claim(fixture.workerId))!;
    await dispatcher.appendEvent(active, event(active, "started"));
    await db.adminPool.query("UPDATE automatecli.project_execution_templates SET enabled=false WHERE project_id=$1", [fixture.projectA]);
    await assert.rejects(dispatcher.heartbeat(active), code("worker_denied"));
    await assert.rejects(dispatcher.appendEvent(active, event(active, "completed", 2)), code("worker_denied"));
    assert.equal(await dispatcher.sweepExpired(), 1); assert.deepEqual(await capacity(), { global: 1, worker: 1 });
    await dispatcher.reconcile(admitted.id, { expectedRevision: Number((await raw(admitted.id)).revision), decision: "abort", confirmedStopped: true, effectsSafe: true, reason: "Owned synthetic executor stopped; no external effects." });
    assert.deepEqual(await capacity(), { global: 0, worker: 0 });
    await db.adminPool.query("UPDATE automatecli.project_execution_templates SET enabled=true WHERE project_id=$1", [fixture.projectA]);
  });
  await t.test("outbox redelivery repeats stable messages without creating another logical attempt", async () => {
    while (await dispatcher.deliverOutbox(async () => {}, { limit: 100 })) { /* Drain older committed fixture notifications. */ }
    const admitted = await submit("A"), seen: string[] = [];
    await assert.rejects(dispatcher.deliverOutbox(async message => { seen.push(message.id); throw Error("Synthetic acknowledgement loss after delivery."); }), /acknowledgement loss/);
    await dispatcher.deliverOutbox(async message => { seen.push(message.id); });
    assert.equal(seen.length, 2); assert.equal(seen[0], seen[1]);
    assert.equal((await raw(admitted.id)).attempt_count, 1);
    await scope("A", async tx => { const current = await tx.getJob(admitted.id); return tx.cancelJob(admitted.id, current.revision); });
  });
  await t.test("a worker process killed during edit preserves one attempt and holds its reservation across supervisor restart", async () => {
    const admitted = await submit("A");
    const temporaryRoot = await realpath(tmpdir()), temporary = await mkdtemp(path.join(temporaryRoot, "automatecli-dispatch-test-")), marker = path.join(temporary, "claimed.json");
    const connection = new URL(db.connectionString); connection.username = String(workerPool.options.user); connection.password = String(workerPool.options.password);
    const child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(new URL("./fixtures/dispatch-termination.ts", import.meta.url))], { windowsHide: true, stdio: "ignore", env: { ...process.env, DISPATCH_TEST_DATABASE_URL: connection.href, DISPATCH_TEST_MARKER: marker, DISPATCH_TEST_WORKER: fixture.workerId } });
    let owned: { jobId: string; attemptId: string; pid: number } | undefined;
    try {
      const deadline = Date.now() + 15_000;
      while (!owned) {
        if (child.exitCode !== null || child.signalCode !== null) throw Error("Disposable worker exited before its durable edit marker.");
        try { owned = JSON.parse(await readFile(marker, "utf8")); } catch { if (Date.now() >= deadline) throw Error("Disposable worker did not reach its durable edit boundary."); await delay(50); }
      }
      assert.equal(owned!.jobId, admitted.id); assert.equal(owned!.pid, child.pid);
      child.kill("SIGKILL"); await new Promise<void>(resolve => child.once("exit", () => resolve()));
      const persisted = await raw(admitted.id); assert.equal(persisted.state_json.progress.phase, "edit"); assert.equal(persisted.state_json.lastSequence, 2);
      const stoppedClaim: DispatchClaim = { jobId: admitted.id, attemptId: persisted.current_attempt_id, job: persisted.job_json, state: persisted.state_json, lease: persisted.state_json.lease, heartbeatSeconds: 15 };
      await expire(stoppedClaim);
      const restarted = new PostgresDispatcher(workerPool);
      assert.equal(await restarted.sweepExpired(), 1); assert.deepEqual(await capacity(), { global: 1, worker: 1 });
      assert.equal(await restarted.claim(fixture.workerId), null);
      assert.equal((await raw(admitted.id)).attempt_count, 1);
      await restarted.reconcile(admitted.id, { expectedRevision: Number((await raw(admitted.id)).revision), decision: "abort", confirmedStopped: true, effectsSafe: true, reason: "Actual disposable worker PID exited; fixture performs no repository/model/external effects." });
      assert.deepEqual(await capacity(), { global: 0, worker: 0 });
    } finally {
      if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await new Promise<void>(resolve => child.once("exit", () => resolve())); }
      const resolved = await realpath(temporary), relative = path.relative(temporaryRoot, resolved);
      if (!relative || relative.startsWith("..") || path.isAbsolute(relative) || !path.basename(resolved).startsWith("automatecli-dispatch-test-")) throw Error("Refused removal outside the owned worker fixture directory.");
      await rm(resolved, { recursive: true, force: true });
    }
  });
  await t.test("registered SDK stop runs even when execution ignores abort, and missing/unsupported handlers never claim", async () => {
    const admitted = await submit("A");
    assert.throws(() => new DurableWorker(dispatcher, fixture.workerId, undefined as never), /registered executor/);
    const unsupported = new DurableWorker(dispatcher, fixture.workerId, { supports: () => false, execute: async () => { throw Error("Unsupported work must not execute."); }, stop: async () => ({ stopped: true }) }, { pollMilliseconds: 50 });
    const unsupportedRun = unsupported.run(); await delay(100); await unsupported.close(); await unsupportedRun;
    assert.equal((await raw(admitted.id)).queue_status, "queued");
    let entered: () => void = () => {}, stopped = 0;
    const reached = new Promise<void>(resolve => { entered = resolve; });
    const sdk = new DurableWorker(dispatcher, fixture.workerId, { supports: () => true, async execute() { entered(); return new Promise(() => {}); }, async stop() { stopped++; return { stopped: true }; } }, { pollMilliseconds: 50 });
    const run = sdk.run(); await reached; await sdk.close(); await run;
    assert.equal(stopped, 1); assert.equal((await raw(admitted.id)).queue_status, "reconciliation_required"); assert.deepEqual(await capacity(), { global: 0, worker: 0 });
    await dispatcher.reconcile(admitted.id, { expectedRevision: Number((await raw(admitted.id)).revision), decision: "abort", confirmedStopped: true, effectsSafe: true, reason: "SDK fixture stop completed; no external effects exist." });
  });
  await t.test("SDK stop confirms its owned tool process exited before releasing durable capacity", async () => {
    const admitted = await submit("A");
    let owned: ChildProcess | undefined, exited: Promise<void> | undefined, entered: () => void = () => {}, stops = 0;
    const reached = new Promise<void>(resolve => { entered = resolve; });
    const sdk = new DurableWorker(dispatcher, fixture.workerId, {
      supports: () => true,
      async execute(_claim, control) {
        owned = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { windowsHide: true, stdio: "ignore" });
        exited = new Promise<void>((resolve, reject) => { owned!.once("exit", () => resolve()); owned!.once("error", reject); });
        void exited.catch(() => {});
        await new Promise<void>((resolve, reject) => { owned!.once("spawn", resolve); owned!.once("error", reject); });
        await control.emit({ type: "progress", phase: "edit", message: "Disposable owned tool process is alive; no repository or model execution." });
        entered();
        await exited;
        return { outcome: "failed", stopped: true };
      },
      async stop() {
        stops++;
        assert.deepEqual(await capacity(), { global: 1, worker: 1 }, "Capacity remains held while its owned process is alive.");
        if (owned && owned.exitCode === null && owned.signalCode === null) owned.kill("SIGKILL");
        await exited;
        assert.ok(owned && (owned.exitCode !== null || owned.signalCode !== null), "Stop receipt requires an observed native process exit.");
        return { stopped: true };
      },
    }, { pollMilliseconds: 50 });
    const run = sdk.run();
    try {
      await Promise.race([reached, delay(15_000, undefined, { ref: false }).then(() => { throw Error("SDK did not start its disposable owned tool process."); })]);
      await sdk.close(); await run;
      assert.equal(stops, 1);
      assert.deepEqual(await capacity(), { global: 0, worker: 0 });
      assert.equal((await raw(admitted.id)).queue_status, "reconciliation_required");
      await dispatcher.reconcile(admitted.id, { expectedRevision: Number((await raw(admitted.id)).revision), decision: "abort", confirmedStopped: true, effectsSafe: true, reason: "Registered fixture stop observed its actual owned tool PID exit; no external effects exist." });
    } finally {
      sdk.stopAdmitting();
      if (owned && owned.exitCode === null && owned.signalCode === null) owned.kill("SIGKILL");
      await exited?.catch(() => {});
      await sdk.close(); await run;
    }
  });
  await t.test("failed SDK stop retains its durable reservation until independent stop reconciliation", async () => {
    const admitted = await submit("A");
    let entered: () => void = () => {}, stops = 0;
    const reached = new Promise<void>(resolve => { entered = resolve; }), errors: unknown[] = [];
    const sdk = new DurableWorker(dispatcher, fixture.workerId, {
      supports: () => true,
      async execute() { entered(); return new Promise(() => {}); },
      async stop() { stops++; throw Error("Disposable stop adapter could not establish process exit."); },
    }, { pollMilliseconds: 50, onError: error => errors.push(error) });
    const run = sdk.run(); await reached; await sdk.close(); await run;
    assert.equal(stops, 1); assert.ok(errors.length);
    assert.equal((await raw(admitted.id)).queue_status, "reconciliation_required");
    assert.deepEqual(await capacity(), { global: 1, worker: 1 });
    assert.equal(await dispatcher.claim(fixture.workerId), null);
    await dispatcher.reconcile(admitted.id, { expectedRevision: Number((await raw(admitted.id)).revision), decision: "abort", confirmedStopped: true, effectsSafe: true, reason: "Independent fixture inspection confirms no native tool was started; rejected SDK stop never released capacity." });
    assert.deepEqual(await capacity(), { global: 0, worker: 0 });
  });
  t.diagnostic(`PostgreSQL ${db.version}; typed protocol/event and capacity tests used real transactions. Fixture jobs did not invoke models or repository execution.`);
});
