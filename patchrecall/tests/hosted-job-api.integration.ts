import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { randomBytes, randomUUID } from "node:crypto";
import { HostedApi } from "../server/hosted/api";
import { AuthenticationError, type IdentityProvider } from "../server/hosted/auth";
import { PostgresPersistence, migrateHostedDatabase } from "../server/persistence/postgres";
import { startTestPostgres } from "./helpers/postgres";
import { seedHostedJobs } from "./fixtures/hosted-jobs";
import { PostgresDispatcher, DispatcherError } from "../server/dispatch/dispatcher";
import { protocolDigest } from "../server/protocol";

test("durable job HTTP admission and delivery use current tenant authority", { timeout: 120_000 }, async t => {
  const database = await startTestPostgres();
  let server: Server | undefined;
  try {
    await migrateHostedDatabase(database.adminPool);
    const fixture = await seedHostedJobs(database);
    const appPool = await database.createRolePool("job_http_app");
    const persistence = new PostgresPersistence(appPool);
    await persistence.assertApplicationRole();
    const identity: IdentityProvider = { async verify(token) {
      if (token === "alice") return fixture.principals.alice;
      if (token === "bob") return fixture.principals.bob;
      if (token === "viewer") return fixture.principals.viewer;
      throw new AuthenticationError();
    } };
    let api: HostedApi;
    server = createServer((req, res) => { void api.handle(req, res); });
    await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const origin = `http://127.0.0.1:${address.port}`;
    api = new HostedApi(persistence, identity, origin);
    async function request(path: string, options: { token?: string | null; workspace?: string; method?: string; body?: unknown } = {}) {
      const token = options.token === undefined ? "alice" : options.token;
      const response = await fetch(`${origin}/hosted/v1/workspaces/${options.workspace || fixture.workspaceA}/${path}`, {
        method: options.method || "GET", headers: { ...(token === null ? {} : { authorization: `Bearer ${token}` }), ...(options.body === undefined ? {} : { "content-type": "application/json" }) },
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      });
      return { status: response.status, data: await response.json(), headers: response.headers };
    }
    const submission = { runId: fixture.runA, expectedRunRevision: 0, idempotencyKey: "http-admit-one", executionMode: "local" };
    let jobId: string;
    await t.test("admission replay creates one logical job and one durable wake intent", async () => {
      const first = await request("jobs", { method: "POST", body: submission });
      assert.equal(first.status, 201);
      assert.equal(first.data.duplicate, false);
      jobId = first.data.job.id;
      const replay = await request("jobs", { method: "POST", body: submission });
      assert.equal(replay.status, 200); assert.equal(replay.data.duplicate, true);
      assert.equal(replay.data.job.id, jobId);
      const rows = await database.adminPool.query("SELECT (SELECT count(*) FROM automatecli.jobs) AS jobs,(SELECT count(*) FROM automatecli.dispatch_outbox) AS outbox");
      assert.equal(Number(rows.rows[0].jobs), 1); assert.equal(Number(rows.rows[0].outbox), 1);
      assert.equal((await request("jobs", { method: "POST", body: { ...submission, deadlineSeconds: 60 } })).status, 409);
    });
    await t.test("read/list/events/cancel and submission cannot borrow unrelated membership", async () => {
      for (const path of ["jobs", `jobs/${jobId}`, `jobs/${jobId}/events`, `jobs/${jobId}/support`]) {
        assert.equal((await request(path, { token: null })).status, 401);
        assert.equal((await request(path, { token: "bob" })).status, 403);
        assert.equal((await request(path, { workspace: fixture.workspaceB })).status, 403);
      }
      assert.equal((await request(`jobs/${jobId}`, { token: "bob", workspace: fixture.workspaceB })).status, 404);
      assert.equal((await request("jobs", { method: "POST", token: "viewer", body: submission })).status, 403);
      assert.equal((await request(`jobs/${jobId}/cancel`, { method: "POST", token: "viewer", body: { expectedRevision: 0 } })).status, 403);
    });
    await t.test("delivery is bounded and uncached, without execution authority or private session data", async () => {
      for (const path of ["jobs", `jobs/${jobId}`, `jobs/${jobId}/events?afterCursor=0&limit=1`]) {
        const value = await request(path);
        assert.equal(value.status, 200); assert.match(value.headers.get("cache-control")!, /no-store/);
        const json = JSON.stringify(value.data);
        assert.ok(!json.includes("authority_json") && !json.includes("provider_session_id") && !json.includes("toolGrants"));
      }
      assert.equal((await request(`jobs/${jobId}/events?afterCursor=-1`)).status, 400);
      assert.equal((await request(`jobs/${jobId}/events?limit=101`)).status, 400);
      assert.equal((await request(`jobs/${randomUUID()}/events`)).status, 404);
      assert.equal((await request(`jobs/${jobId}/reconcile`, { method: "POST", body: { safeToRetry: true } })).status, 404);
    });
    await t.test("captured jobs are immutable and caller-supplied execution authority is rejected", async () => {
      assert.equal((await request(`runs/${fixture.runA}`, { method: "PATCH", body: { expectedRevision: 0, patch: { task: "replace admitted work" } } })).status, 409);
      assert.equal((await request("jobs", { method: "POST", body: { ...submission, tenantId: fixture.tenantB, command: "anything" } })).status, 400);
      const paid = await request("jobs", { method: "POST", body: { ...submission, idempotencyKey: "new-mode", executionMode: "cloud" } });
      assert.equal(paid.status, 403); assert.equal(paid.data.error, "execution_mode_unavailable");
    });
    await t.test("queued cancellation commits intent with CAS and holds no execution capacity", async () => {
      const job = await request(`jobs/${jobId}`);
      const cancelled = await request(`jobs/${jobId}/cancel`, { method: "POST", body: { expectedRevision: job.data.revision } });
      assert.equal(cancelled.status, 200); assert.equal(cancelled.data.queueStatus, "cancelled");
      assert.equal((await request(`jobs/${jobId}/cancel`, { method: "POST", body: { expectedRevision: job.data.revision } })).status, 409);
      assert.equal(Number((await database.adminPool.query("SELECT count(*) AS count FROM automatecli.job_reservations WHERE released_at IS NULL")).rows[0].count), 0);
    });
    await t.test("active HTTP cancellation blocks finalization and retains capacity until stopped acknowledgement", async () => {
      const created = await request("runs", { method: "POST", body: { projectId: fixture.projectA, task: "Exercise a controlled active cancellation" } });
      assert.equal(created.status, 201);
      const submitted = await request("jobs", { method: "POST", body: { ...submission, runId: created.data.id, idempotencyKey: "active-cancellation" } });
      assert.equal(submitted.status, 201);
      const workerPool = await database.createRolePool("job_http_worker", "automatecli_worker");
      const dispatcher = new PostgresDispatcher(workerPool);
      await dispatcher.assertWorkerRole();
      const claim = await dispatcher.claim(fixture.workerId);
      assert.ok(claim); assert.equal(claim.jobId, submitted.data.job.id);
      await dispatcher.appendEvent(claim, { protocolVersion: 1, type: "started", scope: claim.job.scope, runnerId: claim.lease.runnerId, leaseId: claim.lease.id,
        fencingToken: claim.lease.fencingToken, sequence: 1, dedupId: "http-started", occurredAt: new Date().toISOString() });
      const before = await request(`jobs/${claim.jobId}`);
      const cancellation = await request(`jobs/${claim.jobId}/cancel`, { method: "POST", body: { expectedRevision: before.data.revision } });
      assert.equal(cancellation.status, 200); assert.equal(cancellation.data.queueStatus, "cancel_requested");
      const held = await database.adminPool.query("SELECT active_count FROM automatecli.scheduling_settings WHERE id=1");
      assert.equal(held.rows[0].active_count, 1);
      await assert.rejects(dispatcher.heartbeat(claim), error => error instanceof DispatcherError && error.code === "cancel_requested");
      await assert.rejects(dispatcher.appendEvent(claim, { protocolVersion: 1, type: "completed", scope: claim.job.scope, runnerId: claim.lease.runnerId, leaseId: claim.lease.id,
        fencingToken: claim.lease.fencingToken, sequence: 2, dedupId: "http-invalid-complete", occurredAt: new Date().toISOString() }), error => error instanceof DispatcherError && error.code === "cancel_requested");
      // This trusted fixture never started a repository executor; its effect set is empty.
      await dispatcher.acknowledgeStopped(claim, { reason: "The HTTP fixture did not launch repository execution." });
      assert.equal((await request(`jobs/${claim.jobId}`)).data.queueStatus, "cancelled");
      assert.equal((await database.adminPool.query("SELECT active_count FROM automatecli.scheduling_settings WHERE id=1")).rows[0].active_count, 0);
      const events = await request(`jobs/${claim.jobId}/events?afterCursor=0&limit=1`);
      assert.equal(events.data.length, 1); assert.equal(events.data[0].type, "started");
    });
    await t.test("the support attachment includes only bounded diagnostic fields for the requested job", async () => {
      const privateTask = `Private task ${randomUUID()}`;
      const privateMessage = `Private progress ${randomUUID()}`;
      const run = await request("runs", { method: "POST", body: { projectId: fixture.projectA, task: privateTask } });
      assert.equal(run.status, 201);
      const submitted = await request("jobs", { method: "POST", body: { ...submission, runId: run.data.id, idempotencyKey: "support-fixture" } });
      assert.equal(submitted.status, 201);
      const worker = new PostgresDispatcher(await database.createRolePool("job_support_worker", "automatecli_worker"));
      const claim = await worker.claim(fixture.workerId);
      assert.ok(claim);
      assert.equal(claim.jobId, submitted.data.job.id);
      const event = { protocolVersion: 1 as const, scope: claim.job.scope, runnerId: claim.lease.runnerId, leaseId: claim.lease.id,
        fencingToken: claim.lease.fencingToken, occurredAt: new Date().toISOString() };
      await worker.appendEvent(claim, { ...event, type: "started", sequence: 1, dedupId: randomUUID() });
      for (let sequence = 2; sequence <= 23; sequence++) {
        await worker.appendEvent(claim, { ...event, type: "progress", phase: "validate", message: privateMessage, sequence, dedupId: randomUUID() });
      }
      await worker.appendEvent(claim, { ...event, type: "failed", reason: "execution-failed", sequence: 24, dedupId: randomUUID() });

      const path = `jobs/${claim.jobId}/support`;
      const value = await request(path, { token: "viewer" });
      assert.equal(value.status, 200);
      assert.match(value.headers.get("cache-control")!, /no-store/);
      assert.equal(value.headers.get("content-disposition"), `attachment; filename="automatecli-support-${claim.jobId}.json"`);
      assert.deepEqual(value.data, (await request(path)).data);
      const { createdAt, updatedAt, deadlineAt, events, ...summary } = value.data;
      assert.deepEqual(summary, { schemaVersion: 1, jobId: claim.jobId, runId: run.data.id, queueStatus: "failed",
        executionMode: "local", attemptCount: 1, cancellationRequested: false, phase: "validate", outcome: null,
        verification: { status: "blocked", reasonCodes: ["execution-failed"] }, omittedEvents: 4 });
      for (const timestamp of [createdAt, updatedAt, deadlineAt]) assert.equal(new Date(timestamp).toISOString(), timestamp);
      assert.deepEqual(events.map(({ cursor, acceptedAt, ...details }: { cursor: number; acceptedAt: string }) => {
        assert.equal(new Date(acceptedAt).toISOString(), acceptedAt);
        return { cursor, ...details };
      }), Array.from({ length: 20 }, (_, index) => index === 19
        ? { cursor: 24, type: "failed", reason: "execution-failed" }
        : { cursor: index + 5, type: "progress", phase: "validate" }));
      const json = JSON.stringify(value.data);
      for (const privateValue of [privateTask, privateMessage, claim.lease.runnerId, claim.lease.id, claim.job.scope.attemptId]) {
        assert.ok(!json.includes(privateValue));
      }
      const wrongWorkspace = await request(path, { token: "bob", workspace: fixture.workspaceB });
      assert.equal(wrongWorkspace.status, 404);
      assert.equal(wrongWorkspace.headers.get("content-disposition"), null);
    });
    await t.test("runner configuration preview and admission bind one exact private draft", async () => {
      const task = `local-task-v1:${randomBytes(32).toString("hex")}`;
      const create = () => request("runs", { method: "POST", body: { projectId: fixture.projectA, task } });
      const run = await create(), differentRun = await create();
      assert.equal(run.status, 201);
      assert.equal(differentRun.status, 201);
      const { job, authority } = structuredClone(fixture.templates.a);
      job.scope.runId = run.data.id;
      job.task.text = task;
      job.settings.maxAttempts = 1;
      job.settingsDigest = protocolDigest(job.settings);
      authority.scope = job.scope;
      authority.jobDigest = protocolDigest(job);
      const template = await database.adminPool.query("UPDATE automatecli.project_execution_templates SET job_json=$2,authority_json=$3,revision=revision+1 WHERE project_id=$1 RETURNING revision", [fixture.projectA, job, authority]);
      const expectedTemplateRevision = Number(template.rows[0].revision);
      const previewPath = `runs/${run.data.id}/runner-preview`;
      assert.equal((await request(previewPath, { token: "viewer" })).status, 403);
      assert.equal((await request(previewPath, { token: "bob", workspace: fixture.workspaceB })).status, 404);
      const preview = await request(previewPath);
      assert.equal(preview.status, 200);
      assert.match(preview.headers.get("cache-control")!, /no-store/);
      assert.deepEqual(preview.data, { templateRevision: expectedTemplateRevision, runnerId: fixture.workerId,
        alias: "fixture-repository", baseSha: job.snapshot.baseSha, model: job.settings.modelRoute.model, sharing: "metadata-only", deadlineSeconds: 2700 });
      const unrelatedPreview = await request(`runs/${differentRun.data.id}/runner-preview`);
      assert.equal(unrelatedPreview.data.error, "execution_configuration_required");
      const submit = (runId: string, revision: number) => request("jobs", { method: "POST", body: {
        runId, expectedRunRevision: 0, idempotencyKey: `review-${runId}`, executionMode: "local", expectedTemplateRevision: revision,
      } });
      assert.equal((await submit(differentRun.data.id, expectedTemplateRevision)).status, 409);
      assert.equal((await submit(run.data.id, expectedTemplateRevision - 1)).status, 409);
      assert.equal(Number((await database.adminPool.query("SELECT count(*) AS count FROM automatecli.jobs WHERE run_id=ANY($1::uuid[])", [[run.data.id, differentRun.data.id]])).rows[0].count), 0);
      const admitted = await submit(run.data.id, expectedTemplateRevision);
      assert.equal(admitted.status, 201);
      assert.equal((await submit(run.data.id, expectedTemplateRevision)).data.job.id, admitted.data.job.id);
      assert.equal((await request(`jobs/${admitted.data.job.id}/cancel`, { method: "POST", body: { expectedRevision: admitted.data.job.revision } })).status, 200);
    });
    await t.test("configuration is required and managed membership revocation stops later delivery", async () => {
      const run = await request("runs", { method: "POST", body: { projectId: fixture.projectA, task: "No enabled execution configuration" } });
      assert.equal(run.status, 201);
      await database.adminPool.query("UPDATE automatecli.project_execution_templates SET enabled=false WHERE tenant_id=$1", [fixture.tenantA]);
      const refused = await request("jobs", { method: "POST", body: { ...submission, runId: run.data.id, idempotencyKey: "no-configuration" } });
      assert.equal(refused.status, 409); assert.equal(refused.data.error, "execution_configuration_required");
      await database.adminPool.query("UPDATE automatecli.memberships SET revoked_at=clock_timestamp() WHERE account_id=$1", [fixture.alice]);
      assert.equal((await request(`jobs/${jobId}/events`)).status, 403);
      assert.equal((await request(`jobs/${jobId}/support`)).status, 403);
      assert.equal((await request(`jobs/${jobId}/cancel`, { method: "POST", body: { expectedRevision: 1 } })).status, 403);
    });
  } finally {
    if (server) await new Promise<void>((resolve, reject) => { server!.close(error => error ? reject(error) : resolve()); server!.closeAllConnections(); });
    await database.close();
  }
});
