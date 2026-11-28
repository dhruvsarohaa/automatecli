import { readZipEntries as entries } from "./helpers/zip";
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, writeFile, readFile, readdir, rm, symlink, link, lstat, unlink } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import { once } from "node:events";
import { FolderImports, FOLDER_LIMITS } from "../server/folder-imports";
import { Store, defaults } from "../server/store";
import { git } from "../server/process";
import { Workflow } from "../server/workflow";
import { FixtureRepairEngine, FixtureReviewEngine, getDefaultRegistry } from "../server/engines";
import { Api } from "../server/api";
import type { Project, Run } from "../server/types";
import { persistedRun } from "./fixtures/persisted-run";

async function fixture(t: TestContext, empty = false) {
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), "automatecli-folder-")));
  // Guard before deleting: the folder must sit directly in the temp folder. Both sides are real paths, since Windows may name temp by its 8.3 short form.
  t.after(async () => { assert.equal(path.dirname(directory), await realpath(tmpdir())); assert.ok(path.basename(directory).startsWith("automatecli-folder-")); await rm(directory, { recursive: true, force: true }); });
  const source = path.join(directory, "Uncommitted Project With Spaces"); await mkdir(source);
  if (!empty) {
    await writeFile(path.join(source, "sum.mjs"), "export const sum=(a,b)=>a-b;\n");
    await writeFile(path.join(source, "check.mjs"), "import {sum} from './sum.mjs'; if(sum(2,3)!==5||sum(-2,3)!==1){console.error('addition regression');process.exit(1)}\n");
    await writeFile(path.join(source, "notes.txt"), "on-disk uncommitted notes\r\n");
  }
  const store = new Store(path.join(directory, "app-data")); await store.load();
  store.data.settings = { ...defaults(), model: "fixture-only", codingConnection: { mode: "local", provider: "compatible", baseUrl: "http://127.0.0.1:1/v1" }, memoryPolicy: "local_only", engineRegistry: { repair: "fixture", review: "fixture", memory: "graphiti" } };
  const folders = new FolderImports(store);
  return { directory, source, store, folders };
}
async function imported(f: Awaited<ReturnType<typeof fixture>>) {
  const preview = await f.folders.inspect(f.source);
  assert.deepEqual(preview.blockers, []);
  return f.folders.create({ inspectionId: preview.id, fingerprint: preview.fingerprint });
}
async function candidate(f: Awaited<ReturnType<typeof fixture>>, project: Project, edit?: (directory: string) => Promise<void>) {
  const baseSha = await git(project.path, ["rev-parse", "HEAD"]);
  await (edit || (async directory => writeFile(path.join(directory, "sum.mjs"), "export const sum=(a,b)=>a+b;\n")))(project.path);
  await git(project.path, ["add", "--all"]); await git(project.path, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", "Fixture candidate"]);
  const candidateSha = await git(project.path, ["rev-parse", "HEAD"]);
  const run = persistedRun({ id: crypto.randomUUID(), projectId: project.id, projectName: project.name, sourceSnapshotId: project.folder!.snapshotId, baseSha, candidateSha, reviewedSha: candidateSha, status: "completed", worktree: project.path,
    checks: [{ command: { command: process.execPath, args: ["check.mjs"] }, code: 0, output: "Synthetic candidate check receipt", at: new Date().toISOString(), commitSha: candidateSha }], memoryReceipts: [], settings: f.store.data.settings });
  f.store.data.runs.push(run); await f.store.save();
  return run;
}
async function settle(workflow: Workflow, run: Run) {
  const deadline = Date.now() + 60000;
  while (workflow.controllers.has(run.id)) { if (Date.now() > deadline) throw new Error("Workflow did not settle"); await new Promise(resolve => setTimeout(resolve, 25)); }
}
test("inspection captures disk bytes, previews exclusions and never initializes Git in the original", async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.source, "package.json"), JSON.stringify({ name: "folder-fixture", scripts: { test: "node check.mjs" } }));
  await writeFile(path.join(f.source, ".env.local"), "TOKEN=keep-private");
  await writeFile(path.join(f.source, "credentials.json"), "private");
  await writeFile(path.join(f.source, "innocent.js"), 'const api_key="abcdefghijk-secret-value";');
  await mkdir(path.join(f.source, "node_modules")); await writeFile(path.join(f.source, "node_modules", "ignored.js"), "private dependency");
  await mkdir(path.join(f.source, "nested")); await mkdir(path.join(f.source, "nested", ".git")); await writeFile(path.join(f.source, "nested", "source.js"), "nested source");
  const preview = await f.folders.inspect(f.source);
  assert.deepEqual(preview.files.map(file => file.path), ["check.mjs", "notes.txt", "package.json", "sum.mjs"]);
  assert.equal(preview.configuration.checks.length, 1); assert.equal(preview.configuration.runtime?.toolchain, "Node.js");
  assert.deepEqual(preview.blockers, []); assert.equal(preview.excluded.length, 5);
  assert.match(preview.excluded.find(file => file.path === "nested")!.reason, /Nested/);
  assert.ok(!(await readdir(f.source)).includes(".git"));
  const project = await f.folders.create({ inspectionId: preview.id, fingerprint: preview.fingerprint, exclude: ["notes.txt"] });
  assert.equal(project.source?.kind, "local_folder"); assert.equal(project.source?.location, f.source);
  assert.ok(project.path.startsWith(f.store.directory)); assert.notEqual(project.path, f.source);
  assert.deepEqual((await git(project.path, ["ls-files"])).split("\n"), ["check.mjs", "package.json", "sum.mjs"]);
  const manifest = JSON.parse(await readFile(project.folder!.snapshots[0].manifestPath, "utf8"));
  assert.equal(manifest.excluded.at(-1).reason, "Deselected before import"); assert.equal(manifest.files.length, 3);
  assert.ok(!(await readdir(f.source)).includes(".git")); assert.equal(await readFile(path.join(f.source, "notes.txt"), "utf8"), "on-disk uncommitted notes\r\n");
});

