import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { link, mkdir, mkdtemp, readFile, realpath, rm, unlink, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { PostgresDispatcher } from "../server/dispatch";
import { ArtifactCoordinator, LocalPrivateArtifactProvider } from "../server/hosted/artifacts";
import { PostgresSecretService } from "../server/hosted/secrets";
import { PostgresUsageMeter } from "../server/hosted/usage";
import { migrateHostedDatabase, PostgresPersistence } from "../server/persistence/postgres";
import { DeletionJournal } from "../server/persistence/postgres/deletion-journal";
import { protocolDigest } from "../server/protocol";
import { TestEnvelopeKeyProvider } from "./fixtures/hosted-secret-keys";
import { seedHostedJobs } from "./fixtures/hosted-jobs";
import { startTestPostgres, type TestPostgres } from "./helpers/postgres";

const exec = promisify(execFile);
const cli = process.env.AUTOMATECLI_TEST_DELETION_CLI;
const cliArgs = cli ? [path.resolve(cli)] : ["--import", "tsx", fileURLToPath(new URL("../server/persistence/postgres/workspace-deletions-cli.ts", import.meta.url))];
const errorCode = (code: string) => (error: unknown) => (error as { code?: string })?.code === code;

test("workspace deletion fences access, purges scoped storage and survives replay after an older cold restore", { timeout: 165_000 }, async t => {
  const original = await startTestPostgres();
  t.after(() => original.close());
  await migrateHostedDatabase(original.adminPool);
  const fixture = await seedHostedJobs(original);
  const alice = fixture.principals.alice, bob = fixture.principals.bob, viewer = fixture.principals.viewer;
  const from = fixture.workspaceA;
  const app = new PostgresPersistence(await original.createRolePool("deletion_seed_app"));
  await app.assertApplicationRole();
  for (const template of Object.values(fixture.templates)) {
    const { digest: _digest, ...before } = template.job.policy;
    const policy = { ...before, sourceSharing: "approved-source" as const };
    template.job.policy = { ...policy, digest: protocolDigest(policy) };
    template.authority.jobDigest = protocolDigest(template.job);
    await original.adminPool.query("UPDATE automatecli.project_execution_templates SET job_json=$2,authority_json=$3 WHERE project_id=$1",
      [template.job.scope.projectId, template.job, template.authority]);
  }
  const device = await app.transaction(alice, from, tx => tx.createRunnerPairing("Retired workspace device"));
  const digest = randomBytes(32).toString("hex");
  await original.adminPool.query(`UPDATE automatecli.runner_devices SET pairing_digest=NULL,credential_digest=$2,paired_at=clock_timestamp(),
    credential_expires_at=clock_timestamp()+interval '1 hour',last_seen_at=clock_timestamp() WHERE id=$1`, [device.deviceId, digest]);
  const [active, queued] = await app.transaction(alice, from, async tx => {
    const run = await tx.createRun({ projectId: fixture.projectA, task: "Second repair" });
    const submit = (runId: string) => tx.submitJob({ runId, expectedRunRevision: 0, idempotencyKey: runId, executionMode: "local" });
    return [await submit(fixture.runA), await submit(run.id)];
  });
  await original.stop();
  const live = await startTestPostgres(original);
  t.after(() => live.close());
  const currentPool = await live.createRolePool("deletion_live_app");
  let journal: DeletionJournal;
  const current = new PostgresPersistence(currentPool, entry => journal.record(entry));
  const runner = await live.createRolePool("deletion_live_runner", "automatecli_runner");
  const worker = await live.createRolePool("deletion_live_worker", "automatecli_worker");
  const dispatcher = new PostgresDispatcher(worker);
  const claim = await dispatcher.claim(fixture.workerId);
  assert.equal(claim?.jobId, active.job.id);
  assert.ok(claim);
  const meter = await PostgresUsageMeter.connect(await live.createRolePool("deletion_live_meter", "automatecli_meter"));
  const operationId = randomUUID();
  assert.equal(await meter.begin({ operationId, jobId: claim.jobId, attemptId: claim.attemptId, leaseId: claim.lease.id,
    fence: claim.lease.fencingToken, kind: "model", payer: "customer", sourceId: "fixture-local-model", maximumMicrounits: 0 }), true);
  const tempRoot = await realpath(tmpdir());
  const fileFixture = await mkdtemp(path.join(tempRoot, "automatecli-purge-files-"));
  t.after(async () => {
    const resolved = await realpath(fileFixture);
    assert.equal(path.dirname(resolved), tempRoot);
    assert.match(path.basename(resolved), /^automatecli-purge-files-/);
    await rm(resolved, { recursive: true, force: true });
  });
  const storage = path.join(fileFixture, "artifacts"), wrongStorage = path.join(fileFixture, "unrelated");
  const journalPath = path.join(fileFixture, "journal");
  journal = new DeletionJournal(journalPath);
  await mkdir(wrongStorage);
  const artifacts = new ArtifactCoordinator(await live.createRolePool("deletion_live_artifacts", "automatecli_artifacts"), new LocalPrivateArtifactProvider(storage));
  const secretsKey = new TestEnvelopeKeyProvider();
  t.after(() => secretsKey.close());
  const secrets = new PostgresSecretService(await live.createRolePool("deletion_live_secrets", "automatecli_secrets"), secretsKey);
  await secrets.create(alice, from, { projectId: fixture.projectA, name: "Delete with workspace", purpose: "model", value: "synthetic-secret" });
  const artifactBytes = Buffer.from("Workspace-owned fixture bytes.");
  async function upload(delivery: typeof claim, confirmed: boolean) {
    assert.ok(delivery);
    const grant = await artifacts.issueUpload(delivery, { idempotencyKey: randomUUID(), role: "diagnostic", mediaType: "text/plain",
      bytes: artifactBytes.length, sha256: createHash("sha256").update(artifactBytes).digest("hex") });
    if (confirmed) await artifacts.upload(grant.credential, (async function* () { yield artifactBytes; })());
    const row = (await live.adminPool.query("SELECT object_key FROM automatecli.artifact_transfers WHERE id=$1", [grant.id])).rows[0];
    const filename = path.join(storage, confirmed ? row.object_key.slice(5) : `.upload-${row.object_key.slice(5)}`);
    if (!confirmed) await writeFile(filename, Buffer.from("partial"), { flag: "wx" });
    return { key: String(row.object_key), filename };
  }
  const owned = [await upload(claim, true), await upload(claim, false)].sort((a, b) => a.key.localeCompare(b.key));
  const status = () => runner.query("SELECT * FROM automatecli.runner_device_status($1,$2,$3,1,true)", [device.deviceId, from, digest]);
  assert.equal((await status()).rowCount, 1);
  await assert.rejects(current.workspaceDeletion(viewer, from, "Workspace A"), errorCode("access_denied"));
  await assert.rejects(current.workspaceDeletion(bob, from, "Workspace A"), errorCode("access_denied"));
  await assert.rejects(current.workspaceDeletion(alice, from, "Incorrect workspace name"), errorCode("revision_conflict"));
  await assert.rejects(currentPool.query("SELECT * FROM automatecli.workspace_deletions"), errorCode("42501"));
  await assert.rejects(currentPool.query("SELECT automatecli.apply_workspace_deletion($1,$2,$3,clock_timestamp())", [from, fixture.tenantA, fixture.alice]), errorCode("42501"));

  const blocker = await live.adminPool.connect();
  try {
    await blocker.query("BEGIN");
    await blocker.query("SELECT 1 FROM automatecli.memberships WHERE workspace_id=$1 AND account_id=$2 FOR SHARE", [from, fixture.viewer]);
    const expiry = Date.now() + 1_500;
    const pending = assert.rejects(current.workspaceDeletion({ ...alice, expiresAt: new Date(expiry).toISOString() }, from, "Workspace A"), errorCode("access_denied"));
    for (let attempt = 0; ; attempt++) {
      const blocked = (await live.adminPool.query(`SELECT EXISTS (SELECT FROM pg_stat_activity
        WHERE pid<>pg_backend_pid() AND wait_event_type='Lock' AND query LIKE '%request_workspace_deletion%') AS found`)).rows[0].found;
      if (blocked) break;
      assert.ok(attempt < 60, "Deletion should wait on the existing reader.");
      await delay(15);
    }
    await delay(Math.max(expiry - Date.now() + 10, 0));
    await blocker.query("COMMIT");
    await pending;
  } finally { await blocker.query("ROLLBACK").catch(() => {}); blocker.release(); }
  assert.equal((await live.adminPool.query("SELECT count(*)::int AS count FROM automatecli.workspace_deletions")).rows[0].count, 0);

  await assert.rejects(current.workspaceDeletion(alice, from, "Workspace A"), errorCode("persistence_unavailable"));
  assert.equal((await live.adminPool.query("SELECT count(*)::int AS count FROM automatecli.workspace_deletions")).rows[0].count, 1);
  await assert.rejects(current.workspaceDeletion(alice, from), errorCode("persistence_unavailable"));
  await assert.rejects(current.transaction(alice, from, tx => tx.listProjects()), errorCode("access_denied"));
  await mkdir(journalPath, { mode: 0o700 });
  const [receipt, duplicate] = await Promise.all([
    current.workspaceDeletion(alice, from, "Workspace A"), current.workspaceDeletion(alice, from, "Workspace A"),
  ]);
  assert.deepEqual(receipt, duplicate);
  assert.equal(receipt.status, "purge_pending");
  const [entry] = await journal.entries();
  assert.deepEqual(entry, { workspaceId: from, tenantId: fixture.tenantA, requestedBy: fixture.alice, requestedAt: receipt.requestedAt });
  await assert.rejects(journal.record({ ...entry, tenantId: fixture.tenantB }), /conflicting receipt/);
  assert.deepEqual(await journal.entries(), [entry]);
  assert.deepEqual(await current.workspaceDeletion(alice, from), receipt);
  await assert.rejects(current.workspaceDeletion(viewer, from), errorCode("access_denied"));
  assert.deepEqual((await current.listWorkspaces(alice)).workspaces, []);
  assert.equal((await current.listWorkspaces(bob)).workspaces[0].id, fixture.workspaceB);
  await assert.rejects(current.transaction(alice, from, tx => tx.exportMetadata()), errorCode("access_denied"));
  await assert.rejects(current.transaction(viewer, from, tx => tx.listRuns()), errorCode("access_denied"));
  const beforePresence = await live.adminPool.query("UPDATE automatecli.runner_devices SET paired_at=now()-interval '2 minutes',last_seen_at=now()-interval '1 minute' WHERE id=$1 RETURNING last_seen_at", [device.deviceId]);
  assert.equal((await status()).rowCount, 0);
  assert.equal((await worker.query("SELECT automatecli.authorize_runner_dispatch($1,$2,$3,1) AS expiry", [device.deviceId, from, digest])).rows[0].expiry, null);
  await assert.rejects(dispatcher.heartbeat(claim), errorCode("worker_denied"));
  assert.deepEqual((await live.adminPool.query("SELECT last_seen_at FROM automatecli.runner_devices WHERE id=$1", [device.deviceId])).rows, beforePresence.rows);
  assert.equal(await dispatcher.sweepExpired(), 2);
  const remaining = await live.adminPool.query("SELECT id,queue_status FROM automatecli.jobs WHERE workspace_id=$1", [from]);
  const states = new Map(remaining.rows.map(row => [row.id, row.queue_status]));
  assert.equal(states.get(queued.job.id), "cancelled");
  assert.equal(states.get(active.job.id), "reconciliation_required");
  assert.equal((await live.adminPool.query("SELECT active_count,pending_count FROM automatecli.scheduling_settings WHERE id=1")).rows[0].active_count, 1);

  const runCli = async (database: TestPostgres, args: string[], artifactRoot = storage, selectedJournal = journalPath) => (await exec(process.execPath, [...cliArgs, ...args], {
    windowsHide: true, timeout: 20_000, env: { ...process.env, HOSTED_MIGRATION_DATABASE_URL: database.connectionString,
      HOSTED_RUNNER_ARTIFACT_DIRECTORY: artifactRoot, HOSTED_DELETION_JOURNAL_DIRECTORY: selectedJournal },
  })).stdout;
  const purge = ["purge", from, "--services-stopped"];
  await assert.rejects(runCli(live, purge));
  assert.ok((await readFile(owned[0].filename)).length);
  const currentJob = (await live.adminPool.query("SELECT revision FROM automatecli.jobs WHERE id=$1", [active.job.id])).rows[0];
  await dispatcher.reconcile(active.job.id, { expectedRevision: Number(currentJob.revision), decision: "abort",
    confirmedStopped: true, effectsSafe: true, reason: "Independently confirmed stopped disposable fixture." });
  await assert.rejects(runCli(live, purge));
  assert.ok((await readFile(owned[0].filename)).length);
  assert.equal(await meter.settle(claim.jobId, operationId, { outcome: "confirmed_no_charge", evidenceDigest: "a".repeat(64) }), true);
  await live.adminPool.query(`INSERT INTO automatecli.publication_installations(tenant_id,workspace_id,installation_id,account_id,repository_ids)
    VALUES($1,$2,'101','102','["103"]')`, [fixture.tenantA, from]);
  try {
    await assert.rejects(runCli(live, purge));
    assert.ok((await readFile(owned[0].filename)).length);
  } finally { await live.adminPool.query("DELETE FROM automatecli.publication_installations WHERE tenant_id=$1 AND workspace_id=$2", [fixture.tenantA, from]); }
  await current.transaction(bob, fixture.workspaceB, tx => tx.submitJob({ runId: fixture.runB, expectedRunRevision: 0,
    idempotencyKey: fixture.runB, executionMode: "local" }));
  const neighborClaim = await dispatcher.claim(fixture.workerId);
  assert.equal(neighborClaim?.job.scope.workspaceId, fixture.workspaceB);
  const neighbor = await upload(neighborClaim!, true);
  const sameTenant = randomUUID();
  await live.adminPool.query("INSERT INTO automatecli.workspaces(tenant_id,id,name) VALUES($1,$2,'Sibling workspace')", [fixture.tenantA, sameTenant]);
  await live.adminPool.query("INSERT INTO automatecli.memberships(tenant_id,workspace_id,account_id,role) VALUES($1,$2,$3,'owner')", [fixture.tenantA, sameTenant, fixture.alice]);
  await live.adminPool.query("INSERT INTO automatecli.projects(tenant_id,workspace_id,id,name) VALUES($1,$2,$3,'Sibling project')",
    [fixture.tenantA, sameTenant, fixture.projectA]);

  const pinned = path.join(fileFixture, "linked-artifact");
  await link(owned[1].filename, pinned);
  await assert.rejects(runCli(live, purge));
  await assert.rejects(readFile(owned[0].filename), errorCode("ENOENT"));
  assert.ok((await readFile(owned[1].filename)).length);
  assert.equal((await current.workspaceDeletion(alice, from)).status, "purge_pending");
  assert.equal((await live.adminPool.query("SELECT reserved_files FROM automatecli.artifact_storage_budget")).rows[0].reserved_files, 3);
  await assert.rejects(runCli(live, purge, wrongStorage));
  await unlink(pinned);
  assert.deepEqual(JSON.parse(await runCli(live, purge)), { status: "local_purge_complete", removedObjects: 2 });
  assert.deepEqual(JSON.parse(await runCli(live, purge)), { status: "local_purge_complete", removedObjects: 0 });
  await assert.rejects(readFile(owned[1].filename), errorCode("ENOENT"));
  assert.deepEqual(await readFile(neighbor.filename), artifactBytes);
  for (const table of ["projects", "runs", "secret_versions", "jobs", "artifact_transfers", "runner_devices", "audit_events", "memberships"]) {
    assert.equal((await live.adminPool.query(`SELECT count(*)::int AS count FROM automatecli.${table} WHERE workspace_id=$1`, [from])).rows[0].count, 0, table);
  }
  assert.equal((await live.adminPool.query("SELECT reserved_files FROM automatecli.artifact_storage_budget")).rows[0].reserved_files, 1);
  assert.deepEqual(await current.workspaceDeletion(alice, from), { ...receipt, status: "local_purge_complete" });
  assert.equal((await current.listWorkspaces(bob)).workspaces[0].id, fixture.workspaceB);
  assert.equal((await current.transaction(alice, sameTenant, tx => tx.getProject(fixture.projectA))).name, "Sibling project");
  await assert.rejects(currentPool.query("SELECT automatecli.finish_workspace_purge($1,ARRAY[]::text[])", [from]), errorCode("42501"));

  const exported = await runCli(live, ["export"]);
  assert.deepEqual(JSON.parse(exported), { schemaVersion: 1, records: [
    { workspaceId: from, tenantId: fixture.tenantA, requestedBy: fixture.alice, requestedAt: receipt.requestedAt },
  ] });
  const filled = path.join(fileFixture, "sync-journal");
  await mkdir(filled, { mode: 0o700 });
  assert.deepEqual(JSON.parse(await runCli(live, ["sync-journal"], storage, filled)), { replicated: 1 });
  assert.deepEqual(await new DeletionJournal(filled).entries(), [entry]);
  const directory = await mkdtemp(path.join(await realpath(tmpdir()), "automatecli-deletion-replay-"));
  const filename = path.join(directory, "tombstones.json");
  await writeFile(filename, exported, { mode: 0o600, flag: "wx" });
  t.after(async () => { await unlink(filename); await rmdir(directory); });
  const restored = await startTestPostgres(original);
  t.after(() => restored.close());
  const recovered = new PostgresPersistence(await restored.createRolePool("deletion_restored_app"));
  assert.equal((await recovered.listWorkspaces(alice)).workspaces[0].id, from);
  assert.equal((await restored.adminPool.query("SELECT count(*)::int AS count FROM automatecli.workspace_deletions")).rows[0].count, 0);
  await assert.rejects(recovered.assertDeletionJournalCurrent(await journal.entries()), errorCode("persistence_unavailable"));
  assert.deepEqual(JSON.parse(await runCli(restored, ["replay-journal"])), { replayed: 1 });
  await recovered.assertDeletionJournalCurrent(await journal.entries());
  assert.deepEqual(JSON.parse(await runCli(restored, ["replay", filename])), { replayed: 1 });
  assert.deepEqual(await recovered.workspaceDeletion(alice, from), receipt);
  await assert.rejects(recovered.transaction(alice, from, tx => tx.listProjects()), errorCode("access_denied"));
  await assert.rejects(restored.adminPool.query("UPDATE automatecli.memberships SET revoked_at=NULL WHERE workspace_id=$1", [from]), errorCode("42501"));
  assert.equal((await recovered.listWorkspaces(bob)).workspaces[0].id, fixture.workspaceB);
});
