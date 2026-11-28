import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, writeFile, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { Store, defaults, CURRENT_SCHEMA_VERSION } from "../server/store";
import { inspectProject, RepositoryConnector, filesystemIdentity } from "../server/projects";
import { ProjectImports } from "../server/project-imports";
import { checkReadiness, inspectReadiness } from "../server/readiness";
import { projectCapabilities, projectSource } from "../server/project-capabilities";
import { execute, git } from "../server/process";
import { Api } from "../server/api";
import type { ImportOperation, Project, Run } from "../server/types";

async function fixture(t: TestContext, committed = true) {
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), "automatecli-foundation-")));
  const cleanup: (() => Promise<void>)[] = [];
  t.after(async () => {
    for (const action of cleanup) await action();
    // Real paths on both sides: Windows may name temp by its 8.3 short form.
    assert.equal(path.dirname(directory), await realpath(tmpdir()));
    assert.ok(path.basename(directory).startsWith("automatecli-foundation-"));
    await rm(directory, { recursive: true, force: true });
  });
  const repo = path.join(directory, "Project With Spaces");
  await mkdir(repo);
  await git(repo, ["init", "-b", "main"]);
  await writeFile(path.join(repo, "README.md"), "# Foundation fixture\n");
  if (committed) {
    await git(repo, ["add", "."]);
    await git(repo, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", "Initial"]);
  }
  const store = new Store(path.join(directory, "data"));
  await store.load();
  return { directory, repo, store, cleanup };
}

test("legacy store migration persists source metadata without changing project, run, or memory identity", async t => {
  const f = await fixture(t);
  const project = await inspectProject(f.repo);
  const { source: _source, ...legacy } = project;
  legacy.id = "old-project"; legacy.namespace = "keep_this_namespace";
  const run = { id: "old-run", projectId: legacy.id, projectName: legacy.name, task: "Historical task", createdAt: "2026-10-01", updatedAt: "2026-10-01", status: "completed", phases: [], attempt: 0, branch: "", worktree: "", baseSha: "", candidateSha: "", reviewedSha: "", facts: [], findings: [], checks: [], diff: "", changedFiles: [], events: [], memoryNote: "Preserve conventions", memoryReceipts: [{ id: "receipt", kind: "outcome", status: "pending", createdAt: "2026-10-01", attempts: 0 }], settings: { model: "historical-model" } } as unknown as Run;
  const state = { settings: defaults(), projects: [legacy, { ...legacy, id: "old-clone", path: path.join(f.directory, "other"), managed: true, sourceUrl: "https://github.com/Owner/CaseSensitive.git" }], runs: [run], tombstones: [{ namespace: legacy.namespace, uuid: "deleted", deletedAt: "2026-01-01" }] };
  await writeFile(f.store.stateFile, JSON.stringify(state));
  const loaded = new Store(f.store.directory); await loaded.load();
  assert.equal(loaded.data.schemaVersion, CURRENT_SCHEMA_VERSION);
  assert.equal(loaded.data.projects[0].id, legacy.id);
  assert.equal(loaded.data.projects[0].namespace, legacy.namespace);
  assert.deepEqual(loaded.data.runs[0], run);
  assert.deepEqual(loaded.data.tombstones, state.tombstones);
  assert.equal(loaded.data.projects[0].source?.location, f.repo);
  assert.equal(loaded.data.projects[1].source?.ownership, "unknown", "legacy managed flag is not deletion authority");
  assert.equal(loaded.data.projects[1].source?.location, state.projects[1].sourceUrl);
  assert.equal(JSON.parse(await readFile(loaded.stateFile, "utf8")).schemaVersion, CURRENT_SCHEMA_VERSION);
  const reloaded = new Store(f.store.directory); await reloaded.load();
  assert.deepEqual(reloaded.data.projects, loaded.data.projects);
  assert.deepEqual(reloaded.data.runs, loaded.data.runs);
});

test("newer schema data is left intact instead of quarantined or overwritten", async t => {
  const f = await fixture(t);
  const data = JSON.stringify({ schemaVersion: CURRENT_SCHEMA_VERSION + 1, settings: defaults(), projects: [], runs: [] });
  await writeFile(f.store.stateFile, data);
  await assert.rejects(new Store(f.store.directory).load(), /newer AutomateCLI/);
  assert.equal(await readFile(f.store.stateFile, "utf8"), data);
  assert.ok(!(await readdir(f.store.directory)).some(file => file.startsWith("state.corrupt")));
});