test("empty, missing, relative, oversized and managed-data roots are visible blockers", async t => {
  const f = await fixture(t, true);
  const empty = await f.folders.inspect(f.source); assert.match(empty.blockers.join(" "), /No importable/);
  await assert.rejects(f.folders.create({ inspectionId: empty.id, fingerprint: empty.fingerprint }), /blockers/);
  await assert.rejects(f.folders.inspect("relative-folder"), /absolute/);
  await assert.rejects(f.folders.inspect(path.join(f.directory, "missing")), /ENOENT/);
  await assert.rejects(f.folders.inspect(f.directory), /data directory/);
  await writeFile(path.join(f.source, "huge.bin"), Buffer.alloc(FOLDER_LIMITS.fileBytes + 1));
  assert.match((await f.folders.inspect(f.source)).blockers.join(" "), /exceeds 2 MiB/);
});

test("links, junctions and hard links are excluded instead of escaping the selected root", async t => {
  const f = await fixture(t); const outside = path.join(f.directory, "outside"); await mkdir(outside); await writeFile(path.join(outside, "secret.txt"), "outside content");
  await symlink(outside, path.join(f.source, "escape"), process.platform === "win32" ? "junction" : "dir");
  await link(path.join(f.source, "notes.txt"), path.join(f.source, "notes-hardlink.txt"));
  const preview = await f.folders.inspect(f.source);
  assert.ok(preview.excluded.some(item => item.path === "escape" && /never followed/.test(item.reason)));
  assert.equal(preview.files.some(item => item.path.startsWith("escape/")), false);
  assert.ok(preview.excluded.some(item => /hard link/.test(item.reason)));
  await assert.rejects(f.folders.inspect(path.join(f.source, "escape")), /symlinks or junctions/);
  const project = await f.folders.create({ inspectionId: preview.id, fingerprint: preview.fingerprint });
  assert.ok(!(await readdir(project.path)).includes("escape")); assert.equal(await readFile(path.join(outside, "secret.txt"), "utf8"), "outside content");
});

test("changed source invalidates inspection and failed import leaves no project or managed snapshot", async t => {
  const f = await fixture(t); const preview = await f.folders.inspect(f.source);
  await writeFile(path.join(f.source, "sum.mjs"), "changed after inspection");
  await assert.rejects(f.folders.create({ inspectionId: preview.id, fingerprint: preview.fingerprint }), /Source changed/);
  assert.equal(f.store.data.projects.length, 0); assert.equal(f.folders.busy(), false);
  await assert.rejects(f.folders.create({ inspectionId: crypto.randomUUID(), fingerprint: preview.fingerprint }), /expired/);
  const latest = await f.folders.inspect(f.source); const cancelled = new AbortController(); cancelled.abort();
  await assert.rejects(f.folders.create({ inspectionId: latest.id, fingerprint: latest.fingerprint }, cancelled.signal));
  assert.equal(f.folders.busy(), false);
  await f.folders.shutdown();
  await assert.rejects(f.folders.create({ inspectionId: latest.id, fingerprint: latest.fingerprint }), /shutting down/);
});

