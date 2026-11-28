import { connectionsRoute, timeoutSetting, timeoutSettingLocation } from "../server/ui-routes";
import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import { readFile, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { HOSTED_MODEL_TIMEOUT_MS, ModelTimeoutError, describeModelTimeout, explainModelFailure, isLocalModel, modelDeadline, modelTimeout, settingTimeoutMs } from "../server/model-timeout";
import { generateText } from "../server/text-model";
import { longFetch } from "../server/long-fetch";
import { modelJson } from "../server/model-endpoint";
import { withRetry, type RetryPolicy } from "../server/retry";
import { classifyFailure } from "../server/failure-classifier";
import { defaults, Store } from "../server/store";
import { Workflow } from "../server/workflow";
import { git } from "../server/process";
import { inspectProject } from "../server/projects";
import { getDefaultRegistry } from "../server/engines";
import type { MemoryEngine } from "../server/memory";
import type { Run, Settings } from "../server/types";

const local = (overrides: Partial<Settings> = {}): Settings => ({ ...defaults(), model: "ollama/qwen2.5-coder:7b", timeoutSeconds: 600, codingConnection: { mode: "local", provider: "ollama", baseUrl: "http://127.0.0.1:11434" }, ...overrides });
const hosted = (overrides: Partial<Settings> = {}): Settings => ({ ...defaults(), model: "gemini/gemini-2.5-flash", timeoutSeconds: 600, codingConnection: { mode: "api", provider: "gemini" }, ...overrides });

/** A model server that answers `reply` after `delayMs`, counting the requests it received. */
async function slowModel(t: import("node:test").TestContext, delayMs: number, reply: unknown = { message: { content: "the plan" } }) {
  const counter = { hits: 0 };
  const server: Server = createServer((req, res) => {
    if (req.url === "/api/ps" || req.url === "/api/show") {
      req.resume(); res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(req.url === "/api/ps" ? { models: [{ name: "qwen2.5-coder:7b", context_length: 131072 }] } : { model_info: { "qwen.context_length": 131072 } })); return;
    }
    counter.hits++; req.resume();
    const timer = setTimeout(() => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ ...reply as object, done: true, done_reason: "stop" })); }, delayMs);
    res.on("close", () => clearTimeout(timer));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(async () => { server.closeAllConnections(); server.close(); await once(server, "close"); });
  return { counter, base: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
}

test("a local model gets the run-wide limit; a hosted model keeps the short per-call default and never exceeds the setting", () => {
  assert.equal(isLocalModel(local()), true);
  assert.equal(isLocalModel(local({ codingConnection: { mode: "local", provider: "compatible", baseUrl: "http://localhost:1234/v1" } })), true);
  assert.equal(isLocalModel(local({ codingConnection: { mode: "local", provider: "ollama", baseUrl: "" } })), true, "Ollama without an address uses 127.0.0.1");
  assert.equal(isLocalModel(hosted()), false);
  assert.equal(isLocalModel(hosted({ codingConnection: { mode: "api", provider: "compatible", baseUrl: "https://api.example.com/v1" } })), false);
  assert.equal(isLocalModel({ ...hosted(), codingConnection: undefined }), false);
  assert.equal(isLocalModel(local({ codingConnection: { mode: "account", provider: "compatible", tool: "codex" } as Settings["codingConnection"] })), false);

  // The default "Timeout (seconds)" is 600, and the old hard-coded 90 s no longer undercuts it for a local model.
  assert.equal(defaults().timeoutSeconds, 600);
  assert.deepEqual(modelTimeout(local()), { ms: 600_000, local: true, fromSetting: true });
  assert.equal(modelTimeout(local(), 90_000).ms, 600_000);
  assert.equal(modelTimeout(local(), 180_000).ms, 600_000);
  assert.equal(modelTimeout(local({ timeoutSeconds: 1800 })).ms, 1_800_000);
  assert.equal(modelTimeout(local({ timeoutSeconds: 120 }), 90_000).ms, 120_000, "the user's smaller setting still bounds a local call");

  assert.deepEqual(modelTimeout(hosted()), { ms: HOSTED_MODEL_TIMEOUT_MS, local: false, fromSetting: false });
  assert.equal(HOSTED_MODEL_TIMEOUT_MS, 90_000);
  assert.equal(modelTimeout(hosted(), 180_000).ms, 180_000);
  assert.equal(modelTimeout(hosted({ timeoutSeconds: 60 })).ms, 60_000);
  assert.equal(modelTimeout(hosted({ timeoutSeconds: 60 })).fromSetting, true);
  assert.equal(modelTimeout(hosted({ timeoutSeconds: 120 }), 600_000).ms, 120_000);
  assert.equal(settingTimeoutMs({ timeoutSeconds: Number.NaN }), 600_000, "an unusable setting falls back to the default");
});

