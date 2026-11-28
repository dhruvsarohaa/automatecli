import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Store, defaults } from "../server/store";
import { git } from "../server/process";
import { ProjectIntelligence } from "../server/project-intelligence";
import { buildRepositoryMap, sourceImports } from "../server/repository-map";
import { indexRepository } from "../server/repository-context";
import { LocalMemory } from "../server/local-memory";
import { buildTaskContext } from "../server/task-context";
import { assertModelAccess, graphAllowed } from "../server/context-policy";
import { ScopedPatchRepairEngine } from "../server/engines/scoped-patch";
import { MemoryJournal } from "../server/memory-journal";
import type { MemoryEngine } from "../server/memory";
import type { Project, Run } from "../server/types";
import { arithmeticSummary } from "./fixtures/repository-summary";
import { persistedRun } from "./fixtures/persisted-run";

async function fixture() {
  const directory = await mkdtemp(path.join(tmpdir(), "smart-context-")), repo = path.join(directory, "repo");
  await mkdir(path.join(repo, "src"), { recursive: true });
  await git(repo, ["init", "-b", "main"]);
  await writeFile(path.join(repo, "README.md"), "# Context fixture\n\nA small project for deterministic context tests.\n" + "Documentation evidence.\n".repeat(800) + "\nFINAL_README_FACT: supports stable arithmetic.\n");
  await writeFile(path.join(repo, "src/main.ts"), "import {sum} from './sum'; export function main(){return sum(2,3)}");
  await writeFile(path.join(repo, "src/sum.ts"), "export function sum(a:number,b:number){return a+b}");
  await writeFile(path.join(repo, "package.json"), JSON.stringify({ name: "context-fixture", scripts: { test: "node --test" } }));
  await git(repo, ["add", "."]); await git(repo, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", "Context fixture"]);
  const store = new Store(path.join(directory, "data")); await store.load();
  const project: Project = { id: "context-project", name: "Fixture", path: repo, baseBranch: "main", namespace: "context_fixture", language: "TypeScript", sourceUrl: "https://github.com/example/context-fixture", createdAt: new Date().toISOString(), setup: [], checks: [] };
  store.data.projects = [project]; store.data.settings = { ...defaults(), model: "fixture-model" };
  return { directory, repo, store, project };
}
const summary = arithmeticSummary("src/sum.ts");
const publicFetch = (async (url: string) => Response.json(url.includes("/commits/") ? { sha: "fixture" } : { private: false })) as typeof fetch;
test("automatic public analysis reads the complete README, maps connections and reuses a commit cache", async () => {
  const f = await fixture(); const prompts: string[] = [];
  try {
    const service = new ProjectIntelligence(f.store, async (_settings, prompt) => { prompts.push(prompt); return prompt.includes("Return JSON only with keys") ? JSON.stringify(summary) : "README facts: arithmetic, stable results and test configuration."; }, publicFetch);
    await Promise.all([service.ensure(f.project), service.ensure(f.project)]);
    const result = await service.wait(f.project.id);
    assert.equal(result?.status, "ready"); assert.ok(prompts.some(prompt => prompt.includes("FINAL_README_FACT")));
    assert.ok(result?.map?.edges.some(edge => edge.from === "src/main.ts" && edge.to === "src/sum.ts"));
    assert.ok((result?.readmeChunks || 0) > 1);
    const count = prompts.length; await service.ensure(f.project); await service.wait(f.project.id); assert.equal(prompts.length, count, "no repeated inference for unchanged commit/model/policy");
    assert.equal(service.view(result)?.map?.readme, "", "polling must not transfer the entire README");
    const restarted = new ProjectIntelligence(f.store, async () => { throw new Error("cache miss"); }, publicFetch);
    assert.equal((await restarted.ensure(f.project))?.status, "ready");
    const memory = new LocalMemory(f.store.directory);
    const run = { task: "An unrelated task", baseSha: result!.sha, settings: defaults() } as Run;
    assert.match(buildTaskContext(f.project, run, f.store.data, memory).text, /request handler/);
    run.baseSha = "different-commit";
    assert.equal(buildTaskContext(f.project, run, f.store.data, memory).text.includes(summary.whatItDoes[0]), false, "stale interpretations are excluded from prompts");
    await writeFile(path.join(f.repo, "src/sum.ts"), "export function sum(a:number,b:number){return a+b+0}");
    await git(f.repo, ["add", "."]); await git(f.repo, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", "Incremental change"]);
    const updated = await buildRepositoryMap(f.project); assert.equal(updated.coverage.changedInspected, 1);
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});
test("private or unpublished repositories never trigger automatic external model calls", async () => {
  for (const isPrivate of [true, false]) {
    const f = await fixture(); let calls = 0;
    try {
      const fetcher = (async (url: string) => url.includes("/commits/") ? new Response("Not public", { status: 404 }) : Response.json({ private: isPrivate })) as typeof fetch;
      const service = new ProjectIntelligence(f.store, async () => { calls++; return JSON.stringify(summary); }, fetcher);
      await service.ensure(f.project); assert.equal((await service.wait(f.project.id))?.status, "local"); assert.equal(calls, 0);
    } finally { await rm(f.directory, { recursive: true, force: true }); }
  }
});
test("analysis refuses invented file references and exposes a recoverable error", async () => {
  const f = await fixture();
  try {
    const service = new ProjectIntelligence(f.store, async (_settings, prompt) => prompt.includes("Return JSON only with keys") ? JSON.stringify({ ...summary, architecture: [{ ...summary.architecture[0], files: ["invented/private.ts"] }] }) : "Evidence", publicFetch);
    await service.ensure(f.project); const result = await service.wait(f.project.id); assert.equal(result?.status, "error"); assert.match(result?.detail || "", /outside inspected evidence/);
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});

test("public summaries survive REST rate limits only with anonymous visibility and exact commit evidence", async () => {
  const f = await fixture();
  try {
    const sha = await git(f.repo, ["rev-parse", "HEAD"]);
    const fetcher = (async (url: string) => url.includes("api.github.com") ? new Response("rate limited", { status: 403 }) : new Response('<meta name="octolytics-dimension-repository_public" content="true" />' + (url.includes("/commit/") ? `<meta property="og:url" content="/example/context-fixture/commit/${sha}" />` : ""))) as typeof fetch;
    const service = new ProjectIntelligence(f.store, async (_settings, prompt) => prompt.includes("Return JSON only with keys") ? JSON.stringify(summary) : "README facts", fetcher);
    await service.ensure(f.project); assert.equal((await service.wait(f.project.id))?.status, "ready");
    assert.equal(f.project.visibility, "public");
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});
test("local-only and scoped access fail closed for incompatible providers", () => {
  const project = { contextPolicy: "local-only" } as Project;
  assert.throws(() => assertModelAccess(project, defaults()), /local-only/);
  assert.doesNotThrow(() => assertModelAccess(project, { ...defaults(), codingConnection: { mode: "local", provider: "ollama", baseUrl: "http://127.0.0.1:11434" } }));
  assert.throws(() => assertModelAccess(project, { ...defaults(), codingConnection: { mode: "local", provider: "gemini", baseUrl: "http://127.0.0.1" } }), /local-only/);
  assert.throws(() => assertModelAccess({ ...project, contextPolicy: "scoped", contextPaths: ["src"] }, { ...defaults(), codingConnection: { mode: "account", provider: "openai", tool: "antigravity" } }), /Account CLIs/);
  assert.equal(graphAllowed(project), false); assert.equal(graphAllowed({} as Project), false);
  assert.throws(() => assertModelAccess(project, { ...defaults(), aiderArchitect: true, editorModel: "anthropic/remote", codingConnection: { mode: "local", provider: "ollama", baseUrl: "http://127.0.0.1:11434" } }), /local editor/);
});
test("task packets always carry latest passes and failures without leaking private notes or out-of-scope source", async () => {
  const f = await fixture();
  try {
    f.project.contextPolicy = "scoped"; f.project.contextPaths = ["src"];
    const memory = new LocalMemory(f.store.directory), at = new Date().toISOString();
    memory.upsert([{ id: "source", projectId: f.project.id, kind: "context", title: "src/sum.ts", body: "feature source", source: "Committed file: src/sum.ts", updatedAt: at }, { id: "secret", projectId: f.project.id, kind: "context", title: "private/payroll.ts", body: "feature PAYROLL_SECRET", source: "local", updatedAt: at }]);
    memory.saveProjectContext(f.project.id, "UNSHARED_GOAL", "UNSHARED_PREFERENCE", false);
    const run = { id: "ledger-run", projectId: f.project.id, task: "feature", attempt: 1, baseSha: "base", candidateSha: "candidate", settings: defaults(), checks: [], facts: [], changedFiles: [], findings: [], updatedAt: at, createdAt: at } as unknown as Run;
    memory.recordChecks(run, "candidate", [{ command: { command: "test", args: [] }, code: 0, output: "pass", at, commitSha: "candidate" }, { command: { command: "lint", args: [] }, code: 1, output: "PRIVATE_FAILURE_LOG", at, commitSha: "candidate" }]);
    const packet = buildTaskContext(f.project, run, f.store.data, memory);
    assert.deepEqual(packet.checks, { passed: 1, failed: 1 }); assert.match(packet.text, /PASS/); assert.match(packet.text, /FAIL\/INCOMPLETE/);
    for (const secret of ["UNSHARED_GOAL", "UNSHARED_PREFERENCE", "PAYROLL_SECRET", "PRIVATE_FAILURE_LOG"]) assert.equal(packet.text.includes(secret), false);
    memory.saveProjectContext(f.project.id, "Approved goal", "Concise explanations", true);
    assert.match(buildTaskContext(f.project, run, f.store.data, memory).text, /Concise explanations/);
    assert.ok(packet.characters <= 24000);
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});
test("scoped patch validation rejects traversal and unshared writes before changing any files", async () => {
  const f = await fixture();
  try {
    f.project.contextPolicy = "scoped"; f.project.contextPaths = ["src"];
    const run = { id: "patch", task: "Fix sum", worktree: f.repo, settings: { ...defaults(), model: "fixture", codingConnection: { mode: "api", provider: "openai" } }, contextPacket: { text: "approved context" } } as unknown as Run;
    const before = await readFile(path.join(f.repo, "src/sum.ts"), "utf8");
    const bad = new ScopedPatchRepairEngine(async () => JSON.stringify({ files: [{ path: "src/sum.ts", content: "changed" }, { path: "../private.ts", content: "unsafe" }] }));
    await assert.rejects(bad.repair(run, f.project), /outside approved/); assert.equal(await readFile(path.join(f.repo, "src/sum.ts"), "utf8"), before);
    const good = new ScopedPatchRepairEngine(async (_settings, prompt) => { assert.equal(prompt.includes(".env"), false); return JSON.stringify({ files: [{ path: "src/sum.ts", content: before + "\n// scoped change" }] }); });
    assert.equal((await good.repair(run, f.project)).code, 0);
    assert.match(await readFile(path.join(f.repo, "src/sum.ts"), "utf8"), /scoped change/);
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});
test("static parsing distinguishes real import declarations from strings in comments", () => {
  const result = sourceImports("main.ts", "// import x from 'false-module'\nimport {x} from './real'; const m=import('./lazy'); export function main(){};");
  assert.deepEqual(result.imports, ["./real", "./lazy"]); assert.deepEqual(result.exports, ["main"]);
});

test("background context indexes source beyond the former 36-file limit and reuses unchanged revisions", async () => {
  const f = await fixture();
  try {
    for (let index = 0; index < 45; index++) await writeFile(path.join(f.repo, `src/module${index}.ts`), `export const marker${index} = 'deep evidence';`);
    await git(f.repo, ["add", "."]); await git(f.repo, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", "Additional context"]);
    const memory = new LocalMemory(f.store.directory);
    await indexRepository(f.project, memory);
    assert.ok((memory.contextRevision(f.project.id)?.files || 0) > 36);
    assert.ok(memory.search(f.project.id, "marker44", "context").documents.length);
    const before = memory.contextRevision(f.project.id)?.indexedAt;
    await indexRepository(f.project, memory);
    assert.equal(memory.contextRevision(f.project.id)?.indexedAt, before);
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});

test("private policies prevent queued Graphiti synchronization, including after policy changes", async () => {
  const f = await fixture(); let calls = 0;
  try {
    f.project.visibility = "public"; f.project.contextPolicy = "public";
    f.store.data.settings.memoryMode = "hybrid";
    const engine = { request: async () => { calls++; return { episodeId: "fixture-episode" }; } } as unknown as MemoryEngine;
    const journal = new MemoryJournal(f.store, () => engine);
    const run = persistedRun({ id: "queued-run", projectId: f.project.id, projectName: f.project.name, task: "Private task", attempt: 1, settings: { ...defaults(), memoryMode: "hybrid" }, baseSha: "base", candidateSha: "candidate", reviewedSha: "candidate", status: "awaiting_memory", checks: [{ command: { command: "test", args: [] }, code: 0, output: "pass", at: new Date().toISOString() }], memoryReceipts: [] });
    run.phases = []; run.events = [];
    f.store.data.runs.push(run);
    assert.equal((await journal.capture(run, "outcome")).status, "pending");
    f.project.contextPolicy = "scoped"; f.project.contextPaths = ["src"];
    await journal.flush(true); assert.equal(calls, 0);
    const localRun = { ...run, id: "local-run", memoryReceipts: [] };
    f.store.data.runs.push(localRun);
    assert.equal((await journal.capture(localRun, "outcome")).status, "local");
    f.project.contextPolicy = "public";
    await journal.flush(true);
    assert.equal(calls, 1, "a record captured privately cannot become externally eligible later");
    journal.stop();
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});

test("scoped patches refuse oversized source without sending it to a provider", async () => {
  const f = await fixture(); let calls = 0;
  try {
    f.project.contextPolicy = "scoped"; f.project.contextPaths = ["src/sum.ts"];
    await writeFile(path.join(f.repo, "src/sum.ts"), "x".repeat(48001));
    const run = { task: "Fix sum", worktree: f.repo, settings: { ...defaults(), codingConnection: { mode: "api", provider: "openai" } } } as Run;
    const engine = new ScopedPatchRepairEngine(async () => { calls++; return "{}"; });
    await assert.rejects(engine.repair(run, f.project), /context budget/); assert.equal(calls, 0);
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});
