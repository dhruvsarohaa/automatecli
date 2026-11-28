import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Store, defaults } from "../server/store";
import { Workflow } from "../server/workflow";
import { git } from "../server/process";
import { inspectProject } from "../server/projects";
import type { MemoryEngine } from "../server/memory";
import type { Run, Settings } from "../server/types";
import { createServer } from "node:http";
import { once } from "node:events";
import { Api } from "../server/api";
import { AiderRepairEngine, getDefaultRegistry } from "../server/engines";
import { checkReadiness, emptyMemoryReadiness, googleAccess, isTransientFailure, retryTransient } from "../server/readiness";
import { candidateVerified } from "../server/verification";
import { rm } from "node:fs/promises";

class FixtureMemory implements MemoryEngine {
  operations: { operation: string; namespace?: string; payload: unknown }[] = [];
  async request<T>(operation: string, project: Parameters<MemoryEngine["request"]>[1], _settings: unknown, payload: unknown): Promise<T> {
    this.operations.push({ operation, namespace: project?.namespace, payload });
    return (operation === "search" ? [{ uuid: "f1", fact: "Use named exports", source: ["source-episode-1"] }] : { episodeId: "accepted-episode" }) as T;
  }
}
async function fixture(review = "clean", maxAttempts = 3) {
  const directory = await mkdtemp(path.join(tmpdir(), "patchrecall-test-"));
  const repo = path.join(directory, "repository"); const { mkdir } = await import("node:fs/promises"); await mkdir(repo);
  await git(repo, ["init", "-b", "main"]);
  await writeFile(path.join(repo, "README.md"), "# Sum fixture\n\nUse named exports and preserve arithmetic regression checks.\n");
  await writeFile(path.join(repo, "sum.mjs"), "export const sum = (a,b) => a - b;\n");
  await writeFile(path.join(repo, "check.mjs"), "import { sum } from './sum.mjs'; if(sum(2,3)!==5) { console.error('sum.mjs:1:14: AssertionError: sum(2,3) must equal 5'); process.exit(1); }\n");
  await git(repo, ["add", "."]); await git(repo, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", "Initial fixture"]);
  await git(repo, ["remote", "add", "origin", "https://github.com/example/fixture.git"]);
  const project = await inspectProject(repo); project.autoConfigure = false; project.visibility = "public"; project.contextPolicy = "public"; project.smartContext = false; project.checks = [{ command: process.execPath, args: ["check.mjs"] }];
  const store = new Store(path.join(directory, "data")); await store.load();
  const script = path.resolve("tests/fixture-engine.mjs");
  store.data.projects = [project]; store.data.settings = { ...defaults(), model: "fixture-model", memoryModel: "fixture", embeddingModel: "fixture", rerankerModel: "fixture", maxAttempts,
    reviewMode: "greptile", aider: { command: process.execPath, args: [script, "aider"] }, greptile: { command: process.execPath, args: [script, "greptile", review] } };
  const memory = new FixtureMemory(); const workflow = new Workflow(store, memory);
  getDefaultRegistry().registerRepair({ id: "process-fixture", name: "Process fixture",
    repair: (run, project, options) => new AiderRepairEngine().repair(run, project, options),
    checkReadiness: async () => ({ ready: true, detail: "Deterministic process fixture; no provider access claimed." }) });
  store.data.settings.engineRegistry = { ...store.data.settings.engineRegistry, repair: "process-fixture" };
  return { project, store, workflow, memory, repo };
}
async function settled(workflow: Workflow, run: Run) {
  // Generous because loaded machines and CI runners take 25-45 s per fixture run; a passing run returns as soon as it settles.
  const deadline = Date.now() + 120_000;
  while (workflow.controllers.has(run.id)) { if (Date.now() > deadline) throw new Error("Workflow fixture timed out."); await new Promise(resolve => setTimeout(resolve, 25)); }
}

test("generated candidates receive integrity inspection and unsafe tests stay diagnostic", async () => {
  for (const mode of ["deleted", "skipped", "configuration", "regression"] as const) {
    const f = await fixture();
    await mkdir(path.join(f.repo, "tests"));
    const sourceTest = "import test from 'node:test'; import assert from 'node:assert/strict';\ntest('regression', () => assert.equal(1, 1));\n";
    await writeFile(path.join(f.repo, "tests/sum.test.mjs"), sourceTest);
    await writeFile(path.join(f.repo, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }));
    await git(f.repo, ["add", "."]); await git(f.repo, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", "Test controls"]);
    const original = await git(f.repo, ["rev-parse", "HEAD"]);
    f.workflow.edit = async run => {
      await writeFile(path.join(run.worktree, "sum.mjs"), "export const sum = (a,b) => a + b;\n");
      if (mode === "deleted") await rm(path.join(run.worktree, "tests/sum.test.mjs"));
      else if (mode === "skipped") await writeFile(path.join(run.worktree, "tests/sum.test.mjs"), sourceTest.replace("test('", "test.skip('"));
      else if (mode === "configuration") await writeFile(path.join(run.worktree, "package.json"), JSON.stringify({ scripts: { test: "echo ok" } }));
      else await writeFile(path.join(run.worktree, "tests/extra.test.mjs"), sourceTest);
      return { code: 0, output: "Deterministic fixture edit" };
    };
    const run = await f.workflow.create(f.project, "Repair sum without weakening regression evidence"); await settled(f.workflow, run);
    assert.equal(run.reviewedSha, run.candidateSha, run.error);
    assert.ok(run.checks[0], run.error);
    assert.equal(run.checks[0].code, 0);
    assert.equal(run.integrity?.candidateSha, run.candidateSha);
    assert.equal(candidateVerified(run), mode === "regression", mode);
    if (mode !== "regression") {
      assert.equal(run.status, "awaiting_fix");
      assert.ok(run.memoryReceipts?.every(receipt => receipt.kind === "diagnostic"));
      await assert.rejects(f.workflow.action(run, "remember", "Accept unsafe change"), /Resolve review findings/);
    } else assert.equal(run.status, "awaiting_memory");
    assert.deepEqual(JSON.parse(await readFile(path.join(f.workflow.artifacts(run), "integrity-1.json"), "utf8")), run.integrity);
    assert.equal(await git(f.repo, ["rev-parse", "HEAD"]), original);
    assert.equal(await readFile(path.join(f.repo, "tests/sum.test.mjs"), "utf8"), sourceTest);
  }
});

test("structured phases apply sequentially and become verified only after candidate checks and review", async () => {
  const f = await fixture(); f.project.smartContext = true;
  f.workflow.edit = async () => { throw Error("Phased execution must not launch autonomous repair"); };
  f.workflow.textGenerator = async (_settings, prompt) => {
    if (prompt.startsWith("Create a concise")) return JSON.stringify({ phases: [
      { id: "sum-fix", title: "Fix arithmetic", description: "Correct sum.mjs arithmetic", dependencies: [], permittedFiles: ["sum.mjs"], acceptanceCriteria: ["sum(2,3) equals 5"] },
      { id: "docs", title: "Check documentation", description: "Check existing README exports guidance", dependencies: ["sum-fix"], permittedFiles: ["README.md"], acceptanceCriteria: ["Named exports documented"] },
    ] });
    const run = f.store.data.runs[0], phase = run.implementationPhases![run.currentPhaseIndex!];
    if (phase.id === "docs") {
      assert.equal(run.implementationPhases![0].status, "applied");
      return JSON.stringify({ noChangeNeeded: true, reason: "The existing README already documents named exports.", evidence: ["README.md says Use named exports and preserve arithmetic regression checks."] });
    }
    const context = JSON.parse(await readFile(path.join(f.workflow.artifacts(run), `phase-${run.attempt}-${phase.number}-context.json`), "utf8"));
    return JSON.stringify({ edits: [{ path: "sum.mjs", baseHash: context.targets[0].baseHash, changes: [{ search: "a - b", replace: "a + b" }] }] });
  };
  const run = await f.workflow.create(f.project, "Correct arithmetic with a bounded implementation plan."); await settled(f.workflow, run);
  assert.equal(run.status, "awaiting_memory", run.error); assert.equal(run.implementationPhases?.[0].status, "verified"); assert.equal(run.implementationPhases?.[1].status, "no-change-needed");
  assert.equal(run.checks[0].code, 0); assert.equal(run.candidateSha, run.reviewedSha); assert.ok(run.implementationPhases?.[0].validation?.passed);
  assert.equal(run.metrics?.outcome, "candidate-ready"); assert.equal(run.metrics?.active, false);
  assert.ok(run.metrics!.operations.context!.calls >= 1); assert.ok(run.metrics!.operations.model!.calls >= 3);
  assert.equal(run.metrics!.operations.apply!.calls, 1); assert.equal(run.metrics!.operations.validation!.calls, 2);
  assert.equal(run.metrics!.operations.review!.calls, 1); assert.ok(run.metrics!.operations.persistence!.calls > 0);
  assert.equal(run.metrics!.counters.editExecutions, 2); assert.equal(run.metrics!.counters.fallbacks, 0);
});

test("phase repair attempts remain bounded and retain earlier operation receipts", async () => {
  const f = await fixture("clean", 2); f.project.smartContext = true;
  f.workflow.edit = async () => { throw Error("Phased repair must not launch autonomous repair"); };
  f.workflow.textGenerator = async (_settings, prompt) => {
    if (prompt.startsWith("Create a concise")) return JSON.stringify({ phases: [{ id: "sum-fix", title: "Arithmetic", description: "Correct sum.mjs", dependencies: [], permittedFiles: ["sum.mjs"], acceptanceCriteria: ["Sum regression passes"] }] });
    const run = f.store.data.runs[0];
    const context = JSON.parse(await readFile(path.join(f.workflow.artifacts(run), `phase-${run.attempt}-1-context.json`), "utf8"));
    return JSON.stringify({ edits: [{ path: "sum.mjs", baseHash: context.targets[0].baseHash, changes: [{ search: run.attempt === 1 ? "a - b" : "a * b", replace: run.attempt === 1 ? "a * b" : "a + b" }] }] });
  };
  const run = await f.workflow.create(f.project, "Correct arithmetic and repair any observed regression."); await settled(f.workflow, run);
  assert.equal(run.status, "awaiting_memory", run.error); assert.equal(run.attempt, 2);
  assert.deepEqual(run.implementationPhases?.[0].attempts?.map(attempt => attempt.attempt), [1, 2]);
  assert.equal(run.implementationPhases?.[0].status, "verified");
  assert.match(await readFile(path.join(f.workflow.artifacts(run), "candidate-checks-1.json"), "utf8"), /must equal 5/);
});
test("repository questions do not require checks or external memory/review and preserve source", async () => {
  const f = await fixture();
  f.project.checks = [];
  f.project.setup = [{ command: "must-not-run-for-a-question", args: [] }];
  f.workflow.memory = { async request() { throw new Error("Memory must not be required by a source question."); } };
  f.workflow.customRepairEngine = { id: "question-fixture", name: "Question fixture", async repair(run) {
    assert.equal(run.kind, "ask");
    return { code: 0, output: "fixture answer", answer: "sum.mjs exports sum; it currently subtracts its inputs." };
  }};
  const originalHead = await git(f.repo, ["rev-parse", "HEAD"]);
  const run = await f.workflow.create(f.project, "What does sum do?", "ask"); await settled(f.workflow, run);
  assert.equal(run.status, "completed");
  assert.match(run.answer!, /sum.mjs/);
  assert.equal(run.checks.length, 0);
  assert.equal(run.reviewedSha, "");
  assert.ok(run.phases.filter(p => ["validate", "review", "remember"].includes(p.id)).every(p => p.status === "skipped"));
  assert.equal(await git(run.worktree, ["rev-parse", "HEAD"]), originalHead);
  assert.equal(await git(f.repo, ["rev-parse", "HEAD"]), originalHead);
  assert.equal(await git(f.repo, ["status", "--porcelain"]), "");
});

test("read-only answers are rejected when the question engine edits source", async () => {
  const f = await fixture();
  f.workflow.customRepairEngine = { id: "mutating-question", name: "Mutating question", async repair(run) {
    await writeFile(path.join(run.worktree, "sum.mjs"), "changed");
    return { code: 0, output: "", answer: "An answer must not excuse edits." };
  }};
  const run = await f.workflow.create(f.project, "Explain the function.", "ask"); await settled(f.workflow, run);
  assert.equal(run.status, "blocked"); assert.equal(run.answer, undefined);
  assert.match(await readFile(path.join(f.repo, "sum.mjs"), "utf8"), /a - b/);
});

test("optional review retains checked candidates as diagnostics without approving memory", async () => {
  const f = await fixture();
  f.store.data.settings.reviewPolicy = "best_effort";
  f.workflow.customReviewEngine = { id: "offline-review", name: "Offline review", async review() { throw new Error("Repository is not connected to hosted review."); } };
  const run = await f.workflow.create(f.project, "Correct the sum with honest unreviewed evidence."); await settled(f.workflow, run);
  assert.equal(run.status, "awaiting_memory"); assert.equal(run.checks[0].code, 0);
  assert.match(run.reviewError!, /not connected/); assert.equal(run.reviewedSha, "");
  assert.ok((await f.workflow.journal.entries()).every(entry => entry.receipt.kind === "diagnostic"));
  await assert.rejects(f.workflow.action(run, "remember", "An unreviewed convention"), /review did not complete/);
  await f.workflow.action(run, "finish"); await settled(f.workflow, run);
  assert.equal(run.status, "completed"); assert.equal(run.memoryNote, undefined);
});

test("required hosted review still blocks when the real reviewer is unavailable", async () => {
  const f = await fixture();
  f.workflow.customReviewEngine = { id: "required-review", name: "Required review", async review() { throw new Error("Hosted review is unavailable."); } };
  const run = await f.workflow.create(f.project, "Correct sum without bypassing required review."); await settled(f.workflow, run);
  assert.equal(run.status, "blocked"); assert.equal(run.reviewedSha, ""); assert.match(run.reviewError!, /Hosted review is unavailable/);
});
function allowEmptyMemoryRepair(f: Awaited<ReturnType<typeof fixture>>) {
  // Graph failure must not erase committed local context.
  f.workflow.customRepairEngine = {
    id: "empty-memory-fixture", name: "Empty-memory fixture",
    async repair(run) {
      assert.ok(!run.facts.some(fact => fact.uuid === "f1"));
      assert.ok(run.facts.some(fact => fact.kind === "context"));
      await writeFile(path.join(run.worktree, "sum.mjs"), "export const sum = (a,b) => a + b;\n");
      return { code: 0, output: "Fixture repair with local context during graph failure." };
    },
  };
}
test("real Git worktree, process adapters, review repair, and accepted memory are connected", async () => {
  const f = await fixture("with-finding");
  const run = await f.workflow.create(f.project, "Fix sum and use the accepted project conventions."); await settled(f.workflow, run);
  assert.equal(run.status, "awaiting_fix"); assert.equal(run.findings.length, 1); assert.equal(run.attempt, 1);
  await mkdir("test-results", { recursive: true });
  await writeFile("test-results/browser-state.json", JSON.stringify({ ...f.store.data, runs: [{ ...run, task: "UI test fixture: correct sum using accepted project conventions." }] }));
  assert.notEqual(run.worktree, f.repo); assert.equal(await readFile(path.join(f.repo, "sum.mjs"), "utf8"), "export const sum = (a,b) => a - b;\n");
  assert.equal(run.candidateSha, run.reviewedSha); const firstSha = run.reviewedSha;
  await f.workflow.action(run, "fix"); await settled(f.workflow, run);
  assert.equal(run.status, "awaiting_memory"); assert.equal(run.attempt, 2); assert.notEqual(run.reviewedSha, firstSha);
  assert.equal(run.checks[0].code, 0); assert.equal(run.findings.length, 0);
  await f.workflow.action(run, "remember", "Use named exports and retain regression evidence."); await settled(f.workflow, run);
  assert.equal(run.status, "completed"); assert.equal(run.phases.find(phase => phase.id === "remember")?.status, "done");
  const accepted = f.workflow.local.search(f.project.id, "named exports", "accepted");
  assert.equal(accepted.total, 1); assert.equal(accepted.documents[0].commitSha, run.reviewedSha);
  assert.equal(f.memory.operations.length, 0);
  const saved = JSON.parse(await readFile(path.join(f.store.directory, "state.json"), "utf8")); assert.equal(saved.runs[0].status, "completed");
});
test("failed validation feeds another coding attempt before review", async () => {
  const f = await fixture(); const run = await f.workflow.create(f.project, "retry-validation: correct sum with a validation repair."); await settled(f.workflow, run);
  assert.equal(run.status, "awaiting_memory"); assert.equal(run.attempt, 2);
  assert.ok(run.events.some(event => event.message.includes("validation command(s) failed")));
});
test("validation cannot loop past its attempt budget", async () => {
  const f = await fixture("clean", 1); const run = await f.workflow.create(f.project, "retry-validation: correct sum with a validation repair."); await settled(f.workflow, run);
  assert.equal(run.status, "blocked"); assert.equal(run.attempt, 1); assert.equal(run.reviewedSha, ""); assert.equal(run.checks[0].code, 1);
});
test("unknown review JSON blocks the run and preserves its response", async () => {
  const f = await fixture("unknown-schema"); const run = await f.workflow.create(f.project, "Correct the sum implementation and keep named exports."); await settled(f.workflow, run);
  assert.equal(run.status, "blocked"); assert.match(run.error!, /Unrecognized Greptile JSON/); assert.equal(run.reviewedSha, "");
  assert.match(await readFile(path.join(f.workflow.artifacts(run), "greptile-1.json"), "utf8"), /unrecognized/);
});
test("mutating the reviewed worktree prevents accepting stale evidence", async () => {
  const f = await fixture(); const run = await f.workflow.create(f.project, "Correct the sum implementation and keep named exports."); await settled(f.workflow, run);
  await writeFile(path.join(run.worktree, "sum.mjs"), "export const sum = () => 999;\n");
  await assert.rejects(f.workflow.action(run, "remember", "A rule"), /worktree changed/); assert.equal(run.status, "awaiting_memory");
});
test("dirty original checkouts are preserved while coding uses committed HEAD", async () => {
  const f = await fixture(); await writeFile(path.join(f.repo, "sum.mjs"), "uncommitted");
  const run = await f.workflow.create(f.project, "Correct the sum implementation."); await settled(f.workflow, run);
  assert.equal(run.status, "awaiting_memory"); assert.equal(run.originalDirty, true);
  assert.equal(await readFile(path.join(f.repo, "sum.mjs"), "utf8"), "uncommitted");
  assert.equal(await git(f.repo, ["branch", "--show-current"]), "main");
  assert.equal(await git(f.repo, ["rev-parse", run.comparisonBranch!]), run.baseSha);
});
test("graph service errors do not block local recall or verified work", async () => {
  const f = await fixture(); f.workflow.memory = { async request() { throw new Error("Graphiti unavailable"); } };
  const run = await f.workflow.create(f.project, "Correct the sum implementation."); await settled(f.workflow, run);
  assert.equal(run.status, "awaiting_memory"); assert.ok(run.candidateSha);
  assert.ok(f.workflow.local.search(f.project.id, "sum", "context").total > 0);
  assert.equal(run.memoryReceipts?.[0].status, "local");
});

test("recall stays on the captured baseline if the original checkout advances during a task", async () => {
  const f = await fixture();
  const phase = f.workflow.phase.bind(f.workflow);
  f.workflow.phase = async (run, id, status, detail) => {
    await phase(run, id, status, detail);
    if (id === "recall" && status === "running") {
      await writeFile(path.join(f.repo, "README.md"), "# New unrelated checkout context\nThis is from a later commit, outside the captured baseline.");
      await git(f.repo, ["add", "README.md"]);
      await git(f.repo, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", "Advance original fixture"]);
    }
  };
  const run = await f.workflow.create(f.project, "Correct the sum implementation with committed context."); await settled(f.workflow, run);
  assert.equal(run.status, "awaiting_memory");
  assert.notEqual(await git(f.repo, ["rev-parse", "HEAD"]), run.baseSha);
  assert.ok(run.facts.some(fact => fact.kind === "context"));
  assert.ok(run.facts.filter(fact => fact.kind === "context").every(fact => fact.commitSha === run.baseSha));
});

test("transient search retries twice before recovering on the third attempt", async () => {
  const f = await fixture(); const original = f.memory.request.bind(f.memory);
  Object.assign(f.store.data.settings, { memoryMode: "hybrid", graphRecall: true, memoryPolicy: "required" });
  let searches = 0;
  f.memory.request = async (operation, project, settings, payload) => {
    if (operation === "search" && ++searches < 3) throw new Error(searches === 1 ? "HTTP 429 RESOURCE_EXHAUSTED" : "HTTP 503 UNAVAILABLE");
    return original(operation, project, settings, payload);
  };
  const run = await f.workflow.create(f.project, "Correct sum after transient memory failures."); await settled(f.workflow, run);
  assert.equal(searches, 3); assert.equal(run.status, "awaiting_memory");
  assert.ok(run.facts.some(fact => fact.uuid === "f1")); assert.ok(run.facts.some(fact => fact.kind === "context"));
});

test("exhausted transient search blocks by default and empty memory requires exact opt-in", async () => {
  const previous = process.env.PATCHRECALL_ALLOW_EMPTY_MEMORY;
  try {
    for (const flag of [undefined, "true", "1"]) {
      if (flag === undefined) delete process.env.PATCHRECALL_ALLOW_EMPTY_MEMORY; else process.env.PATCHRECALL_ALLOW_EMPTY_MEMORY = flag;
      const f = await fixture(); const original = f.memory.request.bind(f.memory); let searches = 0;
      Object.assign(f.store.data.settings, { memoryMode: "hybrid", graphRecall: true, memoryPolicy: "required" });
      if (flag === "1") allowEmptyMemoryRepair(f);
      f.memory.request = async (operation, project, settings, payload) => {
        if (operation === "search") { searches++; throw new Error("HTTP 503 UNAVAILABLE"); }
        return original(operation, project, settings, payload);
      };
      const run = await f.workflow.create(f.project, "Correct sum during transient memory outage."); await settled(f.workflow, run);
      assert.equal(searches, 3); assert.ok(!run.facts.some(fact => fact.uuid === "f1"));
      assert.ok(run.facts.some(fact => fact.kind === "context"));
      assert.equal(run.status, flag === "1" ? "awaiting_memory" : "blocked");
      assert.equal(run.events.some(event => event.message.includes("EMPTY MEMORY")), flag === "1");
      if (flag !== "1") assert.equal(run.attempt, 0);
    }
  } finally { if (previous === undefined) delete process.env.PATCHRECALL_ALLOW_EMPTY_MEMORY; else process.env.PATCHRECALL_ALLOW_EMPTY_MEMORY = previous; }
});

test("credentials, bad models, and unknown memory failures remain permanent with opt-in", async () => {
  const previous = process.env.PATCHRECALL_ALLOW_EMPTY_MEMORY; process.env.PATCHRECALL_ALLOW_EMPTY_MEMORY = "1";
  try {
    for (const message of ["HTTP 401 UNAUTHENTICATED", "HTTP 403 PERMISSION_DENIED", "HTTP 404 model not found", "Unexpected malformed memory response"]) {
      const f = await fixture(); const original = f.memory.request.bind(f.memory); let searches = 0;
      Object.assign(f.store.data.settings, { memoryMode: "hybrid", graphRecall: true, memoryPolicy: "required" });
      f.memory.request = async (operation, project, settings, payload) => {
        if (operation === "search") { searches++; throw new Error(message); }
        return original(operation, project, settings, payload);
      };
      const run = await f.workflow.create(f.project, "Correct sum only with valid memory configuration."); await settled(f.workflow, run);
      assert.equal(searches, 1); assert.equal(run.status, "blocked"); assert.equal(run.attempt, 0);
      assert.ok(!run.events.some(event => event.message.includes("EMPTY MEMORY")));
    }
  } finally { if (previous === undefined) delete process.env.PATCHRECALL_ALLOW_EMPTY_MEMORY; else process.env.PATCHRECALL_ALLOW_EMPTY_MEMORY = previous; }
});

test("memory readiness retries and opt-in skips search while unrelated readiness still blocks", async () => {
  const previous = process.env.PATCHRECALL_ALLOW_EMPTY_MEMORY; process.env.PATCHRECALL_ALLOW_EMPTY_MEMORY = "1";
  try {
    const f = await fixture(); let health = 0;
    Object.assign(f.store.data.settings, { memoryMode: "hybrid", graphRecall: true, memoryPolicy: "required" });
    allowEmptyMemoryRepair(f);
    const memory: MemoryEngine = {
      async checkReadiness() { health++; return { ready: false, detail: "Memory health timed out" }; },
      request: f.memory.request.bind(f.memory),
    };
    f.workflow.memory = memory;
    const run = await f.workflow.create(f.project, "Correct sum with an explicitly degraded memory service."); await settled(f.workflow, run);
    assert.equal(health, 3); assert.equal(run.status, "awaiting_memory");
    assert.ok(!run.facts.some(fact => fact.uuid === "f1")); assert.ok(run.facts.some(fact => fact.kind === "context"));
    assert.ok(!f.memory.operations.some(item => item.operation === "search"));
    assert.ok(run.events.some(item => item.message.includes("EMPTY MEMORY")));
    f.project.checks = [];
    const readiness = await checkReadiness(f.project, f.store.data.settings, { async request() { throw new Error("HTTP 401 credential rejected"); } });
    assert.equal(readiness.ready, false);
    assert.equal(readiness.items.find(item => item.id === "validation")?.status, "action_required");
    assert.equal(readiness.items.find(item => item.id === "memory")?.status, "action_required");
    const degraded = await checkReadiness(f.project, f.store.data.settings, memory);
    assert.equal(degraded.ready, false); // The memory warning cannot override validation failure.
    assert.ok(emptyMemoryReadiness(degraded.items.find(item => item.id === "memory")!));
    delete process.env.PATCHRECALL_ALLOW_EMPTY_MEMORY;
    f.project.checks = [{ command: process.execPath, args: ["check.mjs"] }];
    const blocked = await checkReadiness(f.project, f.store.data.settings, memory);
    assert.equal(blocked.ready, false);
    assert.equal(blocked.items.find(item => item.id === "memory")?.status, "action_required");
  } finally { if (previous === undefined) delete process.env.PATCHRECALL_ALLOW_EMPTY_MEMORY; else process.env.PATCHRECALL_ALLOW_EMPTY_MEMORY = previous; }
});

test("transient classification is conservative and retry backoff cancels promptly", async () => {
  for (const error of [Object.assign(new Error("request failed"), { status: 429 }), new Error("HTTP 503"), new DOMException("deadline", "TimeoutError"), new Error("Process timed out"), new Error("fetch failed", { cause: { code: "UND_ERR_CONNECT_TIMEOUT" } })]) assert.equal(isTransientFailure(error), true);
  for (const error of [new Error("HTTP 401 after HTTP 503"), new Error("bad model"), new Error("missing credentials"), new Error("Graphiti unavailable"), new Error("Run cancelled")]) assert.equal(isTransientFailure(error), false);
  let attempts = 0; const controller = new AbortController();
  const pending = retryTransient(async () => { attempts++; throw new Error("HTTP 429"); }, controller.signal);
  await new Promise(resolve => setTimeout(resolve, 25));
  controller.abort(); await assert.rejects(pending); assert.equal(attempts, 1);
  await assert.rejects(retryTransient(async () => { attempts++; return true; }, controller.signal)); assert.equal(attempts, 1);
});

test("Google metadata retries a 429 and a response-body timeout before succeeding", async () => {
  const originalFetch = globalThis.fetch; const previousKey = process.env.GOOGLE_API_KEY;
  process.env.GOOGLE_API_KEY = "fixture-key";
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    if (calls === 1) return new Response("", { status: 429 });
    if (calls === 2) return new Response(new ReadableStream({ start(controller) { controller.error(new DOMException("body timed out", "TimeoutError")); } }));
    return Response.json({ name: "fixture" });
  };
  try {
    const settings: Settings = { ...defaults(), model: "gemini/fixture", memoryModel: "fixture", rerankerModel: "fixture", embeddingModel: "fixture" };
    const result = await googleAccess(settings, false);
    assert.equal(result.status, "warning"); assert.equal(calls, 3);
  } finally { globalThis.fetch = originalFetch; if (previousKey === undefined) delete process.env.GOOGLE_API_KEY; else process.env.GOOGLE_API_KEY = previousKey; }
});

test("Google metadata uses GET; only opted-in memory POST failures may degrade readiness", async () => {
  const originalFetch = globalThis.fetch; const previousFlag = process.env.PATCHRECALL_ALLOW_EMPTY_MEMORY;
  const previousKey = process.env.GOOGLE_API_KEY; process.env.GOOGLE_API_KEY = "fixture-key";
  const settings: Settings = { ...defaults(), model: "gemini/fixture-text", memoryProvider: "gemini", memoryModel: "fixture-text", embeddingModel: "fixture-embedding", rerankerModel: "fixture-text" };
  try {
    let calls: string[] = [];
    globalThis.fetch = async (input, init) => {
      const method = init?.method || "GET"; const url = String(input); calls.push(`${method} ${url.split("/").at(-1)}`);
      if (method === "GET") return Response.json({ name: "fixture" });
      if (url.endsWith(":embedContent")) return new Response("", { status: 503 });
      return Response.json({ candidates: [{ content: { parts: [{ text: "OK" }] } }] });
    };
    delete process.env.PATCHRECALL_ALLOW_EMPTY_MEMORY;
    const metadata = await googleAccess(settings, false); assert.equal(metadata.status, "warning"); assert.equal(calls.length, 2); assert.ok(calls.every(call => call.startsWith("GET")));
    calls = []; const blocked = await googleAccess(settings, true); assert.equal(blocked.status, "action_required"); assert.equal(calls.filter(call => call.endsWith(":embedContent")).length, 3);
    process.env.PATCHRECALL_ALLOW_EMPTY_MEMORY = "1"; calls = [];
    const degraded = await googleAccess(settings, true); assert.equal(degraded.status, "warning"); assert.ok(emptyMemoryReadiness(degraded)); assert.match(degraded.detail, /EMPTY MEMORY/);
    let codingCalls = 0;
    globalThis.fetch = async (_input, init) => { if (init?.method === "POST") { codingCalls++; return new Response("", { status: 503 }); } return Response.json({}); };
    const exhausted = await googleAccess(settings, true); assert.equal(exhausted.status, "warning"); assert.equal(codingCalls, 6);
    globalThis.fetch = async () => new Response("", { status: 403 });
    await assert.rejects(googleAccess(settings, true), /permanent/);
  } finally {
    globalThis.fetch = originalFetch;
    if (previousFlag === undefined) delete process.env.PATCHRECALL_ALLOW_EMPTY_MEMORY; else process.env.PATCHRECALL_ALLOW_EMPTY_MEMORY = previousFlag;
    if (previousKey === undefined) delete process.env.GOOGLE_API_KEY; else process.env.GOOGLE_API_KEY = previousKey;
  }
});
test("concurrent start requests cannot bypass the single-run limit", async () => {
  const f = await fixture();
  const results = await Promise.allSettled([
    f.workflow.create(f.project, "Correct sum in the first concurrent request."),
    f.workflow.create(f.project, "Correct sum in the second concurrent request."),
  ]);
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(results.filter(result => result.status === "rejected").length, 1);
  const accepted = results.find(result => result.status === "fulfilled") as PromiseFulfilledResult<Run>;
  await settled(f.workflow, accepted.value); assert.equal(accepted.value.status, "awaiting_memory");
});
test("the HTTP interface connects a repository and starts the same bounded workflow", async () => {
  const f = await fixture(); f.store.data.projects = [];
  let api: Api;
  const server = createServer((request, response) => { void api.handle(request, response); });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  api = new Api(f.store, origin, f.workflow);
  const post = (route: string, value: unknown) => fetch(`${origin}/api/${route}`, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(value) });
  try {
    const forbidden = await fetch(`${origin}/api/settings`, { method: "POST", headers: { Origin: "https://other.example", "Content-Type": "application/json" }, body: "{}" });
    assert.equal(forbidden.status, 403);
    const connected = await post("projects", { path: f.repo }); assert.equal(connected.status, 201);
    const project = await connected.json() as typeof f.project;
    Object.assign(f.store.data.projects.find(p=>p.id===project.id)!, { visibility: "public", contextPolicy: "public", smartContext: false });
    const configured = await post(`projects/${project.id}`, { name: project.name, baseBranch: "main", setup: [], checks: f.project.checks }); assert.equal(configured.status, 200);
    const created = await post("runs", { projectId: project.id, task: "Correct sum through the application HTTP interface." }); assert.equal(created.status, 201);
    const id = (await created.json() as Run).id; const run = f.store.data.runs.find(run => run.id === id)!;
    await settled(f.workflow, run); assert.equal(run.status, "awaiting_memory");
    const finished = await post(`runs/${id}/action`, { action: "finish" }); assert.equal(finished.status, 200);
    await settled(f.workflow, run);
    const state = await fetch(`${origin}/api/state`).then(response => response.json());
    assert.equal(state.runs[0].status, "completed"); assert.equal(state.runs[0].phases.find((phase: { id: string }) => phase.id === "remember").status, "done");
    assert.ok(state.runs[0].memoryReceipts.length > 0);
    const metrics = await fetch(`${origin}/api/metrics`).then(response => response.json());
    assert.equal(metrics.measuredRuns, 1); assert.equal(metrics.verifiedCandidates, 1); assert.equal(metrics.completedRuns, 1);
    assert.equal(metrics.fallbacks, 0); assert.ok(metrics.operations.validation.calls >= 2);
    assert.equal((await fetch(`${origin}/api/metrics?projectId=unknown`).then(response => response.json())).measuredRuns, 0);
  } finally { server.close(); await once(server, "close"); }
});

