import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { Store, defaults, migrateStoreData } from "../server/store";
import { git } from "../server/process";
import { inspectProject } from "../server/projects";
import { Api } from "../server/api";
import { Workflow } from "../server/workflow";
import { selectReviewer } from "../server/engines/selection";
import { graphMemoryEnabled, graphRecallEnabled } from "../server/context-policy";
import { projectCapabilities } from "../server/project-capabilities";
import { checkReadiness } from "../server/readiness";
import type { MemoryEngine } from "../server/memory";
import type { Project, Run, Settings, StoreData } from "../server/types";

async function fixture(t: TestContext) {
  const directory = await mkdtemp(path.join(tmpdir(), "automatecli-consolidation-"));
  const cleanup: (() => Promise<void>)[] = [];
  t.after(async () => {
    for (const action of cleanup.reverse()) await action();
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(tmpdir()));
    assert.ok(path.basename(directory).startsWith("automatecli-consolidation-"));
    await rm(directory, { recursive: true, force: true });
  });
  const repo = path.join(directory, "source");
  await mkdir(path.join(repo, "src"), { recursive: true });
  await writeFile(path.join(repo, "README.md"), "# Consolidation fixture\nCommitted repository source.\n");
  await writeFile(path.join(repo, "src/visible.ts"), "export const visible = 'APPROVED_SOURCE_MARKER';\n");
  await writeFile(path.join(repo, "src/internal.ts"), "export const internal = 'UNSHARED_SOURCE_MARKER';\n");
  await git(repo, ["init", "-b", "main"]);
  await git(repo, ["add", "."]);
  await git(repo, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", "Fixture source"]);
  const project = await inspectProject(repo);
  project.smartContext = false; project.autoConfigure = false;
  const store = new Store(path.join(directory, "data")); await store.load();
  store.data.projects = [project];
  return { directory, repo, project, store, cleanup };
}

async function httpFixture(t: TestContext, memory?: MemoryEngine) {
  const f = await fixture(t);
  const workflow = new Workflow(f.store, memory);
  let api: Api;
  const server = createServer((req, res) => { void api.handle(req, res); });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  api = new Api(f.store, origin, workflow);
  f.cleanup.push(async () => {
    await api.shutdown(); server.closeAllConnections();
    const closed = once(server, "close"); server.close(); await closed;
  });
  const post = async (route: string, value: unknown) => {
    const response = await fetch(`${origin}/api/${route}`, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(value),
    });
    return { status: response.status, body: await response.json() };
  };
  return { ...f, api, workflow, post };
}

test("legacy graph and implicit hosted-review choices migrate without rewriting historical snapshots", () => {
  const { memoryMode: _mode, graphRecall: _recall, reviewMode: _review, engineRegistry: _registry, ...legacy } = defaults();
  legacy.memoryModel = "legacy-memory-model";
  const runSettings = structuredClone(legacy);
  const task = "Keep this original task.\nAnd its punctuation.";
  const reason = "Original failure.\nFull original output.";
  const record = { id: "legacy-run", projectId: "legacy-project", projectName: "Legacy", createdAt: "2026-10-01", updatedAt: "2026-10-01", status: "failed", phases: [], attempt: 0, branch: "", worktree: "", baseSha: "", candidateSha: "", reviewedSha: "", facts: [], findings: [], checks: [], diff: "", changedFiles: [], events: [], settings: runSettings, task, error: reason } as Run;
  const project = { id: "legacy-project", name: "Legacy", language: "TypeScript", baseBranch: "main", setup: [], checks: [], createdAt: "2026-10-01", namespace: "unchanged_namespace", path: "unchanged/source", managed: true } as Project;
  const data = { settings: legacy, projects: [project], runs: [record], tombstones: [{ uuid: "old-fact", namespace: project.namespace, deletedAt: "2026-10-01" }] } as StoreData;
  const snapshot = structuredClone(record);
  migrateStoreData(data);
  assert.equal(data.settings.memoryMode, "hybrid"); assert.equal(data.settings.graphRecall, true);
  assert.equal(data.settings.reviewMode, "greptile");
  assert.equal(graphRecallEnabled(data.settings), true);
  assert.deepEqual(data.runs[0], snapshot);
  assert.equal(data.projects[0].namespace, "unchanged_namespace");
  assert.equal(data.projects[0].source?.ownership, "unknown");
  assert.equal(data.tombstones![0].uuid, "old-fact");

  const explicit = { ...legacy, reviewMode: "selected-model" as const, engineRegistry: { review: "automatecli-reviewer" }, memoryPolicy: "local_only" as const };
  const migrated = migrateStoreData({ settings: explicit, projects: [], runs: [] });
  assert.equal(migrated.settings.engineRegistry?.review, "automatecli-reviewer");
  assert.equal(migrated.settings.reviewMode, "selected-model");
  assert.equal(graphMemoryEnabled(migrated.settings), false);
});

