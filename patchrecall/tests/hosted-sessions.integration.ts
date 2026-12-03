import test from "node:test";
import assert from "node:assert/strict";
import { createSign, generateKeyPairSync, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { HostedApi } from "../server/hosted/api";
import { Auth0AccessTokenProvider, verifiedSessionIdentity } from "../server/hosted/auth";
import { migrateHostedDatabase, PostgresPersistence, PostgresSessionRegistry } from "../server/persistence/postgres";
import type { AuthPrincipal } from "../server/hosted/auth";
import { seedHostedJobs } from "./fixtures/hosted-jobs";
import { startTestPostgres } from "./helpers/postgres";

const code = (expected: string) => (error: unknown) => (error as { code?: string }).code === expected;

test("verified provider sessions register only for enrolled accounts and sign-out revokes them", async t => {
  const db = await startTestPostgres(); t.after(() => db.close());
  await migrateHostedDatabase(db.adminPool);
  const fixture = await seedHostedJobs(db);
  const app = await db.createRolePool("sessions_app");
  const identity = await db.createRolePool("sessions_identity", "automatecli_identity");
  const persistence = new PostgresPersistence(app), registry = new PostgresSessionRegistry(identity);
  const issuer = "https://automatecli-test.us.auth0.com/", account = randomUUID();
  await db.adminPool.query("INSERT INTO automatecli.accounts(id,issuer,subject) VALUES($1,$2,'auth0|carol')", [account, issuer]);
  await db.adminPool.query("INSERT INTO automatecli.memberships(tenant_id,workspace_id,account_id,role) VALUES($1,$2,$3,'member')", [fixture.tenantA, fixture.workspaceA, account]);
  const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
  const carol = (sessionId: string, minutes = 5): AuthPrincipal => ({ issuer, subject: "auth0|carol", sessionId, expiresAt: inMinutes(minutes) });
  const session = async (sid: string) => (await db.adminPool.query("SELECT expires_at,revoked_at FROM automatecli.sessions WHERE account_id=$1 AND provider_session_id=$2", [account, sid])).rows[0];

  await t.test("roles are separated: only the identity login registers and it reads nothing", async () => {
    await persistence.assertApplicationRole();
    await registry.assertIdentityRole();
    await assert.rejects(new PostgresSessionRegistry(app).assertIdentityRole(), /over-privileged/);
    const writer = await db.createRolePool("sessions_identity_writer", "automatecli_identity");
    await db.adminPool.query("GRANT INSERT ON automatecli.sessions TO sessions_identity_writer");
    await assert.rejects(new PostgresSessionRegistry(writer).assertIdentityRole(), /over-privileged/, "write grants are refused, not only reads");
    const creator = await db.createRolePool("sessions_identity_creator", "automatecli_identity");
    await db.adminPool.query("GRANT CREATE ON SCHEMA automatecli TO sessions_identity_creator");
    await assert.rejects(new PostgresSessionRegistry(creator).assertIdentityRole(), /over-privileged/, "schema CREATE is refused");
    await assert.rejects(app.query("SELECT automatecli.register_verified_session($1,'auth0|carol','forged',$2)", [issuer, inMinutes(5)]), code("42501"));
    await assert.rejects(identity.query("SELECT * FROM automatecli.accounts"), code("42501"));
    await assert.rejects(identity.query("INSERT INTO automatecli.sessions(account_id,provider_session_id,expires_at) VALUES($1,'direct',$2)", [account, inMinutes(5)]), code("42501"));
    await assert.rejects(identity.query("SELECT automatecli.revoke_current_session()"), code("42501"));
    const mixed = await db.createRolePool("sessions_mixed");
    await db.adminPool.query("GRANT automatecli_identity TO sessions_mixed");
    await assert.rejects(new PostgresPersistence(mixed).assertApplicationRole(), /restricted and separate from private services/);
  });

  await t.test("an unknown or disabled account cannot create a session", async () => {
    assert.equal(await registry.register({ ...carol("s-unknown"), subject: "auth0|stranger" }), false);
    assert.equal(await registry.register({ ...carol("s-wrong-issuer"), issuer: "https://other.us.auth0.com/" }), false);
    await assert.rejects(persistence.listWorkspaces(carol("s-1")), code("access_denied"));
    await assert.rejects(registry.register(carol("s-long", 90)), code("22023"));
    assert.equal(await registry.register(carol("s-past", -1)), false, "a token that expired in flight is unauthenticated, not an outage");
    assert.equal((await session("s-past")), undefined);
  });

  await t.test("the first verified request registers the session and later tokens extend it", async () => {
    assert.equal(await registry.register(carol("s-1", 5)), true);
    assert.deepEqual((await persistence.listWorkspaces(carol("s-1"))).workspaces.map(w => w.id), [fixture.workspaceA]);
    const before = (await session("s-1")).expires_at as Date;
    assert.equal(await registry.register(carol("s-1", 3)), true);
    assert.equal(((await session("s-1")).expires_at as Date).getTime(), before.getTime(), "an older token never shortens or lengthens past the newest");
    assert.equal(await registry.register(carol("s-1", 10)), true);
    assert.ok(((await session("s-1")).expires_at as Date).getTime() > before.getTime());
    assert.equal(await registry.register(carol("s-skew", 61)), true, "a maximum-lifetime token issued within the allowed clock skew registers");
    await assert.rejects(persistence.listWorkspaces({ ...fixture.principals.alice, sessionId: "s-1" }), code("access_denied"), "a session ID is bound to its account");
  });

  await t.test("sign-out revokes only the current session and it cannot be re-registered", async () => {
    assert.equal(await registry.register(carol("s-2")), true);
    await persistence.revokeCurrentSession(carol("s-1"));
    assert.ok((await session("s-1")).revoked_at);
    await assert.rejects(persistence.listWorkspaces(carol("s-1")), code("access_denied"));
    assert.equal(await registry.register(carol("s-1", 10)), false);
    await assert.rejects(persistence.revokeCurrentSession(carol("s-1")), code("access_denied"));
    assert.equal((await persistence.listWorkspaces(carol("s-2"))).workspaces.length, 1, "other sessions of the account continue");
    await assert.rejects(persistence.revokeCurrentSession(carol("never-registered")), code("access_denied"));
    assert.equal((await persistence.listWorkspaces(fixture.principals.alice)).workspaces.length, 1, "other accounts are unaffected");
  });

  await t.test("disabling the account stops registration and existing sessions at once", async () => {
    await db.adminPool.query("UPDATE automatecli.accounts SET disabled_at=clock_timestamp() WHERE id=$1", [account]);
    assert.equal(await registry.register(carol("s-3")), false);
    await assert.rejects(persistence.listWorkspaces(carol("s-2")), code("access_denied"));
  });
});

test("the HTTP API accepts Auth0-style tokens only for enrolled accounts and honours sign-out", async t => {
  const db = await startTestPostgres(); t.after(() => db.close());
  await migrateHostedDatabase(db.adminPool);
  const fixture = await seedHostedJobs(db);
  const persistence = new PostgresPersistence(await db.createRolePool("http_sessions_app"));
  const registry = new PostgresSessionRegistry(await db.createRolePool("http_sessions_identity", "automatecli_identity"));
  const domain = "automatecli-test.us.auth0.com", issuer = `https://${domain}/`, audience = "https://automatecli.dhruvsaroha.space/api";
  const sessionClaim = "https://automatecli.dhruvsaroha.space/sid";
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const keys = createServer((_req, res) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "k1", use: "sig", alg: "RS256" }] })); });
  keys.listen(0, "127.0.0.1"); await once(keys, "listening"); t.after(() => { keys.closeAllConnections(); keys.close(); });
  const keyPort = (keys.address() as { port: number }).port;
  const provider = new Auth0AccessTokenProvider({ domain, audience, sessionClaim }, { jwksUrlForTests: `http://127.0.0.1:${keyPort}/.well-known/jwks.json` });
  const account = randomUUID();
  await db.adminPool.query("INSERT INTO automatecli.accounts(id,issuer,subject) VALUES($1,$2,'auth0|dana')", [account, issuer]);
  await db.adminPool.query("INSERT INTO automatecli.memberships(tenant_id,workspace_id,account_id,role) VALUES($1,$2,$3,'owner')", [fixture.tenantB, fixture.workspaceB, account]);
  const server = createServer((req, res) => { void api.handle(req, res); });
  server.listen(0, "127.0.0.1"); await once(server, "listening"); t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const api = new HostedApi(persistence, verifiedSessionIdentity(provider, registry), origin);
  const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const token = (subject: string, sid: string) => {
    const now = Math.floor(Date.now() / 1000);
    const body = `${b64({ alg: "RS256", typ: "JWT", kid: "k1" })}.${b64({ iss: issuer, aud: audience, sub: subject, iat: now, exp: now + 300, [sessionClaim]: sid })}`;
    return `${body}.${createSign("RSA-SHA256").update(body).sign(privateKey).toString("base64url")}`;
  };
  const call = (bearer: string, method = "GET", path = "/hosted/v1/workspaces") =>
    fetch(origin + path, { method, headers: { authorization: `Bearer ${bearer}` } }).then(async response => ({ status: response.status, body: await response.json() }));

  const first = await call(token("auth0|dana", "browser-1"));
  assert.equal(first.status, 200);
  assert.deepEqual(first.body.workspaces.map((w: { id: string }) => w.id), [fixture.workspaceB]);
  assert.equal((await call(token("auth0|unenrolled", "browser-x"))).status, 401);
  assert.equal((await call(token("auth0|dana", "browser-2"))).status, 200);
  const signOut = await call(token("auth0|dana", "browser-1"), "POST", "/hosted/v1/session/revoke");
  assert.deepEqual(signOut, { status: 200, body: { revoked: true } });
  assert.equal((await call(token("auth0|dana", "browser-1"))).status, 401, "a fresh token for a signed-out session is refused");
  assert.equal((await call(token("auth0|dana", "browser-2"))).status, 200, "the other browser stays signed in");
  assert.equal((await call(token("auth0|dana", "browser-1").slice(0, -4) + "AAAA")).status, 401);
});