test("memory is automatic and Graphiti outages retain replayable records across restart", async () => {
  const f = await fixture();
  f.store.data.settings.memoryMode = "hybrid";
  const original = f.memory.request.bind(f.memory);
  f.memory.request = async (operation, project, settings, payload) => {
    if (operation === "remember") throw new Error("graph write temporarily unavailable");
    return original(operation, project, settings, payload);
  };
  const run = await f.workflow.create(f.project, "Correct sum with automatic durable memory."); await settled(f.workflow, run);
  assert.equal(run.status, "awaiting_memory"); assert.equal(run.memoryReceipts?.[0].status, "pending");
  assert.equal(run.phases.find(phase => phase.id === "remember")?.status, "pending");
  await f.workflow.journal.flush(true);
  assert.match(run.memoryReceipts![0].error || "", /graph write temporarily unavailable/);
  const summary = await f.workflow.journal.summary(); assert.equal(summary.saved, 1); assert.equal(summary.pending, 1);
  const stored = JSON.parse(await readFile(path.join(f.store.directory, "memory-journal", `${run.memoryReceipts![0].id}.json`), "utf8"));
  assert.equal(stored.payload.episode.commit, run.reviewedSha); assert.equal(stored.payload.episode.merged, false);
  assert.equal(stored.payload.episode.acceptedKnowledge, undefined);
  await f.workflow.journal.capture(run, "outcome"); assert.equal((await f.workflow.journal.summary()).saved, 1);
  const restored = new Store(f.store.directory); await restored.load();
  const replay = new Workflow(restored, { request: original });
  await replay.journal.flush(true);
  assert.equal((await replay.journal.summary()).pending, 0);
  assert.equal(restored.data.runs[0].memoryReceipts![0].status, "synced");
});

