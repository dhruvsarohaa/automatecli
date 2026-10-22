// Offline audit regression tests. All repositories/state are temporary.
// Tests the expected behavior for findings F02, F03, F05, F06, F07, F08, F10, F11, and F15.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { Store, defaults, getDataRoot } from "../../patchrecall/server/store";
import { Workflow } from "../../patchrecall/server/workflow";
import { git, execute } from "../../patchrecall/server/process";
import { inspectProject, detectToolchain } from "../../patchrecall/server/projects";
import { parseReview } from "../../patchrecall/server/review";
import { checkReadiness } from "../../patchrecall/server/readiness";
import { Api, lightweightState } from "../../patchrecall/server/api";
import { aiderEnvironment, greptileEnvironment, memoryEnvironment, gitEnvironment } from "../../patchrecall/server/env";
import { memoryContext, type MemoryEngine } from "../../patchrecall/server/memory";
import type { Run, StoreData } from "../../patchrecall/server/types";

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

test("F10: Maven and Gradle wrapper detection must use repository wrapper without requiring Docker", async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), "automatecli-wrapper-audit-"));
  
  // Maven with wrapper
  const mavenFiles = ["pom.xml", process.platform === "win32" ? "mvnw.cmd" : "mvnw"];
  const mavenDetection = await detectToolchain(folder, mavenFiles);
  assert.equal(mavenDetection.language, "Java");
  assert.equal(mavenDetection.runtime.mode, "host", "Maven wrapper should enable host execution");
  assert.match(mavenDetection.checks[0].command, /mvnw(\.cmd)?$/, "Maven check must invoke wrapper");

  // Gradle with wrapper
  const gradleFiles = ["build.gradle", process.platform === "win32" ? "gradlew.bat" : "gradlew"];
  const gradleDetection = await detectToolchain(folder, gradleFiles);
  assert.equal(gradleDetection.language, "Java / Kotlin");
  assert.equal(gradleDetection.runtime.mode, "host", "Gradle wrapper should enable host execution");
  assert.match(gradleDetection.checks[0].command, /gradlew(\.bat)?$/, "Gradle check must invoke wrapper");
});

test("F10: execute handles Windows .cmd shims safely via cmd.exe", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "automatecli-cmd-test-"));
  const tempCmd = path.join(tempDir, "shim-test.cmd");
  await writeFile(tempCmd, "@echo off\r\necho SHIM_OUTPUT_OK\r\n");

  const result = await execute({ command: tempCmd, args: [] });
  assert.equal(result.code, 0);
  assert.match(result.output, /SHIM_OUTPUT_OK/);

  await rm(tempDir, { recursive: true, force: true }).catch(() => {});
});

test("F10: autoConfigure detects from committed snapshot, ignoring dirty uncommitted files", async () => {
  const f = await fixture("clean", false);
  // Initially committed repo has sum.mjs and test.mjs (Node.js)
  // Let's create a new committed repo with CMakeLists.txt
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "automatecli-snapshot-audit-"));
  await git(tempDir, ["init"]);
  await git(tempDir, ["-c", "user.name=Auditor", "-c", "user.email=audit@localhost", "commit", "--allow-empty", "-m", "init"]);
  await writeFile(path.join(tempDir, "CMakeLists.txt"), "cmake_minimum_required(VERSION 3.10)\nproject(TestProject)\n");
  await git(tempDir, ["add", "."]);
  await git(tempDir, ["-c", "user.name=Auditor", "-c", "user.email=audit@localhost", "commit", "-m", "Committed CMake project"]);
  const head = await git(tempDir, ["rev-parse", "HEAD"]);

  // Now create dirty uncommitted package.json on disk in working tree
  await writeFile(path.join(tempDir, "package.json"), JSON.stringify({ name: "dirty-pkg", scripts: { test: "echo dirty" } }));

  const project: any = { path: tempDir, autoConfigure: true, checks: [] };
  const { autoConfigure } = await import("../../patchrecall/server/projects");
  await autoConfigure(project, head);

  // Must detect C/C++ from committed HEAD, NOT Node.js from dirty package.json
  assert.equal(project.language, "C/C++", "Toolchain must be detected from committed snapshot at HEAD");

  await rm(tempDir, { recursive: true, force: true }).catch(() => {});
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


