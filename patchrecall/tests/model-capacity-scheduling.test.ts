import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm, mkdir, readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import path from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { modelCapacity, ModelCapacityError, estimateInputTokens, assertCompleteModelOutput } from "../server/model-capacity";
import { modelEndpointIdentity, runModelCall, ModelBusyError, type ModelCallTelemetry } from "../server/model-scheduler";
import { generateText } from "../server/text-model";
import { localModelGateway } from "../server/local-model-gateway";
import { defaults } from "../server/store";
import { scheduledModelJson } from "../server/scheduled-model-json";
import { AiderRepairEngine } from "../server/engines/aider";
import type { Project, Run } from "../server/types";

async function endpoint(t: any, handler: (route: string, body: any) => unknown) {
  const server = createServer(async (req, res) => { let raw = ""; for await (const chunk of req) raw += chunk; const result = handler(req.url || "", raw ? JSON.parse(raw) : undefined); res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(result)); });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); });
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}
test("observed 4K context wins over advertised 32K and the operator cannot raise it", async t => {
  const base = await endpoint(t, route => route === "/api/ps" ? { models: [{ name: "model", context_length: 4096 }] } : { model_info: { "model.context_length": 32768 } });
  const budget = await modelCapacity(base, "ollama_chat/model", ["code"], { local: true, ollama: true, configuration: { contextTokens: 32768 } });
  assert.equal(budget.runtimeContextTokens, 4096); assert.equal(budget.advertisedContextTokens, 32768); assert.equal(budget.effectiveContextTokens, 4096); assert.equal(budget.runtimeVerified, true);
  const lower = await modelCapacity(base, "model", ["code"], { local: true, ollama: true, configuration: { contextTokens: 2048 } }); assert.equal(lower.effectiveContextTokens, 2048);
  await assert.rejects(modelCapacity(base, "model", ["x".repeat(5000)], { local: true, ollama: true }), ModelCapacityError);
  assert.ok(estimateInputTokens(["🙂漢字"]) > 8);
});
test("cold or unavailable metadata gets a labelled bounded default, never an advertised-only increase", async t => {
  const base = await endpoint(t, route => route === "/api/show" ? { model_info: { "model.context_length": 32768 } } : { models: [] });
  const budget = await modelCapacity(base, "model", ["small"], { local: true, ollama: true }); assert.equal(budget.effectiveContextTokens, 4096); assert.equal(budget.runtimeVerified, false); assert.equal(budget.metadataUnavailable, true);

  // A busy Ollama that cannot answer /api/ps in time: the configured served context is used, so num_ctx does not shrink and reload the model.
  const configured = await modelCapacity(base, "model", ["small"], { local: true, ollama: true, configuration: { contextTokens: 32768 } });
  assert.equal(configured.effectiveContextTokens, 32768); assert.equal(configured.runtimeVerified, false);
  const bounded = await modelCapacity(base, "model", ["small"], { local: true, ollama: true, configuration: { contextTokens: 65536 } });
  assert.equal(bounded.effectiveContextTokens, 32768);
});
test("truncation, refusal, tools and missing completion metadata are never accepted", () => {
  for (const data of [{ done: true, done_reason: "length" }, { message: { content: "answer" } }, { done: false, done_reason: "stop" }]) assert.throws(() => assertCompleteModelOutput("ollama", data));
  for (const data of [{ choices: [{ finish_reason: "length", message: { content: "answer" } }] }, { choices: [{ finish_reason: "stop", message: { refusal: "no" } }] }]) assert.throws(() => assertCompleteModelOutput("openai", data));
  assert.doesNotThrow(() => assertCompleteModelOutput("ollama", { done: true, done_reason: "stop" }));
});
test("endpoint aliases share a lease, cancellation and queue expiry send no request", async t => {
  assert.equal(modelEndpointIdentity("http://127.0.0.1:11434/api/chat"), modelEndpointIdentity("http://localhost:11434/v1/chat/completions"));
  const directory = await mkdtemp(path.join(tmpdir(), "model-lease-")); t.after(() => rm(directory, { recursive: true, force: true }));
  let release!: () => void, active!: () => void;
  const ready = new Promise<void>(resolve => active = resolve);
  const held = runModelCall({ endpoint: "http://127.0.0.1:14567", model: "a", directory }, async () => { active(); await new Promise<void>(resolve => release = resolve); }); await ready;
  let requests = 0; const events: ModelCallTelemetry[] = [];
  await assert.rejects(runModelCall({ endpoint: "http://localhost:14567/v1", model: "b", directory, queueTimeoutMs: 80, onModelCall: event => { events.push(event); } }, async () => { requests++; }), ModelBusyError);
  const controller = new AbortController(); setTimeout(() => controller.abort(), 25);
  await assert.rejects(runModelCall({ endpoint: "http://localhost:14567/api", model: "b", directory, signal: controller.signal, onModelCall: event => { events.push(event); } }, async () => { requests++; }));
  assert.equal(requests, 0); assert.deepEqual(events.map(event => event.outcome), ["busy", "cancelled"]); release(); await held;
  const next = await runModelCall({ endpoint: "http://localhost:14567", model: "a", directory }, async () => "released"); assert.equal(next, "released");
});
test("queue, metadata, retry wait and raw request timing are recorded separately", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "model-metric-")); t.after(() => rm(directory, { recursive: true, force: true }));
  let event: ModelCallTelemetry | undefined;
  await runModelCall({ endpoint: "http://localhost:14568", model: "model", directory, onModelCall: value => { event = value; } }, async call => { await call.metadata(() => delay(30)); await call.request(() => delay(35)); await call.wait(40); await call.request(() => delay(35)); });
  assert.equal(event?.attempts, 2); assert.ok(event!.metadataMs >= 20); assert.ok(event!.requestMs >= 60); assert.ok(event!.retryWaitMs >= 30); assert.equal(event!.outcome, "answered");
});
test("native generation and external Aider gateway bound every full prompt and response", async t => {
  const requests: any[] = [];
  const base = await endpoint(t, (route, body) => route === "/api/ps" ? { models: [{ name: "model", context_length: 4096 }] } : route === "/api/show" ? { model_info: { "model.context_length": 32768 } } : (requests.push(body), { done: true, done_reason: "stop", message: { content: "OK" } }));
  const settings = { ...defaults(), model: "ollama_chat/model", timeoutSeconds: 10, codingConnection: { mode: "local" as const, provider: "ollama" as const, baseUrl: base } };
  assert.equal(await generateText(settings, "small"), "OK"); assert.equal(requests[0].options.num_ctx, 4096); assert.equal(requests[0].options.num_predict, 1024);
  await assert.rejects(generateText(settings, "x".repeat(5000)), ModelCapacityError); assert.equal(requests.length, 1);
  await runModelCall({ endpoint: base, model: "model" }, async call => {
    const gateway = await localModelGateway(settings, base, "ollama", call);
    try {
      const good = await fetch(gateway.baseUrl + "/api/chat", { method: "POST", body: JSON.stringify({ model: "model", stream: false, messages: [{ role: "user", content: "small" }] }) }); assert.equal(good.status, 200);
      const bad = await fetch(gateway.baseUrl + "/api/chat", { method: "POST", body: JSON.stringify({ model: "model", stream: false, messages: [{ role: "user", content: "x".repeat(5000) }] }) }); assert.equal(bad.status, 400); assert.equal(requests.length, 2);
      for (const extra of [{ messages: [{ role: "user", content: "small", images: ["unbudgeted-image"] }] }, { messages: [{ role: "user", content: "small", tool_calls: [{ function: { name: "tool", arguments: "unbudgeted-input" } }] }] }, { suffix: "unbudgeted-input" }, { template: "unbudgeted-template" }, { tools: { malformed: "unbudgeted-tool" } }]) {
        const unsupported = await fetch(gateway.baseUrl + "/api/chat", { method: "POST", body: JSON.stringify({ model: "model", stream: false, messages: [{ role: "user", content: "small" }], ...extra }) }); assert.equal(unsupported.status, 400); assert.equal(requests.length, 2, "uncounted context never reaches the model");
      }
    } finally { await gateway.close(); }
  });
});

