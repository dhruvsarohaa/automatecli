import test from "node:test";
import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Store, defaults } from "../server/store";
import { Workflow } from "../server/workflow";
import { FixtureMemoryEngine, FixtureRepairEngine, FixtureReviewEngine } from "../server/engines";
import { createLocalExecutionPorts } from "../server/adapters/local-execution";
import { inspectProject } from "../server/projects";
import { candidateVerified } from "../server/verification";
import { git } from "../server/process";
import type { Run } from "../server/types";

/** One real run through a real Git worktree, with switches that make individual ports fail on demand. */
async function fixture(options: { hooks?: boolean; onOutput?: string } = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), "acl-engine-")), repo = path.join(directory, "repo"); await mkdir(repo);
  await writeFile(path.join(repo, "sum.mjs"), "export const sum = (a,b) => a - b;\n");
  await writeFile(path.join(repo, "check.mjs"), "import assert from 'node:assert/strict'; import {sum} from './sum.mjs'; assert.equal(sum(2,3),5);\n");
  await git(repo, ["init", "-b", "main"]); await git(repo, ["add", "."]); await git(repo, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", "Baseline"]);
  if (options.hooks) {
    // The user's own commit hooks and a signing setup that cannot work here. Neither belongs to the candidate commit.
    await writeFile(path.join(repo, ".git", "hooks", "pre-commit"), "#!/bin/sh\necho hook ran > hook-ran.txt\nexit 1\n", { mode: 0o755 });
    await git(repo, ["config", "commit.gpgsign", "true"]); await git(repo, ["config", "gpg.program", path.join(directory, "no-such-gpg")]);
  }
  const store = new Store(path.join(directory, "data")); await store.load();
  const project = await inspectProject(repo); project.autoConfigure = false; project.smartContext = false; project.contextPolicy = "public"; project.visibility = "public";
  project.setup = []; project.checks = [{ command: process.execPath, args: ["check.mjs"] }];
  store.data.projects = [project]; store.data.settings = { ...defaults(), model: "fixture-model", maxAttempts: 1, memoryPolicy: "local_only", memoryMode: "local", learning: { enabled: false } };
  const switches = { failEvent: "", failTelemetry: false };
  const local = createLocalExecutionPorts(store, { secretValues: {}, legacySecretFallback: false });
  const ports = {
    events: { append: (...args: Parameters<typeof local.events.append>) => switches.failEvent && args[1].message === switches.failEvent ? Promise.reject(new Error("event sink is full")) : local.events.append(...args) },
    artifacts: { root: local.artifacts.root.bind(local.artifacts), resolve: local.artifacts.resolve.bind(local.artifacts), read: local.artifacts.read.bind(local.artifacts),
      write: (id: string, file: string, bytes: string | Uint8Array) => switches.failTelemetry && file === "model-calls.jsonl" ? Promise.reject(new Error("disk is full")) : local.artifacts.write(id, file, bytes) },
  };
  const engine = new FixtureRepairEngine(async (run, _project, repair) => {
    if (options.onOutput) repair?.onOutput?.(options.onOutput);
    await writeFile(path.join(run.worktree, "sum.mjs"), "export const sum = (a,b) => a + b;\n"); return { code: 0, output: "Deterministic repair fixture" };
  });
  const workflow = new Workflow(store, new FixtureMemoryEngine(), engine, new FixtureReviewEngine(), undefined, ports);
  const dispose = async () => { try { await workflow.shutdown(); await store.close(); } finally { await rm(directory, { recursive: true, force: true }); } };
  return { directory, repo, store, project, workflow, switches, dispose };
}