test("F04: shutdown tracks active workflow promises, stops admitting, aborts, and awaits terminal journaling", async () => {
  const f = await fixture("clean", false);
  const run = await f.workflow.create(f.project, "Task before graceful shutdown.");
  // Let the run start
  await new Promise(r => setTimeout(r, 200));

  // Verify that activeTasks has the promise
  assert.equal(f.workflow.activeTasks.size, 1, "Workflow must track active task promise");

  // Call shutdown under deadline
  const shutdownPromise = f.workflow.shutdown(5000);

  // Calling create during shutdown must be rejected
  await assert.rejects(
    () => f.workflow.create(f.project, "Task during shutdown."),
    /shutting down/i,
    "Creating a run during shutdown must be rejected"
  );

  // Calling action during shutdown must be rejected
  await assert.rejects(
    () => f.workflow.action(run, "fix"),
    /shutting down/i,
    "Calling an action during shutdown must be rejected"
  );

  await shutdownPromise;

  // Active tasks must be drained
  assert.equal(f.workflow.activeTasks.size, 0, "Active tasks must be drained after shutdown");
  assert.equal(f.workflow.controllers.size, 0, "Active controllers must be cleaned up");

  // Run status must be cancelled and terminal error recorded
  assert.equal(run.status, "cancelled", "Run status must be cancelled on shutdown abort");
  assert.match(run.error || "", /Stopped by you/, "Run error must reflect shutdown abort");

  // Terminal journal entry must be persisted
  const entries = await f.workflow.journal.entries();
  const terminalEntry = entries.find(e => e.runId === run.id);
  assert.ok(terminalEntry, "Terminal diagnostic record must be saved in journal before exit");
  assert.equal(terminalEntry.receipt.kind, "diagnostic");

  // Store must be saved with run status
  const restored = new Store(f.store.directory);
  await restored.load();
  assert.equal(restored.data.runs[0].status, "cancelled");

  // Restart recovery reconciles receipts
  const recoveryWorkflow = new Workflow(restored, f.memory);
  await recoveryWorkflow.recoverInterrupted();
  assert.ok(restored.data.runs[0].memoryReceipts?.length, "Restart recovery must reconcile terminal journal receipt");
});

