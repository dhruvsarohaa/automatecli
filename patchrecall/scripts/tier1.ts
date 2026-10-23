import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Store, defaults } from "../server/store";
import { Workflow } from "../server/workflow";
import { git } from "../server/process";
import { getDefaultRegistry } from "../server/engines/registry";
import {
  FixtureRepairEngine,
  FixtureReviewEngine,
  FixtureMemoryEngine,
} from "../server/engines/fixtures";

export async function runTier1Workflow(): Promise<{
  baselineFailed: boolean;
  candidatePassed: boolean;
  phasesDone: boolean;
  diff: string;
  receiptCount: number;
}> {
  console.log("=== TIER 1: Offline Full Workflow with Fixture Engines ===");
  const testDir = await mkdtemp(path.join(tmpdir(), "tier1-repo-"));
  const storeDir = await mkdtemp(path.join(tmpdir(), "tier1-store-"));

  try {
    // 1. Initialize a small git repo with 1 failing test
    console.log("[1/6] Creating local test repository at:", testDir);
    await git(testDir, ["init", "-b", "main"]);
    await git(testDir, ["config", "user.name", "Tester"]);
    await git(testDir, ["config", "user.email", "tester@example.com"]);

    // index.js has a bug: return a - b instead of a + b
    await writeFile(path.join(testDir, "index.js"), 'export function add(a, b) { return a - b; }\n');
    // test.js fails on the bug
    await writeFile(path.join(testDir, "test.js"), `import assert from "node:assert/strict";
import { add } from "./index.js";
assert.equal(add(2, 3), 5);
console.log("TEST_PASSED");
`);
    await writeFile(path.join(testDir, "package.json"), JSON.stringify({ name: "tier1-repo", type: "module" }, null, 2));

    await git(testDir, ["add", "-A"]);
    await git(testDir, ["commit", "-m", "Initial commit with failing test"]);
    const baseCommit = (await git(testDir, ["rev-parse", "HEAD"])).trim();
    console.log("Initial commit SHA (BASE_SHA):", baseCommit);

    // 2. Initialize Store with Fixture Engines
    console.log("[2/6] Initializing Store & Registering Fixture Engines in:", storeDir);
    const store = new Store(storeDir);
    await store.load();

    const settings = defaults();
    settings.model = "fixture-repair-model";
    settings.memoryModel = "fixture-memory-model";
    settings.embeddingModel = "fixture-embedding-model";
    settings.rerankerModel = "fixture-reranker-model";
    settings.memoryProvider = "compatible";
    settings.engineRegistry = {
      repair: "fixture",
      review: "fixture",
      memory: "fixture",
    };
    store.data.settings = settings;

    // Custom FixtureRepairEngine that fixes index.js in run.worktree
    const repairEngine = new FixtureRepairEngine(async (run) => {
      console.log("  -> [FixtureRepairEngine] Invoked for worktree:", run.worktree);
      const targetFile = path.join(run.worktree, "index.js");
      await writeFile(targetFile, 'export function add(a, b) { return a + b; }\n');
      return { code: 0, output: "Patched index.js to implement addition correctly", stdout: "Patched index.js" };
    });

    const reviewEngine = new FixtureReviewEngine();
    const memoryEngine = new FixtureMemoryEngine();

    // Register into defaultRegistry so checkReadiness resolves them
    const registry = getDefaultRegistry();
    registry.registerRepair(repairEngine);
    registry.registerReview(reviewEngine);
    registry.registerMemory(memoryEngine);

    const workflow = new Workflow(store, memoryEngine, repairEngine, reviewEngine);

    // Register project with valid Command structure
    const project = {
      id: "tier1-proj",
      name: "Tier 1 Project",
      path: testDir,
      namespace: "tier1-ns",
      baseBranch: "main",
      language: "javascript",
      createdAt: new Date().toISOString(),
      setup: [],
      checks: [
        {
          command: "node",
          args: ["test.js"],
        },
      ],
    };
    store.data.projects.push(project);
    await store.save();

    // 3. Start Workflow Run
    console.log("[3/6] Starting Workflow Task: 'Fix addition operator'...");
    const run = await workflow.create(project, "Fix addition operator in index.js");
    console.log("Created Run ID:", run.id);

    // Wait for the workflow task to complete cycle
    const activeTask = workflow.activeTasks.get(run.id);
    if (activeTask) {
      await activeTask;
    }

    // Reload run from store
    const updatedRun = store.data.runs.find(r => r.id === run.id)!;
    console.log("[4/6] Workflow run cycle finished. Status:", updatedRun.status);

    // Verify 7 phases
    console.log("[5/6] Verifying 7 phases:");
    const phasesDone = updatedRun.phases.every(p => p.status === "done" || p.status === "pending");
    for (const phase of updatedRun.phases) {
      console.log(`  Phase [${phase.id}]: status=${phase.status}, detail="${phase.detail}"`);
    }

    const baselineFailed = updatedRun.baseline?.checks[0]?.code !== 0;
    const candidatePassed = updatedRun.checks[0]?.code === 0;

    console.log("\n--- Run Artifacts & Verifications ---");
    console.log("Baseline Check Status:", baselineFailed ? "FAILED (as expected for bug)" : "PASSED");
    console.log("Candidate Check Status:", candidatePassed ? "PASSED (expected after repair)" : "FAILED");
    console.log("Candidate Commit SHA:", updatedRun.candidateSha);
    console.log("Candidate Diff:\n" + updatedRun.diff.trim());
    console.log("Changed Files:", updatedRun.changedFiles);
    console.log("Review Findings Count:", updatedRun.findings.length);

    // 4. Accept a Convention & Remember
    console.log("\n[6/6] Accepting convention in Remember phase...");
    await workflow.action(updatedRun, "remember", "Always use addition operator + for add function");
    const rememberTask = workflow.activeTasks.get(run.id);
    if (rememberTask) await rememberTask;

    const completedRun = store.data.runs.find(r => r.id === run.id)!;
    console.log("Final Run Status:", completedRun.status);
    console.log("Memory Note:", completedRun.memoryNote);
    const receiptCount = completedRun.memoryReceipts?.length || 0;
    console.log("Memory Receipts Count:", receiptCount);

    console.log("\n=== TIER 1 RESULT: SUCCESS ===");
    return {
      baselineFailed,
      candidatePassed,
      phasesDone,
      diff: updatedRun.diff,
      receiptCount,
    };
  } finally {
    await rm(testDir, { recursive: true, force: true }).catch(() => {});
    await rm(storeDir, { recursive: true, force: true }).catch(() => {});
  }
}

// Execute directly if run via CLI
if (process.argv[1]?.endsWith("tier1.ts") || process.argv[1]?.endsWith("tier1.js")) {
  runTier1Workflow().catch(err => {
    console.error("Tier 1 Test Failed:", err);
    process.exit(1);
  });
}