test("the timeout message names the step, the model, the wait and a setting that exists in the UI", async () => {
  const message = describeModelTimeout({ step: "Planning", model: "qwen2.5-coder:7b", waitedMs: 90_000, local: true, fromSetting: true, settingSeconds: 90 });
  assert.match(message, /^Planning timed out: no reply from qwen2\.5-coder:7b within 90 s\./);
  assert.match(message, /Local models can be slow on long prompts/);
  assert.match(message, /Connections → Advanced settings → "Timeout \(seconds\)" \(now 90, up to 1800\)/);
  assert.match(message, /choose a faster model/);
  for (const raw of [/aborted due to timeout/i, /AbortError/, /TimeoutError/, /fetch failed/]) assert.doesNotMatch(message, raw);

  assert.ok(message.includes(timeoutSettingLocation));
  assert.equal(connectionsRoute.label, "Connections");
  assert.equal(timeoutSetting.href, "/workspace?view=connections#model-timeout");
  // The actual link, disclosure and input are exercised by tests/browser/saas-first-batch.mjs.

  // At the largest setting there is nothing left to raise, so it says so instead of pointing at the setting.
  const maxed = describeModelTimeout({ step: "Review", model: "m", waitedMs: 1_800_000, local: true, fromSetting: true, settingSeconds: 1800 });
  assert.doesNotMatch(maxed, /raise/); assert.match(maxed, /longest time limit \(1800 s\)/);
  // A readiness check's fixed cap is shorter than the setting: it must not claim the setting is already at its maximum.
  const probe = describeModelTimeout({ step: "Checking the model", model: "m", waitedMs: 120_000, local: true, fromSetting: false, settingSeconds: 600 });
  assert.doesNotMatch(probe, /longest time limit|Timeout \(seconds\)/); assert.match(probe, /another request may be ahead of it/);
  // A hosted call that hit the short per-call default is not helped by the setting, so it is not blamed on it.
  const capped = describeModelTimeout({ step: "Planning", model: "gemini-2.5-flash", waitedMs: 90_000, local: false, fromSetting: false, settingSeconds: 600 });
  assert.doesNotMatch(capped, /Timeout \(seconds\)/); assert.match(capped, /provider may be slow or busy/);
  assert.match(describeModelTimeout({ waitedMs: 5_000, local: false, fromSetting: true, settingSeconds: 5 }), /^The model request timed out: no reply from the model within 5 s\./);

  // The failure classifier still files these under timeout, so the retry and diagnostics reporting is unchanged.
  for (const text of [message, maxed, capped]) assert.equal(classifyFailure({ error: text }), "timeout");
});

test("a local call that outlasts its limit fails once, naming the step, the model and the wait", async t => {
  const model = await slowModel(t, 5_000);
  const settings = local({ timeoutSeconds: 1, codingConnection: { mode: "local", provider: "ollama", baseUrl: model.base } });
  const started = Date.now();
  const error = await generateText(settings, "plan this", undefined, { step: "Planning" }).then(() => undefined, caught => caught as Error);
  assert.ok(error instanceof ModelTimeoutError, String(error));
  assert.match(error.message, /^Planning timed out: no reply from qwen2\.5-coder:7b within 1 s\./);
  assert.match(error.message, /Timeout \(seconds\)/);
  assert.doesNotMatch(error.message, /aborted due to timeout|AbortError|TimeoutError/);
  assert.ok(Date.now() - started < 3_000, "the wait is the limit, not a multiple of it");
  assert.equal(model.counter.hits, 1, "a timeout is not retried: waiting again would double the delay");
});

