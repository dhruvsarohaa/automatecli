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
