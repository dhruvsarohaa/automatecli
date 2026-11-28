import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { Api } from "../server/api";
import { Store, defaults } from "../server/store";
import { AiderRepairEngine } from "../server/engines/aider";
import { ModelReviewEngine } from "../server/engines/model-review";
import { probeCodingModel, SLOW_PROBE_MS } from "../server/model-probe";
import { main, runDoctor, defaultProbes } from "../cli/doctor";
import type { Project, Settings } from "../server/types";

type Behaviour = { tags?: string[]; chat?: "ok" | "404" | "empty" | "500"; delayMs?: number; json?: boolean };
/** A stand-in for Ollama: discovery, capacity metadata and complete native/OpenAI-compatible replies. */
async function ollama(t: TestContext, behaviour: Behaviour = {}) {
  const requests: { url: string; body?: any }[] = [];
  const server = createServer(async (req, res) => {
    let raw = ""; for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : undefined; requests.push({ url: req.url || "", body });
    const send = (status: number, value: unknown) => { res.statusCode = status; res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(value)); };
    const tags = behaviour.tags ?? ["qwen2.5-coder:7b"];
    if (req.url === "/api/tags") return send(200, { models: tags.map(name => ({ name })) });
    if (req.url === "/v1/models") return send(200, { data: tags.map(id => ({ id })) });
    if (req.url === "/api/ps") return send(200, { models: tags.map(name => ({ name, context_length: 4096 })) });
    if (req.url === "/api/show") return send(200, { model_info: { "qwen2.context_length": 32768 } });
    if (behaviour.delayMs) await new Promise(resolve => setTimeout(resolve, behaviour.delayMs));
    if (req.url !== "/api/chat" && req.url !== "/v1/chat/completions") return send(404, { error: "not found" });
    if (behaviour.chat === "404") return send(404, { error: "model not found" });
    if (behaviour.chat === "500") return send(500, { error: "model runner crashed" });
    const text = behaviour.chat === "empty" ? "" : req.url === "/v1/chat/completions" && body?.response_format ? (behaviour.json === false ? "Sure, I am ready." : JSON.stringify({ ready: /"ready":"([^"]+)"/.exec(body.messages[0].content)![1] })) : "OK";
    return send(200, req.url === "/api/chat" ? { done: true, done_reason: "stop", message: { content: text } } : { choices: [{ finish_reason: "stop", message: { content: text } }] });
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(async () => { server.closeAllConnections(); server.close(); await once(server, "close"); });
  return { base: `http://127.0.0.1:${(server.address() as { port: number }).port}`, requests };
}
const fakeAider = { command: process.execPath, args: ["-e", "console.log('__main__.py 0.86.2')", "--"] };
const local = (baseUrl: string, extra: Partial<Settings> = {}): Settings => ({ ...defaults(), model: "ollama_chat/qwen2.5-coder:7b", codingConnection: { mode: "local", provider: "ollama", baseUrl }, aider: fakeAider, timeoutSeconds: 30, ...extra });

test("a local model that answers is Ready and the report says how long it took, for both endpoint spellings", async t => {
  const server = await ollama(t);
  for (const endpoint of [server.base, server.base + "/v1"]) {
    const probe = await probeCodingModel(local(endpoint));
    assert.equal(probe.ok, true, probe.detail);
    assert.match(probe.detail, /qwen2\.5-coder:7b.*answered in/);
  }
  const chat = server.requests.filter(request => request.url === "/api/chat");
  assert.equal(chat.length, 2, "one tiny request per probe, through the native chat route the run uses");
  assert.equal(chat[0].body.model, "qwen2.5-coder:7b", "the ollama_chat/ prefix is stripped as in a run");
  assert.ok(chat[0].body.options.num_predict <= 64, "the reply is capped");
});

test("a slow answer is reported plainly with the run time limit hint", async t => {
  const server = await ollama(t);
  let clock = 0;
  const probe = await probeCodingModel(local(server.base), { now: () => (clock += 20_500) });
  assert.equal(probe.ok, true); assert.equal(probe.slow, true);
  assert.ok(probe.ms >= SLOW_PROBE_MS);
  assert.match(probe.detail, /answered in \d+ s; long tasks may need a higher run time limit/);
});

test("a 404 from the chat route is not ready and says the address or model is wrong", async t => {
  const server = await ollama(t, { chat: "404" });
  const probe = await probeCodingModel(local(server.base));
  assert.equal(probe.ok, false); assert.equal(probe.kind, "endpoint_not_found");
  assert.match(probe.detail, /404/); assert.match(probe.detail, /http:\/\/127\.0\.0\.1:11434/);
});

test("an OpenAI-compatible local server answers whether its address was given with /v1 or without", async t => {
  const server = await ollama(t);
  const compatible = (baseUrl: string): Settings => ({ ...local(server.base), model: "openai/qwen2.5-coder:7b", codingConnection: { mode: "local", provider: "compatible", baseUrl } });
  // The probe goes through the run's own URL handling, which adds the /v1 an OpenAI-compatible server mounts its API under.
  const bare = await probeCodingModel(compatible(server.base));
  assert.equal(bare.ok, true, bare.detail);
  const withV1 = await probeCodingModel(compatible(server.base + "/v1"));
  assert.equal(withV1.ok, true, withV1.detail);
});

test("a model that is not installed is not ready and names the pull command and what is installed", async t => {
  const server = await ollama(t, { tags: ["llama3.2:3b"] });
  const probe = await probeCodingModel(local(server.base));
  assert.equal(probe.ok, false); assert.equal(probe.kind, "model_missing");
  assert.match(probe.detail, /ollama pull qwen2\.5-coder:7b/); assert.match(probe.detail, /llama3\.2:3b/);
  assert.equal(server.requests.some(request => request.url === "/api/chat"), false, "no chat request is sent for a model that is not there");
  const latest = await ollama(t, { tags: ["qwen2.5-coder:latest"] });
  assert.equal((await probeCodingModel(local(latest.base, { model: "ollama_chat/qwen2.5-coder" }))).ok, true, "name resolves to name:latest");
});

test("no reply in time is not ready: the model may be loading or too slow", async t => {
  const server = await ollama(t, { delayMs: 3_000 });
  const probe = await probeCodingModel(local(server.base), { timeoutMs: 300 });
  assert.equal(probe.ok, false); assert.equal(probe.kind, "timeout");
  assert.match(probe.detail, /did not answer within/); assert.match(probe.detail, /smaller model/);
});

test("an empty reply, a server error and nothing listening are each not ready with their own fix", async t => {
  const empty = await ollama(t, { chat: "empty" });
  const noReply = await probeCodingModel(local(empty.base));
  assert.equal(noReply.ok, false); assert.equal(noReply.kind, "no_reply");
  const broken = await ollama(t, { chat: "500" });
  // The run repeats a model call after a 5xx; turn the repeats off so the test does not wait through the backoff.
  const retries = process.env.AUTOMATECLI_MODEL_RETRIES; process.env.AUTOMATECLI_MODEL_RETRIES = "1";
  t.after(() => { if (retries === undefined) delete process.env.AUTOMATECLI_MODEL_RETRIES; else process.env.AUTOMATECLI_MODEL_RETRIES = retries; });
  const failed = await probeCodingModel(local(broken.base), { timeoutMs: 10_000 });
  assert.equal(failed.ok, false); assert.match(failed.detail, /500/);
  const unreachable = await probeCodingModel(local("http://127.0.0.1:9"));
  assert.equal(unreachable.ok, false); assert.equal(unreachable.kind, "unreachable");
  assert.match(unreachable.detail, /ollama serve/);
});

test("the Aider row is Ready only after the local model answered; hosted models are not called and say so", async t => {
  const server = await ollama(t);
  const aider = new AiderRepairEngine();
  const ok = await aider.checkReadiness(local(server.base));
  assert.equal(ok.ready, true); assert.equal(ok.verified, true);
  assert.match(ok.detail, /Aider 0\.86\.2 is installed\. .*answered in/);
  assert.ok(server.requests.some(request => request.url === "/api/chat"));

  const missing = await ollama(t, { tags: ["other:1b"] });
  const notReady = await aider.checkReadiness(local(missing.base));
  assert.equal(notReady.ready, false); assert.match(notReady.detail, /ollama pull/);

  const hosted = await aider.checkReadiness({ ...defaults(), model: "gemini/gemini-test", codingConnection: { mode: "api", provider: "gemini" }, aider: fakeAider });
  assert.equal(hosted.ready, true); assert.equal(hosted.verified, false);
  assert.match(hosted.detail, /was not called/);
});

test("the model reviewer on this machine is asked one structured question and reports the time; failures say what to fix", async t => {
  const settings = (baseUrl: string): Settings => ({ ...local("http://127.0.0.1:1"), modelReview: { baseUrl, model: "qwen2.5-coder:7b" } });
  const project = {} as Project;
  const good = await ollama(t);
  const ready = await new ModelReviewEngine().checkReadiness(project, settings(good.base + "/v1"), undefined, { probeLocal: true });
  assert.equal(ready.status, "ready", ready.detail); assert.match(ready.detail, /answered a test review request with valid JSON in/);
  assert.equal(ready.name, "Model reviewer (qwen2.5-coder:7b)");
  const unasked = await new ModelReviewEngine().checkReadiness(project, settings(good.base + "/v1"));
  assert.equal(unasked.status, "warning"); assert.match(unasked.detail, /No test request was sent/);

  const notFound = await ollama(t, { chat: "404" });
  const bad = await new ModelReviewEngine().checkReadiness(project, settings(notFound.base + "/v1"), undefined, { probeLocal: true });
  assert.equal(bad.status, "action_required"); assert.match(bad.detail, /404/);

  const rootOnly = await new ModelReviewEngine().checkReadiness(project, settings(good.base), undefined, { probeLocal: true });
  assert.equal(rootOnly.status, "ready", "an address saved without /v1 reaches the same /v1 API the review uses");

  const gone = await ollama(t, { tags: ["x:1b"] });
  const absent = await new ModelReviewEngine().checkReadiness(project, settings(gone.base + "/v1"), undefined, { probeLocal: true });
  assert.equal(absent.status, "action_required"); assert.match(absent.detail, /ollama pull/);

  const prose = await ollama(t, { json: false });
  const notJson = await new ModelReviewEngine().checkReadiness(project, settings(prose.base + "/v1"), undefined, { probeLocal: true });
  assert.equal(notJson.status, "action_required"); assert.match(notJson.detail, /usable JSON/);
});

async function health(settings: Settings) {
  const directory = await mkdtemp(path.join(tmpdir(), "readiness-probe-"));
  try {
    const store = new Store(directory); await store.load();
    store.data.settings = settings;
    const api = new Api(store, "http://127.0.0.1:3000");
    const req: any = Readable.from([]);
    Object.assign(req, { method: "POST", url: "/api/health", headers: { host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000", "content-type": "application/json" } });
    let payload = "";
    await api.handle(req, { writeHead: () => {}, end: (body: string) => { payload = body; }, setHeader: () => {} } as any);
    return JSON.parse(payload).engines as { id: string; name: string; ready: boolean; state: string; detail: string }[];
  } finally { await rm(directory, { recursive: true, force: true }); }
}

test("Check all engines: a working local setup is Ready, a 404 is Not ready, and no row says Ready while saying it was not checked", async t => {
  const server = await ollama(t);
  const review = { engineRegistry: { repair: "aider", review: "local-model", memory: "graphiti" }, modelReview: { baseUrl: server.base + "/v1", model: "qwen2.5-coder:7b" } };
  const rows = await health(local(server.base, review));
  const by = Object.fromEntries(rows.map(row => [row.id, row]));
  assert.deepEqual(rows.map(row => row.id), ["git", "aider", "greptile", "graphiti"]);
  assert.equal(by.aider.state, "ready", by.aider.detail); assert.equal(by.aider.name, "Aider with qwen2.5-coder:7b (local)");
  assert.equal(by.greptile.state, "ready", by.greptile.detail); assert.equal(by.greptile.name, "Model reviewer (qwen2.5-coder:7b)");
  assert.equal(by.graphiti.name, "Local memory");
  for (const row of rows) assert.ok(!(row.ready && /not been (?:checked|tested)|was not called|not asked/i.test(row.detail)), `${row.id} says Ready and not checked: ${row.detail}`);

  const broken = await ollama(t, { chat: "404" });
  const bad = Object.fromEntries((await health(local(broken.base, { ...review, modelReview: { baseUrl: broken.base + "/v1", model: "qwen2.5-coder:7b" } }))).map(row => [row.id, row]));
  assert.equal(bad.aider.state, "not_ready"); assert.equal(bad.aider.ready, false); assert.match(bad.aider.detail, /404/);
  assert.equal(bad.greptile.state, "not_ready");

  const hosted = Object.fromEntries((await health({ ...defaults(), model: "gemini/gemini-test", codingConnection: { mode: "api", provider: "gemini" }, aider: fakeAider })).map(row => [row.id, row]));
  assert.equal(hosted.aider.state, "not_checked"); assert.equal(hosted.aider.ready, false); assert.match(hosted.aider.detail, /was not called/);
});

test("doctor sends a test request to a local model only with --live", async t => {
  const server = await ollama(t);
  const settings = local(server.base);
  const probes = (live: boolean) => defaultProbes({ run: async () => ({ ok: true, output: "ok" }), savedSettings: async () => settings, live, installedCommands: () => ({ aider: { command: process.execPath } }) });
  const offline = (await runDoctor(probes(false))).checks.find(item => item.id === "coding")!;
  assert.equal(offline.status, "pass"); assert.match(offline.detail, /not asked anything.*--live/);
  assert.equal(server.requests.some(request => request.url === "/api/chat"), false);
  const live = (await runDoctor(probes(true))).checks.find(item => item.id === "coding")!;
  assert.equal(live.status, "pass"); assert.match(live.detail, /answered in/);
  const dead = (await runDoctor({ ...probes(true), savedSettings: async () => local("http://127.0.0.1:9") })).checks.find(item => item.id === "coding")!;
  assert.equal(dead.status, "warn"); assert.match(dead.fix!, /--live/);
  assert.equal(await main(["--live", "--help"], { stdout: () => {} }), 0);
});