test("a hosted call explains a timeout without pointing at a setting that did not cause it", async t => {
  const original = globalThis.fetch, key = process.env.GOOGLE_API_KEY; process.env.GOOGLE_API_KEY = "fixture-key";
  t.after(() => { globalThis.fetch = original; if (key === undefined) delete process.env.GOOGLE_API_KEY; else process.env.GOOGLE_API_KEY = key; });
  let calls = 0;
  globalThis.fetch = ((_url: unknown, init?: RequestInit) => { calls++; return new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true })); }) as typeof fetch;
  const error = await generateText(hosted({ timeoutSeconds: 600 }), "plan this", undefined, { step: "Planning", timeoutMs: 300 }).then(() => undefined, caught => caught as Error);
  assert.ok(error instanceof ModelTimeoutError, String(error));
  assert.match(error.message, /^Planning timed out: no reply from gemini-2\.5-flash within 1 s\./);
  assert.match(error.message, /provider may be slow or busy/); assert.doesNotMatch(error.message, /Timeout \(seconds\)/);
  assert.equal(calls, 1);
  // When the user's own setting is what expired, the message points at it.
  calls = 0;
  const bound = await generateText(hosted({ timeoutSeconds: 1 }), "plan this", undefined, { step: "Review" }).then(() => undefined, caught => caught as Error);
  assert.match(bound!.message, /^Review timed out: .* within 1 s\..*"Timeout \(seconds\)" \(now 1, up to 1800\)/); assert.equal(calls, 1);
});

test("stopping a run reads as a cancellation, not a timeout", async t => {
  const model = await slowModel(t, 5_000);
  const settings = local({ timeoutSeconds: 1, codingConnection: { mode: "local", provider: "ollama", baseUrl: model.base } });
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 150);
  const error = await generateText(settings, "plan this", controller.signal, { step: "Planning" }).then(() => undefined, caught => caught as Error);
  assert.ok(error, "the call must fail");
  assert.ok(!(error instanceof ModelTimeoutError)); assert.doesNotMatch(error.message, /timed out|Timeout \(seconds\)/);
  assert.equal(controller.signal.aborted, true);
  // A cancellation that arrives at the same moment as the limit still wins.
  const deadline = modelDeadline(1, controller.signal);
  assert.equal(deadline.cancelled(), true); assert.equal(deadline.timedOut(), false);
  const original = new DOMException("The operation was aborted.", "AbortError");
  assert.equal(explainModelFailure(original, deadline, { step: "Planning", model: "m", limit: modelTimeout(settings), settings }), original);
  // An already-stopped run does not even send the request.
  const before = model.counter.hits;
  await assert.rejects(generateText(settings, "plan this", controller.signal, { step: "Planning" }));
  assert.equal(model.counter.hits, before);
});

test("a long reply from a local model completes under the default limit and reaches the caller intact", async t => {
  const model = await slowModel(t, 1_500, { message: { content: "x".repeat(200_000) } });
  const settings = local({ codingConnection: { mode: "local", provider: "ollama", baseUrl: model.base } });
  assert.equal(modelTimeout(settings, 90_000).ms, 600_000);
  const started = Date.now();
  const text = await generateText(settings, "a very long prompt ".repeat(5_000), undefined, { step: "Planning", timeoutMs: 90_000 });
  assert.equal(text.length, 200_000); assert.ok(Date.now() - started >= 1_400); assert.equal(model.counter.hits, 1);
});

