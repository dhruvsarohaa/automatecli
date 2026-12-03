import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { LearningInbox, sensitiveTrainingText } from "../server/learning";
import { Store, defaults } from "../server/store";
import { git } from "../server/process";
import { inspectProject } from "../server/projects";
import { StructuredFixerEngine } from "../server/engines/structured-fixer";
import { Workflow } from "../server/workflow";
import type { Run } from "../server/types";

async function fixture(t: TestContext) {
  const directory = await mkdtemp(path.join(tmpdir(), "automatecli-learning-"));
  t.after(async () => { assert.equal(path.dirname(directory), path.resolve(tmpdir())); assert.ok(path.basename(directory).startsWith("automatecli-learning-")); await rm(directory, { recursive: true, force: true }); });
  const repo = path.join(directory, "source"); await mkdir(repo); await git(repo, ["init", "-b", "main"]);
  await writeFile(path.join(repo, "sum.mjs"), "export const sum=(a,b)=>a-b;\n");
  await writeFile(path.join(repo, "sum.test.mjs"), "import {sum} from './sum.mjs'; if(sum(2,3)!==5)process.exit(1);\n");
  await git(repo, ["add", "."]); await git(repo, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", "Baseline"]);
  const store = new Store(path.join(directory, "data")); await store.load();
  const project = await inspectProject(repo); project.autoConfigure = false; project.checks = [{ command: process.execPath, args: ["sum.test.mjs"] }]; store.data.projects = [project];
  const base = await git(repo, ["rev-parse", "HEAD"]);
  const settings = { ...defaults(), model: "synthetic-fixture-model", memoryPolicy: "local_only" as const, engineRegistry: { repair: "automatecli-fixer", review: "automatecli-reviewer", memory: "graphiti" } }; store.data.settings = settings;
  return { directory, repo, store, project, base, settings };
}
async function candidate(t: TestContext) {
  const f = await fixture(t); await writeFile(path.join(f.repo, "sum.mjs"), "export const sum=(a,b)=>a+b;\n");
  await git(f.repo, ["add", "."]); await git(f.repo, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", "Candidate"]);
  const commit = await git(f.repo, ["rev-parse", "HEAD"]);
  const at = new Date().toISOString();
  const run: Run = { id: crypto.randomUUID(), projectId: f.project.id, projectName: f.project.name, task: "Fix addition", createdAt: at, updatedAt: at, status: "completed", phases: [], branch: "main", events: [], attempt: 1, worktree: f.repo, baseSha: f.base, candidateSha: commit, reviewedSha: commit, settings: f.settings, facts: [], findings: [], changedFiles: ["sum.mjs"], diff: await git(f.repo, ["diff", f.base, commit]), checks: [{ code: 0, commitSha: commit, command: f.project.checks[0], output: "passed", at }], baseline: { startedAt: at, plan: f.project.checks, checks: [{ code: 1, output: "addition failed", command: f.project.checks[0], at }] } };
  return { ...f, run };
}
async function endpoint(t: TestContext, reply: (body: any) => any) {
  const requests: any[] = [];
  const server = createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.method === "GET" && req.url === "/v1/models") return void res.end(JSON.stringify({ data: [{ id: "synthetic-fixture-model" }] }));
    // Capacity metadata is unavailable on this OpenAI-compatible fixture.
    // Keep metadata probes out of generation assertions and reply handlers.
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
      res.statusCode = 404;
      return void res.end(JSON.stringify({ error: "Fixture route unavailable" }));
    }
    let input = ""; for await (const chunk of req) input += chunk;
    const body = JSON.parse(input); requests.push(body); const result = reply(body);
    res.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(result) } }] }));
  }); server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(async () => { server.closeAllConnections(); server.close(); await once(server, "close"); });
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, requests };
}

test("learning capture quarantines successful fixer/reviewer examples and never overwrites approval", async t => {
  const f = await candidate(t); const inbox = new LearningInbox(f.store);
  await inbox.capture(f.run, "fixer"); await inbox.capture(f.run, "reviewer");
  assert.equal((await inbox.list()).length, 2);
  const file = path.join(inbox.directory, (await readdir(inbox.directory))[0]); const record = JSON.parse(await readFile(file, "utf8"));
  assert.equal(record.disposition, "quarantine"); assert.equal(record.provenance.rightsApproved, false); assert.equal(record.provenance.fixture, true);
  assert.equal(record.evidence.checksPassed, true); assert.equal(record.evidence.baselineFailed, true);
  record.disposition = "rejected"; await writeFile(file, JSON.stringify(record));
  await inbox.capture(f.run, record.role); assert.equal(JSON.parse(await readFile(file, "utf8")).disposition, "rejected");
});