test("source inspection works without checks, model credentials, hosted review, or graph access", async t => {
  const f = await fixture(t);
  const project = await inspectProject(f.repo);
  let calls = 0;
  const report = await checkReadiness(project, defaults(), { async request() { calls++; throw new Error("Must not contact memory"); } }, { scope: "inspection" });
  assert.equal(calls, 0); assert.equal(report.scope, "inspection"); assert.equal(report.ready, false);
  assert.equal(report.inspection?.ready, true);
  assert.equal(report.inspection?.revision, await git(f.repo, ["rev-parse", "HEAD"]));
  project.readiness = report;
  const capabilities = projectCapabilities(project, defaults());
  assert.equal(capabilities.inspection.status, "ready");
  assert.equal(capabilities.repair.status, "needs_action");
  assert.equal(capabilities.repair.action, "settings");
  assert.equal(capabilities.review.status, "not_checked");
  assert.equal(capabilities.memory.status, "not_checked");
  assert.equal(capabilities.publication.status, "unavailable");
  assert.equal(await git(f.repo, ["status", "--porcelain"]), "");
});

test("an unborn repository is inspectable while repairs still require a committed baseline", async t => {
  const f = await fixture(t, false);
  const project = await inspectProject(f.repo);
  project.checks = [{ command: process.execPath, args: ["-e", "0"] }];
  project.readiness = await inspectReadiness(project);
  assert.equal(project.readiness.inspection?.ready, true);
  assert.equal(project.readiness.inspection?.revision, undefined);
  assert.equal(project.readiness.items.find(item => item.id === "repository")?.status, "action_required");
  assert.equal(projectCapabilities(project, { ...defaults(), model: "configured" }).repair.status, "needs_action");
});

test("capabilities preserve real review status and distinguish best-effort repair from successful review", async t => {
  const f = await fixture(t);
  const project = await inspectProject(f.repo);
  project.checks = [{ command: "node", args: ["--test"] }];
  project.readiness = { scope: "repair", ready: true, checkedAt: new Date().toISOString(), inspection: { ready: true },
    items: ["repository", "toolchain", "validation", "aider", "memory", "models"].map(id => ({ id, name: id, status: "ready", detail: "Checked in this fixture" })) };
  project.readiness.items.push({ id: "greptile", name: "Review", status: "warning", detail: "Hosted review is unavailable under best-effort policy" });
  const caps = projectCapabilities(project, { ...defaults(), model: "configured", reviewPolicy: "best_effort" });
  assert.equal(caps.repair.status, "ready");
  assert.notEqual(caps.review.status, "ready");
  assert.equal(caps.memory.status, "ready");
  assert.equal(projectSource({ ...project, source: undefined }).ownership, "user");
  const identity = filesystemIdentity(path.join(f.directory, "CaseSensitive"));
  assert.equal(identity, process.platform === "win32" ? path.resolve(f.directory, "CaseSensitive").toLowerCase() : path.resolve(f.directory, "CaseSensitive"));
});

test("durable imports deduplicate requests and reconnect legacy identity without running external engines", async t => {
  const f = await fixture(t);
  const legacy = await inspectProject(f.repo);
  legacy.id = "legacy-project"; legacy.namespace = "legacy-path-hash";
  f.store.data.projects.push(legacy); await f.store.save();
  const imports = new ProjectImports(f.store, new RepositoryConnector(f.store.directory));
  const [first, second] = await Promise.all([imports.start({ path: f.repo }), imports.start({ path: f.repo })]);
  assert.equal(first.id, second.id);
  await imports.wait(first.id);
  assert.equal(first.status, "completed"); assert.equal(first.projectId, legacy.id);
  assert.equal(f.store.data.projects.length, 1);
  assert.equal(f.store.data.projects[0].namespace, "legacy-path-hash");
  const persisted = JSON.parse(await readFile(f.store.stateFile, "utf8"));
  assert.equal(persisted.imports[0].status, "completed");
  assert.equal(persisted.projects[0].readiness.scope, "inspection");
});

test("failed imports retain actionable errors and reject credential-bearing input before persistence", async t => {
  const f = await fixture(t);
  const imports = new ProjectImports(f.store, new RepositoryConnector(f.store.directory));
  const failed = await imports.start({ path: path.join(f.directory, "missing") });
  await imports.wait(failed.id);
  assert.equal(failed.status, "failed"); assert.match(failed.error!, /does not exist/);
  await assert.rejects(imports.start({ url: "https://secret@github.com/owner/repo" }), /without credentials/);
  assert.equal(f.store.data.imports?.length, 1);
  assert.doesNotMatch(await readFile(f.store.stateFile, "utf8"), /secret@/);
});

