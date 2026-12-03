import test from "node:test";
import assert from "node:assert/strict";
import { startHostedServer } from "../server/hosted/index";

test("an HTTPS origin cannot enable a public plaintext listener", async () => {
  for (const hostname of ["0.0.0.0", "::", "192.168.1.10", "api.example.test"]) {
    await assert.rejects(startHostedServer({ NODE_ENV: "test", HOSTED_HOST: hostname, HOSTED_PUBLIC_ORIGIN: "https://api.example.test" }), /requires a loopback listener/);
  }
});

test("enabling runner artifacts requires dispatch, a dedicated login and an absolute directory", async () => {
  const origin = { NODE_ENV: "test", HOSTED_PUBLIC_ORIGIN: "https://api.example.test" } as const;
  await assert.rejects(startHostedServer({ ...origin, HOSTED_RUNNER_ARTIFACT_DATABASE_URL: "postgres://fixture" }), /Runner artifacts require dispatch/);
  await assert.rejects(startHostedServer({ ...origin, HOSTED_RUNNER_DATABASE_URL: "postgres://runner", HOSTED_RUNNER_DISPATCH_DATABASE_URL: "postgres://worker",
    HOSTED_RUNNER_ARTIFACT_DATABASE_URL: "postgres://fixture", HOSTED_RUNNER_ARTIFACT_DIRECTORY: "relative/fixtures" }), /absolute private directory/);
});

test("Auth0 identity mode requires its tenant, session claim and dedicated identity login", async () => {
  const origin = { NODE_ENV: "test", HOSTED_PUBLIC_ORIGIN: "https://api.example.test" } as const;
  const auth0 = { ...origin, HOSTED_IDENTITY_MODE: "auth0", HOSTED_AUTH0_DOMAIN: "automatecli-test.us.auth0.com",
    HOSTED_IDENTITY_AUDIENCE: "https://automatecli.dhruvsaroha.space/api", HOSTED_AUTH0_SESSION_CLAIM: "https://automatecli.dhruvsaroha.space/sid" } as const;
  await assert.rejects(startHostedServer({ ...origin, HOSTED_IDENTITY_MODE: "cookies" }), /must be introspection or auth0/);
  await assert.rejects(startHostedServer(auth0), /Missing hosted configuration: HOSTED_IDENTITY_DATABASE_URL/);
  await assert.rejects(startHostedServer({ ...auth0, HOSTED_AUTH0_DOMAIN: "https://automatecli-test.us.auth0.com/" }), /bare Auth0 tenant host/);
  await assert.rejects(startHostedServer({ ...auth0, HOSTED_AUTH0_SESSION_CLAIM: "sid" }), /namespaced HTTPS URL|Invalid URL/);
  await assert.rejects(startHostedServer({ ...auth0, HOSTED_IDENTITY_MAX_TOKEN_SECONDS: "86400" }), /between 60 and 3600/);
});

test("a refused Auth0 startup leaves no database pool open", async () => {
  const { Pool } = await import("pg");
  const opened = new Set<object>(), ended = new Set<object>();
  const prototype = Pool.prototype as unknown as { on: (...args: unknown[]) => unknown; end: () => Promise<void> };
  const originalEnd = prototype.end, ownEnd = Object.hasOwn(prototype, "end");
  prototype.on = function (this: object, ...args: unknown[]) { opened.add(this); return Object.getPrototypeOf(Pool.prototype).on.apply(this, args); };
  prototype.end = function (this: object) { ended.add(this); return originalEnd.call(this); };
  try {
    const auth0 = { NODE_ENV: "test", HOSTED_PUBLIC_ORIGIN: "https://api.example.test", HOSTED_IDENTITY_MODE: "auth0", HOSTED_AUTH0_DOMAIN: "automatecli-test.us.auth0.com",
      HOSTED_IDENTITY_AUDIENCE: "https://automatecli.dhruvsaroha.space/api", HOSTED_AUTH0_SESSION_CLAIM: "https://automatecli.dhruvsaroha.space/sid",
      HOSTED_IDENTITY_DATABASE_URL: "postgres://identity@127.0.0.1:9/fixture" } as const;
    await assert.rejects(startHostedServer({ ...auth0, HOSTED_AUTH0_CLIENT_ID: "x" }), /console application's client ID/);
    await assert.rejects(startHostedServer({ ...auth0, HOSTED_AUTH0_CLIENT_ID: "abcdEFGH1234" }), /Missing hosted configuration: HOSTED_DATABASE_URL/);
    assert.deepEqual([...opened].filter(pool => !ended.has(pool)).length, 0, "every pool created before the refusal is closed");
  } finally {
    delete (prototype as { on?: unknown }).on;
    if (ownEnd) prototype.end = originalEnd; else delete (prototype as { end?: unknown }).end;
  }
});