test("the candidate commit does not run the user's hooks or need their signing key", async () => {
  const f = await fixture({ hooks: true });
  try {
    const run = await f.workflow.create(f.project, "Fix sum.mjs arithmetic"); await f.workflow.activeTasks.get(run.id);
    assert.equal(run.status, "awaiting_memory", run.error);
    assert.notEqual(run.candidateSha, run.baseSha); assert.equal(candidateVerified(run), true, run.error);
    await assert.rejects(access(path.join(run.worktree, "hook-ran.txt")), { code: "ENOENT" });
    await assert.rejects(access(path.join(f.repo, "hook-ran.txt")), { code: "ENOENT" });
  } finally { await f.dispose(); }
});

test("stopping, failing to record a failure and failing to record timings are all contained", async () => {
  const f = await fixture();
  try {
    const run = await f.workflow.create(f.project, "Fix sum.mjs arithmetic"); await f.workflow.activeTasks.get(run.id);
    assert.equal(run.status, "awaiting_memory", run.error);

    // Timing history is best effort: a failed write must not fail the model request it describes.
    f.switches.failTelemetry = true;
    await (f.workflow as unknown as { modelCall(run: Run, event: object): Promise<void> }).modelCall(run, { version: 1, endpoint: "http://127.0.0.1", model: "fixture-model", startedAt: new Date().toISOString(), completedAt: new Date().toISOString(), queueMs: 0, metadataMs: 0, requestMs: 1, retryWaitMs: 0, attempts: 1, outcome: "answered" });
    f.switches.failTelemetry = false;

    // A run that is already completed has nothing to stop.
    run.status = "completed"; const events = run.events.length;
    await f.workflow.action(run, "cancel");
    assert.equal(run.status, "completed"); assert.equal(run.events.length, events);

    // The failure of a task is recorded even when the event sink fails; the task promise still resolves.
    f.switches.failEvent = "Deliberate task failure";
    f.workflow.launch(run, async () => { throw new Error("Deliberate task failure"); });
    await f.workflow.activeTasks.get(run.id);
    assert.equal(run.status, "blocked"); assert.equal(f.workflow.controllers.has(run.id), false);
  } finally { await f.dispose(); }
});

test("a restart keeps the evidence of runs that had already ended and settles the phases of runs that had not", async () => {
  const f = await fixture();
  try {
    const run = await f.workflow.create(f.project, "Fix sum.mjs arithmetic"); await f.workflow.activeTasks.get(run.id);
    assert.equal(run.status, "awaiting_memory", run.error); assert.ok(run.checks.length > 0);

    // Ended earlier (the user stopped it): the checks it recorded stay visible after a restart.
    run.status = "cancelled";
    await f.workflow.recoverInterrupted();
    assert.ok(run.checks.length > 0, "a stopped run lost its recorded checks at restart");
    assert.ok(run.executionRecovery);

    // Still executing when the process stopped: it is blocked, its old verification is withdrawn and no phase is left "running".
    run.status = "running"; Object.assign(run.phases.find(phase => phase.id === "edit")!, { status: "running", detail: "Running" });
    await f.workflow.recoverInterrupted();
    assert.equal(run.status, "blocked");
    assert.deepEqual(run.phases.filter(phase => phase.status === "running"), []);
    assert.equal(run.phases.find(phase => phase.id === "edit")!.status, "failed");
    assert.equal(run.phases.find(phase => phase.id === "validate")!.status, "pending", "the validate phase should wait for fresh checks");
    assert.equal(run.checks.length, 0); assert.equal(run.reviewedSha, "");
  } finally { await f.dispose(); }
});

test("a failed write of engine output does not become an unhandled rejection", async () => {
  const f = await fixture({ onOutput: "chatty engine output" });
  f.switches.failEvent = "chatty engine output";
  const unhandled: unknown[] = []; const record = (reason: unknown) => { unhandled.push(reason); };
  process.on("unhandledRejection", record);
  try {
    const run = await f.workflow.create(f.project, "Fix sum.mjs arithmetic"); await f.workflow.activeTasks.get(run.id);
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(run.status, "awaiting_memory", run.error);
    assert.deepEqual(unhandled, []);
  } finally { process.off("unhandledRejection", record); await f.dispose(); }
});
