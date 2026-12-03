import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ModelReviewEngine, REVIEW_LIMITS, FixtureRepairEngine, getDefaultRegistry } from "../server/engines";
import { Store, defaults } from "../server/store";
import { git } from "../server/process";
import { inspectProject } from "../server/projects";
import { Workflow } from "../server/workflow";
import { checkReadiness } from "../server/readiness";
import { buildMemoryTimeline } from "../server/memory-timeline";
import { modelEndpoint, modelJson } from "../server/model-endpoint";
import { aiderEnvironment } from "../server/env";
import type { Run } from "../server/types";

type Request = { url: string; body?: any };
/** Capacity observations are separate from generation and must not consume a
 * scripted generation response or trigger its candidate mutation callback. */
function capacityReply(req: IncomingMessage, res: ServerResponse): boolean {
  const value = req.url === "/api/ps" ? { models: [{ name: "fixture-review-model", context_length: 4096 }] }
    : req.url === "/api/show" ? { model_info: { "fixture.context_length": 32768 } } : undefined;
  if (!value) return false;
  res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(value)); return true;
}
async function modelServer(t: TestContext, reply: (request: Request) => unknown | Promise<unknown>) {
  const requests: Request[] = [];
  const server = createServer(async (req, res) => {
    try {
      if (capacityReply(req, res)) return;
      let body = ""; for await (const chunk of req) body += chunk;
      const request = { url: req.url || "", body: body ? JSON.parse(body) : undefined }; requests.push(request);
      if (request.url === "/v1/models") { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify({ data: [{ id: "fixture-review-model" }] })); return; }
      const data = await reply(request);
      res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(data));
    } catch (error) { res.statusCode = 500; res.end(JSON.stringify({ error: (error as Error).message })); }
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(async () => { server.closeAllConnections(); server.close(); await once(server, "close"); });
  return { baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, requests };
}
const envelope = (content: unknown, finish_reason = "stop") => ({ choices: [{ finish_reason, message: { content: typeof content === "string" ? content : JSON.stringify(content) } }] });
function successfulReply(request: Request) {
  if (request.body.messages.length === 1) return envelope({ ready: request.body.messages[0].content.match(/"ready":"([^"]+)"/)[1] });
  const context = JSON.parse(request.body.messages.at(-1).content);
  return envelope({ commit: context.commit, coverage: "complete", summary: "Fixture response: inspected the supplied sum change and check evidence.", findings: [] });
}
async function fixture(t: TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(), "automatecli-model-review-"));
  t.after(async () => { assert.equal(path.dirname(dir), path.resolve(tmpdir())); assert.ok(path.basename(dir).startsWith("automatecli-model-review-")); await rm(dir, { recursive: true, force: true }); });
  const repo = path.join(dir, "project"); await mkdir(repo);
  await git(repo, ["init", "-b", "main"]);
  await writeFile(path.join(repo, "sum.mjs"), "export const sum=(a,b)=>a-b;\n");
  await writeFile(path.join(repo, "check.mjs"), "import {sum} from './sum.mjs'; if(sum(2,3)!==5){console.error('sum must be 5');process.exit(1)}\n");
  await git(repo, ["add", "."]); await git(repo, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", "Baseline"]);
  const store = new Store(path.join(dir, "data")); await store.load();
  const project = await inspectProject(repo); project.autoConfigure = false; project.smartContext = false; project.checks = [{ command: process.execPath, args: ["check.mjs"] }];
  store.data.projects = [project];
  store.data.settings = { ...defaults(), model: "fixture-repair-model", codingConnection: { mode: "local", provider: "compatible", baseUrl: "http://127.0.0.1:1/v1" }, memoryPolicy: "local_only", greptile: { command: "must-not-execute-greptile", args: [] }, engineRegistry: { repair: "fixture", review: "local-model", memory: "graphiti" } };
  return { dir, repo, store, project };
}
async function candidate(t: TestContext, baseUrl: string) {
  const f = await fixture(t);
  const baseSha = await git(f.repo, ["rev-parse", "HEAD"]);
  await writeFile(path.join(f.repo, "sum.mjs"), "export const sum=(a,b)=>a+b;\n");
  await git(f.repo, ["add", "."]); await git(f.repo, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", "Candidate"]);
  const candidateSha = await git(f.repo, ["rev-parse", "HEAD"]);
  const run = { id: "review-run", worktree: f.repo, baseSha, candidateSha, attempt: 1, task: "Fix addition without weakening tests.", settings: { ...f.store.data.settings, modelReview: { baseUrl, model: "fixture-review-model" } }, checks: [{ command: f.project.checks[0], code: 0, output: "passed", at: "now" }] } as Run;
  const folder = path.join(f.dir, "review-artifacts");
  return { ...f, run, folder };
}
async function settle(workflow: Workflow, run: Run) {
  const deadline = Date.now() + 25_000;
  while (workflow.controllers.has(run.id)) { if (Date.now() > deadline) throw new Error("Workflow fixture timed out"); await new Promise(resolve => setTimeout(resolve, 25)); }
}

test("model reviewer sends a separate read-only request and binds complete evidence to the candidate", async t => {
  const server = await modelServer(t, successfulReply);
  const f = await candidate(t, server.baseUrl);
  const result = await new ModelReviewEngine().review(f.run, f.project, { artifactsFolder: f.folder });
  assert.equal(result.reviewedSha, f.run.candidateSha);
  assert.equal(result.evidence?.coverage, "complete"); assert.deepEqual(result.findings, []);
  const request = server.requests.at(-1)!;
  assert.equal(request.body.tools, undefined); assert.equal(request.body.stream, false);
  const context = JSON.parse(request.body.messages.at(-1).content);
  assert.equal(context.commit, f.run.candidateSha);
  assert.match(context.diff, /a\+b/); assert.equal(context.sources[0].file, "sum.mjs");
  assert.equal(await git(f.repo, ["status", "--porcelain"]), "");
  assert.equal(JSON.parse(await readFile(path.join(f.folder, "model-review-1.coverage.json"), "utf8")).coverage, "complete");
});

test("malformed, partial, mismatched, truncated and invented-location reviews never become clean", async t => {
  const server = await modelServer(t, () => current);
  const f = await candidate(t, server.baseUrl);
  const clean = { commit: f.run.candidateSha, coverage: "complete", summary: "fixture", findings: [] };
  let current: unknown;
  for (const invalid of [
    envelope("not-json"), envelope({ findings: [] }), envelope({ ...clean, coverage: "partial" }),
    envelope({ ...clean, commit: f.run.baseSha }), envelope(clean, "length"),
    envelope({ ...clean, findings: [{ file: "invented.mjs", line: 1, severity: "high", body: "invented" }] }),
    envelope({ ...clean, findings: [{ file: "sum.mjs", line: 999, severity: "high", body: "invalid line" }] }),
  ]) {
    current = invalid;
    await assert.rejects(new ModelReviewEngine().review(f.run, f.project, { artifactsFolder: f.folder }));
    assert.equal(f.run.reviewEvidence?.coverage, "incomplete");
    assert.ok(f.run.reviewEvidence?.reason);
  }
});

test("oversized source is rejected without sending a partial model request", async t => {
  const server = await modelServer(t, successfulReply);
  const f = await candidate(t, server.baseUrl);
  await writeFile(path.join(f.repo, "sum.mjs"), "x".repeat(REVIEW_LIMITS.diffBytes + 100));
  await git(f.repo, ["add", "."]); await git(f.repo, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", "Oversized"]);
  f.run.candidateSha = await git(f.repo, ["rev-parse", "HEAD"]);
  await assert.rejects(new ModelReviewEngine().review(f.run, f.project, { artifactsFolder: f.folder }), /coverage incomplete/);
  assert.equal(server.requests.length, 0);
});

test("review context preserves source line positions instead of trimming leading blank lines", async t => {
  const server = await modelServer(t, request => {
    const context = JSON.parse(request.body.messages.at(-1).content);
    assert.ok(context.sources[0].content.startsWith("\n\n"));
    return envelope({ commit: context.commit, coverage: "complete", summary: "Fixture location on source line three", findings: [{ file: "sum.mjs", line: 3, severity: "low", body: "Fixture finding anchored to an existing line" }] });
  });
  const f = await candidate(t, server.baseUrl);
  await writeFile(path.join(f.repo, "sum.mjs"), "\n\nexport const sum=(a,b)=>a+b;\n");
  await git(f.repo, ["add", "."]); await git(f.repo, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", "Preserve source positions"]);
  f.run.candidateSha = await git(f.repo, ["rev-parse", "HEAD"]);
  const result = await new ModelReviewEngine().review(f.run, f.project, { artifactsFolder: f.folder });
  assert.equal(result.findings[0].line, 3);
});

test("candidate mutation during review invalidates even a well-formed no-findings response", async t => {
  let mutate: (() => Promise<void>) | undefined;
  const server = await modelServer(t, async request => { await mutate?.(); return successfulReply(request); });
  const f = await candidate(t, server.baseUrl);
  mutate = () => writeFile(path.join(f.repo, "sum.mjs"), "changed during review");
  await assert.rejects(new ModelReviewEngine().review(f.run, f.project, { artifactsFolder: f.folder }), /candidate changed/);
  assert.equal(f.run.reviewEvidence?.coverage, "incomplete");
});

test("model response size and timeout bounds reject incomplete evidence", async t => {
  let delayed = false;
  const server = await modelServer(t, async () => { if (delayed) await new Promise(resolve => setTimeout(resolve, 150)); return "x".repeat(300_000); });
  const f = await candidate(t, server.baseUrl);
  await assert.rejects(new ModelReviewEngine().review(f.run, f.project, { artifactsFolder: f.folder }), /response limit/);
  delayed = true; f.run.settings.timeoutSeconds = 0.01;
  await assert.rejects(new ModelReviewEngine().review(f.run, f.project, { artifactsFolder: f.folder }), /timeout|aborted/i);
  assert.equal(f.run.reviewEvidence?.coverage, "incomplete");
});

test("model reviewer preflight distinguishes a listed model from structured generation", async t => {
  const server = await modelServer(t, successfulReply);
  const f = await candidate(t, server.baseUrl);
  const reviewer = new ModelReviewEngine();
  assert.equal((await reviewer.checkReadiness(f.project, f.run.settings)).status, "warning");
  assert.equal((await reviewer.checkReadiness(f.project, f.run.settings, undefined, { probeModel: true })).status, "ready");
  assert.equal((await reviewer.checkReadiness(f.project, { ...f.run.settings, modelReview: { baseUrl: server.baseUrl, model: "not-loaded" } })).status, "action_required");
  assert.ok(!server.requests.some(request => /greptile/.test(request.url)));
});

test("local Git workflow completes with endpoint review and local journaling without any remote or graph call", async t => {
  const server = await modelServer(t, successfulReply);
  const f = await fixture(t);
  f.store.data.settings.modelReview = { baseUrl: server.baseUrl, model: "fixture-review-model" };
  getDefaultRegistry().registerRepair(new FixtureRepairEngine(async run => { await writeFile(path.join(run.worktree, "sum.mjs"), "export const sum=(a,b)=>a+b;\n"); return { code: 0, output: "Deterministic fixture repair" }; }));
  let memoryCalls = 0;
  const workflow = new Workflow(f.store, { async request() { memoryCalls++; throw new Error("Graph must not be contacted"); } });
  const before = await git(f.repo, ["rev-parse", "HEAD"]);
  assert.equal(await git(f.repo, ["remote"]), "");
  const run = await workflow.create(f.project, "Correct the sum while keeping the existing test unchanged."); await settle(workflow, run);
  assert.equal(run.status, "awaiting_memory", run.error);
  assert.equal(run.recallStatus, "disabled"); assert.equal(run.reviewEvidence?.coverage, "complete");
  assert.equal(run.reviewedSha, run.candidateSha); assert.equal(run.checks[0].code, 0);
  assert.equal(await git(f.repo, ["rev-parse", "HEAD"]), before);
  assert.equal(await git(f.repo, ["status", "--porcelain"]), "");
  assert.match(await readFile(path.join(workflow.artifacts(run), "candidate.patch"), "utf8"), /a\+b/);
  await workflow.action(run, "remember", "Preserve the arithmetic regression check."); await settle(workflow, run);
  assert.equal(run.status, "completed");
  assert.ok(run.memoryReceipts?.every(receipt => receipt.status === "local_only"));
  await workflow.journal.flush(true);
  assert.equal(memoryCalls, 0);
  assert.ok(buildMemoryTimeline(f.project, [run]).timeline.every(item => item.syncStatus === "local_only"));
  const reload = new Store(f.store.directory); await reload.load();
  assert.equal(reload.data.runs[0].settings.memoryPolicy, "local_only");
  assert.equal(reload.data.runs[0].reviewEvidence?.commit, run.candidateSha);
});

test("explicitly skipped review remains unreviewed even when required-review policy was previously selected", async t => {
  const f = await fixture(t);
  f.store.data.settings.engineRegistry!.review = "none";
  getDefaultRegistry().registerRepair(new FixtureRepairEngine(async run => { await writeFile(path.join(run.worktree, "sum.mjs"), "export const sum=(a,b)=>a+b;\n"); return { code: 0, output: "fixture" }; }));
  const workflow = new Workflow(f.store, { async request() { throw new Error("Must not call memory"); } });
  const run = await workflow.create(f.project, "Fix addition and retain an explicitly unreviewed candidate."); await settle(workflow, run);
  assert.equal(run.status, "awaiting_memory", run.error); assert.equal(run.reviewedSha, "");
  assert.match(run.reviewError!, /explicitly skipped/);
  assert.ok(run.memoryReceipts?.every(receipt => receipt.kind === "diagnostic"));
  await assert.rejects(workflow.action(run, "remember", "Must not accept"), /review did not complete/);
  await workflow.action(run, "finish"); await settle(workflow, run); assert.equal(run.status, "completed");
});

test("best-effort malformed model review retains checked evidence without approving a convention", async t => {
  const server = await modelServer(t, request => request.body.messages.length === 1 ? successfulReply(request) : envelope({ findings: [] }));
  const f = await fixture(t);
  f.store.data.settings.modelReview = { baseUrl: server.baseUrl, model: "fixture-review-model" };
  f.store.data.settings.reviewPolicy = "best_effort";
  getDefaultRegistry().registerRepair(new FixtureRepairEngine(async run => { await writeFile(path.join(run.worktree, "sum.mjs"), "export const sum=(a,b)=>a+b;\n"); return { code: 0, output: "fixture" }; }));
  const workflow = new Workflow(f.store, { async request() { throw new Error("Must not call memory"); } });
  const run = await workflow.create(f.project, "Repair addition while keeping malformed review unapproved."); await settle(workflow, run);
  assert.equal(run.status, "awaiting_memory", run.error); assert.equal(run.checks[0].code, 0);
  assert.equal(run.reviewEvidence?.coverage, "incomplete"); assert.equal(run.reviewedSha, "");
  assert.ok(run.memoryReceipts?.every(receipt => receipt.kind === "diagnostic"));
  await assert.rejects(workflow.action(run, "remember", "Must not accept"), /review did not complete/);
});

test("optional recall degrades visibly while required graph recall keeps blocking", async t => {
  const f = await fixture(t);
  Object.assign(f.store.data.settings, { memoryMode: "hybrid", graphRecall: true });
  Object.assign(f.project, { contextPolicy: "public", visibility: "public" });
  f.store.data.settings.engineRegistry!.review = "none";
  getDefaultRegistry().registerRepair(new FixtureRepairEngine());
  const memory = { async request() { throw new Error("Missing credentials for fixture graph"); } };
  const optional = await checkReadiness(f.project, { ...f.store.data.settings, memoryPolicy: "optional" }, memory);
  assert.equal(optional.ready, true); assert.ok(optional.items.some(item => item.detail.startsWith("OPTIONAL MEMORY:")));
  const required = await checkReadiness(f.project, { ...f.store.data.settings, memoryPolicy: "required" }, memory);
  assert.equal(required.ready, false);
});

test("endpoint validation and coding environment preserve local routing without forwarding review credentials to checks", () => {
  assert.equal(modelEndpoint("http://127.0.0.1:11434/v1").href, "http://127.0.0.1:11434/v1/");
  for (const input of ["http://remote.example/v1", "https://secret@remote.example/v1", "https://remote.example/v1?key=secret", "file:///tmp"]) assert.throws(() => modelEndpoint(input));
  assert.equal(aiderEnvironment("ollama_chat/coder", "http://127.0.0.1:11434").OLLAMA_API_BASE, "http://127.0.0.1:11434");
  assert.equal(aiderEnvironment("ollama_chat/coder", "http://127.0.0.1:11434/v1").OLLAMA_API_BASE, "http://127.0.0.1:11434", "Aider gets the Ollama root even when /v1 was entered");
  assert.equal(aiderEnvironment("openai/coder", "http://127.0.0.1:1234/v1").OPENAI_API_BASE, "http://127.0.0.1:1234/v1");
  assert.equal(aiderEnvironment("ollama_chat/coder").AUTOMATECLI_REVIEW_API_KEY, undefined);
});

test("the reviewer's model request is repeated after a 429 and a 503, each retry is reported, and the review still binds to the candidate", async t => {
  const previous = process.env.AUTOMATECLI_MODEL_RETRY_BASE_MS; process.env.AUTOMATECLI_MODEL_RETRY_BASE_MS = "5";
  t.after(() => { if (previous === undefined) delete process.env.AUTOMATECLI_MODEL_RETRY_BASE_MS; else process.env.AUTOMATECLI_MODEL_RETRY_BASE_MS = previous; });
  const statuses = [429, 503]; const requests: Request[] = [];
  const server = createServer(async (req, res) => {
    if (capacityReply(req, res)) return;
    let body = ""; for await (const chunk of req) body += chunk;
    const request = { url: req.url || "", body: body ? JSON.parse(body) : undefined }; requests.push(request);
    const next = statuses.shift();
    if (next) { res.writeHead(next, next === 429 ? { "Retry-After": "0" } : {}); res.end("{}"); return; }
    res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(successfulReply(request)));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(async () => { server.closeAllConnections(); server.close(); await once(server, "close"); });
  const f = await candidate(t, `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`);
  const retries: { status?: number; cause: string }[] = [];
  const result = await new ModelReviewEngine().review(f.run, f.project, { artifactsFolder: f.folder, onRetry: event => { retries.push({ status: event.status, cause: event.cause }); } });
  assert.equal(result.reviewedSha, f.run.candidateSha); assert.equal(result.evidence?.coverage, "complete");
  assert.deepEqual(retries, [{ status: 429, cause: "rate_limit" }, { status: 503, cause: "server_error" }]);
  assert.equal(requests.length, 3);
});

test("the reviewer does not repeat a 400 or 401, and the failure stays incomplete", async t => {
  for (const code of [400, 401]) {
    let hits = 0;
    const server = createServer((req, res) => { if (capacityReply(req, res)) return; hits++; res.writeHead(code); res.end("{}"); });
    server.listen(0, "127.0.0.1"); await once(server, "listening");
    t.after(async () => { server.closeAllConnections(); server.close(); await once(server, "close"); });
    const f = await candidate(t, `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`);
    const retries: unknown[] = [];
    await assert.rejects(new ModelReviewEngine().review(f.run, f.project, { artifactsFolder: f.folder, onRetry: event => { retries.push(event); } }), new RegExp(`HTTP ${code}`));
    assert.equal(hits, 1); assert.equal(retries.length, 0); assert.equal(f.run.reviewEvidence?.coverage, "incomplete");
  }
});
