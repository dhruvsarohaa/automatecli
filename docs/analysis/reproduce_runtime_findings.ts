// Offline audit reproductions. All repositories/state are temporary. No live engines,
// API credentials, real application state, or remote repositories are used.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Store, defaults } from "../../patchrecall/server/store";
import { Workflow } from "../../patchrecall/server/workflow";
import { git, execute } from "../../patchrecall/server/process";
import { inspectProject, detectToolchain } from "../../patchrecall/server/projects";
import { parseReview } from "../../patchrecall/server/review";
import type { MemoryEngine } from "../../patchrecall/server/memory";
import type { Run } from "../../patchrecall/server/types";

async function fixture(mode = "clean", mutatingCheck = false) {
  const folder = await mkdtemp(path.join(os.tmpdir(), "automatecli-audit-"));
  const repository = path.join(folder, "repository"); await mkdir(repository);
  await git(repository, ["init", "-b", "main"]);
  await writeFile(path.join(repository, "sum.mjs"), "export const sum=(a,b)=>a-b;\n");
  const check = "import {sum} from './sum.mjs'; import {writeFileSync} from 'node:fs'; if(sum(2,3)!==5){console.error('sum.mjs:1: AssertionError: expected 5');process.exit(1)};" +
    (mutatingCheck ? "writeFileSync('sum.mjs','export const sum=(a,b)=>a*b;\\n'); console.log('Validated addition, then rewrote source');" : "console.log('passed');");
  await writeFile(path.join(repository, "check.mjs"), check);
  await git(repository, ["add", "."]);
  await git(repository, ["-c", "user.name=Audit Fixture", "-c", "user.email=audit@localhost", "commit", "-m", "Audit fixture"]);
  await git(repository, ["remote", "add", "origin", "https://github.com/example/audit-fixture.git"]);
  const project = await inspectProject(repository); project.autoConfigure = false;
  project.checks = [{ command: process.execPath, args: ["check.mjs"] }];
  const store = new Store(path.join(folder, "data")); await store.load();
  const adapter = path.resolve("../docs/analysis/audit_fixture_engine.mjs");
  store.data.projects = [project];
  store.data.settings = { ...defaults(), model: "audit-fixture", memoryModel: "fixture", embeddingModel: "fixture", rerankerModel: "fixture", maxAttempts: 1,
    aider: { command: process.execPath, args: [adapter, "aider", mode] }, greptile: { command: process.execPath, args: [adapter, "greptile", "clean"] } };
  const memory: MemoryEngine = { async request<T>(operation: string) { return (operation === "search" ? [] : { episodeId: "audit-fixture-episode", detail: "offline fixture" }) as T; } };
  const workflow = new Workflow(store, memory);
  return { folder, repository, project, store, workflow, memory };
}
async function settled(workflow: Workflow, run: Run) {
  const deadline = Date.now() + 30_000;
  while (workflow.controllers.has(run.id)) {
    if (Date.now() > deadline) throw new Error(`Audit workflow timed out: ${run.status}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

async function main() {
  const result: Record<string, unknown> = { external_requests: 0, real_application_state_modified: false };
  const f = await fixture("clean", true);
  const run = await f.workflow.create(f.project, "Repair the sum regression for this offline audit."); await settled(f.workflow, run);
  assert.equal(run.status, "awaiting_memory", JSON.stringify({ error: run.error, baseline: run.baseline?.checks, checks: run.checks })); assert.equal(run.checks[0].code, 0);
  const retest = await execute(f.project.checks[0], { cwd: run.worktree });
  assert.equal(retest.code, 1);
  result.candidate_validation_identity = { recordedStatus: run.status, recordedCheckExit: run.checks[0].code, sameCommandAgainstCommittedCandidateExit: retest.code, findingReproduced: true };

  // Observe the actual dispatch boundary; do not launch concurrent real tasks.
  let launches = 0; f.workflow.launch = () => { launches += 1; };
  const actions = await Promise.allSettled([f.workflow.action(run, "finish"), f.workflow.action(run, "finish")]);
  assert.equal(launches, 2);
  result.concurrent_finish_dispatch = { fulfilled: actions.filter(item => item.status === "fulfilled").length, launches, findingReproduced: true };

  const failed = await fixture("wrong");
  const failedRun = await failed.workflow.create(failed.project, "Repair sum but retain failed-attempt evidence."); await settled(failed.workflow, failedRun);
  assert.equal(failedRun.status, "blocked"); assert.ok(failedRun.diff.includes("failed candidate")); assert.deepEqual(failedRun.changedFiles, []);
  result.failed_attempt_file_provenance = { patchChangesSum: true, recordedChangedFiles: failedRun.changedFiles, findingReproduced: true };

  const entry = (await f.workflow.journal.entries())[0];
  entry.receipt.status = "pending"; entry.receipt.attempts = 8;
  await writeFile(path.join(f.workflow.journal.directory, `${entry.receipt.id}.json`), JSON.stringify(entry));
  run.status = "awaiting_memory"; run.memoryReceipts = []; await f.store.save();
  const recoveredStore = new Store(f.store.directory); await recoveredStore.load();
  const recovered = new Workflow(recoveredStore, f.memory); await recovered.journal.flush();
  assert.equal((await recovered.journal.summary()).pending, 1); assert.equal(recoveredStore.data.runs[0].memoryReceipts!.length, 0);
  result.paused_journal_reconciliation = { pendingJournalRecords: 1, restoredRunReceipts: 0, findingReproduced: true };
  await writeFile(path.join(recovered.journal.directory, "aaaaaaaa-aaaa-5aaa-aaaa-aaaaaaaaaaaa.json"), "{broken");
  let corruptBlockedFlush = false;
  try { await recovered.journal.flush(true); } catch { corruptBlockedFlush = true; }
  assert.ok(corruptBlockedFlush);
  result.corrupt_journal_file = { oneInvalidRecordBlocksFlush: true, findingReproduced: true };

  const folder = await mkdtemp(path.join(os.tmpdir(), "automatecli-detection-audit-"));
  const detection = await detectToolchain(folder, ["CMakeLists.txt", "tools/helper.py"]);
  assert.equal(detection.language, "Python");
  result.toolchain_precedence = { trackedFiles: ["CMakeLists.txt", "tools/helper.py"], detectedLanguage: detection.language, findingReproduced: true };
  result.review_parser_contract = {
    incompleteNestedStatusAccepted: parseReview('{"status":"completed","review":{"status":"failed","findings":[]}}').findings.length === 0,
    emptyPreferredArrayHidesOtherFindings: parseReview('{"findings":[],"comments":[{"body":"Real comment in alternate field"}]}').findings.length === 0,
    findingReproduced: true,
    note: "Synthetic protocol inputs; no claim that live Greptile emits these shapes."
  };
  await writeFile(path.resolve("../docs/analysis/runtime_reproduction_results.json"), JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify(result, null, 2));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
