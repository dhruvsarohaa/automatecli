import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { LocalMemory, type MemoryDocument } from "../server/local-memory";
import { indexRepository } from "../server/repository-context";
import { buildProjectOverview } from "../server/project-overview";
import { defaults, Store } from "../server/store";
import { git } from "../server/process";
import type { Project, Run } from "../server/types";
import { Api } from "../server/api";
import { Workflow } from "../server/workflow";
import { buildMemoryTimeline } from "../server/memory-timeline";
import { createServer } from "node:http";
import { once } from "node:events";

const at = "2026-10-28T10:00:00Z";
const project = (directory: string, id = "project-one"): Project => ({ id, name: "Context fixture", path: directory, namespace: `fixture_${id}`, baseBranch: "main", language: "TypeScript", createdAt: at, setup: [], checks: [{ command: "npm", args: ["test"] }] });
const document = (id: string, projectId = "project-one"): MemoryDocument => ({ id, projectId, kind: "accepted", title: "Parser convention", body: "Use named exports and preserve Unicode parsing behavior.", source: "Accepted lesson", updatedAt: at });
const run = (directory: string): Run => ({ id: "run-one", projectId: "project-one", projectName: "Fixture", task: "Repair Unicode parser", status: "completed", attempt: 1, createdAt: at, updatedAt: at, phases: [{ id: "review", status: "done", detail: "Fixture review completed" }], events: [], settings: defaults(), branch: "fixture", worktree: directory, integrity: { baseSha: "base", candidateSha: "candidate", flags: [] }, baseSha: "base", candidateSha: "candidate", reviewedSha: "candidate", facts: [], findings: [], checks: [{ command: { command: "npm", args: ["test"] }, code: 0, output: "Parser passed", at, commitSha: "candidate" }], diff: "", changedFiles: ["parser.ts"] });

