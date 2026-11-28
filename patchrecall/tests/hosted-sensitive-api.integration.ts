import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { HostedApi } from "../server/hosted/api";
import { AuthenticationError, type IdentityProvider } from "../server/hosted/auth";
import { PostgresPersistence, migrateHostedDatabase } from "../server/persistence/postgres";
import { PostgresSecretService } from "../server/hosted/secrets";
import { ArtifactCoordinator, LocalPrivateArtifactProvider } from "../server/hosted/artifacts";
import { ArtifactRetention } from "../server/hosted/artifacts/retention";
import { PostgresDispatcher, type DispatchClaim } from "../server/dispatch";
import { protocolDigest } from "../server/protocol";
import { seedHostedJobs } from "./fixtures/hosted-jobs";
import { TestEnvelopeKeyProvider } from "./fixtures/hosted-secret-keys";
import { startTestPostgres } from "./helpers/postgres";
import { readZipEntries } from "./helpers/zip";

test("sensitive HTTP services expose metadata and confirmed bytes under current tenant authority", { timeout: 120_000 }, async t => {
  const database = await startTestPostgres(), keys = new TestEnvelopeKeyProvider();
  const temporaryRoot = await realpath(tmpdir()), directory = await mkdtemp(path.join(temporaryRoot, "automatecli-sensitive-http-"));
  let server: Server | undefined;
  try {
    await migrateHostedDatabase(database.adminPool);
    const fixture = await seedHostedJobs(database);
    const appPool = await database.createRolePool("sensitive_http_app"), secretPool = await database.createRolePool("sensitive_http_secrets", "automatecli_secrets"), artifactPool = await database.createRolePool("sensitive_http_artifacts", "automatecli_artifacts"), workerPool = await database.createRolePool("sensitive_http_worker", "automatecli_worker");
    const provider = new LocalPrivateArtifactProvider(directory);
    const read = provider.read.bind(provider);
    let beforeRead: (() => Promise<void>) | undefined;
    provider.read = async (receipt, signal) => { await beforeRead?.(); return read(receipt, signal); };
    const persistence = new PostgresPersistence(appPool), secrets = new PostgresSecretService(secretPool, keys), artifacts = new ArtifactCoordinator(artifactPool, provider);
    await persistence.assertApplicationRole(); await secrets.assertServiceRole(); await artifacts.assertServiceRole();
    const identity: IdentityProvider = { async verify(token) { if (token === "alice") return fixture.principals.alice; if (token === "bob") return fixture.principals.bob; if (token === "viewer") return fixture.principals.viewer; throw new AuthenticationError(); } };
    let api: HostedApi;
    server = createServer((req, res) => { void api.handle(req, res); });
    await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve));
    const address = server.address(); assert.ok(address && typeof address !== "string");
    const origin = `http://127.0.0.1:${address.port}`;
    api = new HostedApi(persistence, identity, origin, { secrets, artifacts });
    async function request(suffix: string, options: { token?: string | null; workspace?: string; method?: string; body?: unknown; grant?: string; headers?: Record<string, string> } = {}) {
      const token = options.token === undefined ? "alice" : options.token;
      const response = await fetch(`${origin}/hosted/v1/workspaces/${options.workspace ?? fixture.workspaceA}/${suffix}`, { method: options.method ?? "GET", headers: { ...(token === null ? {} : { authorization: `Bearer ${token}` }), ...(options.body === undefined ? {} : { "content-type": "application/json" }), ...(options.grant ? { "x-artifact-grant": options.grant } : {}), ...options.headers }, ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }) });
      const bytes = new Uint8Array(await response.arrayBuffer()), text = Buffer.from(bytes).toString("utf8");
      return { status: response.status, text, bytes, data: response.headers.get("content-type")?.startsWith("application/json") ? JSON.parse(text) : undefined, headers: response.headers };
    }
    const canary = "synthetic-secret-canary-http-no-real-credential", rotatedCanary = "synthetic-secret-rotated-http";
    await t.test("API startup refuses sensitive column grants and private-service credentials", async () => {
      await assert.rejects(new PostgresPersistence(secretPool).assertApplicationRole());
      await assert.rejects(new PostgresPersistence(artifactPool).assertApplicationRole());
      await database.adminPool.query("GRANT SELECT(ciphertext) ON automatecli.secret_versions TO sensitive_http_app");
      try { await assert.rejects(persistence.assertApplicationRole()); } finally { await database.adminPool.query("REVOKE SELECT(ciphertext) ON automatecli.secret_versions FROM sensitive_http_app"); }
      await database.adminPool.query("GRANT UPDATE(token_sha256) ON automatecli.artifact_transfers TO sensitive_http_app");
      try { await assert.rejects(persistence.assertApplicationRole()); } finally { await database.adminPool.query("REVOKE UPDATE(token_sha256) ON automatecli.artifact_transfers FROM sensitive_http_app"); }
      await database.adminPool.query("GRANT INSERT(token_sha256) ON automatecli.artifact_transfers TO sensitive_http_app");
      try { await assert.rejects(persistence.assertApplicationRole()); } finally { await database.adminPool.query("REVOKE INSERT(token_sha256) ON automatecli.artifact_transfers FROM sensitive_http_app"); }
      await database.adminPool.query("ALTER TABLE automatecli.secrets NO FORCE ROW LEVEL SECURITY");
      try { await assert.rejects(persistence.assertApplicationRole()); } finally { await database.adminPool.query("ALTER TABLE automatecli.secrets FORCE ROW LEVEL SECURITY"); }
      await persistence.assertApplicationRole();
    });
    let secretId: string;
    await t.test("secret create/read/list/export never return values, keys or ciphertext", async () => {
      const created = await request("secrets", { method: "POST", body: { projectId: fixture.projectA, name: "API key", purpose: "model", value: canary } });
      assert.equal(created.status, 201); secretId = created.data.id; assert.equal(created.data.currentVersion, 1);
      for (const suffix of [`secrets/${secretId}`, "secrets", `secrets?projectId=${fixture.projectA}`, "export"]) {
        const value = await request(suffix); assert.equal(value.status, 200); assert.match(value.headers.get("cache-control")!, /no-store/);
        for (const privateField of [canary, "ciphertext", "wrappedKey", "plaintextKey", "provider_session_id"]) assert.ok(!value.text.includes(privateField));
      }
      assert.equal((await request(`secrets/${secretId}`, { token: "viewer" })).status, 200);
    });
    await t.test("secret route ownership, write roles and strict authority bounds are enforced", async () => {
      for (const suffix of ["secrets", `secrets/${secretId}`]) {
        assert.equal((await request(suffix, { token: null })).status, 401);
        assert.equal((await request(suffix, { token: "bob" })).status, 403);
        assert.equal((await request(suffix, { token: "bob", workspace: fixture.workspaceB })).status, suffix === "secrets" ? 200 : 404);
      }
      const body = { projectId: fixture.projectA, name: "denied", purpose: "model", value: canary };
      assert.equal((await request("secrets", { token: "viewer", method: "POST", body })).status, 403);
      assert.equal((await request("secrets", { method: "POST", body: { ...body, tenantId: fixture.tenantB } })).status, 400);
      assert.equal((await request("secrets", { token: "bob", workspace: fixture.workspaceB, method: "POST", body })).status, 404);
      assert.equal((await request(`secrets/${secretId}/resolve`, { method: "POST", body: {} })).status, 404);
    });
    await t.test("rotation CAS and revocation reject old resolution and cannot leak provider errors", async () => {
      const resolver = secrets.boundResolver(fixture.principals.alice, fixture.workspaceA, fixture.projectA, "model", [{ reference: "fixture-secret", secretId, version: 1 }]);
      assert.equal(await resolver.resolve("fixture-secret"), canary);
      const rotated = await request(`secrets/${secretId}/rotate`, { method: "POST", body: { expectedRevision: 0, value: rotatedCanary } });
      assert.equal(rotated.status, 200); assert.equal(rotated.data.currentVersion, 2); assert.ok(!rotated.text.includes(rotatedCanary));
      assert.equal((await request(`secrets/${secretId}/rotate`, { method: "POST", body: { expectedRevision: 0, value: "stale" } })).status, 409);
      await assert.rejects(resolver.resolve("fixture-secret"));
      const revoked = await request(`secrets/${secretId}/revoke`, { method: "POST", body: { expectedRevision: 1 } });
      assert.equal(revoked.status, 200); assert.ok(revoked.data.revokedAt);
      assert.equal((await request(`secrets/${secretId}/rotate`, { method: "POST", body: { expectedRevision: 2, value: "revoked" } })).status, 403);
      const exported = await request("export"); assert.ok(!exported.text.includes(canary) && !exported.text.includes(rotatedCanary));
    });
    let artifactId: string, objectKey: string, payload: Uint8Array, retainedClaim: DispatchClaim;
    const dispatcher = new PostgresDispatcher(workerPool, { resolveArtifacts: claim => artifacts.resolveCompleted(claim) });
    await t.test("only independently confirmed approved-source fixture bytes can be downloaded", async () => {
      const template = structuredClone(fixture.templates.a);
      template.job.policy.sourceSharing = "approved-source";
      template.job.policy.digest = protocolDigest({ version: 1, review: "required", sourceSharing: "approved-source", integrity: "required" });
      template.authority.jobDigest = protocolDigest(template.job);
      await database.adminPool.query("UPDATE automatecli.project_execution_templates SET job_json=$1,authority_json=$2,revision=revision+1 WHERE tenant_id=$3 AND workspace_id=$4 AND project_id=$5", [JSON.stringify(template.job), JSON.stringify(template.authority), fixture.tenantA, fixture.workspaceA, fixture.projectA]);
      const admission = await persistence.transaction(fixture.principals.alice, fixture.workspaceA, tx => tx.submitJob({ runId: fixture.runA, expectedRunRevision: 0, idempotencyKey: "sensitive-http-artifact", executionMode: "local" }));
      const claim = await dispatcher.claim(fixture.workerId); assert.ok(claim); assert.equal(claim.jobId, admission.job.id);
      retainedClaim = claim;
      payload = Buffer.from("Synthetic approved-source HTTP fixture bytes; no customer data.");
      const sha256 = createHash("sha256").update(payload).digest("hex");
      const grant = await artifacts.issueUpload(claim, { idempotencyKey: "http-fixture-output", sha256, bytes: payload.byteLength, role: "diagnostic", mediaType: "text/plain" });
      const descriptor = await artifacts.upload(grant.credential, (async function* () { yield payload; })()); artifactId = descriptor.id; objectKey = descriptor.objectKey;
      const metadata = await request(`artifacts/${artifactId}`); assert.equal(metadata.status, 200); assert.equal(metadata.data.objectKey, undefined);
      const download = await request(`artifacts/${artifactId}/download-grants`, { method: "POST", body: {} }); assert.equal(download.status, 201);
      const delivered = await request(`artifacts/${artifactId}/download`, { grant: download.data.credential }); assert.equal(delivered.status, 200); assert.deepEqual(delivered.bytes, new Uint8Array(payload));
      assert.equal((await request(`artifacts/${artifactId}/download`, { grant: download.data.credential })).status, 403);
      assert.equal(delivered.headers.get("content-type"), "application/octet-stream"); assert.match(delivered.headers.get("content-disposition")!, /attachment/); assert.match(delivered.headers.get("cache-control")!, /no-store/);
      const exported = await request("export"); assert.ok(!exported.text.includes(download.data.credential) && !exported.text.includes(descriptor.objectKey));
    });
    await t.test("owner archive includes checksum-verified bytes and omits private identifiers", async () => {
      const pendingId = randomUUID();
      await database.adminPool.query(`INSERT INTO automatecli.artifacts(tenant_id,workspace_id,project_id,run_id,id,object_key,sha256,bytes,status)
        VALUES($1,$2,$3,$4,$5,'fixture/pending',$6,1,'pending')`, [fixture.tenantA, fixture.workspaceA, fixture.projectA, fixture.runA, pendingId, "a".repeat(64)]);
      const archived = await request("export-archive");
      assert.equal(archived.status, 200);
      assert.equal(archived.headers.get("content-type"), "application/zip");
      assert.equal(archived.headers.get("content-disposition"), `attachment; filename="automatecli-workspace-${fixture.workspaceA}.zip"`);
      assert.match(archived.headers.get("cache-control")!, /no-store/);
      const entries = readZipEntries(Buffer.from(archived.bytes));
      const artifactPath = `artifacts/${artifactId}`;
      assert.deepEqual([...entries.keys()], ["manifest.json", "workspace.json", artifactPath]);
      assert.deepEqual(entries.get(artifactPath), Buffer.from(payload));
      const manifest = JSON.parse(entries.get("manifest.json")!.toString());
      assert.equal(manifest.workspaceId, fixture.workspaceA);
      for (const entry of [manifest.workspace, ...manifest.artifacts]) {
        const data = entries.get(entry.path)!;
        assert.equal(data.length, entry.bytes);
        assert.equal(createHash("sha256").update(data).digest("hex"), entry.sha256);
      }
      const metadata = JSON.parse(entries.get("workspace.json")!.toString());
      assert.equal(metadata.scope.workspaceId, fixture.workspaceA);
      assert.ok(metadata.artifacts.some((item: { id: string }) => item.id === artifactId));
      assert.equal(metadata.artifacts.find((item: { id: string }) => item.id === pendingId)?.status, "pending");
      await database.adminPool.query("UPDATE automatecli.artifacts SET status='complete' WHERE tenant_id=$1 AND workspace_id=$2 AND id=$3", [fixture.tenantA, fixture.workspaceA, pendingId]);
      try {
        const unconfirmed = await request("export-archive");
        assert.equal(unconfirmed.status, 409);
        assert.equal(unconfirmed.headers.get("content-disposition"), null);
      } finally {
        await database.adminPool.query("UPDATE automatecli.artifacts SET status='pending' WHERE tenant_id=$1 AND workspace_id=$2 AND id=$3", [fixture.tenantA, fixture.workspaceA, pendingId]);
      }
      assert.ok(!archived.text.includes(objectKey) && !archived.text.includes(canary) && !archived.text.includes(fixture.principals.alice.sessionId));
      for (const token of ["viewer", "bob"]) assert.equal((await request("export-archive", { token })).status, 403);
      const other = await request("export-archive", { token: "bob", workspace: fixture.workspaceB });
      assert.equal(other.status, 200);
      assert.deepEqual([...readZipEntries(Buffer.from(other.bytes)).keys()], ["manifest.json", "workspace.json"]);

      const artifactFile = path.join(directory, objectKey.slice(5));
      await writeFile(artifactFile, Buffer.alloc(payload.byteLength, 1));
      try {
        const corrupt = await request("export-archive");
        assert.equal(corrupt.status, 503);
        assert.equal(corrupt.headers.get("content-disposition"), null);
      } finally { await writeFile(artifactFile, payload); }
    });
    await t.test("an archive held during byte reading rechecks membership before release", async () => {
      const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
      beforeRead = async () => { started.resolve(); await release.promise; };
      const archived = request("export-archive");
      try {
        await Promise.race([started.promise, archived.then(result => { throw Error(`Archive returned ${result.status} before the controlled read.`); })]);
        assert.equal((await request("export-archive")).status, 429);
        await database.adminPool.query("UPDATE automatecli.memberships SET revoked_at=clock_timestamp() WHERE account_id=$1 AND workspace_id=$2", [fixture.alice, fixture.workspaceA]);
      } finally { beforeRead = undefined; release.resolve(); }
      try {
        const result = await archived;
        assert.equal(result.status, 403);
        assert.equal(result.headers.get("content-disposition"), null);
      } finally { await database.adminPool.query("UPDATE automatecli.memberships SET revoked_at=NULL WHERE account_id=$1 AND workspace_id=$2", [fixture.alice, fixture.workspaceA]); }
    });
    await t.test("byte grants cannot borrow another workspace or survive membership revocation", async () => {
      const issued = await request(`artifacts/${artifactId}/download-grants`, { method: "POST", body: {} }); assert.equal(issued.status, 201);
      assert.equal((await request(`artifacts/${artifactId}/download`, { token: "bob", grant: issued.data.credential })).status, 403);
      assert.equal((await request(`artifacts/${artifactId}/download`, { token: "bob", workspace: fixture.workspaceB, grant: issued.data.credential })).status, 403);
      assert.equal((await request(`artifacts/${randomUUID()}/download-grants`, { method: "POST", body: {} })).status, 404);
      await database.adminPool.query("UPDATE automatecli.memberships SET revoked_at=clock_timestamp() WHERE account_id=$1 AND workspace_id=$2", [fixture.alice, fixture.workspaceA]);
      assert.equal((await request(`artifacts/${artifactId}/download`, { grant: issued.data.credential })).status, 403);
      assert.equal((await request(`secrets/${secretId}`)).status, 403);
      await database.adminPool.query("UPDATE automatecli.memberships SET revoked_at=NULL WHERE account_id=$1 AND workspace_id=$2", [fixture.alice, fixture.workspaceA]);
    });
    await t.test("scheduled retention preserves metadata and releases storage only after a verified, retryable removal", async () => {
      const retention = new ArtifactRetention(artifactPool, provider), signal = new AbortController().signal;
      const budget = async () => (await database.adminPool.query("SELECT reserved_files,reserved_bytes FROM automatecli.artifact_storage_budget")).rows[0];
      const before = await budget();
      const grant = await request(`artifacts/${artifactId}/download-grants`, { method: "POST", body: {} });
      await database.adminPool.query("UPDATE automatecli.artifact_confirmations SET confirmed_at=clock_timestamp()-interval '31 days' WHERE artifact_id=$1", [artifactId]);
      assert.deepEqual(await retention.sweep(signal), { expired: 0, failed: 0 });
      const header = { protocolVersion: 1 as const, scope: retainedClaim.job.scope, runnerId: retainedClaim.lease.runnerId,
        leaseId: retainedClaim.lease.id, fencingToken: retainedClaim.lease.fencingToken, occurredAt: new Date().toISOString() };
      await dispatcher.appendEvent(retainedClaim, { ...header, dedupId: randomUUID(), sequence: 1, type: "started" });
      await dispatcher.appendEvent(retainedClaim, { ...header, dedupId: randomUUID(), sequence: 2, type: "failed", reason: "execution-failed" });
      assert.deepEqual(await retention.sweep(signal), { expired: 0, failed: 0 });
      await database.adminPool.query("UPDATE automatecli.job_attempts SET finished_at=clock_timestamp()-interval '31 days' WHERE id=$1", [retainedClaim.attemptId]);

      const wrongDirectory = path.join(directory, "wrong");
      await mkdir(wrongDirectory);
      const wrongStore = new ArtifactRetention(artifactPool, new LocalPrivateArtifactProvider(wrongDirectory));
      assert.deepEqual(await wrongStore.sweep(signal), { expired: 0, failed: 1 });
      assert.deepEqual(await readFile(path.join(directory, objectKey.slice(5))), Buffer.from(payload));
      assert.equal((await request(`artifacts/${artifactId}/download-grants`, { method: "POST", body: {} })).status, 410);
      assert.equal((await request(`artifacts/${artifactId}/download`, { grant: grant.data.credential })).status, 410);
      const remove = provider.remove.bind(provider);
      provider.remove = async key => { await remove(key); throw Error("Interrupted before expiration was recorded."); };
      try { assert.deepEqual(await retention.sweep(signal), { expired: 0, failed: 1 }); }
      finally { provider.remove = remove; }
      assert.deepEqual(await budget(), before);
      assert.equal((await request(`artifacts/${artifactId}`)).data.status, "expiring");
      assert.deepEqual(await wrongStore.sweep(signal), { expired: 0, failed: 1 });
      assert.deepEqual(await retention.sweep(signal), { expired: 1, failed: 0 });
      assert.deepEqual(await retention.sweep(signal), { expired: 0, failed: 0 });
      assert.equal((await budget()).reserved_files, before.reserved_files - 1);
      assert.equal(Number((await budget()).reserved_bytes), Number(before.reserved_bytes) - payload.byteLength);
      await assert.rejects(readFile(path.join(directory, objectKey.slice(5))), { code: "ENOENT" });
      const metadata = await request(`artifacts/${artifactId}`);
      assert.equal(metadata.data.status, "expired");
      assert.equal(metadata.data.sha256, createHash("sha256").update(payload).digest("hex"));
      const archive = await request("export-archive");
      const entries = readZipEntries(Buffer.from(archive.bytes));
      assert.deepEqual([...entries.keys()], ["manifest.json", "workspace.json"]);
      assert.match(entries.get("workspace.json")!.toString(), /"status":"expired"/);
    });
    t.diagnostic(`PostgreSQL ${database.version}; injected ephemeral wrapping keys and private fixture disk bytes; no provider/model calls.`);
  } finally {
    if (server) { server.closeAllConnections(); await new Promise<void>(resolve => server!.close(() => resolve())); }
    keys.close(); await database.close();
    const resolved = await realpath(directory), relative = path.relative(temporaryRoot, resolved);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative) || !path.basename(resolved).startsWith("automatecli-sensitive-http-")) throw Error("Refused cleanup outside the owned HTTP fixture directory.");
    await rm(resolved, { recursive: true, force: true });
  }
});