test("independent processes share endpoint capacity and reclaim a terminated owner", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "model-process-lease-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const children: ReturnType<typeof spawn>[] = [];
  t.after(() => { for (const child of children) if (child.exitCode === null) child.kill(); });
  function child(mode: "once" | "hold") {
    const code = `import { runModelCall } from ${JSON.stringify(new URL("../server/model-scheduler.ts", import.meta.url).href)};
      console.log("QUEUED"); await runModelCall({ endpoint: "http://localhost:14569/v1", model: "other-model", directory: ${JSON.stringify(directory)}, queueTimeoutMs: 20000 }, async () => {
        console.log("ACQUIRED"); ${mode === "hold" ? "await new Promise(() => setInterval(() => {}, 1000));" : ""}
      }); console.log("RELEASED");`;
    const processChild = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code], { cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    children.push(processChild);
    let output = "";
    processChild.stdout!.on("data", data => { output += data; }); processChild.stderr!.on("data", data => { output += data; });
    const done = new Promise<number | null>((resolve, reject) => { processChild.once("error", reject); processChild.once("close", resolve); });
    return { processChild, done, output: () => output, wait: async (text: string) => { const until = Date.now() + 30000; while (!output.includes(text)) { assert.equal(processChild.exitCode, null, output); assert.ok(Date.now() < until, output || "Child never reached the endpoint queue"); await delay(25); } } };
  }
  let entered!: () => void, release!: () => void;
  const ready = new Promise<void>(resolve => entered = resolve);
  const held = runModelCall({ endpoint: "http://127.0.0.1:14569/api/chat", model: "first", directory }, async () => { entered(); await new Promise<void>(resolve => release = resolve); });
  await ready;
  const waiting = child("once"); await waiting.wait("QUEUED"); await delay(150);
  assert.doesNotMatch(waiting.output(), /ACQUIRED/); release(); await held;
  assert.equal(await waiting.done, 0); assert.match(waiting.output(), /ACQUIRED[\s\S]*RELEASED/);
  const terminated = child("hold"); await terminated.wait("ACQUIRED"); terminated.processChild.kill(); await terminated.done;
  assert.equal(await runModelCall({ endpoint: "http://127.0.0.1:14569/api", model: "first", directory, queueTimeoutMs: 1000 }, async () => "recovered"), "recovered");
});

