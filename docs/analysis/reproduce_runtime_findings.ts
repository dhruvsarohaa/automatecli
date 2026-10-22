// Offline audit regression tests. All repositories/state are temporary.
// Tests the expected behavior for findings F02, F03, F05, F06, F07, F08, F10, F11, and F15.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, writeFile, readFile, readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Store, defaults, getDataRoot } from "../../patchrecall/server/store";
import { Workflow } from "../../patchrecall/server/workflow";
import { git, execute } from "../../patchrecall/server/process";
import { inspectProject, detectToolchain } from "../../patchrecall/server/projects";
import { parseReview } from "../../patchrecall/server/review";
import type { MemoryEngine } from "../../patchrecall/server/memory";
import type { Run } from "../../patchrecall/server/types";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adapter = path.resolve(__dirname, "audit_fixture_engine.mjs");

async function fixture(mode = "clean", mutatingCheck = false) {
  const folder = await mkdtemp(path.join(os.tmpdir(), "automatecli-audit-"));
  const repository = path.join(folder, "repository");
  await mkdir(repository);
  await git(repository, ["init", "-b", "main"]);
  await writeFile(path.join(repository, "sum.mjs"), "export const sum=(a,b)=>a-b;\n");
  const check =
    "import {sum} from './sum.mjs'; import {writeFileSync} from 'node:fs'; if(sum(2,3)!==5){console.error('sum.mjs:1: AssertionError: expected 5');process.exit(1)};" +
    (mutatingCheck
      ? "writeFileSync('sum.mjs','export const sum=(a,b)=>a*b;\\n'); console.log('Validated addition, then rewrote source');"
      : "console.log('passed');");
  await writeFile(path.join(repository, "check.mjs"), check);
  await git(repository, ["add", "."]);
  await git(repository, [
    "-c",
    "user.name=Audit Fixture",
    "-c",
    "user.email=audit@localhost",
    "commit",
    "-m",
    "Audit fixture",
  ]);
  await git(repository, ["remote", "add", "origin", "https://github.com/example/audit-fixture.git"]);
  const project = await inspectProject(repository);
  project.autoConfigure = false;
  project.checks = [{ command: process.execPath, args: ["check.mjs"] }];
  const store = new Store(path.join(folder, "data"));
  await store.load();
  store.data.projects = [project];
  store.data.settings = {
    ...defaults(),
    model: "audit-fixture",
    memoryModel: "fixture",
    embeddingModel: "fixture",
    rerankerModel: "fixture",
    maxAttempts: 1,
    aider: { command: process.execPath, args: [adapter, "aider", mode] },
    greptile: { command: process.execPath, args: [adapter, "greptile", "clean"] },
  };
  const memory: MemoryEngine = {
    async request<T>(operation: string) {
      return (operation === "search"
        ? []
        : { episodeId: "audit-fixture-episode", detail: "offline fixture" }) as T;
    },
  };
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

test("F02: candidate validation must bind checks to frozen candidate and prevent committing unvalidated/failing code", async () => {
  const f = await fixture("clean", true);
  const run = await f.workflow.create(f.project, "Repair the sum regression for this offline audit.");
  await settled(f.workflow, run);

  // The check mutated sum.mjs after validating addition.
  // The workflow must detect that candidate source was mutated during checks,
  // reject the candidate, and block the run from reaching awaiting_memory.
  assert.notEqual(
    run.status,
    "awaiting_memory",
    "Run must not reach awaiting_memory if checks mutated the candidate"
  );
  assert.equal(
    run.status,
    "blocked",
    "Run must be blocked when checks mutate candidate source"
  );
  assert.match(
    run.error || "",
    /Validation checks modified|candidate/i,
    "Run error must explain that validation checks modified the candidate tree"
  );
});

test("F03: action dispatch must reserve execution slot and dispatch exactly once under concurrent calls", async () => {
  const f = await fixture("clean", false);
  const run = await f.workflow.create(f.project, "Repair sum for concurrency test.");
  await settled(f.workflow, run);

  let launches = 0;
  f.workflow.launch = () => {
    launches += 1;
  };
  const actions = await Promise.allSettled([
    f.workflow.action(run, "finish"),
    f.workflow.action(run, "finish"),
  ]);

  assert.equal(
    launches,
    1,
    `Concurrent action calls must dispatch exactly one launch, but dispatched ${launches}`
  );
  assert.equal(
    actions.filter(item => item.status === "rejected").length,
    1,
    "Concurrent duplicate action call must be rejected"
  );
});

test("F03: repeated finish calls must be idempotent and not throw", async () => {
  const f = await fixture("clean", false);
  const run = await f.workflow.create(f.project, "Repair sum for idempotent finish test.");
  await settled(f.workflow, run);

  await f.workflow.action(run, "finish");
  await settled(f.workflow, run);
  assert.equal(run.status, "completed");

  // Calling finish again on a completed run must not throw and must leave run completed
  await assert.doesNotReject(async () => {
    await f.workflow.action(run, "finish");
  });
  assert.equal(run.status, "completed");
});

test("F05: validate journal records individually and quarantine bad ones", async () => {
  const f = await fixture("clean", false);
  const run = await f.workflow.create(f.project, "Repair sum for corrupt journal test.");
  await settled(f.workflow, run);

  // Write a corrupt JSON file in journal directory
  const corruptFile = "aaaaaaaa-aaaa-5aaa-aaaa-aaaaaaaaaaaa.json";
  await writeFile(path.join(f.workflow.journal.directory, corruptFile), "{broken-json");

  // Write an invalid-schema JSON file in journal directory
  const invalidSchemaFile = "bbbbbbbb-bbbb-5bbb-abbb-bbbbbbbbbbbb.json";
  await writeFile(path.join(f.workflow.journal.directory, invalidSchemaFile), JSON.stringify({ broken: true }));

  // Flushing valid pending records should isolate and quarantine bad ones
  let flushError: Error | null = null;
  let summary: { saved: number; pending: number } | null = null;
  try {
    summary = await f.workflow.journal.flush(true);
  } catch (error) {
    flushError = error as Error;
  }

  assert.equal(
    flushError,
    null,
    `flush() should quarantine corrupt files rather than throwing: ${flushError?.message}`
  );
  assert.ok(summary !== null, "flush() should return summary despite corrupt file");

  // Verify that bad records were quarantined out of the journal directory
  assert.ok(
    existsSync(path.join(f.workflow.journal.quarantineDirectory, corruptFile)),
    "Corrupt JSON file must be moved to quarantine"
  );
  assert.ok(
    existsSync(path.join(f.workflow.journal.quarantineDirectory, invalidSchemaFile)),
    "Invalid schema JSON file must be moved to quarantine"
  );
  assert.ok(
    !existsSync(path.join(f.workflow.journal.directory, corruptFile)),
    "Corrupt file must no longer be in journal directory"
  );
  assert.ok(
    !existsSync(path.join(f.workflow.journal.directory, invalidSchemaFile)),
    "Invalid schema file must no longer be in journal directory"
  );
  assert.ok(
    existsSync(path.join(f.workflow.journal.quarantineDirectory, `${corruptFile}.recovery.json`)),
    "Quarantine recovery evidence must be recorded"
  );
});

test("F06: startup must reconcile valid journal records into run memoryReceipts even when paused or not due", async () => {
  const f = await fixture("clean", false);
  const run = await f.workflow.create(f.project, "Repair sum for reconciliation test.");
  await settled(f.workflow, run);

  const entry = (await f.workflow.journal.entries())[0];
  entry.receipt.status = "pending";
  entry.receipt.attempts = 8; // paused
  await writeFile(path.join(f.workflow.journal.directory, `${entry.receipt.id}.json`), JSON.stringify(entry));

  run.status = "awaiting_memory";
  run.memoryReceipts = [];
  await f.store.save();

  const recoveredStore = new Store(f.store.directory);
  await recoveredStore.load();
  const recovered = new Workflow(recoveredStore, f.memory);
  await recovered.recoverInterrupted();

  assert.equal(
    recoveredStore.data.runs[0].memoryReceipts?.length,
    1,
    "Recovered run must have its memoryReceipt reconciled from journal file on startup"
  );
  assert.equal(
    recoveredStore.data.runs[0].memoryReceipts?.[0]?.id,
    entry.receipt.id,
    "Reconciled receipt ID must match journal record"
  );

  // Test orphan journal record preservation
  const orphanEntry = structuredClone(entry);
  orphanEntry.runId = "non-existent-run-id";
  orphanEntry.receipt.id = "cccccccc-cccc-5ccc-accc-cccccccccccc";
  await writeFile(path.join(f.workflow.journal.directory, `${orphanEntry.receipt.id}.json`), JSON.stringify(orphanEntry));

  const summary = await recovered.journal.summary();
  const orphan = summary.records.find(r => r.id === orphanEntry.receipt.id);
  assert.ok(orphan, "Orphan journal record must be preserved");
  assert.equal(orphan?.orphan, true, "Orphan record must be visibly flagged");
});

test("F07: failed attempts must record accurate changedFiles and snapshot ID", async () => {
  const failed = await fixture("wrong");
  const failedRun = await failed.workflow.create(failed.project, "Repair sum but retain failed-attempt evidence.");
  await settled(failed.workflow, failedRun);

  assert.equal(failedRun.status, "blocked");
  assert.ok(failedRun.diff.includes("failed candidate"));
  assert.deepEqual(
    failedRun.changedFiles,
    ["sum.mjs"],
    `Failed attempt with modified files must record changedFiles, but got ${JSON.stringify(failedRun.changedFiles)}`
  );
  assert.ok(failedRun.snapshotId, "Failed attempt must record a snapshotId");
  assert.match(failedRun.snapshotId, /^[a-f\d]{32,64}$/, "snapshotId must be a valid hex digest");

  // Verify snapshot artifact
  const snapshotPath = path.join(failed.workflow.artifacts(failedRun), `snapshot-${failedRun.attempt}.json`);
  assert.ok(existsSync(snapshotPath), "Snapshot artifact file must exist");
  const artifact = JSON.parse(await readFile(snapshotPath, "utf8"));
  assert.equal(artifact.snapshotId, failedRun.snapshotId, "Snapshot artifact ID must match run snapshotId");
  assert.deepEqual(artifact.changedFiles, ["sum.mjs"], "Snapshot artifact changedFiles must match run changedFiles");
});

test("F08, F15: single-writer lock serializes concurrent saves across store instances", async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), "automatecli-lock-test-"));
  const storeA = new Store(folder);
  const storeB = new Store(folder);
  await storeA.load();
  await storeB.load();

  storeA.data.settings.model = "model-from-a";
  storeB.data.settings.model = "model-from-b";

  // Concurrent saves across different Store instances on the same directory
  await Promise.all([storeA.save(), storeB.save()]);

  // state.json must be valid JSON and readable
  const finalStore = new Store(folder);
  await finalStore.load();
  assert.ok(
    ["model-from-a", "model-from-b"].includes(finalStore.data.settings.model),
    "Concurrent saves must result in valid serialized state without corruption"
  );
  assert.ok(
    !existsSync(storeA.lockFile),
    "Lockfile must be released after saves complete"
  );
});

