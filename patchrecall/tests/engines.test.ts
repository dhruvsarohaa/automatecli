import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";

import {
  EngineRegistry,
  getDefaultRegistry,
  AiderRepairEngine,
  GreptileReviewEngine,
  GraphitiMemoryEngine,
  FixtureRepairEngine,
  FixtureReviewEngine,
  FixtureMemoryEngine,
  type RepairEngine,
  type ReviewEngine,
  type MemoryEngine,
} from "../server/engines";
import { Store, defaults } from "../server/store";
import { Workflow } from "../server/workflow";
import { Api } from "../server/api";
import { git } from "../server/process";
import { inspectProject } from "../server/projects";

test("EngineRegistry manages adapters, defaults, and attribution metadata", () => {
  const registry = new EngineRegistry();

  // Defaults are registered
  const registered = registry.listRegistered();
  assert.deepEqual(registered.repair, ["aider", "account-cli", "automatecli-fixer"]);
  assert.deepEqual(registered.review, ["greptile", "local-model", "automatecli-reviewer", "none"]);
  assert.deepEqual(registered.memory, ["graphiti"]);

  assert.ok(registry.getRepair("aider") instanceof AiderRepairEngine);
  assert.ok(registry.getReview("greptile") instanceof GreptileReviewEngine);
  assert.ok(registry.getMemory("graphiti") instanceof GraphitiMemoryEngine);

  // Custom engine registration
  const customRepair: RepairEngine = new FixtureRepairEngine();
  const customReview: ReviewEngine = new FixtureReviewEngine();
  const customMemory: MemoryEngine = new FixtureMemoryEngine();

  registry.registerRepair(customRepair);
  registry.registerReview(customReview);
  registry.registerMemory(customMemory);

  assert.equal(registry.getRepair("fixture"), customRepair);
  assert.equal(registry.getReview("fixture"), customReview);
  assert.equal(registry.getMemory("fixture"), customMemory);

  // Fallback to default when unknown id is requested
  assert.ok(registry.getRepair("unknown") instanceof AiderRepairEngine);
  assert.throws(() => registry.getReview("unknown"), /not registered/);
  assert.ok(registry.getMemory("unknown") instanceof GraphitiMemoryEngine);

  // Attributions include upstream licenses and notices
  const attributions = registry.getAttributions();
  assert.equal(attributions.length, 3);
  const aider = attributions.find(a => a.id === "aider")!;
  assert.equal(aider.authors, "Paul Gauthier and contributors");
  assert.equal(aider.license, "Apache License 2.0");
  assert.match(aider.url, /github\.com\/Aider-AI\/aider/);
  assert.match(aider.notice, /Apache License, Version 2\.0/);

  const greptile = attributions.find(a => a.id === "greptile")!;
  assert.equal(greptile.authors, "Greptile AI");
  assert.match(greptile.notice, /MIT License/);

  const graphiti = attributions.find(a => a.id === "graphiti")!;
  assert.equal(graphiti.authors, "Zep Software, Inc. and contributors");
  assert.equal(graphiti.license, "Apache License 2.0");

  // Third party notices include shadcn and IBM Plex
  const notices = registry.getThirdPartyNotices();
  assert.ok(notices.some(n => n.name.includes("shadcn") && n.license === "MIT License"));
  assert.ok(notices.some(n => n.name.includes("IBM Plex") && n.license === "SIL Open Font License"));
});

test("Fixture adapters implement RepairEngine, ReviewEngine, and MemoryEngine contracts", async () => {
  const repair = new FixtureRepairEngine();
  const review = new FixtureReviewEngine();
  const memory = new FixtureMemoryEngine();

  const mockProject = {
    id: "p1",
    name: "test",
    path: "/tmp",
    namespace: "test-ns",
    baseBranch: "main",
    language: "typescript",
    createdAt: new Date().toISOString(),
    setup: [],
    checks: [],
  };
  const mockRun = {
    id: "r1",
    projectId: "p1",
    projectName: "test",
    task: "do something",
    createdAt: "",
    updatedAt: "",
    status: "running" as const,
    phases: [],
    attempt: 1,
    branch: "patchrecall/r1",
    worktree: "/tmp/worktree",
    baseSha: "sha1",
    candidateSha: "sha2",
    reviewedSha: "",
    comparisonBranch: "base-branch",
    originalDirty: false,
    memoryReceipts: [],
    settings: defaults(),
    facts: [],
    findings: [],
    checks: [],
    diff: "",
    changedFiles: [],
    events: [],
  };

  // Repair
  const repairResult = await repair.repair(mockRun, mockProject);
  assert.equal(repairResult.code, 0);
  assert.match(repairResult.output, /Fixture repair completed/);
  const repairReady = await repair.checkReadiness();
  assert.equal(repairReady.ready, true);

  // Review
  const reviewResult = await review.review(mockRun, mockProject);
  assert.deepEqual(reviewResult.findings, []);
  assert.equal(reviewResult.reviewedSha, "sha2");
  const reviewReady = await review.checkReadiness();
  assert.equal(reviewReady.status, "ready");

  // Memory
  const memHealth = await memory.request<{ detail: string }>("health", null, defaults());
  assert.match(memHealth.detail, /Fixture memory engine ready/);

  await memory.request("remember", mockProject, defaults(), { episodeId: "ep-1", name: "Never mutate tests" });
  const facts = await memory.request<Array<{ uuid: string; fact: string }>>("search", mockProject, defaults());
  assert.equal(facts.length, 1);
  assert.equal(facts[0].fact, "Never mutate tests");

  // Search with tombstones
  const tombstoned = await memory.request<Array<{ uuid: string }>>("search", mockProject, defaults(), { tombstones: ["ep-1"] });
  assert.equal(tombstoned.length, 0);

  // Delete
  await memory.request("delete", mockProject, defaults(), { uuid: "ep-1" });
  const afterDelete = await memory.request<Array<{ uuid: string }>>("search", mockProject, defaults());
  assert.equal(afterDelete.length, 0);
});