test("explicit reviewer choices survive selected-model mode and private review cannot use a remote endpoint", () => {
  for (const review of ["local-model", "automatecli-reviewer", "none"]) {
    const settings = { ...defaults(), engineRegistry: { review }, modelReview: { baseUrl: "http://127.0.0.1:11434/v1", model: "fixture" } };
    assert.equal(selectReviewer(settings).id, review);
  }
  assert.equal(selectReviewer(defaults()).id, "context-review");
  const settings = { ...defaults(), engineRegistry: { review: "local-model" }, modelReview: { baseUrl: "https://review.example/v1", model: "fixture" } };
  assert.throws(() => selectReviewer(settings, { contextPolicy: "local-only" } as Project), /loopback/);
  assert.throws(() => selectReviewer(settings, { contextPolicy: "scoped", allowHostedReview: false } as Project), /loopback/);
});

test("account coding and local recall do not inherit graph model requirements", () => {
  const project = {
    checks: [{ command: "node", args: ["--test"] }],
    readiness: { scope: "repair", ready: true, checkedAt: "2026-10-31", items: ["repository", "toolchain", "validation", "aider", "memory"].map(id => ({ id, name: id, status: "ready", detail: "Fixture preflight" })) },
  } as Project;
  const settings = { ...defaults(), codingConnection: { mode: "account", provider: "openai", tool: "codex" } as const, engineRegistry: { review: "none" } };
  const capabilities = projectCapabilities(project, settings);
  assert.equal(capabilities.repair.status, "ready"); assert.equal(capabilities.memory.status, "ready");
  assert.equal(capabilities.review.status, "unavailable");
  assert.doesNotMatch(capabilities.memory.detail, /Graph.*checks succeeded/);
});

test("preflight does not contact a graph adapter when recall is local or graph access is forbidden", async t => {
  const f = await fixture(t);
  f.project.checks = [{ command: process.execPath, args: ["-e", "0"] }];
  let calls = 0;
  const memory: MemoryEngine = { async request() { calls++; throw new Error("Graph must not be used"); } };
  const repairEngine = { id: "fixture-readiness", name: "Fixture", async repair() { return { code: 0, output: "" }; }, async checkReadiness() { return { ready: true, detail: "Fixture engine" }; } };
  const reviewEngine = { id: "fixture-review", name: "Fixture", async review() { return { findings: [], reviewedSha: "", raw: {} }; }, async checkReadiness() { return { id: "greptile", name: "Fixture", status: "ready" as const, detail: "Fixture reviewer" }; } };
  for (const settings of [
    { ...defaults(), model: "fixture" },
    { ...defaults(), model: "fixture", memoryMode: "hybrid" as const, graphRecall: false },
    { ...defaults(), model: "fixture", memoryMode: "hybrid" as const, graphRecall: true },
  ]) {
    const report = await checkReadiness(f.project, settings, memory, { repairEngine, reviewEngine });
    assert.equal(report.ready, true); assert.equal(report.policy?.memory, "local_only");
  }
  assert.equal(calls, 0);
});

