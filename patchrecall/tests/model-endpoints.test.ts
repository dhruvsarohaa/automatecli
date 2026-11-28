import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { Api } from "../server/api";
import { Store, defaults } from "../server/store";
import { loadCredentials } from "../server/credentials";
import { aiderEnvironment } from "../server/env";
import { canonicalizeEndpoints, codingModel, localModels } from "../server/connections";
import { bareModelName, canonicalEndpoint, ollamaBase, openaiBase, withScheme } from "../server/endpoint-forms";
import { endpointHost, modelEndpoint, openaiEndpoint } from "../server/model-endpoint";
import { generateText } from "../server/text-model";
import { ModelReviewEngine } from "../server/engines/model-review";
import { StructuredFixerEngine } from "../server/engines/structured-fixer";
import { bridgeSettings } from "../server/engines/graphiti";
import { parseArguments } from "../cli/automatecli";
import type { CodingConnection, Project, Settings } from "../server/types";

// A stand-in for a real local server. Like Ollama and LM Studio it answers only the routes it really has, and 404s everything else,
// so a request built against the wrong base fails here the way it does on a user's machine.
type Stub = { server: Server; url: string; port: number; hits: string[]; bodies: any[] };
async function stub(routes: Record<string, (body: any) => unknown>): Promise<Stub> {
  const hits: string[] = [], bodies: any[] = [];
  const server = createServer(async (req, res) => {
    let input = ""; for await (const chunk of req) input += chunk;
    const path = req.url!.split("?")[0]; hits.push(`${req.method} ${path}`);
    const handler = routes[`${req.method} ${path}`];
    res.setHeader("Content-Type", "application/json");
    if (!handler) { res.writeHead(404); res.end("404 page not found"); return; }
    const body = input ? JSON.parse(input) : undefined; bodies.push(body);
    res.end(JSON.stringify(handler(body)));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const port = (server.address() as { port: number }).port;
  return { server, url: `http://127.0.0.1:${port}`, port, hits, bodies };
}
const close = async (...stubs: Stub[]) => { for (const { server } of stubs) { server.closeAllConnections(); server.close(); await once(server, "close"); } };

const ollamaRoutes = {
  "GET /api/tags": () => ({ models: [{ name: "qwen2.5-coder:7b" }] }),
  "GET /api/ps": () => ({ models: [{ name: "qwen2.5-coder:7b", context_length: 4096 }] }),
  "POST /api/show": () => ({ model_info: { "qwen2.context_length": 32768 } }),
  "POST /api/chat": (body: any) => ({ done: true, done_reason: "stop", message: { content: `native:${body.model}` } }),
  "GET /v1/models": () => ({ data: [{ id: "qwen2.5-coder:7b" }] }),
  "POST /v1/chat/completions": (body: any) => ({ choices: [{ finish_reason: "stop", message: { content: `compat:${body.model}` } }] }),
};
const lmStudioRoutes = {
  "GET /v1/models": () => ({ data: [{ id: "fixture-coder" }] }),
  "POST /v1/chat/completions": (body: any) => ({ choices: [{ finish_reason: "stop", message: { content: `compat:${body.model}` } }] }),
};

test("endpoint helpers read the forms people paste", () => {
  const ollama: [string, string][] = [
    ["http://127.0.0.1:11434", "http://127.0.0.1:11434"],
    ["http://127.0.0.1:11434/", "http://127.0.0.1:11434"],
    ["http://127.0.0.1:11434/v1", "http://127.0.0.1:11434"],
    ["http://127.0.0.1:11434/v1/", "http://127.0.0.1:11434"],
    ["  HTTP://LocalHost:11434/V1  ", "http://localhost:11434"],
    ["http://127.0.0.1:11434/v1/chat/completions", "http://127.0.0.1:11434"],
    ["http://127.0.0.1:11434/api/chat", "http://127.0.0.1:11434"],
    ["http://127.0.0.1:11434/api", "http://127.0.0.1:11434"],
    ["127.0.0.1:11434", "http://127.0.0.1:11434"],
    ["localhost:11434/v1", "http://localhost:11434"],
    ["http://[::1]:11434/v1", "http://[::1]:11434"],
    ["https://gpu-box.example/ollama/v1", "https://gpu-box.example/ollama"],
    ["http://api", "http://api"],
  ];
  for (const [typed, saved] of ollama) assert.equal(ollamaBase(typed), saved, `ollamaBase(${typed})`);

  const openai: [string, string][] = [
    ["http://127.0.0.1:11434", "http://127.0.0.1:11434/v1"],
    ["http://127.0.0.1:11434/", "http://127.0.0.1:11434/v1"],
    ["http://127.0.0.1:11434/v1", "http://127.0.0.1:11434/v1"],
    ["http://127.0.0.1:1234/v1/", "http://127.0.0.1:1234/v1"],
    ["http://127.0.0.1:1234/v1/chat/completions", "http://127.0.0.1:1234/v1"],
    ["http://127.0.0.1:1234/v1/models", "http://127.0.0.1:1234/v1"],
    ["http://127.0.0.1:11434/api/chat", "http://127.0.0.1:11434/v1"],
    ["localhost:1234", "http://localhost:1234/v1"],
    ["https://openrouter.ai/api/v1", "https://openrouter.ai/api/v1"],
    ["https://api.openai.com", "https://api.openai.com/v1"],
    ["https://provider.example/openai/v1/", "https://provider.example/openai/v1"],
  ];
  for (const [typed, saved] of openai) assert.equal(openaiBase(typed), saved, `openaiBase(${typed})`);

  assert.equal(canonicalEndpoint("ollama", ""), "", "blank stays blank");
  assert.equal(canonicalEndpoint("openai", undefined), "");
  assert.equal(canonicalEndpoint("openai", "   "), "");
  assert.equal(withScheme("localhost:11434"), "http://localhost:11434");
  assert.equal(withScheme("[::1]:11434"), "http://[::1]:11434");
  assert.equal(withScheme("provider.example/v1"), "https://provider.example/v1");
  assert.equal(withScheme("http://provider.example"), "http://provider.example", "an explicit scheme is never changed");
  assert.equal(withScheme("localhost.evil.example:80"), "https://localhost.evil.example:80", "only the exact loopback names get http");
  // Anything an endpoint must not carry is left as typed, so validation can reject it instead of the helpers hiding it.
  assert.equal(ollamaBase("http://user:pw@127.0.0.1:11434/v1"), "http://user:pw@127.0.0.1:11434/v1");
  assert.equal(openaiBase("http://127.0.0.1:11434?x=1"), "http://127.0.0.1:11434?x=1");

  assert.equal(bareModelName("ollama_chat/qwen2.5-coder:7b"), "qwen2.5-coder:7b");
  assert.equal(bareModelName("ollama/qwen2.5-coder:7b"), "qwen2.5-coder:7b");
  assert.equal(bareModelName(" qwen2.5-coder:7b "), "qwen2.5-coder:7b");
  assert.equal(bareModelName("hf.co/user/model:Q4"), "hf.co/user/model:Q4");
  assert.equal(bareModelName("openai/gpt-oss-20b"), "openai/gpt-oss-20b", "an id that merely starts with openai/ is a real LM Studio name");
});

test("the loopback and HTTPS rules still hold for every spelling", () => {
  for (const unsafe of ["http://example.com/v1", "http://192.168.1.20:8080/v1", "http://user:pw@127.0.0.1:11434", "http://127.0.0.1:11434/v1?key=1", "http://127.0.0.1:11434/#frag", "http://localhost.evil.example:11434/v1", "ftp://127.0.0.1/v1"]) {
    assert.throws(() => modelEndpoint(unsafe), /HTTPS or a loopback|valid model endpoint/, unsafe);
    assert.throws(() => openaiEndpoint(unsafe), /HTTPS or a loopback|valid model endpoint/, unsafe);
  }
  assert.equal(modelEndpoint("localhost:11434").protocol, "http:");
  assert.equal(modelEndpoint("provider.example/v1").protocol, "https:", "a bare remote host is HTTPS, never HTTP");
  assert.equal(openaiEndpoint("http://127.0.0.1:11434").href, "http://127.0.0.1:11434/v1/");
  assert.equal(openaiEndpoint("https://api.openai.com/v1").href, "https://api.openai.com/v1/");
  assert.equal(endpointHost("localhost:11434"), "localhost:11434");
});

test("Ollama coding endpoints work in every spelling for discovery, text generation and Aider", async () => {
  const ollama = await stub(ollamaRoutes);
  try {
    const port = ollama.port;
    const forms = [ollama.url, ollama.url + "/", ollama.url + "/v1", ollama.url + "/v1/", `127.0.0.1:${port}`, `http://localhost:${port}`, `localhost:${port}/v1`];
    for (const baseUrl of forms) {
      const connection: CodingConnection = { mode: "local", provider: "ollama", baseUrl };
      assert.deepEqual(await localModels(connection), ["qwen2.5-coder:7b"], baseUrl);
      const settings: Settings = { ...defaults(), model: codingModel("qwen2.5-coder:7b", connection), codingConnection: connection };
      assert.equal(settings.model, "ollama_chat/qwen2.5-coder:7b");
      assert.equal(await generateText(settings, "hello"), "native:qwen2.5-coder:7b", `${baseUrl}: text goes to /api/chat with the bare model name`);
      const env = aiderEnvironment(settings.model, connection);
      assert.equal(new URL(env.OLLAMA_API_BASE).pathname, "/", `${baseUrl}: Aider gets the server root`);
      assert.equal(env.OLLAMA_API_BASE.endsWith("/"), false);
    }
    assert.equal(ollama.hits.some(hit => hit.includes("/v1/api") || hit.includes("//")), false, "no request was built from the wrong base");
  } finally { await close(ollama); }
});

test("OpenAI-compatible coding endpoints (LM Studio) work with or without /v1", async () => {
  const lm = await stub(lmStudioRoutes);
  try {
    for (const baseUrl of [lm.url, lm.url + "/", lm.url + "/v1", lm.url + "/v1/", lm.url + "/v1/chat/completions", `localhost:${lm.port}`]) {
      const connection: CodingConnection = { mode: "local", provider: "compatible", baseUrl };
      assert.deepEqual(await localModels(connection), ["fixture-coder"], baseUrl);
      const settings: Settings = { ...defaults(), model: codingModel("fixture-coder", connection), codingConnection: connection };
      assert.equal(settings.model, "openai/fixture-coder");
      assert.equal(await generateText(settings, "hello"), "compat:fixture-coder", `${baseUrl}: text goes to /v1/chat/completions with the bare model name`);
      assert.equal(aiderEnvironment(settings.model, connection).OPENAI_API_BASE, `http://${baseUrl.includes("localhost") ? "localhost" : "127.0.0.1"}:${lm.port}/v1`, baseUrl);
    }
    // A server that is up but answers something else is still reported, not guessed around.
    await assert.rejects(localModels({ mode: "local", provider: "compatible", baseUrl: lm.url + "/elsewhere" }), /404/);
  } finally { await close(lm); }
});

test("a hosted OpenAI-compatible endpoint keeps its own path and gains /v1 only when it has none", async () => {
  // The path is resolved by the request itself, so a remote host can only be checked through the helper that builds it.
  assert.equal(openaiBase("https://openrouter.ai/api/v1"), "https://openrouter.ai/api/v1");
  assert.equal(aiderEnvironment("openai/m", { mode: "api", provider: "compatible", baseUrl: "https://provider.example" }).OPENAI_API_BASE, "https://provider.example/v1");
  assert.equal(aiderEnvironment("openai/m", { mode: "api", provider: "compatible", baseUrl: "https://provider.example/api/v1/" }).OPENAI_API_BASE, "https://provider.example/api/v1");
  assert.throws(() => aiderEnvironment("openai/m", { mode: "api", provider: "compatible", baseUrl: "http://provider.example/v1" }), /HTTPS or a loopback/);
});

test("an ollama/ model name is not prefixed twice", () => {
  const connection: CodingConnection = { mode: "local", provider: "ollama", baseUrl: "http://127.0.0.1:11434" };
  assert.equal(codingModel("ollama/qwen2.5-coder:7b", connection), "ollama_chat/qwen2.5-coder:7b");
  assert.equal(codingModel("ollama_chat/qwen2.5-coder:7b", connection), "ollama_chat/qwen2.5-coder:7b");
  assert.equal(codingModel("qwen2.5-coder:7b", connection), "ollama_chat/qwen2.5-coder:7b");
});

const project = {} as Project;
test("the model reviewer reaches /v1 whatever form its endpoint was saved in, and sends the bare model name", async () => {
  const ollama = await stub(ollamaRoutes);
  try {
    for (const baseUrl of [ollama.url, ollama.url + "/", ollama.url + "/v1", ollama.url + "/v1/", `localhost:${ollama.port}`]) {
      for (const model of ["qwen2.5-coder:7b", "ollama_chat/qwen2.5-coder:7b", "ollama/qwen2.5-coder:7b"]) {
        const settings: Settings = { ...defaults(), engineRegistry: { review: "local-model" }, modelReview: { baseUrl, model } };
        const listed = await new ModelReviewEngine().checkReadiness(project, settings);
        assert.equal(listed.status, "warning", `${baseUrl} ${model}: ${listed.detail}`);
      }
    }
    const missing = await new ModelReviewEngine().checkReadiness(project, { ...defaults(), engineRegistry: { review: "local-model" }, modelReview: { baseUrl: ollama.url, model: "not-installed" } });
    assert.equal(missing.status, "action_required");
    assert.match(missing.detail, /not installed/);
    assert.equal(ollama.hits.filter(hit => hit === "GET /models").length, 0);
    assert.equal(ollama.hits.every(hit => hit === "GET /v1/models"), true, ollama.hits.join(", "));
  } finally { await close(ollama); }
});

test("the structured fixer accepts its endpoint without /v1", async () => {
  const lm = await stub(lmStudioRoutes);
  try {
    for (const codingBaseUrl of [lm.url, lm.url + "/v1/"]) {
      const ready = await new StructuredFixerEngine().checkReadiness({ ...defaults(), model: "ollama_chat/fixture-coder", codingBaseUrl });
      assert.equal(ready.ready, true, ready.detail);
    }
  } finally { await close(lm); }
});

test("saving settings stores every endpoint in the form its consumer reads", async () => {
  const typed: Settings = {
    ...defaults(), model: "ollama/qwen2.5-coder:7b",
    codingConnection: { mode: "local", provider: "ollama", baseUrl: "localhost:11434/v1/" },
    codingBaseUrl: "http://127.0.0.1:1234",
    modelReview: { baseUrl: "http://127.0.0.1:11434", model: "ollama_chat/qwen2.5-coder:7b" },
    memoryBaseUrl: "https://memory.example", embeddingBaseUrl: "http://127.0.0.1:11434/",
  };
  const saved = canonicalizeEndpoints(typed);
  assert.equal(saved.codingConnection?.baseUrl, "http://localhost:11434");
  assert.equal(saved.codingBaseUrl, "http://127.0.0.1:1234/v1");
  assert.deepEqual(saved.modelReview, { baseUrl: "http://127.0.0.1:11434/v1", model: "qwen2.5-coder:7b" });
  assert.equal(saved.memoryBaseUrl, "https://memory.example/v1");
  assert.equal(saved.embeddingBaseUrl, "http://127.0.0.1:11434/v1");
  assert.deepEqual(canonicalizeEndpoints(saved), saved, "saving twice changes nothing");

  const hosted = canonicalizeEndpoints<Settings>({ ...defaults(), codingConnection: { mode: "api", provider: "gemini" } });
  assert.equal(hosted.codingConnection?.baseUrl, undefined, "a provider with no endpoint field gets none");
  assert.equal(hosted.memoryBaseUrl, "", "blank stays blank");
  assert.equal(hosted.modelReview?.baseUrl, "http://127.0.0.1:11434/v1");

  assert.deepEqual([bridgeSettings({ ...defaults(), memoryBaseUrl: "https://memory.example", embeddingBaseUrl: "http://127.0.0.1:11434" })].map(s => [s.memoryBaseUrl, s.embeddingBaseUrl])[0], ["https://memory.example/v1", "http://127.0.0.1:11434/v1"], "the memory bridge always gets /v1 URLs, including from older saved settings");
  assert.equal(bridgeSettings(defaults()).embeddingBaseUrl, "");
});

test("the settings API canonicalises endpoints on save and the connection check reports the understood address", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "model-endpoints-"));
  const ollama = await stub(ollamaRoutes);
  const origin = "http://127.0.0.1:3000";
  async function call(api: Api, route: string, value: unknown) {
    const req: any = Readable.from([JSON.stringify(value)]);
    Object.assign(req, { method: "POST", url: `/api/${route}`, headers: { host: "127.0.0.1:3000", origin, "content-type": "application/json" } });
    let status = 0, payload = "";
    await api.handle(req, { writeHead: (code: number) => { status = code; }, end: (body: string) => { payload = body; }, setHeader: () => {} } as any);
    return { status, data: JSON.parse(payload) };
  }
  try {
    const store = new Store(directory); await store.load(); await loadCredentials(directory);
    const api = new Api(store, origin);
    const check = await call(api, "connections/check", { mode: "local", provider: "ollama", baseUrl: `${ollama.url}/v1/` });
    assert.equal(check.status, 200, JSON.stringify(check.data));
    assert.equal(check.data.endpoint, ollama.url);
    assert.deepEqual(check.data.models, ["qwen2.5-coder:7b"]);
    const compat = await call(api, "connections/check", { mode: "local", provider: "compatible", baseUrl: ollama.url });
    assert.equal(compat.data.endpoint, ollama.url + "/v1");

    const body = { ...defaults(), model: "qwen2.5-coder:7b", codingConnection: { mode: "local", provider: "ollama", baseUrl: `localhost:${ollama.port}/v1/` }, modelReview: { baseUrl: ollama.url, model: "ollama_chat/qwen2.5-coder:7b" }, memoryBaseUrl: "", embeddingBaseUrl: ollama.url };
    const saved = await call(api, "settings", body);
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.equal(store.data.settings.codingConnection?.baseUrl, `http://localhost:${ollama.port}`);
    assert.equal(store.data.settings.model, "ollama_chat/qwen2.5-coder:7b");
    assert.deepEqual(store.data.settings.modelReview, { baseUrl: ollama.url + "/v1", model: "qwen2.5-coder:7b" });
    assert.equal(store.data.settings.embeddingBaseUrl, ollama.url + "/v1");

    // The security rules are checked before anything is saved.
    assert.equal((await call(api, "settings", { ...body, modelReview: { baseUrl: "http://example.com", model: "m" } })).status, 400);
    assert.equal((await call(api, "settings", { ...body, embeddingBaseUrl: "http://192.168.1.20:8080" })).status, 400);
    assert.equal(store.data.settings.modelReview?.baseUrl, ollama.url + "/v1");
  } finally { await close(ollama); await rm(directory, { recursive: true, force: true }); }
});

