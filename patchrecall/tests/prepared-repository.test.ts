import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { git } from "../server/process";
import { PreparedRepository } from "../server/prepared-repository";
import { RepositoryExplorer } from "../server/repository-explorer";
import { LocalMemory } from "../server/local-memory";
import { buildTaskContext } from "../server/task-context";
import { preparePhasePatch } from "../server/engines/phase-patch";
import { indexRepository } from "../server/repository-context";
import { Store, defaults } from "../server/store";
import type { Project, Run } from "../server/types";

async function fixture(files: Record<string, string>) {
  const directory = await mkdtemp(path.join(tmpdir(), "prepared-repository-")), repo = path.join(directory, "repo");
  await mkdir(repo); await git(repo, ["init", "-b", "main"]);
  for (const [file, body] of Object.entries(files)) { await mkdir(path.dirname(path.join(repo, file)), { recursive: true }); await writeFile(path.join(repo, file), body); }
  const commit = async (message: string) => { await git(repo, ["add", "-A"]); await git(repo, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", message]); return git(repo, ["rev-parse", "HEAD"]); };
  const sha = await commit("Fixture source");
  const store = new Store(path.join(directory, "data")); await store.load();
  const project: Project = { id: "prepared", name: "Prepared fixture", path: repo, namespace: "prepared", baseBranch: "main", language: "TypeScript", contextPolicy: "local-only", createdAt: new Date().toISOString(), setup: [], checks: [] };
  store.data.projects = [project]; store.data.settings = { ...defaults(), model: "fixture" };
  const index = new PreparedRepository(store.directory);
  const prepare = async () => { let result; do { result = await index.prepare(project, { batchSize: 32 }); } while (result.pending); return result; };
  return { directory, repo, sha, project, store, index, commit, prepare, dispose: () => rm(directory, { recursive: true, force: true }) };
}

test("preparation covers eligible files beyond400 and indexes source beyond the preview excerpt", async () => {
  const files: Record<string, string> = {};
  for (let i = 0; i < 405; i++) files[`src/module${String(i).padStart(3, "0")}.ts`] = `export const number${i} = ${i};`;
  files["src/zz-last.ts"] = "// filler\n".repeat(1600) + "export function deepBillingMarker() { return 'deep source'; }";
  files[".env"] = "SECRET=do-not-index";
  files["node_modules/installed.ts"] = "export const generated = 'do-not-index';";
  files["oversized.ts"] = "//" + "x".repeat(500001);
  const f = await fixture(files);
  try {
    const result = await f.prepare();
    assert.equal(result.eligible, 407); assert.equal(result.indexed, 406); assert.equal(result.pending, 0); assert.equal(result.skipped, 1); assert.equal(result.excluded, 2);
    const context = f.index.retrieve(f.project, f.sha, "deepBillingMarker");
    assert.equal(context.files[0].file, "src/zz-last.ts");
    assert.match(context.files[0].excerpt, /deepBillingMarker/);
    assert.equal(f.index.noteWork(f.project.id, "fixture-route").total, 407, "all eligible segments enter the interpretation queue, including files beyond400");
    assert.doesNotMatch(JSON.stringify(context), /do-not-index/);
  } finally { await f.dispose(); }
});

test("prepared navigation includes relevant dependencies, consumers and tests without another model call", async () => {
  const f = await fixture({
    "src/contracts.ts": "export type Value = number;",
    "src/calculator.ts": "import { Value } from './contracts'; export function arithmeticPrecision(a: Value,b: Value){return a+b;}",
    "src/main.ts": "import {arithmeticPrecision} from './calculator'; export function main(){ return arithmeticPrecision(2,3); }",
    "tests/behavior.ts": "import {arithmeticPrecision} from '../src/calculator'; if(arithmeticPrecision(2,3)!==5) throw Error('sum');",
  });
  try {
    await f.prepare();
    const result = new PreparedRepository(f.store.directory).retrieve(f.project, f.sha, "arithmetic precision");
    const paths = result.files.map(file => file.file);
    for (const expected of ["src/calculator.ts", "src/contracts.ts", "src/main.ts", "tests/behavior.ts"]) assert.ok(paths.includes(expected), expected);
    assert.ok(result.edges.some(edge => edge.from === "tests/behavior.ts" && edge.to === "src/calculator.ts"));
    assert.ok(result.files.some(file => /dependency/.test(file.reason)));
    const memory = new LocalMemory(f.store.directory);
    const run = { task: "Improve arithmetic precision", baseSha: f.sha, settings: defaults(), checks: [] } as unknown as Run;
    const packet = buildTaskContext(f.project, run, f.store.data, memory);
    assert.ok(packet.files.includes("src/calculator.ts")); assert.ok(packet.files.includes("tests/behavior.ts"));
    assert.match(packet.text, /no model call/); assert.match(packet.text, /Static import connections/);
    assert.ok(packet.characters <= 24000);
    assert.equal(f.index.retrieve({ ...f.project, id: "other-project" }, f.sha, "arithmetic").files.length, 0);
    assert.equal(f.index.retrieve(f.project, "different-commit", "arithmetic").files.length, 0);
  } finally { await f.dispose(); }
});

test("restarts reuse prepared blobs and a new commit reads only changed files, removing deleted evidence", async () => {
  const f = await fixture({ "src/main.ts": "export const originalMarker = 1;", "src/remove.ts": "export const obsoleteMarker = 2;", "src/stable.ts": "export const stableMarker = 3;" });
  try {
    await f.prepare();
    const restarted = new PreparedRepository(f.store.directory);
    const warm = await restarted.prepare(f.project, { read: async () => { throw new Error("Unchanged source must not be re-read"); } });
    assert.equal(warm.read, 0); assert.equal(warm.indexed, 3);
    await writeFile(path.join(f.repo, "src/main.ts"), "export const updatedMarker = 4;"); await unlink(path.join(f.repo, "src/remove.ts"));
    const nextSha = await f.commit("Change one, remove one"); const reads: string[] = [];
    const changed = await restarted.prepare(f.project, { read: async (_sha, file) => { reads.push(file); return readFile(path.join(f.repo, file), "utf8"); } });
    assert.deepEqual(reads, ["src/main.ts"]); assert.equal(changed.sha, nextSha); assert.equal(changed.indexed, 2);
    const result = restarted.retrieve(f.project, nextSha, "obsoleteMarker");
    assert.ok(result.files.every(file => file.file !== "src/remove.ts"));
    assert.ok(result.files.every(file => !file.excerpt.includes("originalMarker")));
  } finally { await f.dispose(); }
});

test("scope changes discard denied source and prevent graph traversal into other paths", async () => {
  const f = await fixture({ "src/main.ts": "import {companySecret} from '../private/payroll'; export const publicMarker=1;", "private/payroll.ts": "export const companySecret='PRIVATE_PAYROLL_CONTENT';" });
  try {
    await f.prepare();
    f.project.contextPolicy = "scoped"; f.project.contextPaths = ["src"];
    // Read-time scoping protects old indexes even before the background refresh.
    assert.doesNotMatch(JSON.stringify(f.index.retrieve(f.project, f.sha, "companySecret")), /PRIVATE_PAYROLL_CONTENT|private\/payroll.ts/);
    await f.index.prepare(f.project);
    const next = f.index.retrieve(f.project, f.sha, "publicMarker");
    assert.equal(next.coverage?.eligible, 1); assert.deepEqual(next.files.map(file => file.file), ["src/main.ts"]);
    assert.equal(next.edges.length, 0);
  } finally { await f.dispose(); }
});

test("skipped private-key source and secret directories cannot reenter coding context through imports", async () => {
  const f = await fixture({
    "src/main.ts": "import './config'; import '../secrets/config'; export const ordinaryMarker=1;",
    "src/config.ts": "// -----BEGIN RSA PRIVATE KEY-----\n// sensitive material\n",
    "secrets/config.ts": "export const SECRET_DIRECTORY_MARKER='private';",
  });
  try {
    const result = await f.prepare();
    assert.equal(result.skipped, 1); assert.equal(result.excluded, 1);
    const navigation = f.index.retrieve(f.project, f.sha, "ordinaryMarker");
    assert.deepEqual(navigation.files.map(file => file.file), ["src/main.ts"]);
    assert.equal(navigation.edges.length, 0);
    assert.doesNotMatch(JSON.stringify(navigation), /SECRET_DIRECTORY_MARKER|sensitive material/);
  } finally { await f.dispose(); }
});

test("background source indexing continues without a browser and while model access is paused", async () => {
  const files = Object.fromEntries(Array.from({ length: 18 }, (_, i) => [`src/file${i}.ts`, `export const source${i}=1;`]));
  const f = await fixture(files); let calls = 0;
  const explorer = new RepositoryExplorer(f.store, async () => { calls++; throw new Error("No model available"); }, async () => false);
  try {
    explorer.start();
    // Generous for loaded machines and CI; the loop exits as soon as indexing finishes.
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline && (await explorer.get(f.project.id))?.preparation?.pending !== 0) await new Promise(resolve => setTimeout(resolve, 60));
    const state = await explorer.get(f.project.id);
    assert.equal(f.index.progress(f.project.id)?.indexed, 18);
    assert.equal(calls, 0); assert.equal(state?.status, "paused");
    assert.equal(state?.preparation?.pending, 0);
  } finally { explorer.stop(); await new Promise(resolve => setTimeout(resolve, 60)); await f.dispose(); }
});

test("foreground work and cancellation stop new preparation without losing resumable progress", async () => {
  const f = await fixture({ "main.ts": "export const one=1;", "second.ts": "export const two=2;" });
  try {
    const busy = await f.index.prepare(f.project, { busy: () => true, read: async () => { throw Error("Busy source must not be read"); } });
    assert.equal(busy.read, 0); assert.equal(busy.pending, 2);
    const controller = new AbortController();
    await assert.rejects(f.index.prepare(f.project, { signal: controller.signal, read: async () => { controller.abort(); return "cancelled source"; } }), /abort/i);
    assert.equal(f.index.progress(f.project.id)?.indexed, 0);
    await f.prepare(); assert.equal(f.index.progress(f.project.id)?.indexed, 2);
  } finally { await f.dispose(); }
});

test("current-commit filtering happens before top-k retrieval so stale source cannot crowd out fresh evidence", async () => {
  const f = await fixture({ "main.ts": "export const freshMarker=1;" });
  try {
    const memory = new LocalMemory(f.store.directory), at = new Date().toISOString();
    memory.upsert(Array.from({ length: 50 }, (_, i) => ({ id: `old-${i}`, projectId: f.project.id, kind: "context" as const, title: `old${i}.ts`, body: "precision precision precision STALE_BODY", source: "Model source-reading notes", commitSha: "old-commit", updatedAt: at })));
    memory.upsert([{ id: "fresh", projectId: f.project.id, kind: "context", title: "main.ts", body: "precision CURRENT_BODY", source: "Committed file: main.ts", commitSha: f.sha, updatedAt: at }]);
    const run = { task: "precision", baseSha: f.sha, settings: defaults(), checks: [] } as unknown as Run;
    const packet = buildTaskContext(f.project, run, f.store.data, memory);
    assert.match(packet.text, /CURRENT_BODY/); assert.doesNotMatch(packet.text, /STALE_BODY/);
  } finally { await f.dispose(); }
});

test("source snapshots persist across checkout paths and indexing no longer erases engineering notes", async () => {
  const f = await fixture({ "main.ts": "export const persistedSourceMarker=1;" });
  const worktree = path.join(f.directory, "candidate");
  try {
    const memory = new LocalMemory(f.store.directory);
    const initial = await indexRepository(f.project, memory);
    memory.upsert([{ id: "engineering", projectId: f.project.id, kind: "context", title: "main.ts", body: "engineering knowledge survives", source: "Model source-reading notes", commitSha: f.sha, updatedAt: new Date().toISOString() }]);
    await git(f.repo, ["worktree", "add", "--detach", worktree, f.sha]);
    const next = await indexRepository({ ...f.project, path: worktree }, new LocalMemory(f.store.directory));
    assert.equal(next.inspectedAt, initial.inspectedAt); assert.equal(next.sha, initial.sha);
    assert.match(next.texts["main.ts"], /persistedSourceMarker/);
    assert.ok(memory.document(f.project.id, "engineering"));
  } finally { await git(f.repo, ["worktree", "remove", "--force", worktree]).catch(() => {}); await f.dispose(); }
});

test("prepared context affects fallback selection while explicit phase permissions remain authoritative", async () => {
  const files: Record<string, string> = { "zz-relevant.ts": "export const needle=1;" };
  for (let i = 0; i < 8; i++) files[`a${i}.ts`] = "export const decoy=1;";
  const f = await fixture(files);
  try {
    const run = { task: "improve", worktree: f.repo, contextPacket: { files: ["zz-relevant.ts"] } } as unknown as Run;
    const phase = { number: 1, title: "Improve behavior", description: "Keep scope small", status: "pending" as const };
    const context = await preparePhasePatch(run, f.project, phase);
    assert.equal(context.files[0].path, "zz-relevant.ts");
    const explicit = await preparePhasePatch(run, f.project, { ...phase, permittedFiles: ["a0.ts"] });
    assert.deepEqual(explicit.files.map(file => file.path), ["a0.ts"]);
  } finally { await f.dispose(); }
});