test("parallel external tool generations cannot overlap within their endpoint lease", async t => {
  let complete!: () => void, requested!: () => void, requests = 0;
  const ready = new Promise<void>(resolve => requested = resolve);
  const server = createServer(async (req, res) => {
    for await (const _chunk of req) { /* Consume the bounded test request. */ }
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/ps") res.end(JSON.stringify({ models: [{ name: "model", context_length: 4096 }] }));
    else if (req.url === "/api/show") res.end(JSON.stringify({ model_info: { "model.context_length": 32768 } }));
    else { requests++; requested(); await new Promise<void>(resolve => complete = resolve); res.end(JSON.stringify({ done: true, done_reason: "stop", message: { content: "OK" } })); }
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); });
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`, settings = { ...defaults(), model: "ollama_chat/model" };
  await runModelCall({ endpoint: base, model: "model" }, async call => {
    const gateway = await localModelGateway(settings, base, "ollama", call);
    const generate = () => fetch(gateway.baseUrl + "/api/chat", { method: "POST", body: JSON.stringify({ model: "model", stream: false, messages: [{ role: "user", content: "small" }] }) });
    try {
      const first = generate(); await ready;
      const second = await generate(); assert.equal(second.status, 429); assert.equal(second.headers.get("retry-after"), "1"); assert.equal(requests, 1);
      complete(); assert.equal((await first).status, 200);
    } finally { complete?.(); await gateway.close(); }
  });
});

test("structured calls record 429 retries under one lease and retain raw timing", async t => {
  let requests = 0;
  const server = createServer(async (req, res) => {
    for await (const _chunk of req) { /* Consume the bounded test request. */ }
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/ps") res.end(JSON.stringify({ models: [{ name: "model", context_length: 4096 }] }));
    else if (req.url === "/api/show") res.end(JSON.stringify({ model_info: { "model.context_length": 32768 } }));
    else if (++requests === 1) { res.writeHead(429, { "Retry-After": "0.04" }); res.end("{}"); }
    else { await delay(25); res.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "OK" } }] })); }
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); });
  let telemetry: ModelCallTelemetry | undefined;
  const result: any = await scheduledModelJson(new URL(`http://127.0.0.1:${(server.address() as { port: number }).port}/v1/`), defaults(), { model: "model", messages: [{ role: "user", content: "small" }], max_tokens: 32 }, { "Content-Type": "application/json" }, { step: "test review", onModelCall: event => { telemetry = event; }, retry: { policy: { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 100, totalTimeoutMs: 5000, jitter: 0 } } });
  assert.equal(result.choices[0].message.content, "OK"); assert.equal(requests, 2); assert.equal(telemetry?.attempts, 2); assert.equal(telemetry?.outcome, "answered"); assert.ok(telemetry!.retryWaitMs >= 30); assert.ok(telemetry!.requestMs >= 20); assert.equal(telemetry?.capacity?.outputTokens, 32);
});