test("--review-endpoint accepts an OpenAI-compatible address without /v1 but still only on this machine", () => {
  const base = ["verify", "--head", "HEAD", "--reviewer", "local", "--review-model", "m"];
  const parsed = parseArguments([...base, "--review-endpoint", "http://127.0.0.1:11434"]);
  assert.notEqual(parsed, "help");
  assert.equal(parsed !== "help" && parsed.reviewEndpoint, "http://127.0.0.1:11434/v1/");
  const scheme = parseArguments([...base, "--review-endpoint", "localhost:1234/v1/chat/completions"]);
  assert.equal(scheme !== "help" && scheme.reviewEndpoint, "http://localhost:1234/v1/");
  assert.throws(() => parseArguments([...base, "--review-endpoint", "https://api.openai.com"]), /must be on this machine/);
  assert.throws(() => parseArguments([...base, "--review-endpoint", "http://192.168.1.20:11434"]), /HTTPS or a loopback|must be on this machine/);
});

test("an ollama model with no saved connection goes to this machine's Ollama, never to a hosted provider", async () => {
  const { generateText } = await import("../server/text-model");
  const { isLocalModel } = await import("../server/model-timeout");
  const { defaults } = await import("../server/store");
  const urls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input); urls.push(url);
    if (url.endsWith("/api/ps")) return Response.json({ models: [{ name: "qwen2.5-coder:7b", context_length: 4096 }] });
    if (url.endsWith("/api/show")) return Response.json({ model_info: { "qwen2.context_length": 32768 } });
    return Response.json({ done: true, done_reason: "stop", message: { content: "OK" } });
  }) as typeof fetch;
  try {
    const settings = { ...defaults(), model: "ollama_chat/qwen2.5-coder:7b", codingConnection: undefined, codingBaseUrl: "", timeoutSeconds: 60 };
    assert.equal(isLocalModel(settings), true);
    assert.equal(await generateText(settings, "hi"), "OK");
    assert.deepEqual(urls.filter(url => url.endsWith("/api/chat")), ["http://127.0.0.1:11434/api/chat"]);
    assert.ok(urls.every(url => new URL(url).origin === "http://127.0.0.1:11434"), "metadata and generation remain on the selected local endpoint");
    assert.deepEqual(new Set(urls), new Set(["http://127.0.0.1:11434/api/ps", "http://127.0.0.1:11434/api/show", "http://127.0.0.1:11434/api/chat"]));
  } finally { globalThis.fetch = original; }
});
