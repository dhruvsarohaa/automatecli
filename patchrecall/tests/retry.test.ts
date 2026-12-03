import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { HttpStatusError, MODEL_RETRY_POLICY, backoffDelay, classifyRetry, describeRetry, modelRetryPolicy, parseRetryAfter, withRetry, type RetryEvent, type RetryPolicy } from "../server/retry";
import { modelJson } from "../server/model-endpoint";
import { generateText } from "../server/text-model";
import { classifyFailure, classifyRun, FAILURE_CLASSES } from "../server/failure-classifier";
import { defaults } from "../server/store";
import type { Run, Settings } from "../server/types";

const policy: RetryPolicy = { maxAttempts: 3, baseDelayMs: 1_000, maxDelayMs: 20_000, totalTimeoutMs: 60_000, jitter: 0.5 };
const status = (code: number, retryAfterMs?: number) => new HttpStatusError(`HTTP ${code}`, code, retryAfterMs);
/** A clock and a sleep that move together, so waits cost no real time. */
function fakeTime() {
  let now = 1_000_000; const sleeps: number[] = [];
  return { sleeps, deps: { now: () => now, random: () => 0, sleep: async (ms: number) => { sleeps.push(ms); now += ms; } } };
}

test("backoff doubles each attempt, stays inside the jitter band and is capped", () => {
  assert.equal(backoffDelay(1, policy, () => 1), 1_000);
  assert.equal(backoffDelay(1, policy, () => 0), 500);
  assert.equal(backoffDelay(2, policy, () => 1), 2_000);
  assert.equal(backoffDelay(3, policy, () => 1), 4_000);
  assert.equal(backoffDelay(10, policy, () => 1), 20_000);
  assert.equal(backoffDelay(2, { ...policy, jitter: 0 }, () => 0.9), 2_000);
  for (let i = 0; i < 50; i++) { const delay = backoffDelay(2, policy); assert.ok(delay >= 1_000 && delay <= 2_000); }
});

test("a transient failure is retried with exponential waits and each retry is reported", async () => {
  const time = fakeTime(); const events: RetryEvent[] = []; let calls = 0;
  const result = await withRetry(async attempt => { calls++; if (attempt < 3) throw status(503); return "ok"; }, { policy, deps: { ...time.deps, random: () => 1 }, onRetry: event => { events.push(event); } });
  assert.equal(result, "ok"); assert.equal(calls, 3);
  assert.deepEqual(time.sleeps, [1_000, 2_000]);
  assert.deepEqual(events.map(event => [event.attempt, event.maxAttempts, event.delayMs, event.cause, event.status]), [[1, 3, 1_000, "server_error", 503], [2, 3, 2_000, "server_error", 503]]);
  assert.match(describeRetry(events[0]), /HTTP 503.*Retrying in 1\.0 s \(attempt 2 of 3\)/);
});

test("attempts are bounded: the last error is thrown and there is no wait after it", async () => {
  const time = fakeTime(); let calls = 0;
  await assert.rejects(withRetry(async () => { calls++; throw status(500); }, { policy, deps: time.deps }), /HTTP 500/);
  assert.equal(calls, 3); assert.equal(time.sleeps.length, 2);
});

test("429 and 5xx retry, other 4xx never do", async () => {
  for (const code of [429, 500, 502, 503, 504]) { let calls = 0; const time = fakeTime(); await assert.rejects(withRetry(async () => { calls++; throw status(code); }, { policy, deps: time.deps })); assert.equal(calls, 3, `HTTP ${code}`); }
  for (const code of [400, 401, 403, 404, 408, 409, 422, 501]) { let calls = 0; const time = fakeTime(); await assert.rejects(withRetry(async () => { calls++; throw status(code); }, { policy, deps: time.deps })); assert.equal(calls, 1, `HTTP ${code}`); assert.deepEqual(time.sleeps, []); }
});

test("dropped connections and timeouts retry; unrelated errors do not", () => {
  const fetchFailed = (code: string) => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("read failed"), { code }) });
  assert.deepEqual(classifyRetry(fetchFailed("ECONNRESET")), { retry: true, cause: "network" });
  assert.deepEqual(classifyRetry(fetchFailed("ETIMEDOUT")), { retry: true, cause: "timeout" });
  assert.equal(classifyRetry(fetchFailed("UND_ERR_SOCKET")).retry, true);
  assert.deepEqual(classifyRetry(new Error("socket hang up")), { retry: true, cause: "network" });
  assert.deepEqual(classifyRetry(new DOMException("deadline", "TimeoutError")), { retry: true, cause: "timeout" });
  assert.equal(classifyRetry(fetchFailed("ECONNREFUSED")).retry, false);
  assert.equal(classifyRetry(new DOMException("stopped", "AbortError")).retry, false);
  for (const message of ["Reviewer returned malformed review JSON.", "Model response exceeded the bounded response limit.", "bad model"]) assert.equal(classifyRetry(new Error(message)).retry, false);
});