test("legacy Ollama Aider settings use the local capacity gateway and local lease", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "aider-legacy-capacity-")), repo = path.join(directory, "source"), script = path.join(directory, "engine.cjs"), output = path.join(directory, "gateway.json");
  await mkdir(repo); t.after(() => rm(directory, { recursive: true, force: true }));
  const previousLockDirectory = process.env.AUTOMATECLI_MODEL_LOCK_DIRECTORY;
  process.env.AUTOMATECLI_MODEL_LOCK_DIRECTORY = path.join(directory, "leases");
  t.after(() => { if (previousLockDirectory === undefined) delete process.env.AUTOMATECLI_MODEL_LOCK_DIRECTORY; else process.env.AUTOMATECLI_MODEL_LOCK_DIRECTORY = previousLockDirectory; });
  await writeFile(script, `fetch(process.env.OLLAMA_API_BASE + "/api/chat", { method: "POST", body: JSON.stringify({ model: "model", stream: false, messages: [{role:"user",content:"x".repeat(5000)}] }) }).then(async response => { require("node:fs").writeFileSync(process.argv[2], JSON.stringify({base:process.env.OLLAMA_API_BASE,status:response.status,body:await response.json()})); }).catch(error => { console.error(error); process.exitCode=1; });`);
  const previousFetch = globalThis.fetch;
  let modelRequests = 0;
  globalThis.fetch = (async (url: unknown) => { if (String(url).endsWith("/api/ps")) return Response.json({ models: [{ name: "model", context_length: 4096 }] }); if (String(url).endsWith("/api/show")) return Response.json({ model_info: { "model.context_length": 32768 } }); modelRequests++; throw Error("A model generation must not be sent"); }) as typeof fetch;
  t.after(() => { globalThis.fetch = previousFetch; });
  let telemetry: ModelCallTelemetry | undefined;
  const run = { id: "legacy", kind: "repair", task: "Repair", attempt: 1, worktree: repo, settings: { ...defaults(), model: "ollama_chat/model", codingConnection: undefined, codingBaseUrl: undefined, aider: { command: process.execPath, args: [script, output] } }, facts: [], checks: [], events: [] } as unknown as Run;
  const result = await new AiderRepairEngine().repair(run, {} as Project, { artifactsFolder: path.join(directory, "artifacts"), onModelCall: event => { telemetry = event; } });
  const observed = JSON.parse(await readFile(output, "utf8"));
  assert.equal(result.code, 0); assert.equal(observed.status, 400); assert.match(observed.body.error, /effective 4096-token context/); assert.match(observed.base, /^http:\/\/127\.0\.0\.1:\d+$/); assert.equal(telemetry?.endpoint, "http://localhost:11434/"); assert.equal(modelRequests, 0);
});