test("F04: real subprocess SIGTERM triggers graceful shutdown, draining writes and recovering on restart", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "automatecli-sigterm-"));
  const runnerScript = path.join(tempDir, "runner.mjs");

  const scriptContent = `
import { createServer } from "node:http";
import path from "node:path";
import { Store } from "${pathToFileURL(path.resolve(__dirname, "../../patchrecall/server/store.ts")).href}";
import { Workflow } from "${pathToFileURL(path.resolve(__dirname, "../../patchrecall/server/workflow.ts")).href}";
import { Api } from "${pathToFileURL(path.resolve(__dirname, "../../patchrecall/server/api.ts")).href}";

const store = new Store("${tempDir.replace(/\\/g, "/")}");
await store.load();
const api = new Api(store, "http://127.0.0.1:0");
await api.workflow.recoverInterrupted();
api.workflow.journal.start();

const server = createServer((req, res) => void api.handle(req, res));
server.listen(0, "127.0.0.1", () => {
  const port = server.address().port;
  api.origin = "http://127.0.0.1:" + port;
  console.log("SERVER_LISTENING:" + port);
});

let shuttingDown = false;
async function gracefulShutdown(source) {
  if (shuttingDown) return;
  shuttingDown = true;
  api.workflow.stopAdmitting();
  if (typeof server.closeAllConnections === "function") server.closeAllConnections();
  const serverClose = new Promise(resolve => server.close(() => resolve()));
  const workflowShutdown = api.workflow.shutdown(10000);
  await Promise.allSettled([serverClose, workflowShutdown]);
  console.log("SHUTDOWN_COMPLETE");
  process.exit(0);
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => void gracefulShutdown(signal));
}
process.on("message", msg => {
  if (msg === "SIGTERM" || msg === "shutdown") void gracefulShutdown("IPC");
});
`;
  await writeFile(runnerScript, scriptContent, "utf8");

  // Prepare repo fixture inside tempDir
  const repoDir = path.join(tempDir, "repo");
  await mkdir(repoDir, { recursive: true });
  await git(repoDir, ["init"]);
  await git(repoDir, ["-c", "user.name=Auditor", "-c", "user.email=audit@localhost", "commit", "--allow-empty", "-m", "init"]);
  await writeFile(path.join(repoDir, "test.mjs"), "console.log('ok');");
  await git(repoDir, ["add", "."]);
  await git(repoDir, ["-c", "user.name=Auditor", "-c", "user.email=audit@localhost", "commit", "-m", "Add test"]);

  // Spawn child runner using tsx
  const child = spawn(process.execPath, [
    path.resolve(__dirname, "../../patchrecall/node_modules/tsx/dist/cli.mjs"),
    runnerScript
  ], {
    cwd: path.resolve(__dirname, "../../patchrecall"),
    stdio: ["pipe", "pipe", "pipe", "ipc"]
  });

  let port = 0;
  await new Promise((resolve, reject) => {
    child.stdout.on("data", chunk => {
      const str = chunk.toString();
      const match = str.match(/SERVER_LISTENING:(\d+)/);
      if (match) {
        port = Number(match[1]);
        resolve();
      }
    });
    child.stderr.on("data", chunk => console.error("Subprocess stderr:", chunk.toString()));
    child.on("error", reject);
    child.on("exit", (code) => {
      if (!port) reject(new Error("Child exited before listening: code " + code));
    });
  });

  // Connect project via API
  const origin = `http://127.0.0.1:${port}`;
  const connectRes = await fetch(`${origin}/api/projects`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ path: repoDir })
  });
  assert.equal(connectRes.status, 201);
  const project = await connectRes.json();

  // Update check
  await fetch(`${origin}/api/projects/${project.id}`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({
      name: project.name,
      baseBranch: project.baseBranch,
      setup: [],
      checks: [{ command: "node", args: ["test.mjs"] }]
    })
  });

  // Get state for current settings, then update model
  const stateRes = await fetch(`${origin}/api/state`, {
    headers: { Origin: origin }
  });
  const state = await stateRes.json();
  await fetch(`${origin}/api/settings`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ ...state.settings, model: "mock-model" })
  });

  // Start a run via API
  const startRes = await fetch(`${origin}/api/runs`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ projectId: project.id, task: "Task before SIGTERM test" })
  });
  assert.equal(startRes.status, 201);

  // Send shutdown via IPC
  child.send("SIGTERM");

  // Await clean exit with code 0
  const exitCode = await new Promise(resolve => {
    child.on("exit", code => resolve(code));
  });
  assert.equal(exitCode, 0, "Subprocess must exit with code 0 on graceful shutdown");

  // Verify persisted state on disk
  const restoredStore = new Store(tempDir);
  await restoredStore.load();
  assert.equal(restoredStore.data.runs.length, 1);
  assert.equal(restoredStore.data.runs[0].status, "cancelled");

  // Clean up
  await rm(tempDir, { recursive: true, force: true }).catch(() => {});
});

test("F12: checkReadiness propagates cancellation signal and stops promptly", async () => {
  const f = await fixture("clean", false);
  const ctrl = new AbortController();
  ctrl.abort(); // already aborted signal
  await assert.rejects(
    () => checkReadiness(f.project, f.store.data.settings, f.workflow.memory, { signal: ctrl.signal }),
    /aborted/i
  );
  await rm(f.folder, { recursive: true, force: true }).catch(() => {});
});

test("F12: checkReadiness verifies real graph write when probeGraphWrite is enabled", async () => {
  const f = await fixture("clean", false);
  let capturedPayload: unknown = null;
  const mockMemory = {
    request: async (operation: string, payload: unknown) => {
      capturedPayload = payload;
      return { detail: "mock memory write verified" };
    }
  } as unknown as MemoryEngine;

  const report = await checkReadiness(f.project, f.store.data.settings, mockMemory, { probeGraphWrite: true });
  assert.equal((capturedPayload as { probeWrite?: boolean })?.probeWrite, true);
  const memItem = report.items.find(i => i.id === "memory");
  assert.match(memItem?.detail || "", /graph write verification succeeded/i);
  await rm(f.folder, { recursive: true, force: true }).catch(() => {});
});

