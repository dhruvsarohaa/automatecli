import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { Api } from "../server/api";
import { Store, defaults } from "../server/store";
import { credentialPresence, credentialValue, loadCredentials, localCredential } from "../server/credentials";
import { aiderEnvironment, projectEnvironment } from "../server/env";
import { redact } from "../server/process";
import { codingModel, localModels } from "../server/connections";
import { AccountCliRepairEngine, accountInvocation, assertAccountResult } from "../server/engines/account-cli";
import { getDefaultRegistry } from "../server/engines";
import type { CodingConnection, Project, Run } from "../server/types";

const origin = "http://127.0.0.1:3000";
async function call(api: Api, method: string, route: string, value?: unknown, allowed = true) {
  const req: any = Readable.from(value === undefined ? [] : [JSON.stringify(value)]);
  Object.assign(req, { method, url: `/api/${route}`, headers: { host: "127.0.0.1:3000", origin: allowed ? origin : "https://untrusted.example", "content-type": "application/json" } });
  let status = 0, payload = "";
  const res: any = { writeHead: (code: number) => { status = code; }, end: (body: string) => { payload = body; }, setHeader: () => {} };
  await api.handle(req, res);
  return { status, payload, data: JSON.parse(payload) };
}

test("credential API persists keys separately, redacts them, and returns presence only", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "connection-keys-"));
  try {
    const store = new Store(directory); await store.load(); await loadCredentials(directory);
    const api = new Api(store, origin);
    const secret = "fixture-provider-key-for-redaction-only";
    const saved = await call(api, "POST", "credentials", { name: "OPENROUTER_API_KEY", value: secret });
    assert.equal(saved.status, 200);
    assert.equal(saved.payload.includes(secret), false);
    assert.equal(saved.data.keys.find((key: any) => key.name === "OPENROUTER_API_KEY").source, "local");
    assert.equal((await readFile(store.stateFile, "utf8")).includes(secret), false);
    assert.equal((await call(api, "GET", "state")).payload.includes(secret), false);
    assert.equal((await call(api, "GET", "credentials")).payload.includes(secret), false);
    await loadCredentials(directory);
    assert.equal(credentialValue("OPENROUTER_API_KEY"), secret);
    assert.equal(aiderEnvironment().OPENROUTER_API_KEY, secret);
    assert.equal(projectEnvironment().OPENROUTER_API_KEY, undefined);
    const local = aiderEnvironment("openai/fixture", { mode: "local", provider: "compatible", baseUrl: "http://127.0.0.1:1234/v1" });
    assert.equal(local.OPENROUTER_API_KEY, undefined);
    assert.equal(local.OPENAI_API_KEY, "local-not-required");
    assert.equal(local.OPENAI_API_BASE, "http://127.0.0.1:1234/v1");
    assert.equal(redact(`error ${secret}`), "error [redacted]");
    assert.equal((await call(api, "POST", "credentials", { name: "OPENROUTER_API_KEY", value: "" })).status, 200);
    assert.equal(localCredential("OPENROUTER_API_KEY"), undefined);
    assert.equal(credentialPresence().find(key => key.name === "OPENROUTER_API_KEY")?.source, process.env.OPENROUTER_API_KEY ? "environment" : "missing");
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("credential writes enforce origin, key allowlist, single-line values and workflow lock", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "connection-boundary-"));
  try {
    const store = new Store(directory); await store.load(); await loadCredentials(directory);
    const api = new Api(store, origin);
    assert.equal((await call(api, "POST", "credentials", { name: "OPENAI_API_KEY", value: "fixture" }, false)).status, 403);
    assert.equal((await call(api, "POST", "credentials", { name: "PATH", value: "fixture" })).status, 400);
    assert.equal((await call(api, "POST", "credentials", { name: "OPENAI_API_KEY", value: "fixture\nheader" })).status, 400);
    api.workflow.controllers.set("busy", new AbortController());
    assert.equal((await call(api, "POST", "credentials", { name: "OPENAI_API_KEY", value: "fixture" })).status, 400);
    assert.equal((await call(api, "POST", "settings", defaults())).status, 400);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("settings route account tools and local models to the right adapters without requiring an account model", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "connection-routing-"));
  try {
    const store = new Store(directory); await store.load(); const api = new Api(store, origin);
    for (const tool of ["codex", "claude", "antigravity"] as const) {
      const settings = { ...defaults(), model: "", codingConnection: { mode: "account", provider: "openai", tool } };
      assert.equal((await call(api, "POST", "settings", settings)).status, 200);
      assert.equal(store.data.settings.engineRegistry?.repair, "account-cli");
      assert.ok(api.workflow.getRepairEngine() instanceof AccountCliRepairEngine);
    }
    assert.equal((await call(api, "POST", "settings", { ...defaults(), model: "fixture-code:latest", codingConnection: { mode: "local", provider: "ollama", baseUrl: "http://127.0.0.1:11434" } })).status, 200);
    assert.equal(store.data.settings.model, "ollama_chat/fixture-code:latest");
    assert.equal(store.data.settings.engineRegistry?.repair, "aider");
    for (const baseUrl of ["file:///fixture", "https://user:password@example.test/v1", "https://example.test/v1?key=fixture"]) {
      assert.equal((await call(api, "POST", "connections/check", { mode: "local", provider: "compatible", baseUrl })).status, 400);
    }
    assert.equal((await call(api, "POST", "settings", { ...defaults(), model: "model & command", codingConnection: { mode: "account", provider: "openai", tool: "codex" } })).status, 400);
    assert.ok(getDefaultRegistry().getRepair("account-cli") instanceof AccountCliRepairEngine);
    const accountExecutables = { codex: { command: "fixture-codex", args: ["prefix"] }, antigravity: { command: "fixture-agy", args: [] } };
    assert.equal((await call(api, "POST", "settings", { ...defaults(), model: "", accountExecutables, codingConnection: { mode: "account", provider: "openai", tool: "codex" } })).status, 200);
    assert.equal(store.data.settings.codingConnection?.executable?.command, "fixture-codex");
    assert.equal((await call(api, "POST", "settings", { ...defaults(), model: "", codingConnection: { mode: "account", provider: "openai", tool: "antigravity" } })).status, 200);
    assert.equal(store.data.settings.codingConnection?.executable?.command, "fixture-agy");
    assert.equal(store.data.settings.accountExecutables?.codex?.command, "fixture-codex");
    const restored = new Store(directory); await restored.load();
    assert.deepEqual(restored.data.settings.accountExecutables?.codex, accountExecutables.codex);
    assert.deepEqual(restored.data.settings.accountExecutables?.antigravity, accountExecutables.antigravity);
    assert.ok(restored.data.settings.accountExecutables?.claude, "switching tools must preserve other saved CLI settings");
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("local discovery reads Ollama and OpenAI-compatible model contracts and surfaces server errors", async () => {
  const server = createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/tags") res.end(JSON.stringify({ models: [{ name: "fixture-code:latest" }] }));
    else if (req.url === "/v1/models") res.end(JSON.stringify({ data: [{ id: "fixture-code" }] }));
    else { res.writeHead(503); res.end("{}"); }
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${(server.address() as any).port}`;
  try {
    assert.deepEqual(await localModels({ mode: "local", provider: "ollama", baseUrl }), ["fixture-code:latest"]);
    assert.deepEqual(await localModels({ mode: "local", provider: "ollama", baseUrl: `${baseUrl}/v1/` }), ["fixture-code:latest"], "an Ollama endpoint pasted with /v1 still finds the native API");
    assert.deepEqual(await localModels({ mode: "local", provider: "compatible", baseUrl: `${baseUrl}/v1` }), ["fixture-code"]);
    assert.deepEqual(await localModels({ mode: "local", provider: "compatible", baseUrl }), ["fixture-code"], "an OpenAI-compatible endpoint entered without /v1 still finds /v1/models");
    await assert.rejects(localModels({ mode: "local", provider: "compatible", baseUrl: `${baseUrl}/elsewhere` }), /503/);
    assert.equal(codingModel("fixture", { mode: "api", provider: "openrouter" }), "openrouter/fixture");
    assert.equal(codingModel("openai/fixture", { mode: "api", provider: "openai" }), "openai/fixture");
  } finally { server.close(); await once(server, "close"); }
});

test("account CLI adapters send prompts on stdin, retain permission boundaries and reject incomplete results", () => {
  const prompt = "fixture prompt with $() & quotes";
  for (const tool of ["codex", "claude", "antigravity"] as const) {
    const invocation = accountInvocation({ ...defaults(), codingConnection: { mode: "account", provider: "openai", tool } }, prompt);
    assert.equal(invocation.spec.args.some(arg => arg.includes(prompt)), false);
    assert.equal(invocation.spec.args.some(arg => /bypass|dangerously/.test(arg)), false);
    assert.ok(invocation.input.includes(prompt));
    if (tool === "codex") assert.ok(invocation.spec.args.includes("workspace-write"));
    if (tool === "claude") assert.ok(invocation.spec.args.includes("dontAsk"));
  }
  assert.doesNotThrow(() => assertAccountResult("codex", '{"type":"turn.completed"}'));
  assert.throws(() => assertAccountResult("codex", '{"type":"turn.failed"}'));
  assert.throws(() => assertAccountResult("codex", '{"type":"thread.started"}'));
  assert.doesNotThrow(() => assertAccountResult("claude", '{"type":"result","subtype":"success","is_error":false}'));
  assert.throws(() => assertAccountResult("claude", '{"type":"result","subtype":"error_max_turns","is_error":true}'));
  assert.doesNotThrow(() => assertAccountResult("antigravity", '{"event":"result","result":{"status":"SUCCESS"}}'));
  assert.throws(() => assertAccountResult("antigravity", '{"event":"result","result":{"status":"WAITING"}}'));
});

test("account repair executes a fixture tool in the candidate and preserves task and log evidence", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "account-repair-fixture-"));
  try {
    const fixture = path.join(directory, "fixture.cjs");
    await writeFile(fixture, `let input='';process.stdin.on('data',chunk=>input+=chunk);process.stdin.on('end',()=>{require('fs').writeFileSync('candidate.txt',input.includes('Fixture change')?'edited':'missing');console.log(JSON.stringify({type:'turn.completed'}));});`);
    const connection: CodingConnection = { mode: "account", provider: "openai", tool: "codex", executable: { command: process.execPath, args: [fixture] } };
    const run = { id: "fixture-run", task: "Fixture change", attempt: 1, worktree: directory, settings: { ...defaults(), codingConnection: connection }, facts: [], checks: [], findings: [] } as unknown as Run;
    const result = await new AccountCliRepairEngine().repair(run, {} as Project, { artifactsFolder: path.join(directory, "artifacts") });
    assert.equal(result.code, 0);
    assert.equal(await readFile(path.join(directory, "candidate.txt"), "utf8"), "edited");
    assert.match(await readFile(path.join(directory, "artifacts", "task.md"), "utf8"), /Fixture change/);
    assert.match(await readFile(result.logPath, "utf8"), /turn.completed/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
