// Offline audit regression tests. All repositories/state are temporary.
// Tests the expected behavior for findings F02, F03, F05, F06, F07, F10, and F11.
// These tests fail today against the unpatched application.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Store, defaults } from "../../patchrecall/server/store";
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
    /modified the candidate source|mutat/i,
    "Run error must explain that validation checks modified the candidate source"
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

test("F05: a single corrupt journal file must be isolated and not block flush of valid records", async () => {
  const f = await fixture("clean", false);
  const run = await f.workflow.create(f.project, "Repair sum for corrupt journal test.");
  await settled(f.workflow, run);

  // Write a corrupt JSON file in journal directory
  await writeFile(path.join(f.workflow.journal.directory, "aaaaaaaa-aaaa-5aaa-aaaa-aaaaaaaaaaaa.json"), "{broken");

  // Flushing valid pending records should NOT crash or reject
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
    `flush() should isolate corrupt files rather than throwing: ${flushError?.message}`
  );
  assert.ok(summary !== null, "flush() should return summary despite corrupt file");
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
  await recovered.journal.flush();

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
});

test("F07: failed attempts must record accurate changedFiles matching diff", async () => {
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