test("failed checks are stored as diagnostics and never in the checked-solution namespace", async () => {
  const f = await fixture("clean", 1);
  const run = await f.workflow.create(f.project, "retry-validation: preserve this failed attempt as a diagnostic."); await settled(f.workflow, run);
  const entries = await f.workflow.journal.entries();
  assert.ok(entries.length > 0);
  assert.ok(entries.every(entry => entry.project.namespace.endsWith("__diagnostics")));
  assert.ok(entries.every(entry => (entry.payload.episode as { verification: string }).verification === "unverified_diagnostic_history"));
  assert.equal(run.status, "blocked");
});

test("detached HEAD gets a named fixed comparison without switching the original checkout", async () => {
  const f = await fixture(); await git(f.repo, ["checkout", "--detach"]);
  const run = await f.workflow.create(f.project, "Correct sum from detached HEAD."); await settled(f.workflow, run);
  assert.equal(run.status, "awaiting_memory");
  assert.equal(await git(f.repo, ["branch", "--show-current"]), "");
  assert.equal(await git(f.repo, ["rev-parse", run.comparisonBranch!]), run.baseSha);
});

test("interrupted legacy-compatible runs recover a diagnostic journal without changing repository identity", async () => {
  const f = await fixture();
  const run = await f.workflow.create(f.project, "Correct sum before simulated restart."); await settled(f.workflow, run);
  run.status = "running"; await f.store.save();
  const restored = new Store(f.store.directory); await restored.load();
  assert.equal(restored.data.runs[0].status, "blocked");
  const recovery = new Workflow(restored, f.memory); await recovery.recoverInterrupted();
  const entries = await recovery.journal.entries();
  assert.ok(entries.some(entry => entry.receipt.kind === "diagnostic" && entry.receipt.status === "local"));
  assert.equal(restored.data.projects[0].namespace, f.project.namespace);
  assert.equal(restored.data.runs[0].worktree, run.worktree);
  assert.deepEqual(restored.data.settings.aider, f.store.data.settings.aider);
});