test("cancelled clone imports stop the process and only clean owned staging", async t => {
  const f = await fixture(t);
  const connector = new RepositoryConnector(f.store.directory, (spec, options) => execute({ command: process.execPath, args: ["-e", "setTimeout(()=>{},30000)"] }, options));
  const imports = new ProjectImports(f.store, connector);
  const operation = await imports.start({ url: "https://github.com/owner/cancel" });
  await assert.rejects(imports.start({ path: f.repo }), /Another project connection/);
  await imports.cancel(operation.id);
  assert.equal(operation.status, "cancelled");
  assert.equal(f.store.data.projects.length, 0);
  const persisted = JSON.parse(await readFile(f.store.stateFile, "utf8"));
  assert.equal(persisted.imports[0].status, "cancelled");
  assert.equal(await readFile(path.join(f.repo, "README.md"), "utf8"), "# Foundation fixture\n");
  assert.deepEqual(await readdir(path.join(f.store.directory, "repositories")), []);
});

test("restart records interrupted imports without claiming completion or deleting staging", async t => {
  const f = await fixture(t);
  const operation: ImportOperation = { id: "interrupted", source: { path: f.repo }, status: "running", startedAt: "2026-01-01", updatedAt: "2026-01-01", staging: { ownership: "application", path: path.join(f.store.directory, "repositories", ".clone-recovery") } };
  await mkdir(operation.staging!.path, { recursive: true });
  await writeFile(path.join(operation.staging!.path, "evidence"), "preserved");
  f.store.data.imports = [operation]; await f.store.save();
  const reloaded = new Store(f.store.directory); await reloaded.load();
  assert.equal(reloaded.data.imports?.[0].status, "interrupted");
  assert.match(reloaded.data.imports?.[0].error || "", /retry/);
  assert.equal(await readFile(path.join(operation.staging!.path, "evidence"), "utf8"), "preserved");
});

test("HTTP connection, capability state and inspection remain available with engines offline", async t => {
  const f = await fixture(t);
  const server = createServer(); server.listen(0, "127.0.0.1"); await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const api = new Api(f.store, origin);
  let memoryCalls = 0;
  api.workflow.memory = { async request() { memoryCalls++; throw new Error("offline memory"); } };
  server.on("request", (req, res) => { void api.handle(req, res); });
  f.cleanup.push(async () => { await api.shutdown(); server.closeAllConnections(); server.close(); await once(server, "close"); });
  const post = (route: string, data: unknown) => fetch(origin + route, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(data) });
  const response = await post("/api/projects", { path: f.repo });
  assert.equal(response.status, 201);
  const project = await response.json() as Project;
  assert.equal(project.capabilities?.inspection.status, "ready");
  assert.equal(project.capabilities?.repair.status, "needs_action");
  assert.equal(memoryCalls, 0);
  assert.equal((await post("/api/projects", { path: f.repo })).status, 200);
  const started = await post("/api/imports", { path: f.repo });
  assert.equal(started.status, 202);
  const operation = await started.json() as ImportOperation;
  await api.imports.wait(operation.id);
  const completed = await (await fetch(`${origin}/api/imports/${operation.id}`)).json();
  assert.equal(completed.status, "completed");
  assert.equal(completed.projectId, project.id);
  assert.equal((await post(`/api/imports/${operation.id}/cancel`, {})).status, 200, "cancelling a terminal operation is idempotent");
  const state = await (await fetch(origin + "/api/state/lightweight")).json();
  assert.equal(state.projects[0].id, project.id);
  assert.equal(state.imports[0].status, "completed");
  const overview = await (await fetch(`${origin}/api/projects/${project.id}/overview`)).json();
  assert.equal(overview.source.kind, "local_git");
  assert.equal(overview.capabilities.inspection.status, "ready");
  assert.equal((await post(`/api/projects/${project.id}/inspect`, {})).status, 200);
  assert.equal(memoryCalls, 0);
  const settings = { ...f.store.data.settings, reviewPolicy: "best_effort" };
  assert.equal((await post("/api/settings", settings)).status, 200);
  const updated = await (await fetch(origin + "/api/state")).json();
  assert.equal(updated.projects[0].readiness, undefined, "changing engine policy invalidates previous readiness");
  // Provider keys can travel to these endpoints, so plain HTTP is only accepted on loopback.
  for (const unsafe of [{ memoryBaseUrl: "http://memory.example/v1" }, { embeddingBaseUrl: "http://192.168.1.20:8080/v1" }, { codingConnection: { mode: "api", provider: "compatible", baseUrl: "http://provider.example/v1" } }]) {
    assert.equal((await post("/api/settings", { ...settings, ...unsafe })).status, 400, JSON.stringify(unsafe));
  }
  assert.equal((await post("/api/settings", { ...settings, memoryBaseUrl: "https://memory.example/v1", embeddingBaseUrl: "http://127.0.0.1:8080/v1" })).status, 200);
});
