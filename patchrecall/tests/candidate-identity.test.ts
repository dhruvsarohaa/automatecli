import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { candidateIdentity } from "../server/phase-execution";
import { git } from "../server/process";
import { Store, defaults } from "../server/store";
import { Workflow } from "../server/workflow";
import { FixtureMemoryEngine, FixtureRepairEngine, FixtureReviewEngine } from "../server/engines";
import { inspectProject } from "../server/projects";
import { candidateVerified } from "../server/verification";

async function fixture(t: any, retainUntilShutdown = false) {
  const directory = await mkdtemp(path.join(tmpdir(), "candidate-identity-"));
  if (!retainUntilShutdown) t.after(() => rm(directory, { recursive: true, force: true }));
  await git(directory, ["init", "-b", "main"]);
  await writeFile(path.join(directory, "a.ts"), "export const value = 1;\n");
  await git(directory, ["add", "."]);
  await git(directory, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", "Initial"]);
  const command = (args: string[]) => git(directory, args);
  return { directory, command, identity: () => candidateIdentity(directory, command) };
}

for (const flag of ["--assume-unchanged", "--skip-worktree"]) {
  test(`recovery identity detects actual tracked edits hidden by ${flag}`, async t => {
    const f = await fixture(t);
    await f.command(["update-index", flag, "a.ts"]);
    const before = await f.identity();
    await writeFile(path.join(f.directory, "a.ts"), "export const value = 2;\n");
    assert.equal(await f.command(["diff", "--name-only", "HEAD"]), "");
    assert.notEqual(await f.identity(), before);
  });
}

test("recovery rejects unqualified submodule source before accepting its index identity", async t => {
  const f = await fixture(t), head = await f.command(["rev-parse", "HEAD"]);
  await f.command(["update-index", "--add", "--cacheinfo", "160000", head, "dependency"]);
  await assert.rejects(f.identity(), /does not support submodule source/);
});

test("passing validation cannot hide a tracked source mutation behind an index flag", async t => {
  const f = await fixture(t, true);
  await writeFile(path.join(f.directory, "check.mjs"), "import assert from 'node:assert/strict'; import {execFileSync} from 'node:child_process'; import {writeFileSync} from 'node:fs'; const source = await import('./a.ts'); assert.equal(source.value,2); execFileSync('git',['update-index','--assume-unchanged','a.ts']); writeFileSync('a.ts','export const value = 3;\\n');\n");
  await f.command(["add", "."]); await f.command(["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", "Validation mutation fixture"]);
  const store = new Store(path.join(f.directory, "data")); await store.load();
  const project = await inspectProject(f.directory); project.autoConfigure = false; project.smartContext = false; project.contextPolicy = "public"; project.visibility = "public";
  project.setup = []; project.checks = [{ command: process.execPath, args: ["check.mjs"] }];
  store.data.projects = [project]; store.data.settings = { ...defaults(), model: "fixture-model", maxAttempts: 1, memoryPolicy: "local_only", memoryMode: "local", learning: { enabled: false } };
  const engine = new FixtureRepairEngine(async run => { await writeFile(path.join(run.worktree, "a.ts"), "export const value = 2;\n"); return { code: 0, output: "Fixture edit" }; });
  const workflow = new Workflow(store, new FixtureMemoryEngine(), engine, new FixtureReviewEngine());
  t.after(async () => { try { await workflow.shutdown(); await store.close(); } finally { await rm(f.directory, { recursive: true, force: true }); } });
  const run = await workflow.create(project, "Set value to 2 in a.ts"); await workflow.activeTasks.get(run.id);
  assert.equal(run.checks[0].code, 0);
  assert.equal(run.status, "blocked"); assert.match(run.error!, /Source changed during validation/);
  assert.equal(run.reviewedSha, ""); assert.equal(candidateVerified(run), false);
});