test("graph explorer is explicit, obeys disclosure policy and reports failed deletion truthfully", async t => {
  const calls: { operation: string; namespace?: string; payload: unknown }[] = [];
  let deleteFails = true;
  const memory: MemoryEngine = { async request<T>(operation: string, project: Project | null, _settings: Settings, payload: Record<string, unknown> = {}): Promise<T> {
    calls.push({ operation, namespace: project?.namespace, payload });
    if (operation === "delete") {
      if (deleteFails) throw new Error("Original graph transport failure.\nKeep the complete reason.");
      return { deleted: payload?.uuid } as T;
    }
    return [{ uuid: "graph-fact", fact: "Legacy graph interpretation", source: ["original-episode"] }] as T;
  } };
  const f = await httpFixture(t, memory);
  Object.assign(f.project, { contextPolicy: "public", visibility: "public" });
  const value = { projectId: f.project.id, query: "source" };
  assert.equal((await f.post("memory", value)).body.source, "local"); assert.equal(calls.length, 0);
  assert.equal((await f.post("memory", { ...value, source: "graph" })).status, 400); assert.equal(calls.length, 0);
  Object.assign(f.store.data.settings, { memoryMode: "hybrid", graphRecall: false });
  assert.equal((await f.post("memory", { ...value, source: "graph", scope: "diagnostics" })).body.facts.length, 1);
  assert.equal(calls.length, 1);
  for (const policy of [{ contextPolicy: "local-only", visibility: "private" }, { contextPolicy: "scoped", visibility: "private" }, { contextPolicy: "public", visibility: "unknown" }] as const) {
    Object.assign(f.project, policy);
    assert.equal((await f.post("memory", { ...value, source: "graph" })).status, 400);
    assert.equal((await f.post("memory/delete", { projectId: f.project.id, uuid: "graph-fact", source: "graph" })).status, 400);
  }
  assert.equal(calls.length, 1);
  Object.assign(f.project, { contextPolicy: "public", visibility: "public" });
  const failed = await f.post("memory/delete", { projectId: f.project.id, uuid: "graph-fact", source: "graph" });
  assert.equal(failed.body.deleted, false); assert.equal(failed.body.graphDeleted, false);
  assert.equal(failed.body.removedFromRecall, true);
  assert.equal(failed.body.error, "Original graph transport failure.\nKeep the complete reason.");
  assert.equal((await f.post("memory", { ...value, source: "graph" })).body.facts.length, 0);
  assert.ok(f.store.data.tombstones!.some(item => item.uuid === "graph-fact" && item.namespace === f.project.namespace));
  deleteFails = false;
  const deleted = await f.post("memory/delete", { projectId: f.project.id, uuid: "graph-fact", source: "graph" });
  assert.equal(deleted.body.deleted, true); assert.equal(deleted.body.graphDeleted, true);
  const beforeLocalDelete = calls.length;
  assert.equal((await f.post("memory/delete", { projectId: f.project.id, uuid: "local-entry" })).body.scope, "local");
  assert.equal(calls.length, beforeLocalDelete);
});

