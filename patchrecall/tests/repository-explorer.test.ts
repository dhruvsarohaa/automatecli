import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Store, defaults } from "../server/store";
import { git } from "../server/process";
import { RepositoryExplorer } from "../server/repository-explorer";
import { LocalMemory } from "../server/local-memory";
import type { Project, Settings } from "../server/types";
import { ProjectIntelligence } from "../server/project-intelligence";
import type { TextGenerator } from "../server/text-model";

const note = JSON.stringify({ responsibility: "Fixture source processing", symbols: ["featureMarker"], dependencies: [], invariants: ["Inputs remain immutable"], validation: ["No test execution observed"], questions: ["Runtime validation is still required"] });
async function fixture() {
  const directory = await mkdtemp(path.join(tmpdir(), "engineering-loop-")), repo = path.join(directory, "repo");
  await mkdir(repo); await git(repo, ["init", "-b", "main"]);
  await writeFile(path.join(repo, "main.ts"), "//" + "a".repeat(15000) + "\nexport const FINAL_SOURCE_FACT = 1;");
  await writeFile(path.join(repo, "README.md"), "# Source fixture");
  await writeFile(path.join(repo, ".env"), "SECRET=never-shared");
  await git(repo, ["add", "."]); await git(repo, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", "Source fixture"]);
  const store = new Store(path.join(directory, "data")); await store.load(); store.data.settings = { ...defaults(), model: "fixture" };
  const project = { id: "engineering", path: repo, namespace: "engineering", smartContext: true, contextPolicy: "public", visibility: "public" } as Project;
  store.data.projects = [project]; return { directory, store, project };
}
test("engineering exploration processes every segment, persists searchable notes and resumes without repeated model calls", async () => {
  const f = await fixture(); let calls = 0; const prompts: string[] = [];
  try {
    const explorer = new RepositoryExplorer(f.store, async (_settings, prompt) => { calls++; prompts.push(prompt); return note; }, async () => true);
    for (let index = 0; index < 4; index++) await explorer.step(f.project);
    const state = await explorer.get(f.project.id); assert.equal(state?.status, "covered"); assert.equal(state?.total, 3); assert.equal(state?.completed, 3); assert.equal(calls, 3);
    assert.ok(prompts.some(prompt => prompt.includes("FINAL_SOURCE_FACT"))); assert.ok(prompts.every(prompt => !prompt.includes("never-shared")));
    assert.ok(new LocalMemory(f.store.directory).search(f.project.id, "featureMarker", "context").documents.length);
    const restarted = new RepositoryExplorer(f.store, async () => { throw Error("Unexpected inference after restart"); }, async () => true);
    await restarted.step(f.project); assert.equal((await restarted.get(f.project.id))?.status, "covered");
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});
test("engineering exploration cannot send denied source or run while foreground work is busy", async () => {
  const f = await fixture(); let calls = 0;
  try {
    const generate = async () => { calls++; return note; };
    await new RepositoryExplorer(f.store, generate, async () => false).step(f.project); assert.equal(calls, 0);
    await new RepositoryExplorer(f.store, generate, async () => true, () => true).step(f.project); assert.equal(calls, 0);
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});
test("new commits reuse unchanged segments and explore changed source", async () => {
  const f = await fixture(); let calls = 0;
  try {
    const explorer = new RepositoryExplorer(f.store, async () => { calls++; return note; }, async () => true);
    for (let index = 0; index < 4; index++) await explorer.step(f.project);
    await writeFile(path.join(f.project.path, "README.md"), "# Updated source fixture");
    await git(f.project.path, ["add", "."]); await git(f.project.path, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", "Updated documentation"]);
    await explorer.step(f.project); await explorer.step(f.project); assert.equal(calls, 4);
    assert.equal((await explorer.get(f.project.id))?.status, "covered");
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});
test("a run or readiness check cancels the in-flight background model request and holds new ones until it finishes", async () => {
  const f = await fixture();
  // A loopback model: the explorer may read source without any GitHub lookup.
  f.store.data.settings.codingConnection = { mode: "local", provider: "ollama", baseUrl: "http://127.0.0.1:11434" } as Settings["codingConnection"];
  let calls = 0, aborted = false, begin!: () => void; const begun = new Promise<void>(resolve => { begin = resolve; });
  // Like a CPU-only local model: the background request does not finish on its own in any useful time.
  const generate: TextGenerator = (_settings, _prompt, signal) => { calls++; begin(); return new Promise((_resolve, reject) => signal?.addEventListener("abort", () => { aborted = true; reject(signal.reason); }, { once: true })); };
  const intelligence = new ProjectIntelligence(f.store, generate, (async () => { throw new Error("offline"); }) as typeof fetch);
  try {
    const background = intelligence.explorer.step(f.project);
    await begun;
    const answer = await intelligence.whileForeground(async () => {
      assert.equal(aborted, true, "the background request is cancelled before the check starts");
      await background;
      await intelligence.explorer.step(f.project);
      assert.equal(calls, 1, "no new background request starts while the check runs");
      return "probe answered";
    });
    assert.equal(answer, "probe answered");
    assert.notEqual((await intelligence.explorer.get(f.project.id))?.status, "error", "a cancelled background request is not recorded as a failure");
  } finally { intelligence.stop(); await rm(f.directory, { recursive: true, force: true }); }
});
