import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fork } from "node:child_process";
import { once } from "node:events";
import { Store } from "../server/store";
import { Workflow } from "../server/workflow";
import { FixtureMemoryEngine, FixtureRepairEngine, FixtureReviewEngine } from "../server/engines";
import { candidateVerified } from "../server/verification";
import { readExecutionJournal, decideExecutionRecovery } from "../server/run-recovery";

async function terminate(directory: string, stage: string, status: string, restartPolicy = "rerun") {
  const config = path.join(directory, "config.json"); await writeFile(config, JSON.stringify({ directory, stage, status, restartPolicy }));
  const child = fork(path.resolve("tests/fixtures/workflow-termination.ts"), [config], { execArgv: ["--import", "tsx"], silent: true, windowsHide: true });
  let stderr = ""; child.stderr?.on("data", chunk => stderr += chunk);
  const exit = once(child, "exit"), timer = setTimeout(() => child.kill(), 30000);
  try { await Promise.race([once(child, "message"), exit.then(() => { throw Error("Child stopped early: " + stderr); })]); child.kill("SIGKILL"); await exit; }
  finally { clearTimeout(timer); if (child.exitCode === null && child.signalCode === null) child.kill(); }
}
for (const stage of ["prepare", "setup", "baseline", "context", "edit", "commit", "validate", "review"]) for (const status of ["running", "succeeded"]) {
  test(`process termination at ${stage}/${status} requires explicit recovery and fresh verification`, async t => {
    const directory = await mkdtemp(path.join(tmpdir(), "acl-recover-"));
    await terminate(directory, stage, status);
    const store = new Store(path.join(directory, "data")); await store.load();
    const engine = new FixtureRepairEngine(async run => { await writeFile(path.join(run.worktree, "sum.mjs"), "export const sum = (a,b) => a + b;\n"); return { code: 0, output: "Fixture resumed edit" }; });
    const workflow = new Workflow(store, new FixtureMemoryEngine(), engine, new FixtureReviewEngine());
    t.after(async () => { try { await workflow.shutdown(); await store.close(); } finally { await rm(directory, { recursive: true, force: true }); } });
    await workflow.recoverInterrupted(); const run = store.data.runs[0];
    assert.equal(run.status, "blocked"); assert.equal(workflow.busy(), false); assert.equal(run.reviewedSha, ""); assert.equal(run.checks.length, 0);
    assert.equal(run.executionRecovery?.decision, "available", run.executionRecovery?.reason);
    await workflow.action(run, "resume"); await workflow.activeTasks.get(run.id);
    assert.equal(run.status, "awaiting_memory", run.error); assert.equal(candidateVerified(run), true, run.error);
    assert.equal(run.reviewedSha, run.candidateSha); assert.equal(run.checks[0].commitSha, run.candidateSha);
  });
}
test("interrupted arbitrary setup and changed candidate refuse replay", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "acl-recover-"));
  await terminate(directory, "setup", "running", "manual");
  const store = new Store(path.join(directory, "data")); await store.load(); const workflow = new Workflow(store, new FixtureMemoryEngine());
  t.after(async () => { try { await workflow.shutdown(); await store.close(); } finally { await rm(directory, { recursive: true, force: true }); } });
  await workflow.recoverInterrupted(); const run = store.data.runs[0]; assert.equal(run.executionRecovery?.decision, "blocked");
  await assert.rejects(workflow.action(run, "resume"), /rerun policy/);
  const journal = await readExecutionJournal(workflow.ports.artifacts, run); assert.ok(journal);
  assert.equal(decideExecutionRecovery(run, journal, "c".repeat(64), []).decision, "blocked");
  await writeFile(path.join(run.worktree, "sum.mjs"), "user edits"); await workflow.recoverInterrupted();
  assert.equal(run.executionRecovery?.decision, "blocked"); assert.equal(await readFile(path.join(run.worktree, "sum.mjs"), "utf8"), "user edits");
});