test("baseline diagnostics run after setup and before recall/coding, with immutable before/after evidence", async () => {
  const f = await fixture("with-finding");
  f.project.setup = [{ command: process.execPath, args: ["-e", "require('fs').writeFileSync('setup.marker','ready')"] }];
  f.project.checks.unshift({ command: process.execPath, args: ["-e", "if(!require('fs').existsSync('setup.marker'))process.exit(2); console.log('Setup available; build passes')"] });
  const run = await f.workflow.create(f.project, "Fix the observed sum regression and preserve build success."); await settled(f.workflow, run);
  assert.equal(run.status, "awaiting_fix"); assert.deepEqual(run.baseline!.checks.map(check => check.code), [0, 1]);
  assert.deepEqual(run.checks.map(check => check.code), [0, 0]); assert.ok(run.baseline!.completedAt);
  assert.equal(run.baseline!.checks[1].observations![0].file, "sum.mjs");
  assert.equal(run.baseline!.checks[1].observations![0].line, 1);
  const prompt = await readFile(path.join(f.workflow.artifacts(run), "task.md"), "utf8");
  assert.match(prompt, /Observed baseline evidence/); assert.match(prompt, /AssertionError: sum\(2,3\) must equal 5/);
  assert.ok(run.facts.some(fact => fact.kind === "context"));
  assert.equal(f.memory.operations.length, 0);
  const order = ["prepare", "diagnose", "recall", "edit", "validate", "review"].map(id => run.events.findIndex(event => event.phase === id));
  assert.deepEqual([...order].sort((a, b) => a - b), order); assert.ok(order.every(index => index >= 0));
  const baseline = JSON.stringify(run.baseline);
  // A repository setting change between review repairs must not invalidate the comparison.
  f.project.checks = [{ command: "not-the-original-command", args: [] }];
  f.project.runtime = { mode: "container", image: "invalid-fixture-image", toolchain: "changed", requirements: [], notes: [] };
  await f.workflow.action(run, "fix"); await settled(f.workflow, run);
  assert.equal(run.status, "awaiting_memory"); assert.equal(JSON.stringify(run.baseline), baseline);
  assert.deepEqual(run.checks.map(check => check.code), [0, 0]);
  const evidence = JSON.parse(await readFile(path.join(f.workflow.artifacts(run), "baseline.json"), "utf8"));
  assert.equal(evidence.baseSha, run.baseSha); assert.equal(evidence.checks[1].code, 1);
  const entries = await f.workflow.journal.entries();
  assert.ok(entries.some(entry => JSON.stringify(entry.payload).includes("AssertionError: sum(2,3) must equal 5")));
});