test("local recall persists, isolates projects and handles quoted or Unicode queries", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "local-recall-"));
  try {
    const memory = new LocalMemory(directory);
    memory.upsert([document("a"), { ...document("b", "other"), body: "Private other project context" }, { ...document("unicode"), body: "नमस्ते Unicode parser" }]);
    const restored = new LocalMemory(directory);
    assert.equal(restored.search("project-one", "named export").total, 1);
    assert.equal(restored.search("project-one", "नमस्ते").total, 1);
    assert.equal(restored.search("project-one", "Private").total, 0);
    assert.doesNotThrow(() => restored.search("project-one", '" OR 1=1; --*'));
    assert.equal(restored.search("other", "", "all").total, 1);
    memory.upsert([{ ...document("a"), body: "Prefer explicit module boundaries" }]);
    assert.equal(restored.search("project-one", "named exports").total, 0);
    assert.equal(restored.search("project-one", "boundaries").total, 1);
    memory.remove("other", "a");
    assert.equal(restored.search("project-one", "boundaries").total, 1);
    memory.remove("project-one", "a");
    memory.upsert([document("a")]);
    assert.equal(restored.search("project-one", "named exports").total, 0, "upsert must not resurrect deleted evidence");
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("pins, pagination and diagnostic separation preserve recall meaning", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "local-pins-"));
  try {
    const memory = new LocalMemory(directory);
    memory.upsert(Array.from({ length: 27 }, (_, index) => document(`lesson-${String(index).padStart(2, "0")}`)));
    memory.upsert([{ ...document("failure"), kind: "diagnostic", body: "Parser assumption failed; do not use this as a solution." }]);
    memory.pin("project-one", "lesson-26", true);
    assert.equal(memory.search("project-one", "parser").documents[0].id, "lesson-26");
    assert.equal(memory.search("project-one", "", "knowledge", 20, 20).documents.length, 7);
    assert.equal(memory.search("project-one", "failed").total, 0);
    assert.equal(memory.search("project-one", "failed", "diagnostic").total, 1);
    memory.pin("project-one", "lesson-26", false);
    assert.equal(memory.search("project-one", "", "all").documents[0].pinned, 0);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("every check attempt survives restart and stale review cannot become checked knowledge", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "local-checks-"));
  try {
    const memory = new LocalMemory(directory), candidate = run(directory);
    memory.recordChecks(candidate, "baseline", [{ ...candidate.checks[0], code: 1, output: "Parser assertion failed", commitSha: "base" }]);
    memory.recordChecks(candidate, "candidate", [{ ...candidate.checks[0], code: null, error: "Runtime missing", output: "" }]);
    candidate.attempt = 2;
    memory.indexRun(candidate, project(directory));
    const restored = new LocalMemory(directory);
    assert.deepEqual(restored.tests("project-one").counts, { total: 3, passed: 1, failed: 2 });
    assert.equal(restored.tests("project-one", "failed").records.length, 2);
    assert.equal(restored.search("project-one", "Parser", "outcome").total, 1);
    const stale = { ...candidate, id: "stale", reviewedSha: "older-candidate", updatedAt: "2026-10-28T11:00:00Z" };
    restored.indexRun(stale, project(directory));
    assert.equal(restored.search("project-one", "", "outcome").total, 1);
    assert.equal(restored.search("project-one", "", "diagnostic").total, 1);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("overview and indexed context use the same committed snapshot and detect nested packages", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "local-snapshot-"));
  try {
    const repo = path.join(directory, "repo"); await mkdir(path.join(repo, "apps", "api"), { recursive: true });
    await git(repo, ["init", "-b", "main"]);
    await writeFile(path.join(repo, "README.md"), "# Scheduler\n\nPersistent job scheduler with retry evidence.");
    await writeFile(path.join(repo, "apps/api/package.json"), JSON.stringify({ name: "scheduler-api", description: "Schedules jobs with durable retry evidence.", scripts: { test: "node --test" } }));
    await writeFile(path.join(repo, "apps/api/index.ts"), "export const scheduler = true; // TODO: Document retry limits\n");
    await writeFile(path.join(repo, ".env.fixture"), "NEVER_INDEX_FIXTURE_SECRET=hidden");
    const commit = async () => { await git(repo, ["add", "."]); await git(repo, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", "Fixture snapshot"]); };
    await commit();
    const memory = new LocalMemory(path.join(directory, "data")), p = project(repo);
    await indexRepository(p, memory);
    await writeFile(path.join(repo, "README.md"), "# Wrong working tree description");
    const overview = await buildProjectOverview(p);
    assert.equal(overview.snapshot.dirty, true);
    assert.match(overview.modules[0].description, /Schedules jobs/);
    assert.equal(overview.summary.whatItDoes.length, 2);
    assert.match(overview.readme.excerpt, /Persistent job scheduler/);
    assert.equal(overview.modules[0].path, "apps/api/");
    assert.equal(overview.detected.language, "TypeScript");
    assert.equal(memory.search(p.id, "NEVER_INDEX_FIXTURE_SECRET", "all").total, 0);
    assert.equal(memory.contextRevision(p.id)?.sha, overview.commitSha);
    await writeFile(path.join(repo, "README.md"), "# Scheduler\n\nReplacement context after a new commit.");
    await commit(); await indexRepository(p, memory);
    assert.notEqual(memory.contextRevision(p.id)?.sha, overview.commitSha);
    assert.equal(memory.search(p.id, "Replacement", "context").total, 1);
    assert.equal(memory.search(p.id, "Persistent", "context").total, 0);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("claim memory removes stale evidence while respecting user pins and deletions", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "claim-memory-"));
  try {
    const memory = new LocalMemory(directory);
    const claim = (id: string) => ({ id, projectId: "claim-project", kind: "overview" as const, title: `Claim ${id}`, body: JSON.stringify({ file: "src/main.ts", symbol: "calculate", id }), source: "Repository claim evidence", commitSha: "source-sha", updatedAt: new Date().toISOString() });
    memory.replaceOverviewClaims("claim-project", [claim("pinned"), claim("stale"), claim("removed")]);
    memory.pin("claim-project", "pinned", true); memory.remove("claim-project", "removed");
    memory.replaceOverviewClaims("claim-project", [claim("removed"), claim("current")]);
    assert.ok(memory.document("claim-project", "pinned"));
    assert.equal(memory.document("claim-project", "stale"), undefined);
    assert.equal(memory.document("claim-project", "removed"), undefined);
    assert.ok(memory.document("claim-project", "current"));
    assert.equal(memory.search("another-project", "calculate", "all").total, 0);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("HTTP memory edits, pins and removal remain authoritative after reconciliation", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "local-api-"));
  const store = new Store(directory); await store.load();
  store.data.projects = [project(directory)]; store.data.runs = [{ ...run(directory), memoryNote: "Preserve Unicode parsing" }];
  let api: Api;
  const server = createServer((req, res) => { void api.handle(req, res); }); server.listen(0, "127.0.0.1"); await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`; api = new Api(store, origin); api.workflow.local.reconcile(store.data);
  const post = async (route: string, body: unknown) => { const response = await fetch(`${origin}/api/${route}`, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body) }); assert.equal(response.status, 200); return response.json(); };
  try {
    await post("projects/project-one/memory/edit", { id: "conv-run-one", note: "Use deterministic boundary fixtures" });
    await post("projects/project-one/memory/pin", { id: "conv-run-one", pinned: true });
    api.workflow.local.reconcile(store.data);
    assert.equal(api.workflow.local.search("project-one", "boundary", "accepted").documents[0].pinned, 1);
    assert.equal(api.workflow.local.search("project-one", "Preserve", "accepted").total, 0);
    await post("memory/delete", { projectId: "project-one", uuid: "outcome-run-one" });
    assert.ok(store.data.runs[0].memoryNote, "deleting an outcome must retain its separate accepted lesson");
    const restored = new Store(directory); await restored.load(); const local = new LocalMemory(directory); local.reconcile(restored.data);
    assert.equal(local.search("project-one", "", "outcome").total, 0);
    assert.equal(local.search("project-one", "boundary", "accepted").total, 1);
    const tests = await fetch(`${origin}/api/projects/project-one/tests?status=passed`).then(response => response.json());
    assert.equal(tests.total, 1);
    assert.equal((await fetch(`${origin}/api/projects/project-one/tests?offset=-1`)).status, 400);
  } finally { server.close(); await once(server, "close"); await rm(directory, { recursive: true, force: true }); }
});

test("startup imports historical attempt artifacts and timeline respects local removals", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "local-import-"));
  try {
    const store = new Store(directory); await store.load();
    const p = project(directory), r = { ...run(directory), attempt: 2, memoryNote: "Keep deterministic boundaries" };
    store.data.projects = [p]; store.data.runs = [r];
    store.data.tombstones = [{ uuid: `outcome-${r.id}`, namespace: p.namespace, deletedAt: at }];
    const workflow = new Workflow(store); await mkdir(workflow.artifacts(r), { recursive: true });
    await writeFile(path.join(workflow.artifacts(r), "candidate-checks-1.json"), JSON.stringify({ checks: [{ ...r.checks[0], code: 1, commitSha: "earlier", output: "Earlier assertion failed" }] }));
    await workflow.recoverInterrupted();
    assert.deepEqual(workflow.local.tests(p.id).counts, { total: 2, passed: 1, failed: 1 });
    assert.equal(workflow.local.tests(p.id, "failed").records[0].commitSha, "earlier");
    await workflow.recoverInterrupted();
    assert.equal(workflow.local.tests(p.id).total, 2, "recovery must be idempotent");
    const timeline = buildMemoryTimeline(p, [r], store.data.tombstones);
    assert.equal(timeline.timeline.length, 1); assert.equal(timeline.timeline[0].kind, "accepted"); assert.equal(timeline.timeline[0].syncStatus, "local");
    assert.equal(workflow.local.search(p.id, "", "outcome").total, 0);
    await workflow.journal.capture(r, "outcome");
    const save = store.save.bind(store); let writes = 0;
    store.save = async () => { writes++; await save(); };
    const summary = await workflow.journal.flush();
    assert.equal(summary.syncEnabled, false); assert.equal(summary.saved, 1);
    assert.equal(writes, 0, "local-only sync must not re-save historical run state");
  } finally { await rm(directory, { recursive: true, force: true }); }
});