test("F08, F15: stale lock with dead PID is cleared automatically", async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), "automatecli-stale-lock-"));
  const store = new Store(folder);
  await mkdir(folder, { recursive: true });

  // Write a stale lock with an inactive PID
  await writeFile(store.lockFile, JSON.stringify({ pid: 99999999, time: Date.now() - 60_000 }));

  // Loading and saving should clear the stale lock and succeed
  await store.load();
  store.data.settings.model = "recovered-from-stale-lock";
  await store.save();

  assert.equal(store.data.settings.model, "recovered-from-stale-lock");
  assert.ok(!existsSync(store.lockFile), "Lockfile must be released");
});

test("F08: state mutations create atomic backups in backups/ and restore from corruption", async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), "automatecli-backup-test-"));
  const store = new Store(folder);
  await store.load();
  store.data.settings.model = "initial-model-v1";
  await store.save();

  store.data.settings.model = "updated-model-v2";
  await store.save();

  const backups = await store.listBackups();
  assert.ok(backups.length >= 1, "At least one backup must exist after mutations");

  // Corrupt state.json
  await writeFile(path.join(folder, "state.json"), "{corrupt-state-file");

  // Loading should quarantine corrupt file and restore from backup
  const recoveryStore = new Store(folder);
  await recoveryStore.load();

  assert.ok(
    recoveryStore.data.settings.model === "updated-model-v2" || recoveryStore.data.settings.model === "initial-model-v1",
    "Store must restore valid state from backup when state.json is corrupt"
  );

  // Quarantine file must exist
  const files = await readdir(folder);
  assert.ok(
    files.some(f => f.startsWith("state.corrupt-")),
    "Corrupt state file must be quarantined"
  );
});

