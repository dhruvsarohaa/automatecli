import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { migrateHostedDatabase } from "../server/persistence/postgres/migrate";
import { createExecutionState, protocolDigest, type JobEnvelope, type JobAuthority, type ExecutionState } from "../server/protocol";
import { startTestPostgres } from "./helpers/postgres";
import { seedHostedJobs } from "./fixtures/hosted-jobs";

test("raw application SQL cannot replace operator-approved execution authority", { timeout: 120_000 }, async t => {
  const database = await startTestPostgres();
  try {
    await migrateHostedDatabase(database.adminPool);
    const fixture = await seedHostedJobs(database);
    const appPool = await database.createRolePool("queue_boundary_app");
    async function begin() {
      const client = await appPool.connect();
      await client.query("BEGIN");
      await client.query("SELECT set_config('automatecli.issuer',$1,true),set_config('automatecli.subject',$2,true),set_config('automatecli.session_id',$3,true),set_config('automatecli.principal_expires',$4,true),set_config('automatecli.workspace_id',$5,true),set_config('automatecli.tenant_id',$6,true)",
        [fixture.principals.alice.issuer, fixture.principals.alice.subject, fixture.principals.alice.sessionId, fixture.principals.alice.expiresAt, fixture.workspaceA, fixture.tenantA]);
      return client;
    }
    async function sealed() {
      const now = (await database.adminPool.query("SELECT clock_timestamp() AS now")).rows[0].now as Date;
      const job: JobEnvelope = { ...structuredClone(fixture.templates.a.job), scope: { tenantId: fixture.tenantA, workspaceId: fixture.workspaceA, projectId: fixture.projectA, runId: fixture.runA, attemptId: randomUUID() },
        task: { ...fixture.templates.a.job.task, text: "Synthetic tenant A repair request." }, budget: { ...fixture.templates.a.job.budget, reservationId: randomUUID() }, createdAt: now.toISOString(), deadlineAt: new Date(now.getTime() + 60_000).toISOString() };
      const authority: JobAuthority = { ...structuredClone(fixture.templates.a.authority), scope: job.scope, reservationId: job.budget.reservationId, jobDigest: protocolDigest(job) };
      return { job, authority, state: structuredClone(createExecutionState(job, authority)) };
    }
    async function submit(client: PoolClient, input: { job: JobEnvelope; authority: JobAuthority; state: ExecutionState }, expectedRevision: number | null = 0) {
      return client.query("SELECT * FROM automatecli.submit_job($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10::jsonb)",
        [fixture.runA, expectedRevision, "raw-boundary-request", "local", 60, 2, protocolDigest({ runId: fixture.runA, deadlineSeconds: 60 }), JSON.stringify(input.job), JSON.stringify(input.authority), JSON.stringify(input.state)]);
    }
    const substitutions: [string, (input: Awaited<ReturnType<typeof sealed>>) => void][] = [
      ["another source alias", value => { value.job.snapshot.source = { kind: "local", alias: "unapproved-source" }; }],
      ["a paid model route", value => { value.job.settings.modelRoute.provider = "openai"; value.job.settingsDigest = protocolDigest(value.job.settings); }],
      ["expanded repository permissions", value => { value.job.permittedPaths = ["private/secret.ts"]; }],
      ["a forged command grant", value => { value.authority.toolGrants[0].id = "unapproved-command"; }],
      ["another workspace scope", value => { value.job.scope.workspaceId = fixture.workspaceB; value.authority.scope = value.job.scope; }],
      ["premature verified evidence", value => { value.state.verification = { status: "verified", reasonCodes: [] }; }],
      ["premature completed execution", value => { value.state.lifecycle = "completed"; }],
    ];
    for (const [description, mutate] of substitutions) await t.test(`SQL admission rejects ${description}`, async () => {
      const value = await sealed();
      mutate(value);
      value.authority.jobDigest = protocolDigest(value.job);
      value.state.job = value.job;
      value.state.jobDigest = value.authority.jobDigest;
      const client = await begin();
      try { await assert.rejects(submit(client, value), (error: unknown) => (error as { code?: string }).code === "EC001"); }
      finally { await client.query("ROLLBACK"); client.release(); }
      assert.equal((await database.adminPool.query("SELECT pending_count FROM automatecli.scheduling_settings WHERE id=1")).rows[0].pending_count, 0);
    });
    await t.test("job, pending reservation, capacity counter and outbox commit or roll back together", async () => {
      const value = await sealed();
      const client = await begin();
      try {
        const admitted = await submit(client, value);
        assert.equal(admitted.rows.length, 1);
        assert.equal(admitted.rows[0].queue_status, "queued");
        assert.equal((await client.query("SELECT count(*)::integer AS count FROM automatecli.dispatch_outbox")).rows[0].count, 1);
        assert.equal((await client.query("SELECT state FROM automatecli.job_reservations")).rows[0].state, "pending");
      } finally { await client.query("ROLLBACK"); client.release(); }
      assert.equal((await database.adminPool.query("SELECT count(*)::integer AS count FROM automatecli.jobs")).rows[0].count, 0);
      assert.equal((await database.adminPool.query("SELECT count(*)::integer AS count FROM automatecli.dispatch_outbox")).rows[0].count, 0);
      assert.equal((await database.adminPool.query("SELECT count(*)::integer AS count FROM automatecli.job_reservations")).rows[0].count, 0);
      assert.equal((await database.adminPool.query("SELECT pending_count FROM automatecli.scheduling_settings WHERE id=1")).rows[0].pending_count, 0);
    });
    await t.test("missing SQL revision arguments cannot bypass optimistic admission or cancellation", async () => {
      const value = await sealed();
      let client = await begin();
      try { await assert.rejects(submit(client, value, null), (error: unknown) => (error as { code?: string }).code === "22023"); }
      finally { await client.query("ROLLBACK"); client.release(); }
      client = await begin();
      try {
        const admitted = await submit(client, value);
        await assert.rejects(client.query("SELECT * FROM automatecli.cancel_job($1,NULL)", [admitted.rows[0].id]), (error: unknown) => (error as { code?: string }).code === "22023");
      } finally { await client.query("ROLLBACK"); client.release(); }
      assert.equal((await database.adminPool.query("SELECT count(*)::integer AS count FROM automatecli.jobs")).rows[0].count, 0);
    });
  } finally { await database.close(); }
});