test("a source mutation during copying cleans only its allocated managed snapshot", async t => {
  const f = await fixture(t); const preview = await f.folders.inspect(f.source);
  const inspect = f.folders.inspect.bind(f.folders);
  f.folders.inspect = async (...args) => { const result = await inspect(...args); await writeFile(path.join(f.source, "sum.mjs"), "changed during copy"); return result; };
  await assert.rejects(f.folders.create({ inspectionId: preview.id, fingerprint: preview.fingerprint }), /Source changed while copying/);
  assert.equal(f.store.data.projects.length, 0); assert.deepEqual(await readdir(path.join(f.store.directory, "folder-snapshots")), []);
  assert.equal(await readFile(path.join(f.source, "sum.mjs"), "utf8"), "changed during copy");
});

test("snapshots preserve CRLF bytes despite .gitignore and attribute rewriting rules", async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.source, ".gitignore"), "notes.txt\n");
  await writeFile(path.join(f.source, ".gitattributes"), "*.txt text eol=lf\n");
  const project = await imported(f);
  assert.equal(await git(project.path, ["show", "HEAD:notes.txt"]), "on-disk uncommitted notes");
  assert.equal(await readFile(path.join(project.path, "notes.txt"), "utf8"), "on-disk uncommitted notes\r\n");
  const result = await import("node:child_process").then(({ execFileSync }) => execFileSync("git", ["show", "HEAD:notes.txt"], { cwd: project.path, windowsHide: true }));
  assert.equal(result.toString(), "on-disk uncommitted notes\r\n");
});

test("reimport requires explicit matching identity and preserves old runs, snapshots and memory namespace", async t => {
  const f = await fixture(t); const project = await imported(f); const run = await candidate(f, project);
  const firstSnapshot = project.folder!.snapshotId, firstPath = project.path;
  await writeFile(path.join(f.source, "notes.txt"), "later source"); const preview = await f.folders.inspect(f.source);
  assert.equal(preview.existingProjectId, project.id);
  await assert.rejects(f.folders.create({ inspectionId: preview.id, fingerprint: preview.fingerprint }), /Confirm/);
  await assert.rejects(f.folders.create({ inspectionId: preview.id, fingerprint: preview.fingerprint, projectId: project.id, expectedSnapshotId: crypto.randomUUID() }), /Confirm/);
  const updated = await f.folders.create({ inspectionId: preview.id, fingerprint: preview.fingerprint, projectId: project.id, expectedSnapshotId: firstSnapshot });
  assert.equal(updated.id, project.id); assert.equal(updated.namespace, project.namespace); assert.notEqual(updated.path, firstPath);
  assert.equal(updated.folder!.snapshots.length, 2); assert.equal(f.store.data.projects.length, 1);
  assert.equal((await f.folders.candidate(run)).snapshot.path, firstPath, "old export stays bound to its original snapshot");
  const other = path.join(f.directory, "Unrelated"); await mkdir(other); await writeFile(path.join(other, "a.txt"), "different project");
  const otherPreview = await f.folders.inspect(other);
  await assert.rejects(f.folders.create({ inspectionId: otherPreview.id, fingerprint: otherPreview.fingerprint, projectId: project.id, expectedSnapshotId: updated.folder!.snapshotId }), /Unrelated/);
  const separate = await f.folders.create({ inspectionId: otherPreview.id, fingerprint: otherPreview.fingerprint });
  assert.notEqual(separate.namespace, project.namespace);
  const reload = new Store(f.store.directory); await reload.load(); assert.equal(reload.data.projects[0].folder!.snapshots.length, 2);
});