test("longFetch carries the request, reports statuses and headers, and obeys the abort signal", async t => {
  const seen: { method?: string; headers: Record<string, unknown>; body: string }[] = [];
  const server = createServer((req, res) => {
    let body = ""; req.on("data", chunk => { body += chunk; });
    req.on("end", () => {
      seen.push({ method: req.method, headers: req.headers, body });
      if (req.url === "/limit") { res.writeHead(429, { "Retry-After": "7" }); return res.end(); }
      if (req.url === "/redirect") { res.writeHead(302, { Location: "/elsewhere" }); return res.end(); }
      if (req.url === "/hang") return;
      res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ echoed: body }));
    });
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(async () => { server.closeAllConnections(); server.close(); await once(server, "close"); });
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const ok = await longFetch(`${base}/ok`, { method: "POST", headers: { "Content-Type": "application/json", "X-Test": "1" }, body: '{"é":1}' });
  assert.equal(ok.status, 200); assert.deepEqual(await ok.json(), { echoed: '{"é":1}' });
  assert.equal(seen[0].method, "POST"); assert.equal(seen[0].headers["x-test"], "1"); assert.equal(seen[0].headers["content-length"], String(Buffer.byteLength('{"é":1}')));
  const limited = await longFetch(`${base}/limit`, { method: "POST", body: "{}" });
  assert.equal(limited.status, 429); assert.equal(limited.headers.get("retry-after"), "7");
  await assert.rejects(longFetch(`${base}/redirect`, { method: "POST", body: "{}" }), /fetch failed/);
  const controller = new AbortController(); setTimeout(() => controller.abort(new DOMException("stopped", "AbortError")), 100);
  await assert.rejects(longFetch(`${base}/hang`, { method: "POST", body: "{}", signal: controller.signal }), (error: Error) => error.name === "AbortError");
  await assert.rejects(longFetch(`${base}/hang`, { signal: AbortSignal.timeout(100) }), (error: Error) => error.name === "TimeoutError");
  await assert.rejects(longFetch(`${base}/ok`, { signal: controller.signal }), (error: Error) => error.name === "AbortError");
});

test("modelJson (reviewer and fixer calls) times out into the same explanation, and cancels cleanly", async t => {
  const model = await slowModel(t, 5_000);
  const settings = local({ timeoutSeconds: 1 });
  const url = new URL(`${model.base}/v1/chat/completions`);
  const limit = { ms: 1_000, local: true, fromSetting: true };
  const deadline = modelDeadline(limit.ms);
  const error = await modelJson(url, { method: "POST", body: "{}" }, deadline.signal).catch(caught => explainModelFailure(caught, deadline, { step: "Review", model: "qwen2.5-coder:7b", limit, settings })) as Error;
  assert.ok(error instanceof ModelTimeoutError);
  assert.match(error.message, /^Review timed out: no reply from qwen2\.5-coder:7b within 1 s\./);
  const controller = new AbortController(); setTimeout(() => controller.abort(), 100);
  const stopped = modelDeadline(10_000, controller.signal);
  const cancelled = await modelJson(url, { method: "POST", body: "{}" }, stopped.signal).catch(caught => explainModelFailure(caught, stopped, { step: "Review", model: "m", limit, settings })) as Error;
  assert.ok(!(cancelled instanceof ModelTimeoutError)); assert.doesNotMatch(cancelled.message, /timed out/);
});

test("a timed-out attempt is repeated only when the cap could cover another as long; other failures are unchanged", async () => {
  const policy: RetryPolicy = { maxAttempts: 3, baseDelayMs: 1_000, maxDelayMs: 20_000, totalTimeoutMs: 60_000, jitter: 0 };
  const clock = (attemptMs: number) => { let now = 1_000_000; return { advance: () => { now += attemptMs; }, deps: { now: () => now, random: () => 0, sleep: async (ms: number) => { now += ms; } } }; };
  const timedOut = () => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("headers timeout"), { code: "UND_ERR_HEADERS_TIMEOUT" }) });
  // One attempt used 40 of the 60 s: another 40 s cannot fit, so the error is thrown instead of waiting and cutting a second attempt short.
  let calls = 0, time = clock(40_000);
  await assert.rejects(withRetry(async () => { calls++; time.advance(); throw timedOut(); }, { policy, deps: time.deps }), /fetch failed/);
  assert.equal(calls, 1);
  // A quick timeout (a connect that gave up in 5 s) can be repeated, up to the attempt limit.
  calls = 0; time = clock(5_000);
  await assert.rejects(withRetry(async () => { calls++; time.advance(); throw timedOut(); }, { policy, deps: time.deps }));
  assert.equal(calls, 3);
  // A 503 that took just as long is still retried within the cap: the rule is about timeouts only.
  calls = 0; time = clock(20_000);
  const status = Object.assign(new Error("HTTP 503"), { status: 503 });
  await assert.rejects(withRetry(async () => { calls++; time.advance(); throw status; }, { policy, deps: time.deps }));
  assert.ok(calls >= 2);
  // However it ends, the whole thing stays inside the cap.
  assert.ok(time.deps.now() - 1_000_000 <= policy.totalTimeoutMs + 20_000);
});