test("Retry-After is honored when longer than the backoff, and parsed from seconds or a date", async () => {
  assert.equal(parseRetryAfter("7"), 7_000); assert.equal(parseRetryAfter("1.5"), 1_500); assert.equal(parseRetryAfter(null), undefined); assert.equal(parseRetryAfter("soon"), undefined);
  assert.equal(parseRetryAfter(new Date(10_000 + 4_000).toUTCString(), 10_000), 4_000);
  assert.equal(parseRetryAfter(new Date(1_000).toUTCString(), 10_000), 0);
  const time = fakeTime(); const events: RetryEvent[] = [];
  await withRetry(async attempt => { if (attempt === 1) throw status(429, 9_000); return "ok"; }, { policy, deps: time.deps, onRetry: event => { events.push(event); } });
  assert.deepEqual(time.sleeps, [9_000]); assert.equal(events[0].retryAfterMs, 9_000); assert.equal(events[0].cause, "rate_limit");
  const short = fakeTime();
  await withRetry(async attempt => { if (attempt === 1) throw status(429, 10); return "ok"; }, { policy, deps: short.deps });
  assert.deepEqual(short.sleeps, [500], "a short Retry-After never shortens the backoff");
});

test("a Retry-After longer than the cap, or than the time left, ends the retrying instead of waiting", async () => {
  const time = fakeTime(); let calls = 0;
  await assert.rejects(withRetry(async () => { calls++; throw status(429, 120_000); }, { policy, deps: time.deps }), /HTTP 429/);
  assert.equal(calls, 1); assert.deepEqual(time.sleeps, []);
  const tight = fakeTime(); calls = 0;
  await assert.rejects(withRetry(async () => { calls++; throw status(429, 15_000); }, { policy: { ...policy, totalTimeoutMs: 10_000 }, deps: tight.deps }));
  assert.equal(calls, 1);
});

test("the total time cap stops retries even with attempts left", async () => {
  let now = 0; const sleeps: number[] = []; let calls = 0;
  const deps = { now: () => now, random: () => 1, sleep: async (ms: number) => { sleeps.push(ms); now += ms; } };
  await assert.rejects(withRetry(async () => { calls++; now += 2_500; throw status(503); }, { policy: { ...policy, maxAttempts: 10, totalTimeoutMs: 7_000 }, deps }));
  assert.deepEqual(sleeps, [1_000]); assert.equal(calls, 2);
});

test("an aborted signal stops at once, including during a wait", async () => {
  let calls = 0;
  const before = new AbortController(); before.abort();
  await assert.rejects(withRetry(async () => { calls++; return "never"; }, { policy, signal: before.signal }));
  assert.equal(calls, 0);

  const during = new AbortController(); const waits: number[] = [];
  const pending = withRetry(async () => { calls++; throw status(503); }, { policy, signal: during.signal, deps: { random: () => 1, sleep: (ms, signal) => new Promise<void>((_, reject) => { waits.push(ms); signal?.addEventListener("abort", () => reject(signal.reason), { once: true }); }) } });
  await new Promise(resolve => setImmediate(resolve));
  during.abort(new Error("Stopped by you."));
  await assert.rejects(pending, /Stopped by you/);
  assert.equal(calls, 1); assert.deepEqual(waits, [1_000]);

  // The real sleep honors the signal too.
  const real = new AbortController(); calls = 0;
  const started = Date.now();
  const realPending = withRetry(async () => { calls++; throw status(503); }, { policy: { ...policy, baseDelayMs: 30_000, maxDelayMs: 30_000 }, signal: real.signal });
  setTimeout(() => real.abort(), 30);
  await assert.rejects(realPending);
  assert.equal(calls, 1); assert.ok(Date.now() - started < 5_000);
});

test("an abort that arrives as the operation's own error is not retried", async () => {
  const controller = new AbortController(); let calls = 0;
  await assert.rejects(withRetry(async () => { calls++; controller.abort(); throw new TypeError("fetch failed", { cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }) }); }, { policy, signal: controller.signal, deps: fakeTime().deps }));
  assert.equal(calls, 1);
});

test("the policy is three attempts by default and can be tuned from the environment", () => {
  assert.equal(MODEL_RETRY_POLICY.maxAttempts, 3);
  assert.equal(modelRetryPolicy(5_000, {}).totalTimeoutMs, 5_000);
  assert.equal(modelRetryPolicy(undefined, { AUTOMATECLI_MODEL_RETRIES: "1" }).maxAttempts, 1);
  assert.equal(modelRetryPolicy(undefined, { AUTOMATECLI_MODEL_RETRIES: "9" }).maxAttempts, 3);
  assert.equal(modelRetryPolicy(undefined, { AUTOMATECLI_MODEL_RETRY_BASE_MS: "5" }).baseDelayMs, 5);
});

