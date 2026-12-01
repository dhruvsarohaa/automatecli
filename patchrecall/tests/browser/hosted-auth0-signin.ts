// Real-browser qualification of console sign-in: the built console bundle, the hosted API on PostgreSQL,
// and a fake Auth0 tenant that enforces PKCE and signs tokens. Run with `npm run test:browser:auth0`.
import assert from "node:assert/strict";
import { createHash, createSign, generateKeyPairSync, randomBytes, randomUUID, X509Certificate } from "node:crypto";
import { createServer, type Server } from "node:http";
import { createServer as createTlsServer, type Server as TlsServer } from "node:https";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium, type Browser } from "playwright";
import { HostedApi } from "../../server/hosted/api";
import { Auth0AccessTokenProvider, verifiedSessionIdentity } from "../../server/hosted/auth";
import { ConsoleSite } from "../../server/hosted/console-site";
import { migrateHostedDatabase, PostgresPersistence, PostgresSessionRegistry } from "../../server/persistence/postgres";
import { seedHostedJobs } from "../fixtures/hosted-jobs";
import { startTestPostgres } from "../helpers/postgres";
import { createLoopbackCertificate } from "../helpers/loopback-tls";

const domain = "automatecli-test.us.auth0.com", issuer = `https://${domain}/`, audience = "https://automatecli.dhruvsaroha.space/api";
const sessionClaim = "https://automatecli.dhruvsaroha.space/sid", clientId = "BrowserClient01";
const listen = async (server: Server | TlsServer) => { await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve)); return (server.address() as { port: number }).port; };
const close = (server: Server | TlsServer) => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); });
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const form = async (req: import("node:http").IncomingMessage) => { const parts: Buffer[] = []; for await (const chunk of req) parts.push(chunk); return new URLSearchParams(Buffer.concat(parts).toString()); };