test("a plan that times out names the Planning step in the run; stopping the run still reads as stopped", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "automatecli-timeout-"));
  const repo = path.join(directory, "repository");
  const { mkdir } = await import("node:fs/promises"); await mkdir(repo);
  await git(repo, ["init", "-b", "main"]);
  await writeFile(path.join(repo, "sum.mjs"), "export const sum = (a,b) => a - b;\n");
  await writeFile(path.join(repo, "check.mjs"), "import { sum } from './sum.mjs'; if(sum(2,3)!==5) process.exit(1);\n");
  await git(repo, ["add", "."]); await git(repo, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", "Initial fixture"]);
  const project = await inspectProject(repo); project.autoConfigure = false; project.smartContext = true; project.visibility = "public"; project.contextPolicy = "public"; project.checks = [{ command: process.execPath, args: ["check.mjs"] }];
  const store = new Store(path.join(directory, "data")); await store.load();
  store.data.projects = [project];
  store.data.settings = { ...defaults(), model: "fixture-model", memoryModel: "fixture", embeddingModel: "fixture", rerankerModel: "fixture", maxAttempts: 1 };
  getDefaultRegistry().registerRepair({ id: "timeout-fixture", name: "Timeout fixture", repair: async () => ({ code: 0, output: "" }), checkReadiness: async () => ({ ready: true, detail: "Deterministic fixture." }) });
  store.data.settings.engineRegistry = { ...store.data.settings.engineRegistry, repair: "timeout-fixture" };
  const memory: MemoryEngine = { request: async <T>() => ({ episodeId: "e" }) as T };
  const settled = async (workflow: Workflow, run: Run) => { const deadline = Date.now() + 60_000; while (workflow.controllers.has(run.id)) { if (Date.now() > deadline) throw new Error("fixture run did not settle"); await new Promise(resolve => setTimeout(resolve, 25)); } };

  const steps: (string | undefined)[] = [];
  const timing = new Workflow(store, memory);
  timing.textGenerator = async (settings, _prompt, _signal, options) => { steps.push(options?.step); throw new ModelTimeoutError({ step: options?.step, model: settings.model, waitedMs: 90_000, local: true, fromSetting: true, settingSeconds: 90 }); };
  const run = await timing.create(project, "Fix the arithmetic."); await settled(timing, run);
  assert.deepEqual(steps, ["Planning"], run.error);
  assert.equal(run.status, "blocked");
  assert.match(run.error!, /^Planning timed out: no reply from fixture-model within 90 s\. Local models can be slow on long prompts/);
  assert.equal(run.phases.find(phase => phase.id === "plan")?.status, "failed");
  assert.doesNotMatch(run.events.map(event => event.message).join("\n"), /aborted due to timeout/);

  const stopping = new Workflow(store, memory);
  let planning!: () => void; const reached = new Promise<void>(resolve => { planning = resolve; });
  stopping.textGenerator = (_settings, _prompt, signal) => new Promise((_, reject) => { planning(); signal!.addEventListener("abort", () => reject(signal!.reason), { once: true }); });
  const second = await stopping.create(project, "Fix the arithmetic again."); await reached;
  stopping.controllers.get(second.id)!.abort(); await settled(stopping, second);
  assert.equal(second.status, "cancelled"); assert.match(second.error!, /^Stopped by you/); assert.doesNotMatch(second.error!, /timed out|Timeout/);
});