async function scriptedServer(t: import("node:test").TestContext, replies: { status: number; headers?: Record<string, string>; body?: unknown }[]) {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    hits.push(`${req.method} ${req.url}`);
    const reply = replies[Math.min(hits.length - 1, replies.length - 1)];
    res.writeHead(reply.status, { "Content-Type": "application/json", ...reply.headers }); res.end(JSON.stringify(reply.body ?? {}));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(async () => { server.closeAllConnections(); server.close(); await once(server, "close"); });
  return { hits, url: new URL(`http://127.0.0.1:${(server.address() as { port: number }).port}/v1/chat/completions`) };
}
const fastPolicy: RetryPolicy = { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 50, totalTimeoutMs: 5_000, jitter: 0 };

test("modelJson repeats a 503 then a 429 and returns the third answer, reporting each retry", async t => {
  const server = await scriptedServer(t, [{ status: 503 }, { status: 429, headers: { "Retry-After": "0" } }, { status: 200, body: { ok: true } }]);
  const events: RetryEvent[] = [];
  const data = await modelJson(server.url, { method: "POST", body: "{}" }, AbortSignal.timeout(10_000), undefined, { policy: fastPolicy, onRetry: event => { events.push(event); } });
  assert.deepEqual(data, { ok: true }); assert.equal(server.hits.length, 3);
  assert.deepEqual(events.map(event => event.status), [503, 429]);
});

test("modelJson sends a 400 or 401 once and keeps the error", async t => {
  for (const code of [400, 401]) {
    const server = await scriptedServer(t, [{ status: code }]); const events: RetryEvent[] = [];
    await assert.rejects(modelJson(server.url, { method: "POST", body: "{}" }, AbortSignal.timeout(10_000), undefined, { policy: fastPolicy, onRetry: event => { events.push(event); } }), new RegExp(`HTTP ${code}`));
    assert.equal(server.hits.length, 1); assert.equal(events.length, 0);
  }
});

test("modelJson without a retry option behaves as before: one request", async t => {
  const server = await scriptedServer(t, [{ status: 503 }, { status: 200, body: { ok: true } }]);
  await assert.rejects(modelJson(server.url, { method: "POST", body: "{}" }, AbortSignal.timeout(10_000)), /HTTP 503/);
  assert.equal(server.hits.length, 1);
});

test("modelJson gives up after the bounded attempts and a dropped connection is retried", async t => {
  const exhausted = await scriptedServer(t, [{ status: 503 }]);
  await assert.rejects(modelJson(exhausted.url, { method: "POST", body: "{}" }, AbortSignal.timeout(10_000), undefined, { policy: fastPolicy }), /HTTP 503/);
  assert.equal(exhausted.hits.length, 3);
  let hits = 0;
  const flaky = createServer((req, res) => { hits++; if (hits === 1) { req.socket.destroy(); return; } res.setHeader("Content-Type", "application/json"); res.end("{\"ok\":1}"); });
  flaky.listen(0, "127.0.0.1"); await once(flaky, "listening");
  t.after(async () => { flaky.closeAllConnections(); flaky.close(); await once(flaky, "close"); });
  const events: RetryEvent[] = [];
  const data = await modelJson(new URL(`http://127.0.0.1:${(flaky.address() as { port: number }).port}/`), { method: "POST", body: "{}" }, AbortSignal.timeout(10_000), undefined, { policy: fastPolicy, onRetry: event => { events.push(event); } });
  assert.deepEqual(data, { ok: 1 }); assert.equal(hits, 2); assert.equal(events[0].cause, "network");
});

