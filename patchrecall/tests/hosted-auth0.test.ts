import assert from "node:assert/strict";
import { createHmac, createSign, generateKeyPairSync, type KeyObject } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import { once } from "node:events";
import test from "node:test";
import { Auth0AccessTokenProvider, AuthenticationError, authenticateRequest } from "../server/hosted/auth";

const domain = "automatecli-test.us.auth0.com", issuer = `https://${domain}/`, audience = "https://automatecli.dhruvsaroha.space/api";
const sessionClaim = "https://automatecli.dhruvsaroha.space/sid";
const now = Date.parse("2026-11-30T12:00:00.000Z"), seconds = now / 1000;
const rsa = () => generateKeyPairSync("rsa", { modulusLength: 2048 });
const first = rsa(), second = rsa(), weak = generateKeyPairSync("rsa", { modulusLength: 1024 });
const jwk = (key: KeyObject, kid: string) => ({ ...key.export({ format: "jwk" }), kid, use: "sig", alg: "RS256" });
const claims = { iss: issuer, sub: "auth0|account-1", aud: [audience, `${issuer}userinfo`], iat: seconds - 10, exp: seconds + 290, [sessionClaim]: "auth0-session-1", azp: "client", scope: "openid" };
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
function sign(payload: Record<string, unknown> = claims, header: Record<string, unknown> = { alg: "RS256", typ: "JWT", kid: "k1" }, key: KeyObject = first.privateKey) {
  const body = `${b64(header)}.${b64(payload)}`;
  return `${body}.${createSign("RSA-SHA256").update(body).sign(key).toString("base64url")}`;
}
const refused = (code: AuthenticationError["code"]) => (error: unknown) => error instanceof AuthenticationError && error.code === code;