test("convention writes require matching evidence while historical accepted notes remain editable", async t => {
  const f = await httpFixture(t);
  const sha = await git(f.repo, ["rev-parse", "HEAD"]);
  const at = new Date().toISOString();
  const run: Run = {
    id: crypto.randomUUID(), projectId: f.project.id, projectName: f.project.name, task: "Keep the original task.", createdAt: at, updatedAt: at,
    status: "awaiting_memory", phases: [{ id: "review", status: "done", detail: "Fixture review" }, { id: "remember", status: "pending", detail: "" }],
    branch: "main", events: [], attempt: 1, worktree: f.repo, baseSha: sha, candidateSha: sha, reviewedSha: sha, settings: defaults(), facts: [], findings: [], changedFiles: [], diff: "",
    integrity: { baseSha: sha, candidateSha: sha, flags: [] },
    checks: [{ command: { command: process.execPath, args: ["--test"] }, code: 0, output: "Fixture check record", at, commitSha: "older-candidate" }],
  };
  f.store.data.runs.push(run);
  assert.equal((await f.post(`runs/${run.id}/action`, { action: "remember", note: "Must not be accepted" })).status, 400);
  assert.equal((await f.post(`projects/${f.project.id}/memory/edit`, { id: `conv-${run.id}`, note: "Must not be accepted" })).status, 400);
  assert.equal(run.memoryNote, undefined);
  const receipt = await f.workflow.journal.capture(run, "outcome");
  assert.equal(receipt.kind, "diagnostic");
  f.workflow.local.indexRun(run, f.project);
  assert.equal(f.workflow.local.search(f.project.id, "", "outcome").total, 0);

  const legacy = { ...structuredClone(run), id: crypto.randomUUID(), status: "completed" as const, memoryNote: "Existing historical lesson" };
  f.store.data.runs.push(legacy);
  assert.equal((await f.post(`projects/${f.project.id}/memory/edit`, { id: `conv-${legacy.id}`, note: "Explicitly updated historical lesson" })).status, 200);
  assert.equal(legacy.memoryNote, "Explicitly updated historical lesson");
  assert.equal(legacy.task, run.task);

  run.checks[0].commitSha = sha;
  run.phases[0].status = "skipped";
  assert.equal((await f.post(`runs/${run.id}/action`, { action: "remember", note: "Must not bypass skipped review" })).status, 400);
  run.phases[0].status = "done";
  assert.equal((await f.post(`runs/${run.id}/action`, { action: "remember", note: "Accepted with matching evidence" })).status, 200);
  await Promise.all([...f.workflow.activeTasks.values()]);
  assert.equal(run.status, "completed"); assert.equal(run.memoryNote, "Accepted with matching evidence");
  assert.ok(run.memoryReceipts!.some(item => item.kind === "accepted" && item.status === "local"));
});

test("scoped repository questions use only approved committed source and skip execution, graph and review", async t => {
  const f = await fixture(t);
  Object.assign(f.project, { contextPolicy: "scoped", visibility: "private", contextPaths: ["src/visible.ts"], setup: [{ command: "must-not-run", args: [] }], checks: [] });
  Object.assign(f.store.data.settings, { model: "openai/fixture", codingConnection: { mode: "api", provider: "compatible", baseUrl: "http://127.0.0.1:9/v1" }, memoryMode: "hybrid", graphRecall: true });
  let graphCalls = 0, modelCalls = 0;
  const workflow = new Workflow(f.store, { async request() { graphCalls++; throw new Error("Must not contact graph"); } });
  f.cleanup.push(() => workflow.shutdown());
  workflow.textGenerator = async (_settings, prompt) => {
    modelCalls++; assert.match(prompt, /APPROVED_SOURCE_MARKER/);
    assert.doesNotMatch(prompt, /UNSHARED_SOURCE_MARKER|src\/internal\.ts/);
    return "src/visible.ts exports the approved constant. This is a source interpretation.";
  };
  const original = await readFile(path.join(f.repo, "src/visible.ts"), "utf8");
  const run = await workflow.create(f.project, "Explain the visible export.", "ask");
  await Promise.all([...workflow.activeTasks.values()]);
  assert.equal(run.status, "completed", run.error); assert.equal(modelCalls, 1); assert.equal(graphCalls, 0);
  assert.equal(run.checks.length, 0); assert.equal(run.reviewedSha, ""); assert.equal(run.memoryReceipts?.length || 0, 0);
  assert.ok(run.phases.filter(phase => ["diagnose", "validate", "review", "remember"].includes(phase.id)).every(phase => phase.status === "skipped"));
  assert.equal(await readFile(path.join(f.repo, "src/visible.ts"), "utf8"), original);
  assert.equal(await git(run.worktree, ["status", "--porcelain"]), "");
});