const folder = await mkdtemp(path.join(await realpath(tmpdir()), "automatecli-auth0-browser-"));
const db = await startTestPostgres();
const servers: (Server | TlsServer)[] = [];
let browser: Browser | undefined;
try {
  await migrateHostedDatabase(db.adminPool);
  const fixture = await seedHostedJobs(db);
  const account = randomUUID();
  await db.adminPool.query("INSERT INTO automatecli.accounts(id,issuer,subject) VALUES($1,$2,'auth0|dana')", [account, issuer]);
  await db.adminPool.query("INSERT INTO automatecli.memberships(tenant_id,workspace_id,account_id,role) VALUES($1,$2,$3,'owner')", [fixture.tenantA, fixture.workspaceA, account]);
  const persistence = new PostgresPersistence(await db.createRolePool("browser_auth0_app"));
  const registry = new PostgresSessionRegistry(await db.createRolePool("browser_auth0_identity", "automatecli_identity"));
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwks = createServer((_req, res) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ keys: [{ ...keys.publicKey.export({ format: "jwk" }), kid: "k1", use: "sig", alg: "RS256" }] })); });
  servers.push(jwks);
  const provider = new Auth0AccessTokenProvider({ domain, audience, sessionClaim }, { jwksUrlForTests: `http://127.0.0.1:${await listen(jwks)}/.well-known/jwks.json` });
  const { key, cert } = await createLoopbackCertificate(folder);

  let subject = "auth0|dana", consoleOrigin = "", issuedSessions: string[] = [], logouts = 0;
  const codes = new Map<string, { challenge: string; redirect: string; sid: string }>();
  const tenant = createTlsServer({ key, cert }, async (req, res) => {
    const url = new URL(req.url ?? "/", issuer);
    const cors = { "access-control-allow-origin": consoleOrigin, vary: "Origin" };
    if (req.method === "GET" && url.pathname === "/authorize") {
      const p = url.searchParams;
      assert.equal(p.get("client_id"), clientId); assert.equal(p.get("audience"), audience); assert.equal(p.get("code_challenge_method"), "S256");
      assert.equal(p.get("redirect_uri"), `${consoleOrigin}/console/`); assert.equal(p.get("response_type"), "code");
      const code = randomBytes(16).toString("hex"), sid = `browser-session-${codes.size + 1}`;
      codes.set(code, { challenge: p.get("code_challenge")!, redirect: p.get("redirect_uri")!, sid });
      res.writeHead(302, { location: `${p.get("redirect_uri")}?code=${code}&state=${encodeURIComponent(p.get("state")!)}` }).end();
      return;
    }
    if (req.method === "POST" && url.pathname === "/oauth/token") {
      const body = await form(req), entry = codes.get(body.get("code") ?? "");
      codes.delete(body.get("code") ?? "");
      const verified = entry && createHash("sha256").update(body.get("code_verifier") ?? "").digest("base64url") === entry.challenge && body.get("redirect_uri") === entry.redirect && body.get("client_id") === clientId;
      if (!verified) { res.writeHead(403, { ...cors, "content-type": "application/json" }).end('{"error":"invalid_grant"}'); return; }
      const now = Math.floor(Date.now() / 1000), header = b64({ alg: "RS256", typ: "JWT", kid: "k1" });
      const payload = b64({ iss: issuer, aud: [audience, `${issuer}userinfo`], sub: subject, iat: now, exp: now + 600, [sessionClaim]: entry.sid, azp: clientId, scope: "openid" });
      const token = `${header}.${payload}.${createSign("RSA-SHA256").update(`${header}.${payload}`).sign(keys.privateKey).toString("base64url")}`;
      issuedSessions.push(entry.sid);
      res.writeHead(200, { ...cors, "content-type": "application/json" }).end(JSON.stringify({ access_token: token, expires_in: 600, token_type: "Bearer", id_token: "unused" }));
      return;
    }
    if (req.method === "GET" && url.pathname === "/v2/logout") {
      logouts++;
      assert.equal(url.searchParams.get("client_id"), clientId);
      res.writeHead(302, { location: url.searchParams.get("returnTo")! }).end();
      return;
    }
    res.writeHead(404).end();
  });
  servers.push(tenant);
  const tenantPort = await listen(tenant);

  const consoleSite = await ConsoleSite.load(path.resolve(".hosted-build/console"), { mode: "auth0", domain, clientId, audience });
  let api: HostedApi;
  const front = createTlsServer({ key, cert }, (req, res) => { if (!consoleSite.handle(req, res)) void api.handle(req, res); });
  servers.push(front);
  consoleOrigin = `https://127.0.0.1:${await listen(front)}`;
  api = new HostedApi(persistence, verifiedSessionIdentity(provider, registry), consoleOrigin);

  const spki = createHash("sha256").update(new X509Certificate(cert).publicKey.export({ type: "spki", format: "der" })).digest("base64");
  browser = await chromium.launch({ headless: true, args: [`--ignore-certificate-errors-spki-list=${spki}`, `--host-resolver-rules=MAP ${domain} 127.0.0.1:${tenantPort}`] });
  const output = path.resolve("test-results/hosted-auth0");
  await mkdir(output, { recursive: true });
  for (const width of [1280, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    const violations: string[] = [];
    page.on("console", message => { if (/Content Security Policy|Refused to/i.test(message.text())) violations.push(message.text()); });
    page.on("pageerror", error => violations.push(error.message));
    subject = "auth0|dana";
    await page.goto(`${consoleOrigin}/console/`);
    await page.getByRole("heading", { name: "Sign in to your workspace" }).waitFor();
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.getByRole("button", { name: "Sign out" }).waitFor({ timeout: 20_000 });
    await page.getByLabel("Workspace").waitFor();
    assert.equal(await page.getByLabel("Workspace").inputValue(), fixture.workspaceA);
    assert.equal(new URL(page.url()).search, "", "the code and state are removed from the address");
    assert.equal(await page.evaluate(() => sessionStorage.length), 0, "no sign-in material stays in storage");
    const sid = issuedSessions.at(-1)!;
    assert.equal((await db.adminPool.query("SELECT count(*)::int AS n FROM automatecli.sessions WHERE account_id=$1 AND provider_session_id=$2 AND revoked_at IS NULL", [account, sid])).rows[0].n, 1);
    await page.screenshot({ path: path.join(output, `signed-in-${width}.png`), fullPage: true });
    const before = logouts;
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.getByRole("heading", { name: "Sign in to your workspace" }).waitFor({ timeout: 20_000 });
    assert.equal(logouts, before + 1);
    assert.ok((await db.adminPool.query("SELECT revoked_at FROM automatecli.sessions WHERE account_id=$1 AND provider_session_id=$2", [account, sid])).rows[0].revoked_at, "sign-out revoked the session");

    subject = "auth0|not-enrolled";
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.getByText("Your session ended, or this account is not enrolled.", { exact: false }).waitFor({ timeout: 20_000 });
    assert.equal((await db.adminPool.query("SELECT count(*)::int AS n FROM automatecli.sessions s JOIN automatecli.accounts a ON a.id=s.account_id WHERE a.subject='auth0|not-enrolled'")).rows[0].n, 0);
    await page.screenshot({ path: path.join(output, `refused-${width}.png`), fullPage: true });
    // The provider would sign the refused account straight back in; Sign out ends that provider session.
    const refusedLogouts = logouts;
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.getByRole("heading", { name: "Sign in to your workspace" }).waitFor({ timeout: 20_000 });
    assert.equal(logouts, refusedLogouts + 1);
    assert.equal(await page.getByRole("alert").count(), 0);
    assert.deepEqual(violations, [], "no content-security-policy violations or page errors");
    await page.close();
    console.log(`${width}px: PKCE sign-in, workspace load, sign-out revocation and an unenrolled account with sign-out passed.`);
  }
} finally {
  await browser?.close();
  for (const server of servers) await close(server);
  await db.close();
  await rm(folder, { recursive: true, force: true });
}