test("generateText repeats a transient failure, honors Retry-After and reports the retry", async t => {
  const original = globalThis.fetch; t.after(() => { globalThis.fetch = original; });
  const previous = process.env.AUTOMATECLI_MODEL_RETRY_BASE_MS; process.env.AUTOMATECLI_MODEL_RETRY_BASE_MS = "5";
  t.after(() => { if (previous === undefined) delete process.env.AUTOMATECLI_MODEL_RETRY_BASE_MS; else process.env.AUTOMATECLI_MODEL_RETRY_BASE_MS = previous; });
  const settings: Settings = { ...defaults(), model: "ollama/fixture", timeoutSeconds: 30, codingConnection: { mode: "local", provider: "ollama", baseUrl: "http://127.0.0.1:11434" } };
  let calls = 0; const events: RetryEvent[] = [];
    globalThis.fetch = (async (url: unknown) => { if (/\/api\/(?:ps|show)$/.test(String(url))) return Response.json({}); calls++; return calls < 3 ? new Response("", { status: calls === 1 ? 503 : 429, headers: calls === 2 ? { "Retry-After": "0" } : {} }) : Response.json({ message: { content: "answer" }, done: true, done_reason: "stop" }); }) as typeof fetch;
  assert.equal(await generateText(settings, "hello", undefined, { onRetry: event => { events.push(event); } }), "answer");
  assert.equal(calls, 3); assert.deepEqual(events.map(event => event.status), [503, 429]);
  calls = 0; globalThis.fetch = (async (url: unknown) => { if (/\/api\/(?:ps|show)$/.test(String(url))) return Response.json({}); calls++; return new Response("", { status: 401 }); }) as typeof fetch;
  await assert.rejects(generateText(settings, "hello"), /HTTP 401/); assert.equal(calls, 1);
  calls = 0; globalThis.fetch = (async (url: unknown) => { if (/\/api\/(?:ps|show)$/.test(String(url))) return Response.json({}); calls++; return new Response("", { status: 400 }); }) as typeof fetch;
  await assert.rejects(generateText(settings, "hello"), /HTTP 400/); assert.equal(calls, 1);
  const controller = new AbortController(); calls = 0;
  globalThis.fetch = (async (url: unknown) => { if (/\/api\/(?:ps|show)$/.test(String(url))) return Response.json({}); calls++; controller.abort(); throw new TypeError("fetch failed", { cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }) }); }) as typeof fetch;
  await assert.rejects(generateText(settings, "hello", controller.signal)); assert.equal(calls, 1);
});

const failedRun = (error: string, phase = "edit", status: Run["status"] = "blocked") => ({ status, error, phases: [{ id: phase, status: "failed", detail: error }] }) as unknown as Run;

test("the classifier names rate limits, timeouts, crashes, auth, config and network failures", () => {
  const cases: [string, string][] = [
    ["Selected model request failed (HTTP 429). Check access, availability and limits.", "rate_limit"],
    ["RESOURCE_EXHAUSTED: quota exceeded for this project", "rate_limit"],
    ["Provider returned: rate limit reached, try again later", "rate_limit"],
    ["Aider timed out after 600 seconds", "timeout"],
    ["The operation was aborted due to timeout", "timeout"],
    ["connect ETIMEDOUT 10.0.0.1:443", "timeout"],
    ["Aider exited with code 1", "crash"],
    ["Traceback (most recent call last):\n  File \"aider\"", "crash"],
    ["The coding tool created an unexpected commit. Inspect the worktree before continuing.", "crash"],
    ["Model endpoint returned HTTP 401. Check the model, endpoint, authentication and provider availability.", "auth"],
    ["Selected model request failed (HTTP 403).", "auth"],
    ["Codex is not signed in. Run codex login.", "auth"],
    ["A Gemini key is required for the selected model.", "config"],
    ["Choose a coding model in Connections first.", "config"],
    ["No validation command could be detected. Configure a check in Repository settings.", "config"],
    ["spawn aider ENOENT", "config"],
    ["Set a valid model endpoint, for example http://127.0.0.1:11434/v1.", "config"],
    ["fetch failed: ECONNRESET", "network"],
    ["Model endpoint returned HTTP 503. Check the model, endpoint, authentication and provider availability.", "network"],
    ["Model endpoint returned HTTP 404. Check the model, endpoint, authentication and provider availability.", "config"],
    ["request failed: socket hang up", "network"],
    ["connect ECONNREFUSED 127.0.0.1:11434", "network"],
    ["Validation still fails at the attempt limit. Inspect the checks and preserved worktree.", "unknown"],
    ["", "unknown"],
  ];
  for (const [error, expected] of cases) assert.equal(classifyFailure({ error }), expected, error);
  assert.equal(classifyFailure({ error: "weird", exitCode: 3 }), "crash");
  assert.equal(classifyFailure({ error: "weird", exitCode: 0 }), "unknown");
  assert.equal(classifyFailure({ error: "HTTP 401 after HTTP 503" }), "auth", "a permanent status wins over a retryable one");
  for (const [, expected] of cases) assert.ok((FAILURE_CLASSES as readonly string[]).includes(expected));
});

test("a failed run is classified from its error and a finished or stopped one is not", () => {
  assert.equal(classifyRun(failedRun("Review incomplete: Selected model request failed (HTTP 429).", "review")), "rate_limit");
  assert.equal(classifyRun(failedRun("Aider exited with code 2", "edit", "failed")), "crash");
  assert.equal(classifyRun(failedRun("anything", "edit", "cancelled")), null);
  assert.equal(classifyRun({ status: "completed", phases: [], error: undefined } as unknown as Run), null);
  assert.equal(classifyRun({ status: "awaiting_memory", phases: [] } as unknown as Run), null);
});
