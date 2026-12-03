import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { once } from "node:events";
import test from "node:test";
import { authenticateRequest, AuthenticationError, HttpIntrospectionProvider, type IdentityProvider, type IntrospectionConfiguration } from "../server/hosted/auth";

const issuer = "https://identity.example.test";
const now = Date.parse("2026-11-17T00:00:00.000Z");
const identity = { active: true, sub: "account-1", sid: "session-1", exp: now / 1000 + 60, aud: "automatecli", iss: issuer, token_type: "Bearer" };
const principal = { issuer, subject: "account-1", sessionId: "session-1", expiresAt: new Date(identity.exp * 1000).toISOString() };
const configuration = (endpoint: string): IntrospectionConfiguration => ({ endpoint, issuer, audience: "automatecli", clientId: "service:client", clientSecret: "secret+with spaces:and/slashes", timeoutMs: 500 });

async function fixture(handler: (request: IncomingMessage, response: ServerResponse) => void, execute: (endpoint: string) => Promise<void>) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  try { await execute(`http://127.0.0.1:${address.port}/introspect`); }
  finally { server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
}

function provider(endpoint: string) { return new HttpIntrospectionProvider(configuration(endpoint), { now: () => now, allowLoopbackHttpForTests: true }); }
function authenticationError(code: AuthenticationError["code"]) {
  return (error: unknown) => error instanceof AuthenticationError && error.code === code && error.status === (code === "unauthenticated" ? 401 : 503);
}

test("introspection sends confidential form credentials and returns only server-verified identity", async () => {
  let requestCount = 0;
  await fixture((request, response) => {
    requestCount++;
    assert.equal(request.method, "POST");
    assert.equal(request.url, "/introspect");
    assert.equal(request.headers["content-type"], "application/x-www-form-urlencoded");
    const basic = Buffer.from(request.headers.authorization!.slice(6), "base64").toString();
    assert.equal(basic, "service%3Aclient:secret%2Bwith+spaces%3Aand%2Fslashes");
    let body = "";
    request.on("data", bytes => { body += bytes; });
    request.on("end", () => {
      const form = new URLSearchParams(body);
      assert.equal(form.get("token"), "opaque+/token==");
      assert.equal(form.get("token_type_hint"), "access_token");
      response.end(JSON.stringify({ ...identity, tenantId: "attacker-tenant", workspaceId: "attacker-workspace", email: "private@example.test" }));
    });
  }, async endpoint => {
    const result = await provider(endpoint).verify("opaque+/token==");
    assert.deepEqual(result, principal);
    assert.ok(Object.isFrozen(result));
  });
  assert.equal(requestCount, 1);
});

test("reusing a token always rechecks provider state and denies a newly revoked session", async () => {
  let active = true, requests = 0;
  await fixture((_request, response) => { requests++; response.end(JSON.stringify({ ...identity, active })); }, async endpoint => {
    const client = provider(endpoint);
    assert.deepEqual(await client.verify("same-token"), principal);
    active = false;
    await assert.rejects(client.verify("same-token"), authenticationError("unauthenticated"));
  });
  assert.equal(requests, 2);
});

for (const [name, change] of [
  ["active flag is not true", { active: "true" }],
  ["session identity is missing", { sid: undefined }],
  ["subject is missing", { sub: undefined }],
  ["audience is missing", { aud: undefined }],
  ["audience is another service", { aud: ["other-service"] }],
  ["audience contains non-text claims", { aud: ["automatecli", 5] }],
  ["issuer differs", { iss: "https://another.example.test" }],
  ["expiration equals current time", { exp: now / 1000 }],
  ["expiration is a string", { exp: String(identity.exp) }],
  ["expiration overflows Date", { exp: 8_640_000_000_001 }],
  ["not-before is in the future", { nbf: now / 1000 + 1 }],
  ["token type requires unsupported proof", { token_type: "DPoP" }],
  ["session identity contains controls", { sid: "session\nforged" }],
] as const) {
  test(`introspection denies ${name}`, async () => {
    await fixture((_request, response) => response.end(JSON.stringify({ ...identity, ...change })), async endpoint => {
      await assert.rejects(provider(endpoint).verify("token"), authenticationError("unauthenticated"));
    });
  });
}