test("a real failing non-Git Node project completes the fixture repair loop with journal and exports", async t => {
  const f = await fixture(t); const project = await imported(f);
  project.autoConfigure = false; project.smartContext = false; project.checks = [{ command: process.execPath, args: ["check.mjs"] }];
  getDefaultRegistry().registerRepair(new FixtureRepairEngine(async run => { await writeFile(path.join(run.worktree, "sum.mjs"), "export const sum=(a,b)=>a+b;\n"); return { code: 0, output: "Deterministic fixture editor, not model inference." }; }));
  getDefaultRegistry().registerReview(new FixtureReviewEngine());
  let graphCalls = 0;
  const workflow = new Workflow(f.store, { async request() { graphCalls++; throw new Error("Graph must not be called"); } });
  const run = await workflow.create(project, "Repair addition and preserve the existing regression check."); await settle(workflow, run);
  assert.equal(run.status, "awaiting_memory", run.error); assert.equal(run.baseline!.checks[0].code, 1); assert.equal(run.checks[0].code, 0);
  assert.equal(run.sourceSnapshotId, project.folder!.snapshotId); assert.equal(run.candidateSha, run.reviewedSha);
  assert.ok(!(await readdir(f.source)).includes(".git")); assert.match(await readFile(path.join(f.source, "sum.mjs"), "utf8"), /a-b/);
  await workflow.action(run, "remember", "Keep the arithmetic regression check."); await settle(workflow, run);
  assert.equal(run.status, "completed"); assert.equal(graphCalls, 0); assert.ok(run.memoryReceipts!.every(item => item.status === "local_only"));
  const bundle = entries(await f.folders.export(run));
  assert.match(bundle.get("changed-files/sum.mjs")!.toString(), /a\+b/); assert.match(bundle.get("candidate.patch")!.toString(), /a\+b/);
  assert.equal(JSON.parse(bundle.get("manifest.json")!.toString()).snapshotId, run.sourceSnapshotId);
  assert.equal(JSON.parse(bundle.get("changes.json")!.toString()).candidateSha, run.candidateSha);
});

test("apply preflights every changed original and preserves all files on an ordinary conflict", async t => {
  const f = await fixture(t); const project = await imported(f);
  const run = await candidate(f, project, async directory => { await writeFile(path.join(directory, "sum.mjs"), "export const sum=(a,b)=>a+b;\n"); await writeFile(path.join(directory, "notes.txt"), "candidate notes"); });
  await writeFile(path.join(f.source, "sum.mjs"), "user's newer work");
  const result = await f.folders.apply(run, { candidateSha: run.candidateSha, snapshotId: run.sourceSnapshotId! });
  assert.equal(result.status, "conflict"); assert.equal(result.applied.length, 0); assert.match(result.conflicts[0].reason, /changed since import/);
  assert.equal(await readFile(path.join(f.source, "notes.txt"), "utf8"), "on-disk uncommitted notes\r\n");
  assert.equal(await readFile(path.join(f.source, "sum.mjs"), "utf8"), "user's newer work");
});

test("explicit apply supports additions, deletions and modifications with original backups", async t => {
  const f = await fixture(t); const project = await imported(f);
  const run = await candidate(f, project, async directory => { await writeFile(path.join(directory, "sum.mjs"), "export const sum=(a,b)=>a+b;\n"); await unlink(path.join(directory, "notes.txt")); await mkdir(path.join(directory, "new")); await writeFile(path.join(directory, "new", "hello.txt"), "hello"); });
  const result = await f.folders.apply(run, { candidateSha: run.candidateSha, snapshotId: run.sourceSnapshotId! });
  assert.equal(result.status, "applied", JSON.stringify(result)); assert.equal(result.applied.length, 3);
  assert.match(await readFile(path.join(f.source, "sum.mjs"), "utf8"), /a\+b/); assert.equal(await readFile(path.join(f.source, "new", "hello.txt"), "utf8"), "hello");
  await assert.rejects(lstat(path.join(f.source, "notes.txt")), /ENOENT/);
  assert.match(await readFile(path.join(result.backupDirectory!, "sum.mjs"), "utf8"), /a-b/);
  assert.ok(!(await readdir(f.source)).includes(".git"));
  assert.equal((await f.folders.apply(run, { candidateSha: run.candidateSha, snapshotId: run.sourceSnapshotId! })).status, "conflict");
});

