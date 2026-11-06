import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseReview, greptileAccountReady, GREPTILE_CONTRACT_VERSION } from "../server/review";
import { execute, redact } from "../server/process";
import { applySecurityHeaders, localRequestAllowed } from "../server/api";

test("review parsing recognizes explicit findings and never infers clean from status", () => {
  assert.deepEqual(parseReview('{"findings":[]}').findings, []);
  assert.equal(parseReview('{"data":{"comments":[{"path":"src/Main.java","body":"Validate the input.","line":8}]}}').findings[0].file, "src/Main.java");
  assert.throws(() => parseReview('{"status":"completed"}'), /Unrecognized/);
  assert.throws(() => parseReview('{"comments":[{}]}'), /readable text/);
  assert.throws(() => parseReview("plain text"), /valid JSON/);
  assert.throws(() => parseReview('{"status":"running","findings":[]}'), /not a completed review/);
  assert.throws(() => parseReview('{"review":{"status":"failed","comments":[]}}'), /not a completed review/);
  assert.throws(() => parseReview('{"status":"unknown_status","findings":[]}'), /not a completed review/);
  assert.throws(() => parseReview('{"status":"completed","review":{"status":"failed","findings":[]}}'), /not a completed review/);

  // Sanitized real Greptile 3.6.2 response
  const fixturePath = fileURLToPath(new URL("./fixtures/greptile-sanitized-3.6.2.json", import.meta.url));
  const realFixture = readFileSync(fixturePath, "utf8");
  const parsed = parseReview(realFixture);
  assert.equal(parsed.contractVersion, GREPTILE_CONTRACT_VERSION);
  assert.equal(parsed.findings.length, 1);
  assert.equal(parsed.findings[0].file, "src/math.ts");
  assert.equal(parsed.findings[0].line, 14);
  assert.equal(parsed.findings[0].severity, "P1");

  // Commit SHA matching
  assert.throws(
    () => parseReview('{"status":"completed","headSha":"abc1111","findings":[]}', { expectedSha: "def2222" }),
    /does not match expected|expected/
  );
  assert.doesNotThrow(
    () => parseReview('{"status":"completed","headSha":"abc111122223333","findings":[]}', { expectedSha: "abc1111" })
  );
});
test("the local API rejects cross-origin commands and DNS-rebinding hosts", () => {
  const origin = "http://127.0.0.1:3000";
  assert.equal(localRequestAllowed({ method: "POST", headers: { host: "127.0.0.1:3000", origin, "content-type": "application/json" } }, origin), true);
  assert.equal(localRequestAllowed({ method: "POST", headers: { host: "127.0.0.1:3000", origin: "https://other.example", "content-type": "application/json" } }, origin), false);
  assert.equal(localRequestAllowed({ method: "GET", headers: { host: "other.example:3000" } }, origin), false);
});
test("the local API refuses GETs a browser labels as coming from another site", () => {
  const origin = "http://127.0.0.1:3000";
  const get = (site?: string) => localRequestAllowed({ method: "GET", headers: { host: "127.0.0.1:3000", ...(site ? { "sec-fetch-site": site } : {}) } }, origin);
  assert.equal(get("cross-site"), false, "an <img> or link from another site carries no Origin");
  assert.equal(get("same-site"), false, "another port on 127.0.0.1 is the same site but not the same origin");
  assert.equal(get("same-origin"), true);
  assert.equal(get("none"), true, "a URL typed into the address bar");
  assert.equal(get(), true, "non-browser clients send no fetch metadata");
  assert.equal(localRequestAllowed({ method: "POST", headers: { host: "127.0.0.1:3000", origin, "content-type": "application/json", "sec-fetch-site": "cross-site" } }, origin), false);
});
test("every response refuses to be framed and to be sniffed as another type", () => {
  const headers = new Map<string, string>();
  applySecurityHeaders({ setHeader: (name: string, value: string) => { headers.set(name, value); return undefined as never; } });
  assert.equal(headers.get("X-Frame-Options"), "DENY");
  assert.equal(headers.get("Content-Security-Policy"), "frame-ancestors 'none'");
  assert.equal(headers.get("X-Content-Type-Options"), "nosniff");
});
test("Greptile's zero exit status does not make a signed-out account ready", () => {
  assert.equal(greptileAccountReady(0, "Not signed in. Run greptile login."), false);
  assert.equal(greptileAccountReady(0, ""), false);
  assert.equal(greptileAccountReady(0, "developer@example.test\norg_test Example"), true);
});
test("credentials are removed from saved logs", () => {
  const original = process.env.PATCHRECALL_TEST_TOKEN; process.env.PATCHRECALL_TEST_TOKEN = "example-test-secret-value";
  try { assert.equal(redact("token example-test-secret-value"), "token [redacted]"); } finally { if (original === undefined) delete process.env.PATCHRECALL_TEST_TOKEN; else process.env.PATCHRECALL_TEST_TOKEN = original; }
});
test("commands are terminated at the configured timeout", async () => {
  await assert.rejects(execute({ command: process.execPath, args: ["-e", "setTimeout(()=>{},30000)"] }, { timeoutMs: 100 }), /timed out/);
});