test("capture opt-out, failed evidence and sensitive content cannot silently become training positives", async t => {
  const f = await candidate(t); const inbox = new LearningInbox(f.store);
  f.run.settings.learning = { enabled: false }; await inbox.capture(f.run, "fixer"); assert.equal((await inbox.list()).length, 0);
  f.run.settings.learning.enabled = true; f.run.checks[0].code = 1; await inbox.capture(f.run, "fixer");
  assert.equal((await inbox.list())[0].evidence.checksPassed, false);
  f.run.attempt++; f.run.task = 'Update the credential password="long-private-test-value"'; await inbox.capture(f.run, "fixer");
  const records = await Promise.all((await readdir(inbox.directory)).map(async file => JSON.parse(await readFile(path.join(inbox.directory, file), "utf8"))));
  const sensitive = records.find(record => record.attempt === 2); assert.deepEqual(sensitive.messages, []); assert.match(sensitive.evidence.limitations.join(" "), /sensitive/);
  assert.equal(sensitiveTrainingText('const api_key="long-private-test-value"'), true);
});

test("a completed review adds final fixer evidence without approving the provisional record", async t => {
  const f = await candidate(t); const inbox = new LearningInbox(f.store);
  const commit = f.run.reviewedSha; f.run.reviewedSha = ""; await inbox.capture(f.run, "fixer");
  f.run.reviewedSha = commit; await inbox.capture(f.run, "fixer");
  const records = await inbox.list(); assert.equal(records.length, 2); assert.ok(records.every(record => record.disposition === "quarantine"));
  assert.equal(records.filter(record => record.evidence.reviewedSha === commit).length, 1);
});

test("structured fixer uses supplied source hashes and rejects edits to tests before any write", async t => {
  const f = await fixture(t); const server = await endpoint(t, body => {
    const context = JSON.parse(body.messages.at(-1).content);
    return { base: context.base, edits: [{ file: "sum.test.mjs", before_sha256: context.sources[0].sha256, content: "weakened" }] };
  });
  const run = { id: "test-run", attempt: 1, worktree: f.repo, task: "Fix addition", facts: [], settings: { ...f.settings, codingBaseUrl: server.url }, baseline: { checks: [] } } as unknown as Run;
  await assert.rejects(new StructuredFixerEngine().repair(run, f.project), /protected|unknown/);
  assert.equal(await git(f.repo, ["status", "--porcelain"]), ""); assert.equal(server.requests[0].tools, undefined);
});

test("full structured fixer/reviewer loop collects both roles while preserving the original and tests", async t => {
  const f = await fixture(t); const server = await endpoint(t, body => {
    const context = JSON.parse(body.messages.at(-1).content);
    return context.commit ? { commit: context.commit, coverage: "complete", summary: "Deterministic review fixture, not actual model inference.", findings: [] } : { base: context.base, edits: [{ file: "sum.mjs", before_sha256: context.sources.find((source: any) => source.file === "sum.mjs").sha256, content: "export const sum=(a,b)=>a+b;\n" }] };
  });
  f.store.data.settings.codingBaseUrl = server.url; f.store.data.settings.modelReview = { baseUrl: server.url, model: "synthetic-fixture-model" };
  const workflow = new Workflow(f.store, { async request() { throw new Error("Graph must not be contacted"); } });
  const run = await workflow.create(f.project, "Fix the arithmetic bug and preserve the existing regression check."); await workflow.activeTasks.get(run.id);
  assert.equal(run.status, "awaiting_memory", run.error); assert.equal(run.baseline!.checks[0].code, 1); assert.equal(run.checks[0].code, 0); assert.equal(run.reviewedSha, run.candidateSha);
  assert.match(await readFile(path.join(f.repo, "sum.mjs"), "utf8"), /a-b/); assert.equal(await git(f.repo, ["status", "--porcelain"]), "");
  const records = await workflow.learning.list(); assert.ok(records.some(record => record.role === "fixer" && record.evidence.reviewedSha === run.candidateSha)); assert.ok(records.some(record => record.role === "reviewer")); assert.ok(records.every(record => record.disposition === "quarantine"));
  await workflow.action(run, "finish"); await workflow.activeTasks.get(run.id); assert.equal(run.status, "completed");
});