async function keyServer(execute: (url: string, control: { keys: unknown[]; requests: number; status: number; raw?: string }) => Promise<void>) {
  const control = { keys: [jwk(first.publicKey, "k1")] as unknown[], requests: 0, status: 200, raw: undefined as string | undefined };
  const server = createServer((request, response: ServerResponse) => {
    control.requests++;
    assert.equal(request.url, "/.well-known/jwks.json");
    response.writeHead(control.status, { "content-type": "application/json" });
    response.end(control.raw ?? JSON.stringify({ keys: control.keys }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  try { await execute(`http://127.0.0.1:${address.port}/.well-known/jwks.json`, control); }
  finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
}
function provider(url: string, clock = { value: now }) {
  return new Auth0AccessTokenProvider({ domain, audience, sessionClaim, maxTokenSeconds: 600 }, { jwksUrlForTests: url, now: () => clock.value });
}

test("a valid Auth0 access token yields only the issuer, subject, session and expiry", async () => {
  await keyServer(async (url, control) => {
    const client = provider(url);
    const result = await client.verify(sign({ ...claims, tenantId: "attacker", "https://automatecli.dhruvsaroha.space/workspace": "attacker" }));
    assert.deepEqual(result, { issuer, subject: "auth0|account-1", sessionId: "auth0-session-1", expiresAt: new Date((seconds + 290) * 1000).toISOString() });
    assert.ok(Object.isFrozen(result));
    await client.verify(sign());
    assert.equal(control.requests, 1, "keys are cached between requests");
    const request = { headers: { authorization: `Bearer ${sign()}` }, rawHeaders: ["Authorization", `Bearer ${sign()}`] };
    assert.equal((await authenticateRequest(request, client)).sessionId, "auth0-session-1");
  });
});

test("forged, misdirected, expired and over-long tokens are refused", async () => {
  await keyServer(async url => {
    const client = provider(url);
    const token = sign();
    const [h, p, s] = token.split(".");
    const cases: [string, string][] = [
      ["tampered payload", `${h}.${b64({ ...claims, sub: "auth0|someone-else" })}.${s}`],
      ["signed by another key under the same kid", sign(claims, undefined, second.privateKey)],
      ["unsigned", `${b64({ alg: "none", kid: "k1" })}.${p}.`],
      ["HMAC with the public key", (() => { const body = `${b64({ alg: "HS256", kid: "k1" })}.${p}`; return `${body}.${createHmac("sha256", first.publicKey.export({ format: "pem", type: "spki" })).update(body).digest("base64url")}`; })()],
      ["embedded key header", sign(claims, { alg: "RS256", kid: "k1", jwk: jwk(second.publicKey, "k1") })],
      ["remote key URL header", sign(claims, { alg: "RS256", kid: "k1", jku: "https://attacker.example/jwks.json" })],
      ["critical header", sign(claims, { alg: "RS256", kid: "k1", crit: ["exp"] })],
      ["wrong issuer", sign({ ...claims, iss: "https://other.us.auth0.com/" })],
      ["issuer without trailing slash", sign({ ...claims, iss: `https://${domain}` })],
      ["wrong audience", sign({ ...claims, aud: "https://other.example/api" })],
      ["missing session claim", sign({ ...claims, [sessionClaim]: undefined })],
      ["un-namespaced sid only", sign({ ...claims, [sessionClaim]: undefined, sid: "auth0-session-1" })],
      ["empty subject", sign({ ...claims, sub: "" })],
      ["expired", sign({ ...claims, iat: seconds - 400, exp: seconds - 1 })],
      ["issued in the future", sign({ ...claims, iat: seconds + 120, exp: seconds + 400 })],
      ["not yet valid", sign({ ...claims, nbf: seconds + 120 })],
      ["lifetime above the configured maximum", sign({ ...claims, iat: seconds - 10, exp: seconds + 3_600 })],
      ["missing issued-at", sign({ ...claims, iat: undefined })],
      ["two segments", `${h}.${p}`],
      ["oversized", "a".repeat(8_193)],
    ];
    for (const [name, value] of cases) await assert.rejects(client.verify(value), refused("unauthenticated"), name);
  });
});

test("key rotation refreshes once for an unknown kid and rate-limits forged kids", async () => {
  await keyServer(async (url, control) => {
    const clock = { value: now }, client = provider(url, clock);
    await client.verify(sign());
    control.keys = [jwk(first.publicKey, "k1"), jwk(second.publicKey, "k2")];
    clock.value += 61_000;
    const rotated = sign({ ...claims, iat: seconds + 51, exp: seconds + 351 }, { alg: "RS256", kid: "k2" }, second.privateKey);
    assert.equal((await client.verify(rotated)).subject, "auth0|account-1");
    assert.equal(control.requests, 2);
    for (let index = 0; index < 5; index++) {
      await assert.rejects(client.verify(sign(claims, { alg: "RS256", kid: `forged-${index}` })), refused("unauthenticated"));
    }
    assert.equal(control.requests, 2, "unknown kids within a minute do not refetch");
  });
});

test("key outages fail closed without cached keys and keep working briefly with them", async () => {
  await keyServer(async (url, control) => {
    control.status = 503;
    await assert.rejects(provider(url).verify(sign()), refused("identity_unavailable"));
    control.status = 200; control.raw = "x".repeat(70_000);
    await assert.rejects(provider(url).verify(sign()), refused("identity_unavailable"));
    control.raw = JSON.stringify({ keys: [jwk(weak.publicKey, "k1")] });
    await assert.rejects(provider(url).verify(sign(claims, undefined, weak.privateKey)), refused("identity_unavailable"));
    control.raw = undefined;
    const clock = { value: now }, client = provider(url, clock);
    await client.verify(sign());
    control.status = 500;
    clock.value += 11 * 60_000;
    const later = { ...claims, iat: seconds + 650, exp: seconds + 900 };
    assert.equal((await client.verify(sign(later))).subject, "auth0|account-1", "cached keys survive a short outage");
    clock.value += 60 * 60_000;
    await assert.rejects(client.verify(sign({ ...claims, iat: seconds + 4_250, exp: seconds + 4_500 })), refused("identity_unavailable"));
  });
});

test("a key-endpoint outage with cached keys refetches at most once a minute instead of on every request", async () => {
  await keyServer(async (url, control) => {
    const clock = { value: now }, client = provider(url, clock);
    await client.verify(sign());
    control.status = 500;
    clock.value += 11 * 60_000;
    const later = sign({ ...claims, iat: seconds + 650, exp: seconds + 900 });
    await client.verify(later);
    assert.equal(control.requests, 2);
    for (let index = 0; index < 5; index++) await client.verify(later);
    assert.equal(control.requests, 2, "stale cached keys are served without a fetch per request");
    clock.value += 61_000;
    await client.verify(sign({ ...claims, iat: seconds + 711, exp: seconds + 960 }));
    assert.equal(control.requests, 3, "the outage is retried after a minute");
    control.status = 200;
    clock.value += 61_000;
    await client.verify(sign({ ...claims, iat: seconds + 772, exp: seconds + 1_020 }));
    assert.equal(control.requests, 4);
    await client.verify(sign({ ...claims, iat: seconds + 772, exp: seconds + 1_020 }));
    assert.equal(control.requests, 4, "a recovered key set is cached again");
  });
});

test("configuration refuses URLs, plain claims and unbounded lifetimes", () => {
  const base = { domain, audience, sessionClaim };
  for (const bad of [{ ...base, domain: `https://${domain}/` }, { ...base, domain: "localhost" }, { ...base, sessionClaim: "sid" },
    { ...base, sessionClaim: "http://automatecli.dhruvsaroha.space/sid" }, { ...base, audience: "" }, { ...base, maxTokenSeconds: 86_400 }]) {
    assert.throws(() => new Auth0AccessTokenProvider(bad));
  }
  assert.throws(() => new Auth0AccessTokenProvider(base, { jwksUrlForTests: "http://example.com/jwks.json" }));
  assert.equal(new Auth0AccessTokenProvider(base).issuer, issuer);
});
