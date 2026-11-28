import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, readFile, rmdir, writeFile, lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { Pool } from "pg";
import { ArtifactCoordinator, ArtifactError, LocalPrivateArtifactProvider, type ArtifactUploadRequest } from "../server/hosted/artifacts";
import { PostgresDispatcher, type DispatchClaim } from "../server/dispatch";
import { PostgresPersistence, migrateHostedDatabase, type HostedTransaction, HostedPersistenceError } from "../server/persistence/postgres";
import { protocolDigest, ProtocolError, type RunEvent } from "../server/protocol";
import { seedHostedJobs } from "./fixtures/hosted-jobs";
import { startTestPostgres } from "./helpers/postgres";
import { DeletionJournal } from "../server/persistence/postgres/deletion-journal";

const hash = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");
async function* body(bytes: Uint8Array) { yield bytes; }
const denied = (code: string) => (error: unknown) => (error instanceof ArtifactError || error instanceof HostedPersistenceError || error instanceof ProtocolError) && error.code === code;
const exec = promisify(execFile);
test("confirmed private artifacts use real bytes, current leases and isolated PostgreSQL authority", { timeout: 120000 }, async t => {
  const db = await startTestPostgres(); t.after(() => db.close()); await migrateHostedDatabase(db.adminPool);
  const fixture = await seedHostedJobs(db), app = await db.createRolePool("artifact_test_app"), worker = await db.createRolePool("artifact_test_worker", "automatecli_worker"), service = await db.createRolePool("artifact_test_service", "automatecli_artifacts");
  const temporaryRoot = await realpath(tmpdir()), temporary = await mkdtemp(path.join(temporaryRoot, "automatecli-artifact-native-")), storage = path.join(temporary, "private");
  t.after(async () => { const resolved = await realpath(temporary), relative = path.relative(temporaryRoot, resolved); if (!relative || relative.startsWith("..") || path.isAbsolute(relative) || !path.basename(resolved).startsWith("automatecli-artifact-native-")) throw Error("Refused unsafe artifact fixture cleanup."); await rm(resolved, { recursive: true, force: true }); });
  const provider = new LocalPrivateArtifactProvider(storage), coordinator = new ArtifactCoordinator(service, provider), persistence = new PostgresPersistence(app), dispatcher = new PostgresDispatcher(worker, { resolveArtifacts: claim => coordinator.resolveCompleted(claim) });
  const scope = <T>(suffix: "A" | "B", fn: (tx: HostedTransaction) => Promise<T>) => persistence.transaction(suffix === "A" ? fixture.principals.alice : fixture.principals.bob, suffix === "A" ? fixture.workspaceA : fixture.workspaceB, fn);
  const request = (bytes: Uint8Array): ArtifactUploadRequest => ({ idempotencyKey: randomUUID(), sha256: hash(bytes), bytes: bytes.length, role: "diff", mediaType: "text/plain" });
  const raw = async (id: string) => (await db.adminPool.query("SELECT * FROM automatecli.jobs WHERE id=$1", [id])).rows[0];
  const transfer = async (id: string) => (await db.adminPool.query("SELECT * FROM automatecli.artifact_transfers WHERE id=$1", [id])).rows[0];
  const count = async (id: string) => (await db.adminPool.query("SELECT count(*)::int AS count FROM automatecli.artifact_confirmations WHERE transfer_id=$1", [id])).rows[0].count;
  const budget = async () => (await db.adminPool.query("SELECT reserved_bytes,reserved_files FROM automatecli.artifact_storage_budget WHERE id=1")).rows[0];
  const submit = async (suffix: "A" | "B" = "A") => {
    await scope(suffix, async tx => { const run = await tx.createRun({ projectId: suffix === "A" ? fixture.projectA : fixture.projectB, task: "Synthetic private artifact qualification." }); return tx.submitJob({ runId: run.id, expectedRunRevision: run.revision, idempotencyKey: randomUUID(), executionMode: "local", deadlineSeconds: 900 }); });
    const claimed = await dispatcher.claim(fixture.workerId); assert.ok(claimed); return claimed;
  };
  async function event(claim: DispatchClaim, payload: Record<string, unknown>) { const state = (await raw(claim.jobId)).state_json; return dispatcher.appendEvent(claim, { protocolVersion: 1, scope: claim.job.scope, runnerId: claim.lease.runnerId, leaseId: claim.lease.id, fencingToken: claim.lease.fencingToken, sequence: state.lastSequence + 1, dedupId: randomUUID(), occurredAt: new Date().toISOString(), ...payload } as RunEvent); }
  async function finish(claim: DispatchClaim) { if ((await raw(claim.jobId)).state_json.lifecycle === "leased") await event(claim, { type: "started" }); await event(claim, { type: "failed", reason: "execution-failed" }); }

  await t.test("separate artifact credentials and forced row policies reject application/operator/worker pools", async () => {
    await coordinator.assertServiceRole();
    for (const pool of [app, worker, db.adminPool]) await assert.rejects(new ArtifactCoordinator(pool, provider).assertServiceRole());
    await assert.rejects(app.query("SELECT * FROM automatecli.artifact_transfers"), error => (error as { code?: string }).code === "42501");
    await assert.rejects(worker.query("SELECT * FROM automatecli.artifact_confirmations"), error => (error as { code?: string }).code === "42501");
    await assert.rejects(service.query("UPDATE automatecli.artifact_confirmations SET role='evidence'"), error => (error as { code?: string }).code === "42501");
    let writes = 0, reads = 0;
    const spy = { maxBytes: provider.maxBytes, async put(...args: Parameters<typeof provider.put>) { writes++; return provider.put(...args); }, async read(...args: Parameters<typeof provider.read>) { reads++; return provider.read(...args); } };
    const invalidClaim = { jobId: randomUUID(), attemptId: randomUUID(), job: fixture.templates.a.job, state: {} as DispatchClaim["state"], lease: { id: randomUUID(), runnerId: fixture.workerId, fencingToken: 1, issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60000).toISOString() }, heartbeatSeconds: 15 };
    const restricted = (error: unknown) => error instanceof HostedPersistenceError && /separate restricted sensitive-service/.test(error.message);
    for (const pool of [app, worker, db.adminPool]) {
      const unsafe = new ArtifactCoordinator(pool, spy), bytes = Buffer.from("Never written by an unsafe service.");
      await assert.rejects(unsafe.issueUpload(invalidClaim, request(bytes)), restricted);
      await assert.rejects(unsafe.issueDownload(fixture.principals.alice, fixture.workspaceA, randomUUID()), restricted);
      await assert.rejects(unsafe.download(fixture.principals.alice, fixture.workspaceA, randomUUID(), "invalid-grant"), restricted);
      await assert.rejects(unsafe.resolveCompleted(invalidClaim), restricted);
    }
    assert.equal(writes, 0); assert.equal(reads, 0);
  });
  await t.test("metadata-only jobs cannot grant byte sharing or broaden the existing local/no-input/no-secret/$0 cap", async () => {
    const claim = await submit(), bytes = Buffer.from("Private fixture bytes");
    await assert.rejects(coordinator.issueUpload(claim, request(bytes)), denied("access_denied"));
    assert.equal((await db.adminPool.query("SELECT count(*)::int AS count FROM automatecli.artifact_transfers")).rows[0].count, 0);
    await finish(claim);
    for (const template of Object.values(fixture.templates)) {
      template.job.policy.sourceSharing = "approved-source";
      template.job.policy.digest = protocolDigest({ version: 1, review: "required", sourceSharing: "approved-source", integrity: "required" });
      template.authority.jobDigest = protocolDigest(template.job);
      await db.adminPool.query("UPDATE automatecli.project_execution_templates SET job_json=$2,authority_json=$3,revision=revision+1 WHERE project_id=$1", [template.job.scope.projectId, JSON.stringify(template.job), JSON.stringify(template.authority)]);
    }
  });
  let firstArtifact!: string;
  await t.test("only exact confirmed bytes enter manifests; issuer/replay is idempotent and rotates lost grant credentials", async () => {
    const claim = await submit(), bytes = Buffer.from("Exact synthetic diff\n"), input = request(bytes);
    const first = await coordinator.issueUpload(claim, input), reissued = await coordinator.issueUpload(claim, input);
    assert.equal(first.id, reissued.id); assert.equal(first.artifactId, reissued.artifactId);
    await assert.rejects(coordinator.upload(first.credential, body(bytes)), denied("grant_stale"));
    await assert.rejects(coordinator.issueUpload(claim, { ...input, sha256: "a".repeat(64) }), denied("invalid_input"));
    await event(claim, { type: "started" });
    const row = await transfer(first.id), proposed = { id: first.artifactId, objectKey: row.object_key, sha256: input.sha256, bytes: input.bytes, role: input.role, mediaType: input.mediaType };
    await assert.rejects(event(claim, { type: "artifacts-committed", manifest: { protocolVersion: 1, scope: claim.job.scope, artifacts: [proposed] } }), denied("artifact-forged"));
    await assert.rejects(coordinator.upload(reissued.credential, body(Buffer.from("incorrect"))), denied("integrity_failed"));
    assert.equal(await count(first.id), 0);
    const uploaded = await coordinator.upload(reissued.credential, body(bytes));
    assert.deepEqual(uploaded, proposed); assert.deepEqual(await coordinator.upload(reissued.credential, body(bytes)), uploaded); assert.equal(await count(first.id), 1);
    const accepted = await event(claim, { type: "artifacts-committed", manifest: { protocolVersion: 1, scope: claim.job.scope, artifacts: [uploaded] } });
    assert.equal(accepted.state.artifacts.length, 1); assert.equal(accepted.state.verification.status, "pending");
    const resolved = await coordinator.resolveCompleted(claim); assert.equal(resolved[0].origin, "runner"); assert.equal(resolved[0].fencingToken, claim.lease.fencingToken);
    firstArtifact = uploaded.id; await finish(claim);
  });
  await t.test("owned historical download needs current account authority and one-use concurrent grant redemption", async () => {
    await assert.rejects(coordinator.issueDownload(fixture.principals.bob, fixture.workspaceB, firstArtifact), denied("not_found"));
    await assert.rejects(coordinator.issueDownload(fixture.principals.alice, fixture.workspaceB, firstArtifact), denied("access_denied"));
    const grant = await coordinator.issueDownload(fixture.principals.alice, fixture.workspaceA, firstArtifact);
    const outcomes = await Promise.allSettled([coordinator.download(fixture.principals.alice, fixture.workspaceA, firstArtifact, grant.credential), coordinator.download(fixture.principals.alice, fixture.workspaceA, firstArtifact, grant.credential)]);
    assert.equal(outcomes.filter(result => result.status === "fulfilled").length, 1);
    await assert.rejects(coordinator.download(fixture.principals.alice, fixture.workspaceA, firstArtifact, grant.credential), denied("grant_stale"));
    const revoked = await coordinator.issueDownload(fixture.principals.alice, fixture.workspaceA, firstArtifact);
    await db.adminPool.query("UPDATE automatecli.memberships SET revoked_at=clock_timestamp() WHERE account_id=$1 AND workspace_id=$2", [fixture.alice, fixture.workspaceA]);
    await assert.rejects(coordinator.download(fixture.principals.alice, fixture.workspaceA, firstArtifact, revoked.credential), denied("access_denied"));
    await db.adminPool.query("UPDATE automatecli.memberships SET revoked_at=NULL WHERE account_id=$1 AND workspace_id=$2", [fixture.alice, fixture.workspaceA]);
  });
  await t.test("published bytes from a killed producer remain unconfirmed until live same-grant restart reconciliation", async () => {
    const claim = await submit(), text = "Durable orphan published before confirmation.", bytes = Buffer.from(text), grant = await coordinator.issueUpload(claim, request(bytes)), row = await transfer(grant.id), marker = path.join(temporary, `published-${randomUUID()}.json`);
    const child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(new URL("./fixtures/artifact-termination.ts", import.meta.url))], { windowsHide: true, stdio: "ignore", env: { ...process.env, ARTIFACT_TEST_ROOT: storage, ARTIFACT_TEST_MARKER: marker, ARTIFACT_TEST_KEY: row.object_key, ARTIFACT_TEST_HASH: row.sha256, ARTIFACT_TEST_TEXT: text } });
    const exited = new Promise<void>(resolve => child.once("exit", () => resolve()));
    try {
      const deadline = Date.now() + 15000; let published: { pid: number } | undefined;
      while (!published) { if (child.exitCode !== null || child.signalCode !== null) throw Error("Disposable artifact producer exited before publication."); try { published = JSON.parse(await readFile(marker, "utf8")); } catch { if (Date.now() >= deadline) throw Error("Disposable producer did not publish its marker."); await delay(30); } }
      assert.equal(published.pid, child.pid); child.kill("SIGKILL"); await exited;
      assert.equal(await count(grant.id), 0); assert.equal((await coordinator.resolveCompleted(claim)).length, 0);
      const recovered = await new ArtifactCoordinator(service, new LocalPrivateArtifactProvider(storage)).upload(grant.credential, body(bytes));
      assert.equal(recovered.id, grant.artifactId); assert.equal(await count(grant.id), 1); await finish(claim);
    } finally { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); await exited; }
  });
  await t.test("revocation during streaming denies confirmation and stopped expired orphan cleanup releases quota exactly once", async () => {
    const claim = await submit(), bytes = Buffer.from("Unconfirmed after cancellation."), before = await budget(), grant = await coordinator.issueUpload(claim, request(bytes));
    let entered!: () => void, release!: () => void; const reached = new Promise<void>(resolve => { entered = resolve; }), pause = new Promise<void>(resolve => { release = resolve; });
    const uploading = coordinator.upload(grant.credential, (async function* () { yield bytes; entered(); await pause; })()); void uploading.catch(() => {});
    await reached; await scope("A", async tx => { const current = await tx.getJob(claim.jobId); return tx.cancelJob(claim.jobId, current.revision); }); release();
    await assert.rejects(uploading, denied("access_denied")); assert.equal(await count(grant.id), 0);
    await dispatcher.acknowledgeStopped(claim, { reason: "Owned fixture upload returned; no repository/tool process was started." });
    const row = await transfer(grant.id); assert.ok((await lstat(path.join(storage, row.object_key.slice(5)))).isFile());
    await db.adminPool.query("UPDATE automatecli.artifact_transfers SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [grant.id]);
    await assert.rejects(coordinator.reconcileExpiredUpload(grant.id, { confirmedStopped: false }), denied("access_denied"));
    await coordinator.reconcileExpiredUpload(grant.id, { confirmedStopped: true });
    await coordinator.reconcileExpiredUpload(grant.id, { confirmedStopped: true });
    assert.deepEqual(await budget(), before); assert.equal((await transfer(grant.id)).status, "cleaned");
    await assert.rejects(lstat(path.join(storage, row.object_key.slice(5)))); await assert.rejects(coordinator.upload(grant.credential, body(bytes)), denied("grant_stale"));
  });
  await t.test("wrong attempt/fence and historical unconfirmed metadata cannot supply artifact authority", async () => {
    const claim = await submit(), bytes = Buffer.from("Bounded artifact");
    await assert.rejects(coordinator.issueUpload({ ...claim, attemptId: randomUUID() }, request(bytes)), denied("access_denied"));
    await assert.rejects(coordinator.issueUpload({ ...claim, lease: { ...claim.lease, fencingToken: claim.lease.fencingToken + 1 } }, request(bytes)), denied("access_denied"));
    await assert.rejects(coordinator.issueUpload(claim, { ...request(bytes), bytes: 1048577 }), denied("invalid_input"));
    const historical = randomUUID();
    await db.adminPool.query("INSERT INTO automatecli.artifacts(tenant_id,workspace_id,project_id,run_id,id,object_key,sha256,bytes,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'complete')", [claim.job.scope.tenantId, claim.job.scope.workspaceId, claim.job.scope.projectId, claim.job.scope.runId, historical, `legacy/${randomUUID()}`, hash(bytes), bytes.length]);
    assert.equal((await coordinator.resolveCompleted(claim)).length, 0);
    await assert.rejects(coordinator.issueDownload(fixture.principals.alice, fixture.workspaceA, historical), denied("not_found"));
    const grant = await coordinator.issueUpload(claim, request(bytes)); await coordinator.upload(grant.credential, body(bytes));
    const row = await transfer(grant.id); await writeFile(path.join(storage, row.object_key.slice(5)), Buffer.alloc(bytes.length, 120));
    await assert.rejects(coordinator.resolveCompleted(claim), denied("storage_unavailable"));
    const download = await coordinator.issueDownload(fixture.principals.alice, fixture.workspaceA, grant.artifactId);
    await assert.rejects(coordinator.download(fixture.principals.alice, fixture.workspaceA, grant.artifactId, download.credential), denied("storage_unavailable"));
    await writeFile(path.join(storage, row.object_key.slice(5)), bytes); await finish(claim);
  });
  await t.test("a producer killed during its body cannot leave staging bytes outside the reconciled reservation", async () => {
    const claim = await submit(), text = "Abandoned stage bytes.", bytes = Buffer.from(text), before = await budget(), grant = await coordinator.issueUpload(claim, request(bytes)), row = await transfer(grant.id), marker = path.join(temporary, `staged-${randomUUID()}.json`);
    const child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(new URL("./fixtures/artifact-termination.ts", import.meta.url))], { windowsHide: true, stdio: "ignore", env: { ...process.env, ARTIFACT_TEST_ROOT: storage, ARTIFACT_TEST_MARKER: marker, ARTIFACT_TEST_KEY: row.object_key, ARTIFACT_TEST_HASH: row.sha256, ARTIFACT_TEST_TEXT: text, ARTIFACT_TEST_STAGE: "1" } });
    const exited = new Promise<void>(resolve => child.once("exit", () => resolve()));
    try {
      const deadline = Date.now() + 15000; let staged: { pid: number } | undefined;
      while (!staged) { if (child.exitCode !== null || child.signalCode !== null) throw Error("Disposable producer exited before staging."); try { staged = JSON.parse(await readFile(marker, "utf8")); } catch { if (Date.now() >= deadline) throw Error("Disposable producer did not reach staging."); await delay(30); } }
      assert.equal(staged.pid, child.pid); child.kill("SIGKILL"); await exited;
      const stage = path.join(storage, `.upload-${row.object_key.slice(5)}`); assert.deepEqual(await readFile(stage), bytes);
      assert.equal(await count(grant.id), 0);
      await db.adminPool.query("UPDATE automatecli.artifact_transfers SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [grant.id]);
      await coordinator.reconcileExpiredUpload(grant.id, { confirmedStopped: true });
      await assert.rejects(lstat(stage)); await assert.rejects(lstat(path.join(storage, row.object_key.slice(5)))); assert.deepEqual(await budget(), before);
      await coordinator.reconcileExpiredUpload(grant.id, { confirmedStopped: true }); assert.deepEqual(await budget(), before);
      await assert.rejects(coordinator.issueUpload(claim, { ...request(bytes), idempotencyKey: row.idempotency_key }), denied("grant_stale")); await finish(claim);
    } finally { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); await exited; }
  });
  await t.test("grant expiry during an authority lock wait cannot commit uploaded confirmation", async () => {
    const claim = await submit(), bytes = Buffer.from("Authority wait beyond grant TTL."), before = await budget();
    let unlocked: Promise<void> = Promise.resolve();
    const delayingProvider = { maxBytes: provider.maxBytes, read: provider.read.bind(provider), remove: provider.remove.bind(provider), async put(...args: Parameters<typeof provider.put>) {
      const result = await provider.put(...args), blocker = await db.adminPool.connect();
      await blocker.query("BEGIN"); await blocker.query("SELECT id FROM automatecli.accounts WHERE id=$1 FOR UPDATE", [fixture.alice]);
      unlocked = new Promise<void>((resolve, reject) => { setTimeout(() => { void blocker.query("COMMIT").then(() => { blocker.release(); resolve(); }, error => { blocker.release(); reject(error); }); }, 1100); });
      return result;
    } };
    const short = new ArtifactCoordinator(service, delayingProvider, { grantTtlSeconds: 1 }), grant = await short.issueUpload(claim, request(bytes));
    try { await assert.rejects(short.upload(grant.credential, body(bytes)), denied("grant_stale")); } finally { await unlocked; }
    assert.equal(await count(grant.id), 0); assert.equal((await db.adminPool.query("SELECT count(*)::int AS count FROM automatecli.artifacts WHERE id=$1", [grant.artifactId])).rows[0].count, 0);
    await short.reconcileExpiredUpload(grant.id, { confirmedStopped: true }); assert.deepEqual(await budget(), before); await finish(claim);
  });
  await t.test("composite confirmation keys reject a different execution and mismatched same-workspace artifact run", async () => {
    const old = await submit(), bytes = Buffer.from("Exact transfer scope."), grant = await coordinator.issueUpload(old, request(bytes)), row = await transfer(grant.id);
    // Historical fixture metadata deliberately has no provider confirmation.
    await db.adminPool.query("INSERT INTO automatecli.artifacts(tenant_id,workspace_id,project_id,run_id,id,object_key,sha256,bytes,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'complete')", [row.tenant_id, row.workspace_id, row.project_id, row.run_id, row.artifact_id, row.object_key, row.sha256, row.bytes]);
    await finish(old); const current = await submit();
    const values = [row.artifact_id, row.id, row.tenant_id, row.workspace_id, current.job.scope.projectId, current.job.scope.runId, current.jobId, current.attemptId, current.lease.runnerId, current.lease.id, current.lease.fencingToken, row.object_key, row.sha256, row.bytes, row.role, row.media_type];
    const sql = "INSERT INTO automatecli.artifact_confirmations(artifact_id,transfer_id,tenant_id,workspace_id,project_id,run_id,job_id,attempt_id,runner_id,lease_id,fencing_token,object_key,sha256,bytes,role,media_type) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)";
    await assert.rejects(service.query(sql, values), error => (error as { code?: string }).code === "23503");
    const newGrant = await coordinator.issueUpload(current, request(bytes)), newer = await transfer(newGrant.id);
    // All transfer/job/attempt values match here; only legacy artifact run differs.
    await db.adminPool.query("INSERT INTO automatecli.artifacts(tenant_id,workspace_id,project_id,run_id,id,object_key,sha256,bytes,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'complete')", [newer.tenant_id, newer.workspace_id, newer.project_id, old.job.scope.runId, newer.artifact_id, newer.object_key, newer.sha256, newer.bytes]);
    await assert.rejects(service.query(sql, [newer.artifact_id, newer.id, newer.tenant_id, newer.workspace_id, newer.project_id, newer.run_id, newer.job_id, newer.attempt_id, newer.runner_id, newer.lease_id, newer.fencing_token, newer.object_key, newer.sha256, newer.bytes, newer.role, newer.media_type]), error => (error as { code?: string }).code === "23503");
    assert.equal(await count(newGrant.id), 0); assert.equal((await coordinator.resolveCompleted(current)).length, 0); await finish(current);
  });
  await t.test("concurrent upload grants reserve one bounded artifact slot and return quota after verified orphan cleanup", async () => {
    const template = fixture.templates.a, original = structuredClone(template);
    template.job.settings.limits.maxArtifacts = 1; template.job.settingsDigest = protocolDigest(template.job.settings); template.authority.jobDigest = protocolDigest(template.job);
    await db.adminPool.query("UPDATE automatecli.project_execution_templates SET job_json=$2,authority_json=$3,revision=revision+1 WHERE project_id=$1", [fixture.projectA, JSON.stringify(template.job), JSON.stringify(template.authority)]);
    try {
      const claim = await submit(), bytes = Buffer.from("One reserved slot."), before = await budget();
      const grants = await Promise.allSettled([coordinator.issueUpload(claim, request(bytes)), coordinator.issueUpload(claim, request(bytes))]);
      assert.equal(grants.filter(result => result.status === "fulfilled").length, 1); assert.ok(grants.some(result => result.status === "rejected" && result.reason instanceof ArtifactError && result.reason.code === "capacity_exceeded"));
      const grant = grants.find((result): result is PromiseFulfilledResult<Awaited<ReturnType<typeof coordinator.issueUpload>>> => result.status === "fulfilled")!.value;
      const reserved = await budget(); assert.equal(Number(reserved.reserved_bytes), Number(before.reserved_bytes) + bytes.length); assert.equal(reserved.reserved_files, before.reserved_files + 1);
      await finish(claim); await db.adminPool.query("UPDATE automatecli.artifact_transfers SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [grant.id]);
      await coordinator.reconcileExpiredUpload(grant.id, { confirmedStopped: true }); assert.deepEqual(await budget(), before);
    } finally { Object.assign(template, original); await db.adminPool.query("UPDATE automatecli.project_execution_templates SET job_json=$2,authority_json=$3,revision=revision+1 WHERE project_id=$1", [fixture.projectA, JSON.stringify(original.job), JSON.stringify(original.authority)]); }
  });
  await t.test("a cold local database and byte-store backup restores confirmed evidence under tenant authorization", async () => {
    const artifactBytes = Buffer.from("Exact synthetic diff\n");
    assert.ok(firstArtifact);
    const first = await scope("A", tx => tx.getArtifact(firstArtifact));
    const bundle = path.join(temporary, "bundle");
    const command = (name: string, args: string[], env: Record<string, string | undefined> = {}) => {
      const cli = process.env.AUTOMATECLI_TEST_BACKUP_BIN
        ? [path.join(path.resolve(process.env.AUTOMATECLI_TEST_BACKUP_BIN), `${name}.mjs`)]
        : ["--import", "tsx", fileURLToPath(new URL(name === "backup"
          ? "../server/hosted/backup-cli.ts" : "../server/persistence/postgres/workspace-deletions-cli.ts", import.meta.url))];
      return exec(process.execPath, [...cli, ...args], { windowsHide: true, timeout: 60_000, env: { ...process.env, ...env } });
    };
    const create = [db.databaseDir, storage, bundle, "--services-stopped"];
    await assert.rejects(command("backup", ["create", ...create]), /backup_failure/);
    await assert.rejects(lstat(bundle), { code: "ENOENT" });
    await db.stop();
    const created = JSON.parse((await command("backup", ["create", ...create])).stdout);
    assert.equal(created.postgresMajor, "18");
    assert.ok(created.files > 0);
    assert.deepEqual(JSON.parse((await command("backup", ["verify", bundle])).stdout), created);
    await assert.rejects(command("backup", ["create", ...create]), /backup_failure/);
    const restoredRoot = await mkdtemp(path.join(temporaryRoot, "automatecli-postgres-test-"));
    await rmdir(restoredRoot);
    t.after(async () => {
      const resolved = await realpath(restoredRoot).catch(error => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      });
      if (!resolved) return;
      assert.equal(path.dirname(resolved), temporaryRoot);
      assert.match(path.basename(resolved), /^automatecli-postgres-test-/);
      await rm(resolved, { recursive: true, force: true });
    });
    const backedUpArtifact = path.join(bundle, "artifacts", first.objectKey.slice(5));
    await writeFile(backedUpArtifact, Buffer.alloc(artifactBytes.length, 1));
    await assert.rejects(command("backup", ["restore", bundle, restoredRoot]), /backup_failure/);
    await assert.rejects(lstat(restoredRoot), { code: "ENOENT" });
    await writeFile(backedUpArtifact, artifactBytes);
    assert.deepEqual(JSON.parse((await command("backup", ["restore", bundle, restoredRoot])).stdout), created);
    const copiedStorage = path.join(restoredRoot, "artifacts");
    const restored = await startTestPostgres({ databaseDir: path.join(restoredRoot, "cluster"), connectionString: db.connectionString });
    const restoredPort = Number(new URL(restored.connectionString).port);
    const artifactPool = new Pool({ ...service.options, port: restoredPort, password: service.options.password });
    const applicationPool = new Pool({ ...app.options, port: restoredPort, password: app.options.password });
    try {
      assert.notEqual(restored.databaseDir, db.databaseDir);
      assert.equal((await migrateHostedDatabase(restored.adminPool)).applied, false);
      await new PostgresPersistence(applicationPool).assertApplicationRole();
      const recovered = new ArtifactCoordinator(artifactPool, new LocalPrivateArtifactProvider(copiedStorage));
      await assert.rejects(recovered.issueDownload(fixture.principals.bob, fixture.workspaceB, firstArtifact), denied("not_found"));
      const journalPath = path.join(temporary, "independent-journal");
      await mkdir(journalPath, { mode: 0o700 });
      await new DeletionJournal(journalPath).record({ workspaceId: fixture.workspaceB, tenantId: fixture.tenantB,
        requestedBy: fixture.bob, requestedAt: new Date().toISOString() });
      const env = { HOSTED_MIGRATION_DATABASE_URL: restored.connectionString, HOSTED_DELETION_JOURNAL_DIRECTORY: journalPath };
      const verifyRestored = ["verify-restored", restored.databaseDir, copiedStorage];
      await assert.rejects(command("backup", verifyRestored, env), /backup_failure/);
      assert.deepEqual(JSON.parse((await command("workspace-deletions", ["replay-journal"], env)).stdout), { replayed: 1 });
      await assert.rejects(command("backup", ["verify-restored", path.join(restoredRoot, "cluster"), copiedStorage], env), /backup_failure/);
      const recoveredFile = path.join(copiedStorage, first.objectKey.slice(5));
      await writeFile(recoveredFile, Buffer.alloc(artifactBytes.length, 2));
      try { await assert.rejects(command("backup", verifyRestored, env), /backup_failure/); }
      finally { await writeFile(recoveredFile, artifactBytes); }
      const verified = JSON.parse((await command("backup", verifyRestored, env)).stdout);
      assert.ok(verified.confirmedArtifacts > 0);
      assert.ok(verified.unconfirmedMetadata > 0);
      await assert.rejects(recovered.issueDownload(fixture.principals.bob, fixture.workspaceB, firstArtifact), denied("access_denied"));
      const grant = await recovered.issueDownload(fixture.principals.alice, fixture.workspaceA, firstArtifact);
      const opened = await recovered.download(fixture.principals.alice, fixture.workspaceA, firstArtifact, grant.credential);
      assert.deepEqual(Buffer.from(opened), artifactBytes);
    } finally {
      await Promise.all([artifactPool.end(), applicationPool.end()]);
      await restored.close();
    }
  });
  t.diagnostic(`PostgreSQL ${db.version}; private byte fixtures stayed on local disk, used no model, and retained no service processes.`);
});