test("F15: PATCHRECALL_DATA_DIR timing resolves dynamically when env is configured", () => {
  const customDir = path.resolve(os.tmpdir(), "patchrecall-custom-env-test");
  const previousEnv = process.env.PATCHRECALL_DATA_DIR;
  try {
    process.env.PATCHRECALL_DATA_DIR = customDir;
    const store = new Store();
    assert.equal(
      store.directory,
      customDir,
      "Store must use PATCHRECALL_DATA_DIR even when configured after initial module import"
    );
    assert.equal(
      getDataRoot(),
      customDir,
      "getDataRoot must return PATCHRECALL_DATA_DIR dynamically"
    );
  } finally {
    if (previousEnv === undefined) delete process.env.PATCHRECALL_DATA_DIR;
    else process.env.PATCHRECALL_DATA_DIR = previousEnv;
  }
});

test("F10: toolchain detection must prioritize explicit root manifests over incidental helper scripts", async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), "automatecli-detection-audit-"));
  const detection = await detectToolchain(folder, ["CMakeLists.txt", "tools/helper.py"]);

  assert.equal(
    detection.language,
    "C/C++",
    `Repository with CMakeLists.txt must be detected as C/C++, but was detected as ${detection.language}`
  );
});

test("F11: review parser must reject nested failed status and must not drop comments when findings array is empty", () => {
  // Finding 1: completed outer status with failed inner review status must be rejected
  assert.throws(
    () => parseReview('{"status":"completed","review":{"status":"failed","findings":[]}}'),
    /failed/i,
    "parseReview must reject payload with nested failed review status"
  );

  // Finding 2: empty findings array must not hide comments
  const result = parseReview('{"findings":[],"comments":[{"body":"Real comment in alternate field"}]}');
  assert.equal(
    result.findings.length,
    1,
    `parseReview must extract comments when findings array is empty, but got ${result.findings.length}`
  );
});
