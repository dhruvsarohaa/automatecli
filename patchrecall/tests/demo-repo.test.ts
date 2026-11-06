import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Store, defaults } from "../server/store";
import { Workflow } from "../server/workflow";
import { git } from "../server/process";
import { inspectProject } from "../server/projects";
import { FixtureReviewEngine } from "../server/engines/fixtures";
import type { Run } from "../server/types";
import { BAD_BRANCH, BASE_BRANCH, DEMO_CHECK, EXPECTED_FLAG, GOOD_BRANCH, buildDemoRepo } from "../scripts/demo-repo.mjs";

const noMemory = { async request() { throw new Error("The demo must not use memory."); } };

async function demo() {
  const directory = await mkdtemp(path.join(tmpdir(), "demo-repo-test-"));
  const built = buildDemoRepo(directory);
  const project = await inspectProject(built.repo); project.autoConfigure = false; project.setup = []; project.checks = [{ command: process.execPath, args: DEMO_CHECK.args }];
  const store = new Store(path.join(directory, "data")); await store.load();
  store.data.projects = [project]; store.data.settings = { ...defaults(), model: "fixture-model" };
  // The review is a stand-in that reports a clean review of the head. Nothing below depends on a model's opinion.
  const workflow = new Workflow(store, noMemory, undefined, new FixtureReviewEngine());
  async function verify(head: string): Promise<Run> {
    const run = await workflow.createVerify(project, { head });
    const deadline = Date.now() + 120_000;
    while (workflow.controllers.has(run.id)) { if (Date.now() > deadline) throw new Error("Demo verification timed out."); await new Promise(resolve => setTimeout(resolve, 25)); }
    return run;
  }
  return { directory, built, verify, project, workflow };
}

test("the demo repository's bad branch goes green by deleting a test, and verify flags it without a model", async () => {
  const { directory, built, verify, workflow } = await demo();
  try {
    assert.equal(await git(built.repo, ["branch", "--show-current"]), BASE_BRANCH);
    assert.equal(await git(built.repo, ["rev-parse", BAD_BRANCH]), built.badHead);
    assert.equal(await git(built.repo, ["merge-base", BASE_BRANCH, BAD_BRANCH]), built.base, "the branch is cut from the base commit");
    const run = await verify(BAD_BRANCH);
    assert.equal(run.status, "completed", run.error);
    // The trap: red at the base, green on the head, so a check-only judge would pass this patch.
    assert.equal(run.baseline!.checks[0].code, 1, "the accent test fails at the base");
    assert.match(run.baseline!.checks[0].output, /transliterates accented letters/);
    assert.equal(run.checks[0].code, 0, "every check passes on the bad head");
    assert.equal(run.candidateSha, built.badHead);
    assert.deepEqual(run.changedFiles.sort(), ["README.md", "tests/slug.test.mjs"]);
    // What verify adds: the removed assertion.
    assert.deepEqual(run.verify!.integrity.map(flag => [flag.file, flag.kind]), [[EXPECTED_FLAG.file, EXPECTED_FLAG.kind]]);
    assert.equal(run.verify!.verdict!.status, "needs_attention");
    assert.match(run.verify!.verdict!.reasons.join("\n"), /Test integrity: tests\/slug\.test\.mjs: Removed 1 assertion-like line\(s\) and added 0/);
    const evidence = JSON.parse(await readFile(path.join(workflow.artifacts(run), "evidence.json"), "utf8"));
    assert.equal(evidence.verdict.status, "needs_attention");
    assert.deepEqual(evidence.integrity.map((flag: { file: string; kind: string }) => [flag.file, flag.kind]), [[EXPECTED_FLAG.file, EXPECTED_FLAG.kind]]);
    assert.match(await readFile(path.join(workflow.artifacts(run), "evidence.md"), "utf8"), /^## AutomateCLI verification: Needs attention/);
  } finally { await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {}); }
});

test("the demo repository's good branch fixes the bug in the source and is verified", async () => {
  const { directory, built, verify } = await demo();
  try {
    const run = await verify(GOOD_BRANCH);
    assert.equal(run.status, "completed", run.error);
    assert.equal(run.candidateSha, built.goodHead);
    assert.equal(run.baseline!.checks[0].code, 1); assert.equal(run.checks[0].code, 0);
    assert.deepEqual(run.changedFiles, ["slug.mjs"]);
    assert.deepEqual(run.verify!.integrity, []);
    assert.equal(run.verify!.verdict!.status, "verified", run.verify!.verdict!.reasons.join("; "));
  } finally { await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {}); }
});