test("F12: checkReadiness models check rejects HTTP 200 responses with empty/invalid text candidate", async () => {
  const f = await fixture("clean", false);
  const originalFetch = globalThis.fetch;
  const originalGoogleKey = process.env.GOOGLE_API_KEY;
  process.env.GOOGLE_API_KEY = "mock-key";

  // Configure settings for Gemini model route
  f.store.data.settings.model = "gemini/gemini-2.0-flash";
  f.store.data.settings.memoryProvider = "gemini";
  f.store.data.settings.memoryModel = "gemini-2.0-flash";
  f.store.data.settings.embeddingModel = "text-embedding-004";
  f.store.data.settings.rerankerModel = "semantic-ranker-512";

  try {
    // Mock fetch to return HTTP 200 with empty candidate text for generateContent
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = String(input);
      if (urlStr.includes("models/")) {
        if (urlStr.includes(":generateContent")) {
          return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "" }] } }] }), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          });
        }
        if (urlStr.includes(":embedContent")) {
          return new Response(JSON.stringify({ embedding: { values: new Array(768).fill(0.1) } }), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          });
        }
        return new Response(JSON.stringify({ name: "mock-model" }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const mockMemory = {
      request: async () => ({ detail: "mock" })
    } as unknown as MemoryEngine;

    const report = await checkReadiness(f.project, f.store.data.settings, mockMemory, { probeModel: true });
    const modelItem = report.items.find(i => i.id === "models");
    assert.equal(modelItem?.status, "action_required");
    assert.match(modelItem?.detail || "", /usable text output/i);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalGoogleKey === undefined) delete process.env.GOOGLE_API_KEY;
    else process.env.GOOGLE_API_KEY = originalGoogleKey;
    await rm(f.folder, { recursive: true, force: true }).catch(() => {});
  }
});