test("apply rejects newly occupied paths, link replacements and mismatched or unchecked candidates", async t => {
  const f = await fixture(t); const project = await imported(f);
  const run = await candidate(f, project, async directory => { await writeFile(path.join(directory, "new.txt"), "candidate"); });
  await writeFile(path.join(f.source, "new.txt"), "user created this");
  assert.equal((await f.folders.apply(run, { candidateSha: run.candidateSha, snapshotId: run.sourceSnapshotId! })).status, "conflict");
  assert.equal(await readFile(path.join(f.source, "new.txt"), "utf8"), "user created this");
  await unlink(path.join(f.source, "new.txt")); await symlink(f.directory, path.join(f.source, "new.txt"), process.platform === "win32" ? "junction" : "dir");
  assert.equal((await f.folders.apply(run, { candidateSha: run.candidateSha, snapshotId: run.sourceSnapshotId! })).status, "conflict");
  await assert.rejects(f.folders.apply(run, { candidateSha: run.baseSha, snapshotId: run.sourceSnapshotId! }), /Candidate changed/);
  run.checks[0].commitSha = run.baseSha; await assert.rejects(f.folders.export(run), /passing checks tied/); run.checks[0].commitSha = run.candidateSha;
  run.baseSha = "a".repeat(40); await assert.rejects(f.folders.export(run), /identities/);
});

test("unsupported paths and secret candidate content cannot be exported or applied", async t => {
  const f = await fixture(t); const project = await imported(f);
  const run = await candidate(f, project, async directory => { await writeFile(path.join(directory, "innocent.js"), 'const secret="long-private-literal";'); });
  await assert.rejects(f.folders.export(run), /possible credential/);
  await assert.rejects(f.folders.apply(run, { candidateSha: run.candidateSha, snapshotId: run.sourceSnapshotId! }), /possible credential/);
  assert.ok(!(await readdir(f.source)).includes("innocent.js"));
});

test("HTTP folder routes honor local access checks, export ZIP and return conflict details", async t => {
  const f = await fixture(t); const server = createServer(); server.listen(0, "127.0.0.1"); await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const api = new Api(f.store, origin); server.on("request", (req, res) => { void api.handle(req, res); });
  t.after(async () => { server.closeAllConnections(); server.close(); await once(server, "close"); });
  const post = (route: string, data: unknown, allowed = true) => fetch(origin + route, { method: "POST", headers: { "Content-Type": "application/json", ...(allowed ? { Origin: origin } : {}) }, body: JSON.stringify(data) });
  assert.equal((await post("/api/folders/inspect", { path: f.source }, false)).status, 403);
  const preview = await (await post("/api/folders/inspect", { path: f.source })).json();
  const response = await post("/api/folders/import", { inspectionId: preview.id, fingerprint: preview.fingerprint }); assert.equal(response.status, 201);
  const project = await response.json(); const run = await candidate(f, f.store.data.projects.find(item => item.id === project.id)!);
  const download = await fetch(`${origin}/api/runs/${run.id}/folder-export`); assert.equal(download.status, 200); assert.equal(download.headers.get("content-type"), "application/zip"); assert.ok(entries(Buffer.from(await download.arrayBuffer())).has("manifest.json"));
  assert.deepEqual((await (await fetch(`${origin}/api/runs/${run.id}/folder-recovery`)).json()).operations, []);
  const applied = await post(`/api/runs/${run.id}/folder-apply`, { candidateSha: run.candidateSha, snapshotId: run.sourceSnapshotId }); assert.equal(applied.status, 200);
  const [operation] = (await (await fetch(`${origin}/api/runs/${run.id}/folder-recovery`)).json()).operations;
  const request = { operationId: operation.operationId, expectedRevision: operation.revision, expectedDigest: operation.digest, candidateSha: run.candidateSha, snapshotId: run.sourceSnapshotId };
  assert.equal((await post(`/api/runs/${run.id}/folder-recovery`, { ...request, confirmed: true }, false)).status, 403);
  assert.equal((await post(`/api/runs/${run.id}/folder-recovery`, request)).status, 400);
  assert.equal((await post(`/api/runs/${run.id}/folder-recovery`, { ...request, expectedDigest: "0".repeat(64), confirmed: true })).status, 400);
  const restored = await post(`/api/runs/${run.id}/folder-recovery`, { ...request, confirmed: true }); assert.equal(restored.status, 200); assert.equal((await restored.json()).status, "restored");
  assert.equal(run.folderApply?.status, "restored");
  await writeFile(path.join(f.source, "sum.mjs"), "newer work");
  const conflict = await post(`/api/runs/${run.id}/folder-apply`, { candidateSha: run.candidateSha, snapshotId: run.sourceSnapshotId }); assert.equal(conflict.status, 409); assert.equal((await conflict.json()).status, "conflict");
});
