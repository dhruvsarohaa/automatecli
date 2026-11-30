import test from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { cp, copyFile, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { request as proxyRequest } from "node:http";
import { createServer as createTlsServer } from "node:https";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { startTestPostgres } from "./helpers/postgres";
import { seedHostedJobs } from "./fixtures/hosted-jobs";
import { PostgresPersistence } from "../server/persistence/postgres";
import { PostgresDispatcher } from "../server/dispatch";
import { ArtifactCoordinator, LocalPrivateArtifactProvider } from "../server/hosted/artifacts";
import { protocolDigest, type JobEnvelope } from "../server/protocol";
import { createLoopbackCertificate, nativeTransport } from "./helpers/loopback-tls";
import { readZipEntries } from "./helpers/zip";
import { DeletionJournal } from "../server/persistence/postgres/deletion-journal";
import { HOSTED_MIGRATIONS, HOSTED_SCHEMA_VERSION } from "../server/persistence/postgres/migrate";

const exec = promisify(execFile);
const events = (lines: string) => lines.split(/\r?\n/).filter(line => line.startsWith("{")).map(line => JSON.parse(line));

async function freePort(): Promise<number> {
  const listener = createServer();
  await new Promise<void>((resolve, reject) => listener.once("error", reject).listen(0, "127.0.0.1", resolve));
  const address = listener.address();
  await new Promise<void>((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  assert.ok(address && typeof address !== "string");
  return address.port;
}

async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolve, reject) => { child.once("exit", () => resolve()); child.once("error", reject); });
  child.kill();
  await exited;
}

