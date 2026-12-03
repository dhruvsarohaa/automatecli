import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { execFile } from "node:child_process";
import { startTestPostgres } from "./helpers/postgres";
import { seedHostedJobs } from "./fixtures/hosted-jobs";
import { TestEnvelopeKeyProvider } from "./fixtures/hosted-secret-keys";
import { migrateHostedDatabase, PostgresPersistence } from "../server/persistence/postgres";
import { runSensitiveTransaction } from "../server/hosted/sensitive-transaction";
import { PostgresSecretService, SecretError, type HostedSecret, type EnvelopeKeyProvider } from "../server/hosted/secrets";

const refused = (code: string) => (error: unknown) => error instanceof SecretError && error.code === code;
const sqlRefused = (code: string) => (error: unknown) => (error as { code?: string })?.code === code;
const privateFields = ["value", "ciphertext", "wrapped_key", "wrappedKey", "key_id", "keyId", "nonce", "tag", "sessionId"];

test("actual PostgreSQL encrypted scoped secret versions, revocation and service-role isolation", { timeout: 120_000 }, async t => {
  const db = await startTestPostgres(); t.after(() => db.close());
  await t.test("migration refuses a LOGIN service group and rolls back schema/history atomically", async () => {
    await db.adminPool.query("CREATE ROLE automatecli_secrets LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS");
    await assert.rejects(migrateHostedDatabase(db.adminPool), /Existing automatecli_secrets role has unsafe privileges/);
    assert.equal((await db.adminPool.query("SELECT to_regclass('automatecli.secrets') AS secret_table,to_regclass('public.automatecli_migrations') AS history")).rows[0].secret_table, null);
    assert.equal((await db.adminPool.query("SELECT to_regclass('public.automatecli_migrations') AS history")).rows[0].history, null);
    await db.adminPool.query("ALTER ROLE automatecli_secrets NOLOGIN"); await migrateHostedDatabase(db.adminPool);
  });
  const fixture = await seedHostedJobs(db), provider = new TestEnvelopeKeyProvider(); t.after(() => provider.close());
  const servicePool = await db.createRolePool("secret_service_test", "automatecli_secrets"), appPool = await db.createRolePool("secret_api_test"), workerPool = await db.createRolePool("secret_worker_test", "automatecli_worker");
  const service = new PostgresSecretService(servicePool, provider), alice = fixture.principals.alice, bob = fixture.principals.bob, viewer = fixture.principals.viewer;
  const canaryA = "synthetic-tenant-a-secret-canary", canaryB = "synthetic-tenant-b-secret-canary";
  let original: HostedSecret, other: HostedSecret;
  const create = (name: string, value = canaryA) => service.create(alice, fixture.workspaceA, { projectId: fixture.projectA, name, purpose: "model", value });
  const resolver = (record: HostedSecret) => service.boundResolver(alice, fixture.workspaceA, fixture.projectA, "model", [{ reference: "MODEL_TOKEN", secretId: record.id, version: record.currentVersion }]);
  async function counts() { return (await db.adminPool.query("SELECT (SELECT count(*)::int FROM automatecli.secrets) AS secrets,(SELECT count(*)::int FROM automatecli.secret_versions) AS versions,(SELECT count(*)::int FROM automatecli.secret_audit_events) AS audit")).rows[0]; }

  await t.test("separate role is required and raw API/worker identities cannot read ciphertext", async () => {
    await service.assertServiceRole();
    for (const pool of [appPool, workerPool, db.adminPool]) await assert.rejects(new PostgresSecretService(pool, provider).assertServiceRole(), refused("secret_unavailable"));
    await assert.rejects(appPool.query("SELECT * FROM automatecli.secret_versions"), sqlRefused("42501"));
    await assert.rejects(workerPool.query("SELECT * FROM automatecli.secrets"), sqlRefused("42501"));
    await assert.rejects(servicePool.query("UPDATE automatecli.secret_versions SET ciphertext='\\x00'::bytea"), sqlRefused("42501"));
    const mixed = await db.createRolePool("secret_mixed_test", "automatecli_secrets");
    await db.adminPool.query("GRANT automatecli_worker TO secret_mixed_test");
    await assert.rejects(new PostgresSecretService(mixed, provider).assertServiceRole(), refused("secret_unavailable"));
    assert.equal((await servicePool.query("SELECT count(*)::int AS count FROM automatecli.secret_versions")).rows[0].count, 0);
  });
  await t.test("ciphertext is real authenticated encryption and metadata omits all private fields", async () => {
    original = await create("Model credential"); other = await service.create(bob, fixture.workspaceB, { projectId: fixture.projectB, name: "Model credential", purpose: "model", value: canaryB });
    assert.equal(original.currentVersion, 1); assert.equal(original.revision, 0); assert.equal(original.revokedAt, null);
    const row = (await db.adminPool.query("SELECT * FROM automatecli.secret_versions WHERE secret_id=$1", [original.id])).rows[0];
    assert.equal(row.algorithm, "aes-256-gcm-v1"); assert.equal(row.nonce.length, 12); assert.equal(row.tag.length, 16); assert.equal(row.wrapped_key.length, 60);
    assert.notEqual(row.ciphertext.toString("utf8"), canaryA); assert.ok(!row.wrapped_key.includes(Buffer.from(canaryA)));
    const publicText = JSON.stringify(await service.get(alice, fixture.workspaceA, original.id));
    for (const field of [...privateFields, canaryA, canaryB]) assert.ok(!publicText.includes(field));
    assert.deepEqual((await service.list(alice, fixture.workspaceA)).map(secret => secret.id), [original.id]);
    assert.deepEqual((await service.list(bob, fixture.workspaceB)).map(secret => secret.id), [other.id]);
  });
  await t.test("same-account scopes, unrelated tenants and viewer mutations remain isolated", async () => {
    await assert.rejects(service.get(bob, fixture.workspaceB, original.id), refused("not_found"));
    await assert.rejects(service.get(bob, fixture.workspaceA, original.id), refused("access_denied"));
    await assert.rejects(service.create(alice, fixture.workspaceA, { projectId: fixture.projectB, name: "Cross project", purpose: "model", value: canaryA }), refused("not_found"));
    const workspaceC = randomUUID();
    await db.adminPool.query("INSERT INTO automatecli.workspaces(tenant_id,id,name) VALUES($1,$2,'Same owner workspace')", [fixture.tenantA, workspaceC]);
    await db.adminPool.query("INSERT INTO automatecli.memberships(tenant_id,workspace_id,account_id,role) VALUES($1,$2,$3,'owner')", [fixture.tenantA, workspaceC, fixture.alice]);
    await db.adminPool.query("INSERT INTO automatecli.projects(tenant_id,workspace_id,id,name) VALUES($1,$2,$3,'Repeated project identity')", [fixture.tenantA, workspaceC, fixture.projectA]);
    const secretC = await service.create(alice, workspaceC, { projectId: fixture.projectA, name: "Model credential", purpose: "model", value: "same-account-other-workspace-canary" });
    await assert.rejects(service.get(alice, fixture.workspaceA, secretC.id), refused("not_found"));
    await assert.rejects(service.get(alice, workspaceC, original.id), refused("not_found"));
    assert.equal((await service.list(viewer, fixture.workspaceA)).length, 1);
    await assert.rejects(service.create(viewer, fixture.workspaceA, { projectId: fixture.projectA, name: "Viewer credential", purpose: "model", value: canaryA }), refused("access_denied"));
    await assert.rejects(service.rotate(viewer, fixture.workspaceA, original.id, { expectedRevision: 0, value: canaryA }), refused("access_denied"));
    await assert.rejects(service.revoke(viewer, fixture.workspaceA, original.id, 0), refused("access_denied"));
    await assert.rejects(service.boundResolver(viewer, fixture.workspaceA, fixture.projectA, "model", [{ reference: "MODEL_TOKEN", secretId: original.id, version: 1 }]).resolve("MODEL_TOKEN"), refused("access_denied"));
  });
  await t.test("bound consumer grants are detached, purpose/project constrained and have no environment fallback", async () => {
    const grants = [{ reference: "MODEL_TOKEN", secretId: original.id, version: 1 }], scoped = service.boundResolver(alice, fixture.workspaceA, fixture.projectA, "model", grants);
    grants[0].secretId = other.id; assert.equal(await scoped.resolve("MODEL_TOKEN"), canaryA);
    const previous = process.env.OPENAI_API_KEY; process.env.OPENAI_API_KEY = "global-canary-must-not-resolve";
    try { assert.equal(await scoped.resolve("OPENAI_API_KEY"), undefined); } finally { if (previous === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = previous; }
    await assert.rejects(service.boundResolver(alice, fixture.workspaceA, fixture.projectA, "check", [{ reference: "MODEL_TOKEN", secretId: original.id, version: 1 }]).resolve("MODEL_TOKEN"), refused("access_denied"));
    await assert.rejects(service.boundResolver(alice, fixture.workspaceA, fixture.projectB, "model", [{ reference: "MODEL_TOKEN", secretId: original.id, version: 1 }]).resolve("MODEL_TOKEN"), refused("access_denied"));
    await assert.rejects(service.boundResolver(alice, fixture.workspaceA, fixture.projectA, "model", [{ reference: "MODEL_TOKEN", secretId: other.id, version: 1 }]).resolve("MODEL_TOKEN"), refused("not_found"));
  });
  await t.test("rotation pins new versions, invalidates old grants and competing CAS writers have one winner", async () => {
    const old = resolver(original), rotated = await service.rotate(alice, fixture.workspaceA, original.id, { expectedRevision: 0, value: "synthetic-version-two" });
    assert.equal(rotated.currentVersion, 2); assert.equal(rotated.revision, 1); await assert.rejects(old.resolve("MODEL_TOKEN"), refused("secret_revoked"));
    assert.equal(await resolver(rotated).resolve("MODEL_TOKEN"), "synthetic-version-two");
    const candidates = ["synthetic-cas-one", "synthetic-cas-two"], results = await Promise.allSettled(candidates.map(value => service.rotate(alice, fixture.workspaceA, original.id, { expectedRevision: 1, value })));
    assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
    assert.ok(results.filter(result => result.status === "rejected").every(result => refused("revision_conflict")(result.reason)));
    const current = await service.get(alice, fixture.workspaceA, original.id); assert.equal(current.currentVersion, 3); assert.equal(current.revision, 2);
    assert.equal(await resolver(current).resolve("MODEL_TOKEN"), candidates[results.findIndex(result => result.status === "fulfilled")]);
    assert.equal((await db.adminPool.query("SELECT count(*)::int AS count FROM automatecli.secret_versions WHERE secret_id=$1", [original.id])).rows[0].count, 3);
  });
  await t.test("failed encryption and audit insertion roll back every metadata/version/audit write", async () => {
    const before = await counts(), failed: EnvelopeKeyProvider = { async createDataKey() { throw Error(canaryA); }, async unwrapDataKey() { throw Error(canaryB); } };
    const unavailable = new PostgresSecretService(servicePool, failed), current = await service.get(alice, fixture.workspaceA, original.id);
    await assert.rejects(unavailable.create(alice, fixture.workspaceA, { projectId: fixture.projectA, name: "Provider failure", purpose: "model", value: canaryA }), refused("secret_unavailable"));
    await assert.rejects(unavailable.rotate(alice, fixture.workspaceA, original.id, { expectedRevision: current.revision, value: canaryA }), refused("secret_unavailable"));
    assert.deepEqual(await counts(), before);
    await db.adminPool.query("CREATE FUNCTION public.reject_test_secret_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Synthetic audit failure'; END $$");
    await db.adminPool.query("CREATE TRIGGER reject_test_secret_audit BEFORE INSERT ON automatecli.secret_audit_events FOR EACH ROW EXECUTE FUNCTION public.reject_test_secret_audit()");
    try { await assert.rejects(create("Atomic audit failure"), refused("secret_unavailable")); assert.deepEqual(await counts(), before); }
    finally { await db.adminPool.query("DROP TRIGGER reject_test_secret_audit ON automatecli.secret_audit_events"); await db.adminPool.query("DROP FUNCTION public.reject_test_secret_audit()"); }
  });
  await t.test("revocation is durable, idempotent and cannot be undone by rotating a revoked record", async () => {
    const current = await service.get(alice, fixture.workspaceA, original.id), bound = resolver(current), revoked = await service.revoke(alice, fixture.workspaceA, original.id, current.revision);
    assert.ok(revoked.revokedAt); assert.equal(revoked.revision, current.revision + 1);
    await assert.rejects(bound.resolve("MODEL_TOKEN"), refused("secret_revoked"));
    assert.deepEqual(await service.revoke(alice, fixture.workspaceA, original.id, revoked.revision), revoked);
    await assert.rejects(service.revoke(alice, fixture.workspaceA, original.id, current.revision), refused("revision_conflict"));
    await assert.rejects(service.rotate(alice, fixture.workspaceA, original.id, { expectedRevision: revoked.revision, value: canaryA }), refused("secret_revoked"));
    await assert.rejects(runSensitiveTransaction(servicePool, alice, fixture.workspaceA, async client => {
      await client.query("UPDATE automatecli.secrets SET revoked_at=NULL,revision=revision+1 WHERE id=$1", [original.id]);
    }), error => (error as { code?: string })?.code === "invalid_input");
  });
  await t.test("raw role policies and composite foreign keys reject cross-scope version records", async () => {
    const active = await create("Constraint credential"), anotherProject = randomUUID();
    await db.adminPool.query("INSERT INTO automatecli.projects(tenant_id,workspace_id,id,name) VALUES($1,$2,$3,'Other project')", [fixture.tenantA, fixture.workspaceA, anotherProject]);
    await runSensitiveTransaction(servicePool, alice, fixture.workspaceA, async (client, scope) => {
      assert.equal((await client.query("SELECT count(*)::int AS count FROM automatecli.secrets WHERE tenant_id=$1", [fixture.tenantB])).rows[0].count, 0);
      assert.ok((await client.query("SELECT id FROM automatecli.secrets WHERE tenant_id=$1 AND workspace_id=$2", [scope.tenantId, scope.workspaceId])).rowCount);
    });
    await assert.rejects(runSensitiveTransaction(servicePool, alice, fixture.workspaceA, async client => {
      await client.query("INSERT INTO automatecli.secret_versions SELECT $1,$2,project_id,secret_id,99,algorithm,key_id,wrapped_key,nonce,tag,ciphertext,created_at FROM automatecli.secret_versions WHERE secret_id=$3 LIMIT 1", [fixture.tenantB, fixture.workspaceB, active.id]);
    }), error => (error as { code?: string })?.code === "access_denied");
    await assert.rejects(db.adminPool.query("INSERT INTO automatecli.secret_versions SELECT tenant_id,workspace_id,$1,secret_id,99,algorithm,key_id,wrapped_key,nonce,tag,ciphertext,created_at FROM automatecli.secret_versions WHERE secret_id=$2 LIMIT 1", [anotherProject, active.id]), sqlRefused("23503"));
  });
  await t.test("account/session/membership revocation and expiry block the next resolution", async () => {
    const active = await create("Authority credential"), scoped = resolver(active); assert.equal(await scoped.resolve("MODEL_TOKEN"), canaryA);
    await db.adminPool.query("UPDATE automatecli.sessions SET revoked_at=clock_timestamp() WHERE account_id=$1", [fixture.alice]);
    try { await assert.rejects(scoped.resolve("MODEL_TOKEN"), refused("access_denied")); } finally { await db.adminPool.query("UPDATE automatecli.sessions SET revoked_at=NULL WHERE account_id=$1", [fixture.alice]); }
    await db.adminPool.query("UPDATE automatecli.memberships SET revoked_at=clock_timestamp() WHERE account_id=$1", [fixture.alice]);
    try { await assert.rejects(scoped.resolve("MODEL_TOKEN"), refused("access_denied")); } finally { await db.adminPool.query("UPDATE automatecli.memberships SET revoked_at=NULL WHERE account_id=$1", [fixture.alice]); }
    await db.adminPool.query("UPDATE automatecli.accounts SET disabled_at=clock_timestamp() WHERE id=$1", [fixture.alice]);
    try { await assert.rejects(scoped.resolve("MODEL_TOKEN"), refused("access_denied")); } finally { await db.adminPool.query("UPDATE automatecli.accounts SET disabled_at=NULL WHERE id=$1", [fixture.alice]); }
    await assert.rejects(service.get({ ...alice, expiresAt: new Date(Date.now() - 1000).toISOString() }, fixture.workspaceA, active.id), refused("access_denied"));
  });
  await t.test("session expiry during key-provider work rolls back the candidate credential", async () => {
    const before = await counts(), slow: EnvelopeKeyProvider = { async createDataKey(context, signal) { await delay(350); return provider.createDataKey(context, signal); }, unwrapDataKey: provider.unwrapDataKey.bind(provider) };
    await assert.rejects(new PostgresSecretService(servicePool, slow).create({ ...alice, expiresAt: new Date(Date.now() + 200).toISOString() }, fixture.workspaceA, { projectId: fixture.projectA, name: "Expired candidate", purpose: "model", value: canaryA }), refused("access_denied"));
    assert.deepEqual(await counts(), before);
  });
  await t.test("secret-row locks serialize in-flight use with revocation and later calls lose access", async () => {
    const active = await create("Serial revocation"), ready = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const delayed: EnvelopeKeyProvider = { createDataKey: provider.createDataKey.bind(provider), async unwrapDataKey(keyId, wrapped, context, signal) { ready.resolve(); await release.promise; return provider.unwrapDataKey(keyId, wrapped, context, signal); } };
    const pending = new PostgresSecretService(servicePool, delayed).boundResolver(alice, fixture.workspaceA, fixture.projectA, "model", [{ reference: "MODEL_TOKEN", secretId: active.id, version: 1 }]).resolve("MODEL_TOKEN");
    await ready.promise; let completed = false;
    const revocation = service.revoke(alice, fixture.workspaceA, active.id, 0).then(record => { completed = true; return record; });
    try { await delay(50); assert.equal(completed, false); } finally { release.resolve(); }
    assert.equal(await pending, canaryA); await revocation;
    await assert.rejects(resolver(active).resolve("MODEL_TOKEN"), refused("secret_revoked"));
  });
  await t.test("wrong injected keys and tampered stored bytes return generic nonleaking errors", async () => {
    const active = await create("Tamper credential"), wrongProvider = new TestEnvelopeKeyProvider();
    try { await assert.rejects(new PostgresSecretService(servicePool, wrongProvider).boundResolver(alice, fixture.workspaceA, fixture.projectA, "model", [{ reference: "MODEL_TOKEN", secretId: active.id, version: 1 }]).resolve("MODEL_TOKEN"), refused("secret_unavailable")); }
    finally { wrongProvider.close(); }
    await db.adminPool.query("UPDATE automatecli.secret_versions SET ciphertext=set_byte(ciphertext,0,get_byte(ciphertext,0)#1) WHERE secret_id=$1", [active.id]);
    await assert.rejects(resolver(active).resolve("MODEL_TOKEN"), error => { assert.ok(refused("secret_unavailable")(error)); for (const value of [canaryA, canaryB, provider.keyId]) assert.ok(!String(error).includes(value)); assert.equal((error as Error).cause, undefined); return true; });
  });
  await t.test("a reopened service pool preserves encrypted metadata and resolves only with its injected key", async () => {
    const active = await create("Reopen credential"), reopenedPool = await db.createRolePool("secret_reopened_test", "automatecli_secrets"), reopened = new PostgresSecretService(reopenedPool, provider);
    assert.deepEqual(await reopened.get(alice, fixture.workspaceA, active.id), active);
    assert.equal(await reopened.boundResolver(alice, fixture.workspaceA, fixture.projectA, "model", [{ reference: "MODEL_TOKEN", secretId: active.id, version: 1 }]).resolve("MODEL_TOKEN"), canaryA);
  });
  await t.test("metadata exports/audit and unrelated tool environments contain no canary plaintext", async () => {
    const persistence = new PostgresPersistence(appPool), exported = await persistence.transaction(alice, fixture.workspaceA, tx => tx.exportMetadata());
    const metadataText = JSON.stringify({ exported, secrets: await service.list(alice, fixture.workspaceA), audit: (await db.adminPool.query("SELECT * FROM automatecli.secret_audit_events")).rows });
    for (const value of [canaryA, canaryB, "synthetic-version-two", "synthetic-cas-one", "synthetic-cas-two"]) assert.ok(!metadataText.includes(value));
    assert.equal(process.env.MODEL_TOKEN, undefined); assert.ok(provider.issuedPlaintextKeys.every(key => key.every(byte => byte === 0))); assert.ok(provider.unwrappedPlaintextKeys.every(key => key.every(byte => byte === 0)));
    const leaked = await new Promise<string>((resolve, reject) => execFile(process.execPath, ["-e", "process.stdout.write(String(Object.values(process.env).some(value => ['synthetic-tenant-a-secret-canary','synthetic-tenant-b-secret-canary','synthetic-version-two','synthetic-cas-one','synthetic-cas-two'].includes(value))))"], { windowsHide: true, timeout: 5000, maxBuffer: 1000 }, (error, stdout) => error ? reject(error) : resolve(stdout)));
    assert.equal(leaked, "false");
  });
  t.diagnostic(`PostgreSQL ${db.version}; native AES-GCM wrapping/encryption used only temporary injected keys. No provider service, model inference or paid routes were invoked.`);
});