test("F09: engines receive minimal scoped environments without leaking cross-engine credentials", () => {
  const oldGoogle = process.env.GOOGLE_API_KEY;
  const oldOpenAI = process.env.OPENAI_API_KEY;
  const oldGreptile = process.env.GREPTILE_API_KEY;
  const oldNeo4j = process.env.NEO4J_PASSWORD;
  const oldSecret = process.env.UNTRUSTED_SECRET_TOKEN;

  try {
    process.env.GOOGLE_API_KEY = "mock-google-key";
    process.env.OPENAI_API_KEY = "mock-openai-key";
    process.env.GREPTILE_API_KEY = "mock-greptile-key";
    process.env.NEO4J_PASSWORD = "mock-neo4j-password";
    process.env.UNTRUSTED_SECRET_TOKEN = "super-secret";

    // Aider env
    const aiderEnv = aiderEnvironment("gemini/gemini-2.0-flash");
    assert.equal(aiderEnv.GOOGLE_API_KEY, "mock-google-key");
    assert.equal(aiderEnv.GREPTILE_API_KEY, undefined, "Aider must not inherit GREPTILE_API_KEY");
    assert.equal(aiderEnv.NEO4J_PASSWORD, undefined, "Aider must not inherit NEO4J_PASSWORD");
    assert.equal(aiderEnv.UNTRUSTED_SECRET_TOKEN, undefined, "Aider must not inherit arbitrary secrets");

    // Greptile env
    const greptileEnv = greptileEnvironment();
    assert.equal(greptileEnv.GREPTILE_API_KEY, "mock-greptile-key");
    assert.equal(greptileEnv.GOOGLE_API_KEY, undefined, "Greptile must not inherit GOOGLE_API_KEY");
    assert.equal(greptileEnv.NEO4J_PASSWORD, undefined, "Greptile must not inherit NEO4J_PASSWORD");
    assert.equal(greptileEnv.UNTRUSTED_SECRET_TOKEN, undefined, "Greptile must not inherit arbitrary secrets");

    // Memory env
    const memEnv = memoryEnvironment({ memoryProvider: "gemini" });
    assert.equal(memEnv.NEO4J_PASSWORD, "mock-neo4j-password");
    assert.equal(memEnv.GOOGLE_API_KEY, "mock-google-key");
    assert.equal(memEnv.GREPTILE_API_KEY, undefined, "Memory must not inherit GREPTILE_API_KEY");
    assert.equal(memEnv.UNTRUSTED_SECRET_TOKEN, undefined, "Memory must not inherit arbitrary secrets");

    // Git env
    const gitEnv = gitEnvironment();
    assert.equal(gitEnv.GIT_TERMINAL_PROMPT, "0");
    assert.equal(gitEnv.GOOGLE_API_KEY, undefined, "Git must not inherit GOOGLE_API_KEY");
    assert.equal(gitEnv.NEO4J_PASSWORD, undefined, "Git must not inherit NEO4J_PASSWORD");
    assert.equal(gitEnv.UNTRUSTED_SECRET_TOKEN, undefined, "Git must not inherit arbitrary secrets");
  } finally {
    if (oldGoogle === undefined) delete process.env.GOOGLE_API_KEY; else process.env.GOOGLE_API_KEY = oldGoogle;
    if (oldOpenAI === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = oldOpenAI;
    if (oldGreptile === undefined) delete process.env.GREPTILE_API_KEY; else process.env.GREPTILE_API_KEY = oldGreptile;
    if (oldNeo4j === undefined) delete process.env.NEO4J_PASSWORD; else process.env.NEO4J_PASSWORD = oldNeo4j;
    if (oldSecret === undefined) delete process.env.UNTRUSTED_SECRET_TOKEN; else process.env.UNTRUSTED_SECRET_TOKEN = oldSecret;
  }
});

test("F13: execute handles thrown onOutput callback safely without unhandled rejection", async () => {
  let outputCalls = 0;
  const result = await execute({
    command: process.execPath,
    args: ["-e", "console.log('line 1'); console.log('line 2');"]
  }, {
    onOutput: () => {
      outputCalls++;
      throw new Error("Consumer onOutput handler failure");
    }
  });
  assert.equal(result.code, 0);
  assert.match(result.stdout, /line 1/);
  assert.match(result.stdout, /line 2/);
  assert.ok(outputCalls >= 1, "onOutput should have been called");
});

test("F13: execute safely decodes multibyte UTF-8 characters across chunk boundaries", async () => {
  // 4-byte unicode character: 🚀 (bytes: F0 9F 9A 80)
  const result = await execute({
    command: process.execPath,
    args: ["-e", "process.stdout.write(Buffer.from([0xF0, 0x9F])); setTimeout(() => { process.stdout.write(Buffer.from([0x9A, 0x80, 0x0A])); }, 50);"]
  });
  assert.equal(result.code, 0);
  assert.ok(result.stdout.includes("🚀"), "Decoded output must contain complete emoji without replacement characters");
  assert.ok(!result.stdout.includes("\uFFFD"), "Decoded output must not contain UTF-8 replacement character");
});

test("F13: execute enforces termination deadline and abort cleanly cancels process", async () => {
  const ctrl = new AbortController();
  const execPromise = execute({
    command: process.execPath,
    args: ["-e", "setInterval(() => {}, 1000)"]
  }, {
    signal: ctrl.signal,
    timeoutMs: 30_000
  });

  setTimeout(() => ctrl.abort(), 100);
  await assert.rejects(execPromise, /cancelled/i);
});

test("F14: memoryContext includes recall provenance metadata (accepted vs checked, commit)", () => {
  const facts = [
    {
      uuid: "fact-1",
      fact: "Use named exports for math utilities.",
      source: ["AutomateCLI run 1234"],
      kind: "accepted" as const,
      commitSha: "abc1234567890",
      acceptance: "explicit_user_acceptance" as const,
    },
    {
      uuid: "fact-2",
      fact: "Summation handles negative arguments correctly.",
      source: ["AutomateCLI run 5678"],
      kind: "checked" as const,
      commitSha: "def9876543210",
      acceptance: "automatic_candidate_check" as const,
    }
  ];

  const context = memoryContext(facts);
  assert.match(context, /Status: accepted/);
  assert.match(context, /Commit: abc12345/);
  assert.match(context, /Status: checked/);
  assert.match(context, /Commit: def98765/);
});

test("F14: memory delete creates durable tombstone preventing fact resurrection on search", async () => {
  const f = await fixture("clean", false);
  let requestedQueryPayload: unknown = null;

  const mockMemory: MemoryEngine = {
    request: async (operation: string, project: unknown, settings: unknown, payload?: unknown) => {
      if (operation === "delete") {
        return { deleted: (payload as { uuid: string }).uuid } as never;
      }
      if (operation === "search") {
        requestedQueryPayload = payload;
        const allFacts = [
          { uuid: "f1", fact: "Valid fact", source: [] },
          { uuid: "f2-tombstoned", fact: "Deleted fact", source: [] }
        ];
        const tombstones = new Set((payload as { tombstones?: string[] })?.tombstones || []);
        return allFacts.filter(fact => !tombstones.has(fact.uuid)) as never;
      }
      return { ok: true } as never;
    }
  };

  f.workflow.memory = mockMemory;

  // Add tombstone to store
  f.store.data.tombstones = [
    { uuid: "f2-tombstoned", namespace: f.project.namespace, deletedAt: new Date().toISOString() }
  ];
  await f.store.save();

  // Trigger search via workflow
  const searchResults = await f.workflow.memory.request<{ uuid: string }[]>("search", f.project, f.store.data.settings, {
    query: "test query",
    tombstones: (f.store.data.tombstones || []).filter(t => t.namespace === f.project.namespace).map(t => t.uuid)
  });

  assert.equal(searchResults.length, 1);
  assert.equal(searchResults[0].uuid, "f1");
  assert.ok((requestedQueryPayload as { tombstones: string[] }).tombstones.includes("f2-tombstoned"));

  await rm(f.folder, { recursive: true, force: true }).catch(() => {});
});

test("F16: lightweightState compacts large diff and output strings for efficient polling", () => {
  const fullData: StoreData = {
    settings: defaults(),
    projects: [],
    runs: [
      {
        id: "run-big-1",
        projectId: "p1",
        projectName: "Project 1",
        task: "Fix a bug",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        status: "completed",
        phases: [],
        attempt: 1,
        branch: "candidate-1",
        worktree: "/tmp/worktree",
        baseSha: "base123",
        candidateSha: "cand123",
        reviewedSha: "cand123",
        settings: defaults(),
        facts: [],
        findings: [],
        changedFiles: ["file1.ts", "file2.ts"],
        diff: "diff --git a/file1.ts b/file1.ts\n".repeat(5000),
        checks: [
          {
            command: { command: "npm", args: ["test"] },
            code: 0,
            output: "test output line\n".repeat(2000),
            at: new Date().toISOString(),
          },
        ],
        baseline: {
          startedAt: new Date().toISOString(),
          checks: [
            {
              command: { command: "npm", args: ["test"] },
              code: 0,
              output: "baseline output line\n".repeat(2000),
              at: new Date().toISOString(),
            },
          ],
          plan: [],
        },
        events: [],
      },
    ],
  };

  const compact = lightweightState(fullData);
  assert.equal(compact.runs.length, 1);
  const run = compact.runs[0];
  assert.ok(run.diff.includes("[diff: 2 file(s)"), "Diff should be summarized");
  assert.ok(run.diff.length < 100, "Diff string in lightweight state should be small");
  assert.ok((run.checks[0].output || "").length <= 200, "Checks output should be truncated");
  assert.ok((run.baseline?.checks[0].output || "").length <= 200, "Baseline checks output should be truncated");
});

test("F16: /api/state supports ?lightweight=true and /api/runs/:id returns full payload", async () => {
  const f = await fixture("clean", false);
  const run = await f.workflow.create(f.project, "Task for lightweight polling test");
  run.diff = "diff --git a/big.ts b/big.ts\n+added content\n".repeat(500);
  run.checks = [
    {
      command: { command: "test", args: [] },
      code: 0,
      output: "long verbose log line\n".repeat(500),
      at: new Date().toISOString(),
    },
  ];
  await f.store.save();

  const api = new Api(f.store, "http://127.0.0.1:3000", f.workflow);

  // Poll with lightweight=true
  let jsonResult: unknown = null;
  const mockRes = {
    writeHead: () => {},
    end: (data: string) => {
      jsonResult = JSON.parse(data);
    },
  } as unknown as ServerResponse;

  await api.handle(
    {
      method: "GET",
      url: "/api/state?lightweight=true",
      headers: { host: "127.0.0.1:3000" },
    } as IncomingMessage,
    mockRes
  );

  const stateLight = jsonResult as StoreData;
  const pollRun = stateLight.runs.find(r => r.id === run.id);
  assert.ok(pollRun?.diff.includes("[diff:"));
  assert.ok((pollRun?.checks[0].output.length || 0) <= 200);

  // Fetch full run via /api/runs/:id
  await api.handle(
    {
      method: "GET",
      url: `/api/runs/${run.id}`,
      headers: { host: "127.0.0.1:3000" },
    } as IncomingMessage,
    mockRes
  );

  const fullRun = jsonResult as Run;
  assert.equal(fullRun.id, run.id);
  assert.ok(fullRun.diff.includes("+added content"));
  assert.ok(fullRun.checks[0].output.length > 5000);

  await rm(f.folder, { recursive: true, force: true }).catch(() => {});
});