test("compiled hosted services run from isolated production dependencies", { timeout: 300_000 }, async t => {
  const npmCli = process.env.npm_execpath;
  assert.ok(npmCli, "Run via npm run test:hosted:production.");
  const temp = await realpath(tmpdir());
  const folder = await mkdtemp(path.join(temp, "automatecli-hosted-production-"));
  t.after(async () => {
    const resolved = await realpath(folder);
    assert.equal(path.dirname(resolved), temp);
    assert.match(path.basename(resolved), /^automatecli-hosted-production-/);
    await rm(resolved, { recursive: true, force: true });
  });
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_OPTIONS: "", NODE_PATH: "", NODE_ENV: "production" };
  const run = (args: string[], more: Record<string, string | undefined> = {}, timeout = 15_000) => exec(process.execPath, args, { cwd: folder, env: { ...env, ...more }, timeout, windowsHide: true });
  await Promise.all([copyFile("package.json", path.join(folder, "package.json")), copyFile("package-lock.json", path.join(folder, "package-lock.json")),
    cp(".hosted-build", path.join(folder, ".hosted-build"), { recursive: true })]);
  await run([npmCli, "ci", "--omit=dev", "--omit=optional", "--ignore-scripts", "--no-audit", "--no-fund", ...(process.env.HOSTED_TEST_OFFLINE === "1" ? ["--offline"] : [])], {}, 180_000);
  await assert.rejects(run(["--input-type=module", "-e", "import 'tsx'"]), /ERR_MODULE_NOT_FOUND/);
  const db = await startTestPostgres();
  let child: ChildProcess | undefined;
  let tls: ReturnType<typeof createTlsServer> | undefined;
  try {
    const migrationEnv = { HOSTED_MIGRATION_DATABASE_URL: db.connectionString };
    const migrationDirectory = path.join(folder, ".hosted-build");
    const apply = async () => JSON.parse((await run([".hosted-build/migrate.mjs"], migrationEnv)).stdout);
    const history = async () => (await db.adminPool.query("SELECT version,checksum,applied_at FROM public.automatecli_migrations ORDER BY version")).rows;
    const deviceAuthorization = async () => (await db.adminPool.query(
      "SELECT pg_get_functiondef('automatecli.authorize_runner_dispatch(uuid,uuid,text,integer)'::regprocedure) AS definition",
    )).rows[0].definition;
    const prior = HOSTED_MIGRATIONS.filter(migration => migration.version < 17);
    const setup = await db.adminPool.connect();
    try {
      await setup.query("BEGIN");
      await setup.query("CREATE TABLE public.automatecli_migrations(version integer PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT clock_timestamp())");
      for (const migration of prior) {
        const sql = await readFile(path.join(migrationDirectory, migration.file), "utf8");
        await setup.query(sql);
        await setup.query("INSERT INTO public.automatecli_migrations(version,checksum) VALUES($1,$2)", [migration.version, createHash("sha256").update(sql).digest("hex")]);
      }
      await setup.query("COMMIT");
    } catch (error) {
      await setup.query("ROLLBACK").catch(() => {});
      throw error;
    } finally { setup.release(); }
    const fixture = await seedHostedJobs(db);
    const before = await history();
    assert.equal(before.at(-1)?.version, 16);
    const previousAuthorization = await deviceAuthorization();
    const presenceMigration = path.join(migrationDirectory, "017_runner_presence_after_deletion.sql");
    const migrationSql = await readFile(presenceMigration, "utf8");
    await writeFile(presenceMigration, `${migrationSql}\nSELECT 1/0;\n`);
    try {
      await assert.rejects(apply(), /migration failed/);
      assert.deepEqual(await history(), before);
      assert.equal(await deviceAuthorization(), previousAuthorization);
    } finally { await writeFile(presenceMigration, migrationSql); }
    assert.equal((await apply()).applied, true);
    assert.equal((await apply()).applied, false);
    const after = await history();
    assert.deepEqual(after.slice(0, before.length), before);
    assert.equal(after.at(-1)?.version, HOSTED_SCHEMA_VERSION);
    assert.notEqual(await deviceAuthorization(), previousAuthorization);
    const journalPath = path.join(folder, "independent-deletions");
    await mkdir(journalPath, { mode: 0o700 });
    const journal = new DeletionJournal(journalPath);
    await journal.record({ workspaceId: randomUUID(), tenantId: fixture.tenantA, requestedBy: fixture.alice, requestedAt: new Date().toISOString() });
    const app = await db.createRolePool("production_smoke_app");
    const worker = await db.createRolePool("production_smoke_worker", "automatecli_worker");
    const runner = await db.createRolePool("production_smoke_runner", "automatecli_runner");
    const artifacts = await db.createRolePool("production_smoke_artifacts", "automatecli_artifacts");
    const storage = path.join(folder, "private-artifacts");
    const roleUrl = (pool: typeof app) => {
      const url = new URL(db.connectionString);
      assert.ok(pool.options.user && typeof pool.options.password === "string");
      url.username = pool.options.user;
      url.password = pool.options.password;
      return url.href;
    };
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const { key, cert, certPath } = await createLoopbackCertificate(folder);
    const principals = new Map(Object.entries(fixture.principals));
    let identityAvailable = true;
    tls = createTlsServer({ key, cert }, async (req, res) => {
      if (req.method === "POST" && req.url === "/introspect") {
        if (!identityAvailable) { req.resume(); res.writeHead(503).end(); return; }
        const parts: Buffer[] = [];
        for await (const chunk of req) parts.push(chunk);
        const token = new URLSearchParams(Buffer.concat(parts).toString()).get("token");
        const principal = token && principals.get(token);
        const authorized = req.headers.authorization === `Basic ${Buffer.from("fixture-client:fixture-secret").toString("base64")}`;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(authorized && principal ? { active: true, aud: "automatecli", sub: principal.subject,
          sid: principal.sessionId, iss: principal.issuer, exp: Math.floor(Date.parse(principal.expiresAt) / 1000) } : { active: false }));
        return;
      }
      const upstream = proxyRequest({ hostname: "127.0.0.1", port, method: req.method, path: req.url, headers: req.headers }, response => {
        res.writeHead(response.statusCode ?? 502, response.headers);
        response.pipe(res);
      });
      upstream.on("error", () => { res.writeHead(502).end(); });
      req.pipe(upstream);
    });
    const listener = tls;
    await new Promise<void>((resolve, reject) => listener.once("error", reject).listen(0, "127.0.0.1", resolve));
    const address = listener.address();
    assert.ok(address && typeof address !== "string");
    const publicOrigin = `https://127.0.0.1:${address.port}`;
    const apiEnv = { HOSTED_HOST: "127.0.0.1", HOSTED_PORT: String(port), HOSTED_PUBLIC_ORIGIN: publicOrigin, NODE_EXTRA_CA_CERTS: certPath,
      HOSTED_INTROSPECTION_ENDPOINT: `${publicOrigin}/introspect`, HOSTED_IDENTITY_ISSUER: fixture.principals.alice.issuer,
      HOSTED_IDENTITY_AUDIENCE: "automatecli", HOSTED_IDENTITY_CLIENT_ID: "fixture-client", HOSTED_IDENTITY_CLIENT_SECRET: "fixture-secret",
      HOSTED_RUNNER_DATABASE_URL: roleUrl(runner), HOSTED_RUNNER_DISPATCH_DATABASE_URL: roleUrl(worker),
      HOSTED_RUNNER_ARTIFACT_DATABASE_URL: roleUrl(artifacts), HOSTED_RUNNER_ARTIFACT_DIRECTORY: storage,
      HOSTED_DELETION_JOURNAL_DIRECTORY: journalPath };
    await assert.rejects(run([".hosted-build/api.mjs"], { ...apiEnv, HOSTED_DATABASE_URL: db.connectionString }), /startup refused/);
    await assert.rejects(run([".hosted-build/api.mjs"], { ...apiEnv, HOSTED_DATABASE_URL: roleUrl(app) }), /startup refused/);
    assert.deepEqual(JSON.parse((await run([".hosted-build/workspace-deletions.mjs", "replay-journal"],
      { ...migrationEnv, HOSTED_DELETION_JOURNAL_DIRECTORY: journalPath })).stdout), { replayed: 1 });
    child = spawn(process.execPath, [".hosted-build/api.mjs"], { cwd: folder, env: { ...env, ...apiEnv, HOSTED_DATABASE_URL: roleUrl(app) }, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let logs = "";
    child.stdout!.on("data", value => { logs = (logs + value).slice(-8_192); });
    child.stderr!.on("data", value => { logs = (logs + value).slice(-8_192); });
    for (let retry = 0; !logs.includes("foundation listening."); retry++) {
      assert.ok(retry < 100 && child.exitCode === null, `Hosted API failed to start: ${logs}`);
      await delay(100);
    }
    for (const endpoint of ["/healthz/live", "/healthz/ready"]) {
      const response = await fetch(origin + endpoint, { signal: AbortSignal.timeout(8_000) });
      assert.equal(response.status, 200);
      assert.equal(await response.text(), "ok\n");
    }
    const { checkExposure } = await import("../scripts/check-public-exposure.mjs");
    assert.deepEqual((await checkExposure(origin, { allowLoopbackHttp: true })).filter((result: { ok: boolean }) => !result.ok), [], "the compiled API passes the public exposure checks");
    const shell = await fetch(`${origin}/console/`);
    assert.equal(shell.status, 200);
    assert.match(shell.headers.get("content-security-policy") ?? "", /^default-src 'none'; script-src 'self';/);
    const assets = [...(await shell.text()).matchAll(/\/console\/assets\/[A-Za-z0-9_-]+\.(?:js|css)/g)].map(match => match[0]);
    assert.equal(assets.length, 3, "the shell links the script, fonts and stylesheet");
    for (const asset of assets) assert.equal((await fetch(origin + asset)).status, 200, asset);
    assert.deepEqual(await (await fetch(`${origin}/console/config.json`)).json(), { mode: "token" });
    const unauthorized = await fetch(`${origin}/hosted/v1/workspaces/${fixture.workspaceA}/projects?private=redaction-canary`);
    assert.equal(unauthorized.status, 401);
    await unauthorized.text();

    const { job, authority } = fixture.templates.a;
    const { digest: _digest, ...policy } = job.policy;
    const sharingPolicy = { ...policy, sourceSharing: "approved-source" as const };
    const sharingJob: JobEnvelope = { ...job, policy: { ...sharingPolicy, digest: protocolDigest(sharingPolicy) } };
    await db.adminPool.query("UPDATE automatecli.project_execution_templates SET job_json=$2,authority_json=$3,revision=revision+1 WHERE project_id=$1",
      [fixture.projectA, sharingJob, { ...authority, jobDigest: protocolDigest(sharingJob) }]);
    const repository = new PostgresPersistence(app);
    const admitted = await repository.transaction(fixture.principals.alice, fixture.workspaceA,
      tx => tx.submitJob({ runId: fixture.runA, expectedRunRevision: 0, idempotencyKey: fixture.runA, executionMode: "local", deadlineSeconds: 300 }));
    await db.adminPool.query("UPDATE automatecli.jobs SET updated_at=now()-interval '2 minutes' WHERE id=$1", [admitted.job.id]);
    const maintenanceEnv = { HOSTED_WORKER_DATABASE_URL: roleUrl(worker) };
    const waiting = await run([".hosted-build/maintenance.mjs", "--once"], maintenanceEnv);
    const [health] = events(waiting.stdout);
    assert.deepEqual(Object.keys(health).sort(), ["event", "level", "oldestQueuedMs", "queued", "reconciliationRequired", "timestamp"]);
    assert.equal(health.event, "queue_health");
    assert.equal(health.queued, 1);
    assert.ok(health.oldestQueuedMs >= 120_000);
    assert.equal(health.reconciliationRequired, 0);
    assert.deepEqual(events(waiting.stderr).map(({ event, count, durationMs, level }) => ({ event, count, durationMs, level })),
      [{ event: "queue_delay", count: 1, durationMs: health.oldestQueuedMs, level: "warn" }]);
    const claim = (await new PostgresDispatcher(worker).claim(fixture.workerId))!;
    assert.equal(claim.jobId, admitted.job.id);

    const coordinator = new ArtifactCoordinator(artifacts, new LocalPrivateArtifactProvider(storage));
    const bytes = Buffer.from("synthetic production download fixture\n");
    const upload = await coordinator.issueUpload(claim, { idempotencyKey: randomUUID(), role: "diff", mediaType: "text/plain",
      sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length });
    await coordinator.upload(upload.credential, (async function* () { yield bytes; })());
    const pathFor = (workspace: string) => `${publicOrigin}/hosted/v1/workspaces/${workspace}/artifacts/${upload.artifactId}`;
    const connect = nativeTransport(cert);
    const directory = await connect(`${publicOrigin}/hosted/v1/workspaces`, {
      headers: { authorization: "Bearer alice" }, signal: AbortSignal.timeout(8_000),
    });
    assert.equal(directory.status, 200);
    assert.deepEqual(await directory.json(), { workspaces: [{ id: fixture.workspaceA, name: "Workspace A", role: "owner" }], nextCursor: null });
    const invalid = await connect(`${publicOrigin}/hosted/v1/workspaces`, {
      headers: { authorization: "Bearer invalid-identity-canary" }, signal: AbortSignal.timeout(8_000),
    });
    assert.equal(invalid.status, 401);
    await invalid.text();
    const archived = await connect(`${publicOrigin}/hosted/v1/workspaces/${fixture.workspaceA}/export-archive`, {
      headers: { authorization: "Bearer alice" }, signal: AbortSignal.timeout(8_000),
    });
    assert.equal(archived.status, 200);
    assert.equal(archived.headers.get("content-type"), "application/zip");
    const archiveFiles = readZipEntries(Buffer.from(await archived.arrayBuffer()));
    assert.deepEqual(archiveFiles.get(`artifacts/${upload.artifactId}`), bytes);
    const issue = (workspace: string, bearer: string) => connect(`${pathFor(workspace)}/download-grants`, {
      method: "POST", headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" }, body: "{}", signal: AbortSignal.timeout(8_000),
    });
    const download = (bearer: string, credential: string) => connect(`${pathFor(fixture.workspaceA)}/download`, {
      headers: { authorization: `Bearer ${bearer}`, "x-artifact-grant": credential }, signal: AbortSignal.timeout(8_000),
    });
    assert.equal((await issue(fixture.workspaceB, "bob")).status, 404);
    const issued = await issue(fixture.workspaceA, "alice");
    assert.equal(issued.status, 201);
    const { credential } = await issued.json();
    assert.equal((await download("viewer", credential)).status, 403);
    const downloaded = await download("alice", credential);
    assert.equal(downloaded.status, 200);
    assert.match(downloaded.headers.get("cache-control") ?? "", /private, no-store/);
    assert.equal(downloaded.headers.get("content-disposition"), `attachment; filename="${upload.artifactId}"`);
    assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), bytes);
    assert.equal((await download("alice", credential)).status, 403);
    assert.ok(!logs.includes(credential) && !logs.includes(bytes.toString().trim()));

    await db.adminPool.query("UPDATE automatecli.job_attempts SET issued_at=now()-interval '2 minutes',expires_at=now()-interval '1 minute' WHERE id=$1", [claim.attemptId]);
    const maintenance = await run([".hosted-build/maintenance.mjs", "--once"], maintenanceEnv);
    assert.deepEqual(JSON.parse(maintenance.stderr).count, 1);
    assert.match(maintenance.stderr, /"event":"jobs_need_attention"/);
    const [reconciliationHealth] = events(maintenance.stdout);
    assert.equal(reconciliationHealth.event, "queue_health");
    assert.equal(reconciliationHealth.queued, 0);
    assert.equal(reconciliationHealth.oldestQueuedMs, 0);
    assert.equal(reconciliationHealth.reconciliationRequired, 1);
    const { timestamp: _timestamp, ...budget } = events(maintenance.stdout).find(event => event.event === "budget_health");
    assert.deepEqual(budget, { event: "budget_health", level: "info", paidEnabled: false, capMicrounits: "0", exposureMicrounits: "0",
      settledMicrounits: "0", pendingMicrounits: "0", globalOverCap: false, tenantsOverCap: "0",
      unresolvedPlatformOperations: "0", unresolvedNeedsReconciliation: "0", operationOverruns: "0" });
    assert.equal((await db.adminPool.query("SELECT queue_status FROM automatecli.jobs WHERE id=$1", [claim.jobId])).rows[0].queue_status, "reconciliation_required");
    const fetchSupport = () => connect(`${publicOrigin}/hosted/v1/workspaces/${fixture.workspaceA}/jobs/${claim.jobId}/support`, {
      headers: { authorization: "Bearer alice" }, signal: AbortSignal.timeout(8_000),
    });
    const beforeOutage = await fetchSupport();
    assert.equal(beforeOutage.status, 200);
    assert.equal(beforeOutage.headers.get("content-disposition"), `attachment; filename="automatecli-support-${claim.jobId}.json"`);
    const support = await beforeOutage.json();
    assert.equal(support.queueStatus, "reconciliation_required");
    assert.equal(support.runId, fixture.runA);
    identityAvailable = false;
    try {
      const duringOutage = await fetchSupport();
      assert.equal(duringOutage.status, 503);
      assert.equal(duringOutage.headers.get("content-disposition"), null);
      assert.deepEqual(await duringOutage.json(), { error: "identity_unavailable" });
    } finally { identityAvailable = true; }
    const afterOutage = await fetchSupport();
    assert.equal(afterOutage.status, 200);
    assert.deepEqual(await afterOutage.json(), support);
    await assert.rejects(run([".hosted-build/maintenance.mjs", "--once"], { HOSTED_WORKER_DATABASE_URL: roleUrl(app) }), /maintenance_failure/);
    const reconciliable = (await db.adminPool.query("SELECT revision FROM automatecli.jobs WHERE id=$1", [claim.jobId])).rows[0];
    await new PostgresDispatcher(worker).reconcile(claim.jobId, { expectedRevision: Number(reconciliable.revision), decision: "abort",
      confirmedStopped: true, effectsSafe: true, reason: "Synthetic production smoke worker confirmed stopped." });
    await db.adminPool.query("UPDATE automatecli.job_attempts SET finished_at=clock_timestamp()-interval '31 days' WHERE id=$1", [claim.attemptId]);
    await db.adminPool.query("UPDATE automatecli.artifact_confirmations SET confirmed_at=clock_timestamp()-interval '31 days' WHERE artifact_id=$1", [upload.artifactId]);
    const retention = await run([".hosted-build/maintenance.mjs", "--once"], {
      HOSTED_WORKER_DATABASE_URL: roleUrl(worker), HOSTED_ARTIFACT_RETENTION: "1",
      HOSTED_RUNNER_ARTIFACT_DATABASE_URL: roleUrl(artifacts), HOSTED_RUNNER_ARTIFACT_DIRECTORY: storage,
    });
    const [expiredEvent, recoveredHealth] = events(retention.stdout);
    assert.equal(expiredEvent.event, "artifacts_expired");
    assert.equal(expiredEvent.count, 1);
    assert.equal(recoveredHealth.event, "queue_health");
    assert.equal(recoveredHealth.reconciliationRequired, 0);
    assert.equal((await issue(fixture.workspaceA, "alice")).status, 410);
    const expired = await connect(pathFor(fixture.workspaceA), { headers: { authorization: "Bearer alice" } });
    assert.equal((await expired.json()).status, "expired");
    const managed = path.join(folder, "managed-backups"), coldCluster = path.join(folder, "cold-fixture"), coldStore = path.join(folder, "cold-objects");
    await Promise.all([mkdir(managed), mkdir(path.join(coldCluster, "global"), { recursive: true }), mkdir(coldStore)]);
    await writeFile(path.join(coldCluster, "PG_VERSION"), "18\n");
    await writeFile(path.join(coldCluster, "global", "pg_control"), "synthetic cold fixture");
    const cold = JSON.parse((await run([".hosted-build/backup.mjs", "create-managed", coldCluster, coldStore, managed, "--services-stopped"])).stdout);
    const bundle = path.join(managed, `backup-${cold.id}`), manifestPath = path.join(bundle, "manifest.json");
    const receiptPath = path.join(managed, `managed-${cold.id}.json`);
    const createdAt = new Date(Date.now() - 36 * 24 * 60 * 60 * 1000).toISOString();
    const manifest = JSON.stringify({ ...JSON.parse(await readFile(manifestPath, "utf8")), createdAt }) + "\n";
    await writeFile(manifestPath, manifest);
    await writeFile(receiptPath, JSON.stringify({ ...JSON.parse(await readFile(receiptPath, "utf8")),
      createdAt, manifestSha256: createHash("sha256").update(manifest).digest("hex") }));
    const backupRetention = await run([".hosted-build/maintenance.mjs", "--once"], {
      HOSTED_WORKER_DATABASE_URL: roleUrl(worker), HOSTED_BACKUP_RETENTION_DIRECTORY: managed,
    });
    const [expiredBackup] = events(backupRetention.stdout);
    assert.equal(expiredBackup.event, "backups_expired");
    assert.equal(expiredBackup.count, 1);
    await assert.rejects(stat(bundle), { code: "ENOENT" });
    await assert.rejects(stat(receiptPath), { code: "ENOENT" });
    const deleted = await connect(`${publicOrigin}/hosted/v1/workspaces/${fixture.workspaceA}/deletion`, {
      method: "POST", headers: { authorization: "Bearer alice", "content-type": "application/json" },
      body: JSON.stringify({ confirmation: "Workspace A" }), signal: AbortSignal.timeout(8_000),
    });
    assert.equal(deleted.status, 202);
    const receipt = await deleted.json();
    assert.deepEqual(JSON.parse(await readFile(path.join(journalPath, `${fixture.workspaceA}.json`), "utf8")), {
      workspaceId: fixture.workspaceA, tenantId: fixture.tenantA, requestedBy: fixture.alice, requestedAt: receipt.requestedAt,
    });
    await db.close();
    for (const [endpoint, code] of [["/healthz/live", 200], ["/healthz/ready", 503]] as const) {
      const response = await fetch(origin + endpoint, { signal: AbortSignal.timeout(8_000) });
      assert.equal(response.status, code);
      await response.text();
    }
    assert.match(logs, /"event":"api_response","status":401/);
    assert.doesNotMatch(logs, /redaction-canary|invalid-identity-canary|fixture-secret|production_smoke_app|\/introspect/);
    const measurements = events(logs).filter(event => event.event === "identity_verification");
    assert.deepEqual([...new Set(measurements.map(event => event.status))].sort(), [200, 401, 503]);
    for (const measurement of measurements) {
      assert.deepEqual(Object.keys(measurement).sort(), ["durationMs", "event", "level", "status", "timestamp"]);
      assert.ok(Number.isInteger(measurement.durationMs) && measurement.durationMs >= 0);
    }
  } finally {
    if (child) await stop(child);
    if (tls?.listening) {
      const listener = tls;
      await new Promise<void>((resolve, reject) => {
        listener.close(error => error ? reject(error) : resolve());
        listener.closeAllConnections();
      });
    }
    await db.close();
  }
});