test("Workflow integrates custom RepairEngine and ReviewEngine adapters seamlessly", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "patchrecall-engines-test-"));
  try {
    const store = new Store(dir);
    await store.load();

    let repairInvoked = false;
    let reviewInvoked = false;

    const customRepair = new FixtureRepairEngine(async (run, project) => {
      repairInvoked = true;
      return { code: 0, output: "Custom repair executed", stdout: "Custom repair executed" };
    });

    const customReview = new FixtureReviewEngine(async (run, project) => {
      reviewInvoked = true;
      return {
        findings: [{ id: "f1", file: "main.ts", line: 10, severity: "warning", body: "Check edge case" }],
        raw: { findings: [] },
        reviewedSha: run.candidateSha,
      };
    });

    const customMemory = new FixtureMemoryEngine();
    const workflow = new Workflow(store, customMemory, customRepair, customReview);

    assert.equal(workflow.repairEngine, customRepair);
    assert.equal(workflow.reviewEngine, customReview);
    assert.equal(workflow.memory, customMemory);

    const run = {
      id: "run-test",
      projectId: "proj-1",
      projectName: "Project",
      task: "Fix a bug",
      createdAt: "",
      updatedAt: "",
      status: "running" as const,
      phases: [],
      attempt: 1,
      branch: "patchrecall/run-test",
      worktree: dir,
      baseSha: "base1",
      candidateSha: "cand1",
      reviewedSha: "",
      comparisonBranch: "base-branch",
      originalDirty: false,
      memoryReceipts: [],
      settings: defaults(),
      facts: [],
      findings: [],
      checks: [],
      diff: "diff --git ...",
      changedFiles: ["main.ts"],
      events: [],
    };
    store.data.projects.push({
      id: "proj-1",
      name: "Project",
      path: dir,
      namespace: "proj-ns",
      baseBranch: "main",
      language: "typescript",
      createdAt: new Date().toISOString(),
      setup: [],
      checks: [],
    });

    // Test edit delegation
    await workflow.edit(run, new AbortController().signal);
    assert.equal(repairInvoked, true);

    // Test review delegation
    const reviewResult = await workflow.reviewEngine.review(run, store.data.projects[0]);
    assert.equal(reviewInvoked, true);
    assert.equal(reviewResult.findings.length, 1);
    assert.equal(reviewResult.findings[0].body, "Check edge case");
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

test("Api exposes /api/engines attribution endpoint and accepts engineRegistry in settings", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "patchrecall-api-engines-"));
  try {
    const store = new Store(dir);
    await store.load();

    const server = createServer();
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    const origin = `http://127.0.0.1:${port}`;
    const api = new Api(store, origin);

    server.on("request", (req, res) => api.handle(req, res));

    // Test GET /api/engines
    const enginesRes = await fetch(`${origin}/api/engines`);
    assert.equal(enginesRes.status, 200);
    const enginesData = await enginesRes.json() as {
      registered: { repair: string[]; review: string[]; memory: string[] };
      attributions: Array<{ id: string; name: string; license: string; authors: string }>;
      notices: Array<{ name: string; license: string }>;
      current: { repair?: string; review?: string; memory?: string };
    };

    assert.ok(Array.isArray(enginesData.registered.repair));
    assert.ok(Array.isArray(enginesData.registered.review));
    assert.ok(Array.isArray(enginesData.registered.memory));
    assert.equal(enginesData.attributions.length, 3);
    assert.ok(enginesData.notices.length >= 2);
    assert.equal(enginesData.current.repair, "aider");
    assert.equal(enginesData.current.review, "greptile");
    assert.equal(enginesData.current.memory, "graphiti");

    // Test POST /api/settings with engineRegistry
    const updatedSettings = {
      ...store.data.settings,
      engineRegistry: {
        repair: "fixture",
        review: "fixture",
        memory: "fixture",
      },
    };

    const saveRes = await fetch(`${origin}/api/settings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify(updatedSettings),
    });
    assert.equal(saveRes.status, 200);
    assert.deepEqual(store.data.settings.engineRegistry, {
      repair: "fixture",
      review: "fixture",
      memory: "fixture",
    });

    server.close();
    await once(server, "close");
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});