test("introspection accepts a matching audience within a list and optional claims may be omitted", async () => {
  await fixture((_request, response) => response.end(JSON.stringify({ active: true, sub: identity.sub, sid: identity.sid, exp: identity.exp, aud: ["other-service", "automatecli"] })), async endpoint => {
    assert.deepEqual(await provider(endpoint).verify("token"), principal);
  });
});

test("redirects never forward introspection tokens or confidential-client credentials", async () => {
  let requests = 0;
  await fixture((request, response) => {
    requests++;
    response.writeHead(307, { location: `http://${request.headers.host}/unexpected` });
    response.end();
  }, async endpoint => {
    await assert.rejects(provider(endpoint).verify("sensitive-token"), authenticationError("identity_unavailable"));
  });
  assert.equal(requests, 1);
});

test("identity-provider timeout denies access with a safe service error", async () => {
  await fixture((_request, _response) => {}, async endpoint => {
    const client = new HttpIntrospectionProvider({ ...configuration(endpoint), timeoutMs: 100 }, { now: () => now, allowLoopbackHttpForTests: true });
    await assert.rejects(client.verify("secret-token"), authenticationError("identity_unavailable"));
  });
});

for (const [name, status, body] of [
  ["provider error", 503, "server leaked private token: secret-token"],
  ["invalid provider JSON", 200, "secret-token is not JSON"],
  ["non-object provider response", 200, "[]"],
  ["oversized provider response", 200, JSON.stringify({ ...identity, padding: "x".repeat(65_536) })],
] as const) {
  test(`${name} denies access and cannot expose provider response bodies`, async () => {
    await fixture((_request, response) => { response.statusCode = status; response.end(body); }, async endpoint => {
      await assert.rejects(provider(endpoint).verify("secret-token"), error => {
        assert.ok(error instanceof AuthenticationError);
        assert.equal(error.code, "identity_unavailable");
        assert.equal(error.message, "Identity verification is unavailable.");
        assert.ok(!String(error.stack).includes("secret-token"));
        return true;
      });
    });
  });
}

test("HTTPS is required outside explicit loopback fixtures", () => {
  for (const endpoint of ["http://127.0.0.1:1/introspect", "http://localhost:1/introspect", "https://user:secret@identity.example.test/introspect", "https://identity.example.test/introspect?token=secret", "https://identity.example.test/introspect#fragment"]) {
    assert.throws(() => new HttpIntrospectionProvider(configuration(endpoint)));
  }
  assert.throws(() => new HttpIntrospectionProvider(configuration("http://192.168.1.1/introspect"), { allowLoopbackHttpForTests: true }));
  assert.throws(() => new HttpIntrospectionProvider({ ...configuration("https://identity.example.test/introspect"), issuer: "http://identity.example.test" }));
  assert.throws(() => new HttpIntrospectionProvider({ ...configuration("https://identity.example.test/introspect"), timeoutMs: 99 }));
});

function request(header?: string, rawHeaders: string[] = header ? ["Authorization", header] : []) {
  return { headers: { authorization: header, cookie: "session=forged" }, rawHeaders };
}

test("only one well-formed Bearer header reaches the identity provider", async () => {
  let verified = 0;
  const identityProvider: IdentityProvider = { async verify(token) { verified++; assert.equal(token, "opaque-token"); return principal; } };
  for (const candidate of [request(), request("Basic secret"), request("Bearer opaque-token "), request("Bearer  opaque-token"), request("Bearer x,y"), request("Bearer " + "x".repeat(8193)), request("Bearer opaque-token", ["authorization", "Bearer opaque-token", "Authorization", "Bearer another-token"])]) {
    await assert.rejects(authenticateRequest(candidate, identityProvider), authenticationError("unauthenticated"));
  }
  assert.equal(verified, 0);
  assert.deepEqual(await authenticateRequest(request("bEaReR opaque-token"), identityProvider), principal);
  assert.equal(verified, 1);
});

test("unclassified identity-provider errors are safe and fail closed", async () => {
  const identityProvider: IdentityProvider = { async verify() { throw new Error("private credential and token"); } };
  await assert.rejects(authenticateRequest(request("Bearer opaque-token"), identityProvider), error => {
    assert.ok(error instanceof AuthenticationError);
    assert.equal(error.code, "identity_unavailable");
    assert.equal(error.message, "Identity verification is unavailable.");
    return true;
  });
});