test("a passing feature-request baseline is recorded honestly and still reaches coding and review", async () => {
  const f = await fixture();
  await writeFile(path.join(f.repo, "sum.mjs"), "export const sum = (a,b) => a + b;\n");
  await git(f.repo, ["add", "."]); await git(f.repo, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", "Passing baseline"]);
  const run = await f.workflow.create(f.project, "Add a regression comment for this feature request."); await settled(f.workflow, run);
  assert.equal(run.status, "awaiting_memory"); assert.equal(run.attempt, 1);
  assert.equal(run.baseline!.checks[0].code, 0); assert.deepEqual(run.baseline!.checks[0].observations, []);
  assert.match(await readFile(path.join(f.workflow.artifacts(run), "task.md"), "utf8"), /No failing baseline was observed/);
  assert.equal(run.checks[0].code, 0); assert.equal(run.findings.length, 0);
});

test("baseline launch errors retain an incomplete result and prevent Aider from editing", async () => {
  const f = await fixture(); f.project.checks = [{ command: "automatecli-no-such-check-executable", args: [] }];
  const run = await f.workflow.create(f.project, "Fix sum only after baseline diagnostics."); await settled(f.workflow, run);
  assert.equal(run.status, "blocked"); assert.equal(run.attempt, 0);
  assert.equal(run.baseline!.checks[0].code, null); assert.match(run.baseline!.checks[0].error!, /Cannot launch/);
  assert.equal(run.baseline!.completedAt, undefined); assert.equal(run.checks.length, 0);
  assert.equal((await readFile(path.join(run.worktree, "sum.mjs"), "utf8")).replaceAll("\r\n", "\n"), await readFile(path.join(f.repo, "sum.mjs"), "utf8"));
  assert.match(await readFile(path.join(f.workflow.artifacts(run), "baseline.json"), "utf8"), /Cannot launch/);
});

test("baseline commands that rewrite committed source are blocked with their actual output retained", async () => {
  const f = await fixture(); f.project.checks = [{ command: process.execPath, args: ["-e", "require('fs').writeFileSync('sum.mjs','rewritten'); console.log('rewrote tracked source')"] }];
  const run = await f.workflow.create(f.project, "Correct sum with a trustworthy before/after comparison."); await settled(f.workflow, run);
  assert.equal(run.status, "blocked"); assert.equal(run.attempt, 0); assert.match(run.error!, /modified committed source/);
  assert.equal(run.baseline!.checks[0].code, 0); assert.match(run.baseline!.checks[0].output, /rewrote tracked source/);
  assert.equal(run.baseline!.completedAt, undefined);
  assert.equal(await readFile(path.join(f.repo, "sum.mjs"), "utf8"), "export const sum = (a,b) => a - b;\n");
});

 test("smart context creates implementation phases and sends passing and failing evidence to coding", async () => {
  const f = await fixture(); f.project.smartContext = true; f.store.data.settings.reviewMode = "selected-model";
  let reviews = 0;
  f.workflow.textGenerator = async (_settings, prompt) => {
    if (prompt.startsWith("Review this candidate")) { reviews++; return '{"findings":[]}'; }
    assert.match(prompt, /Historical validation ledger/); assert.match(prompt, /Current task/);
    if (prompt.startsWith("Create a concise")) return JSON.stringify({ phases: [{ id: "arithmetic", title: "Correct arithmetic", description: "Fix sum.mjs and preserve checks", dependencies: [], permittedFiles: ["sum.mjs"], acceptanceCriteria: ["sum(2,3) equals 5"] }] });
    const run = f.store.data.runs[0];
    const context = JSON.parse(await readFile(path.join(f.workflow.artifacts(run), "phase-1-1-context.json"), "utf8"));
    return JSON.stringify({ edits: [{ path: "sum.mjs", baseHash: context.targets[0].baseHash, changes: [{ search: "a - b", replace: "a + b" }] }] });
  };
  const run = await f.workflow.create(f.project, "Correct the sum implementation with phased validation."); await settled(f.workflow, run);
  assert.equal(run.status, "awaiting_memory"); assert.equal(run.phases.find(phase => phase.id === "plan")?.status,"done");
  assert.match(run.implementationPlan || "", /Correct arithmetic/);
  assert.equal(reviews, 1, "coding-model review completes without Greptile");
  const packet = JSON.parse(await readFile(path.join(f.workflow.artifacts(run), "phase-1-1-context.json"), "utf8"));
  assert.match(packet.packet.text, /Historical validation ledger/); assert.ok(run.contextPacket);
  assert.equal(run.implementationPhases?.[0].status, "verified");
});
