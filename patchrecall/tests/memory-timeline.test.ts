import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildMemoryTimeline } from "../server/memory-timeline";
import { Store } from "../server/store";
import { Api } from "../server/api";
import type { Project, Run } from "../server/types";

test("buildMemoryTimeline handles empty, null, or malformed inputs safely", () => {
  const result1 = buildMemoryTimeline(null as any, []);
  assert.equal(result1.timeline.length, 0);
  assert.equal(result1.stats.total, 0);

  const result2 = buildMemoryTimeline({ id: "" } as any, null as any);
  assert.equal(result2.timeline.length, 0);

  const mockProject: Project = {
    id: "p1",
    name: "test-proj",
    path: "/tmp/test",
    namespace: "ns1",
    baseBranch: "main",
    language: "TypeScript",
    createdAt: new Date().toISOString(),
    setup: [],
    checks: [],
  };

  const result3 = buildMemoryTimeline(mockProject, [null as any, {} as any]);
  assert.equal(result3.timeline.length, 0);
  assert.equal(result3.stats.total, 0);
});

test("buildMemoryTimeline extracts accepted conventions and verified outcomes with sync status and usage tracking", () => {
  const mockProject: Project = {
    id: "p-alpha",
    name: "alpha-proj",
    path: "/tmp/alpha",
    namespace: "ns_alpha",
    baseBranch: "main",
    language: "TypeScript",
    createdAt: "2026-10-20T10:00:00.000Z",
    setup: [],
    checks: [],
    pinnedMemories: ["conv-run-1"],
  };

  const run1: Run = {
    id: "run-1",
    projectId: "p-alpha",
    projectName: "alpha-proj",
    task: "Implement BigDecimal utility",
    createdAt: "2026-10-21T10:00:00.000Z",
    updatedAt: "2026-10-21T10:05:00.000Z",
    status: "completed",
    phases: [{ id: "review", status: "done", detail: "Recorded review" }],
    attempt: 1,
    branch: "attempt-1",
    worktree: "/tmp/alpha",
    baseSha: "sha1",
    candidateSha: "cand1",
    reviewedSha: "cand1", integrity: { baseSha: "sha1", candidateSha: "cand1", flags: [] },
    settings: {} as any,
    facts: [],
    findings: [],
    checks: [{ command: { command: "npm", args: ["test"] }, code: 0, commitSha: "cand1", output: "pass", at: "2026-10-21T10:04:00.000Z" }],
    diff: "+code",
    changedFiles: ["math.ts"],
    events: [],
    memoryNote: "Always round financial values to 4 decimal places.",
    memoryReceipts: [
      { id: "rcpt-1", kind: "accepted", status: "synced", createdAt: "2026-10-21T10:05:00.000Z", attempts: 1 },
      { id: "rcpt-2", kind: "outcome", status: "synced", createdAt: "2026-10-21T10:04:30.000Z", attempts: 1 },
    ],
  };

  const run2: Run = {
    id: "run-2",
    projectId: "p-alpha",
    projectName: "alpha-proj",
    task: "Calculate tax rates",
    createdAt: "2026-10-22T10:00:00.000Z",
    updatedAt: "2026-10-22T10:05:00.000Z",
    status: "completed",
    phases: [{ id: "review", status: "done", detail: "Recorded review" }],
    attempt: 1,
    branch: "attempt-2",
    worktree: "/tmp/alpha",
    baseSha: "cand1",
    candidateSha: "cand2",
    reviewedSha: "cand2", integrity: { baseSha: "cand1", candidateSha: "cand2", flags: [] },
    settings: {} as any,
    // Run 2 used the memory from Run 1!
    facts: [
      {
        uuid: "f1",
        fact: "Always round financial values to 4 decimal places.",
        source: ["AutomateCLI run run-1; journal rcpt-1"],
      },
    ],
    findings: [],
    checks: [{ command: { command: "npm", args: ["test"] }, code: 0, commitSha: "cand2", output: "pass", at: "2026-10-22T10:04:00.000Z" }],
    diff: "+tax",
    changedFiles: ["tax.ts"],
    events: [],
    memoryReceipts: [
      { id: "rcpt-3", kind: "outcome", status: "pending", createdAt: "2026-10-22T10:04:30.000Z", attempts: 1 },
    ],
  };

  const result = buildMemoryTimeline(mockProject, [run1, run2]);

  // Total items: run1 convention + run1 outcome + run2 outcome = 3
  assert.equal(result.timeline.length, 3);
  assert.equal(result.stats.total, 3);
  assert.equal(result.stats.accepted, 1);
  assert.equal(result.stats.outcomes, 2);

  // conv-run-1 was pinned in mockProject.pinnedMemories, so it must be first!
  const first = result.timeline[0];
  assert.equal(first.id, "conv-run-1");
  assert.equal(first.pinned, true);
  assert.equal(first.kind, "accepted");
  assert.equal(first.what, "Always round financial values to 4 decimal places.");
  assert.equal(first.syncStatus, "synced");
  // It was used in run-2!
  assert.equal(first.usedInLaterRunsCount, 1);
  assert.deepEqual(first.usedInRunIds, ["run-2"]);

  // Outcome for run-2 is pending
  const outcome2 = result.timeline.find(i => i.id === "outcome-run-2");
  assert.ok(outcome2);
  assert.equal(outcome2.syncStatus, "pending");
  assert.equal(outcome2.usedInLaterRunsCount, 0);
});

test("Api serves GET /api/projects/:id/memory/timeline, POST pin, POST edit, and DELETE", async () => {
  const storeDir = await mkdtemp(path.join(tmpdir(), "store-mem-timeline-"));

  try {
    const store = new Store(storeDir);
    await store.load();

    const project: Project = {
      id: "p-timeline-test",
      name: "timeline-test",
      path: "/tmp/timeline-test",
      namespace: "ns_timeline",
      baseBranch: "main",
      language: "TypeScript",
      createdAt: new Date().toISOString(),
      setup: [],
      checks: [],
    };
    store.data.projects.push(project);

    const run: Run = {
      id: "run-timeline-1",
      projectId: "p-timeline-test",
      projectName: "timeline-test",
      task: "Fix formatting bug",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      status: "completed",
      phases: [{ id: "review", status: "done", detail: "Recorded review" }],
      attempt: 1,
      branch: "attempt-1",
      worktree: "/tmp/timeline-test",
      baseSha: "base1",
      candidateSha: "cand1",
      reviewedSha: "cand1", integrity: { baseSha: "base1", candidateSha: "cand1", flags: [] },
      settings: {} as any,
      facts: [],
      findings: [],
      checks: [{ command: { command: "node", args: ["--test"] }, code: 0, commitSha: "cand1", output: "ok", at: new Date().toISOString() }],
      diff: "",
      changedFiles: [],
      events: [],
      memoryNote: "Always check for undefined parameters.",
      memoryReceipts: [
        { id: "rcpt-t1", kind: "accepted", status: "synced", createdAt: new Date().toISOString(), attempts: 1 },
      ],
    };
    store.data.runs.push(run);
    await store.save();

    const api = new Api(store, "http://127.0.0.1:3000");

    // 1. GET timeline
    {
      let status = 0;
      let payload = "";
      const req: any = { method: "GET", url: "/api/projects/p-timeline-test/memory/timeline", headers: { host: "127.0.0.1:3000" } };
      const res: any = { writeHead: (c: number) => { status = c; }, end: (d: string) => { payload = d; }, setHeader: () => {} };
      await api.handle(req, res);
      assert.equal(status, 200);
      const data = JSON.parse(payload);
      assert.equal(data.timeline.length, 2); // 1 convention + 1 verified outcome
      assert.equal(data.stats.accepted, 1);
      assert.equal(data.stats.outcomes, 1);
    }

    // 2. POST pin
    {
      let status = 0;
      let payload = "";
      const req: any = {
        method: "POST",
        url: "/api/projects/p-timeline-test/memory/pin",
        headers: { host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000", "content-type": "application/json" },
        [Symbol.asyncIterator]: async function* () {
          yield Buffer.from(JSON.stringify({ id: "conv-run-timeline-1", pinned: true }));
        },
      };
      const res: any = { writeHead: (c: number) => { status = c; }, end: (d: string) => { payload = d; }, setHeader: () => {} };
      await api.handle(req, res);
      assert.equal(status, 200);
      assert.ok(project.pinnedMemories?.includes("conv-run-timeline-1"));
    }

    // 3. POST edit
    {
      let status = 0;
      let payload = "";
      const req: any = {
        method: "POST",
        url: "/api/projects/p-timeline-test/memory/edit",
        headers: { host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000", "content-type": "application/json" },
        [Symbol.asyncIterator]: async function* () {
          yield Buffer.from(JSON.stringify({ id: "conv-run-timeline-1", note: "Always validate non-null parameters strictly." }));
        },
      };
      const res: any = { writeHead: (c: number) => { status = c; }, end: (d: string) => { payload = d; }, setHeader: () => {} };
      await api.handle(req, res);
      assert.equal(status, 200);
      assert.equal(run.memoryNote, "Always validate non-null parameters strictly.");
    }

    // 4. POST delete
    {
      let status = 0;
      let payload = "";
      const req: any = {
        method: "POST",
        url: "/api/memory/delete",
        headers: { host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000", "content-type": "application/json" },
        [Symbol.asyncIterator]: async function* () {
          yield Buffer.from(JSON.stringify({ projectId: "p-timeline-test", uuid: "conv-run-timeline-1" }));
        },
      };
      const res: any = { writeHead: (c: number) => { status = c; }, end: (d: string) => { payload = d; }, setHeader: () => {} };
      await api.handle(req, res);
      assert.equal(status, 200);
      assert.equal(run.memoryNote, undefined);
    }
  } finally {
    await rm(storeDir, { recursive: true, force: true });
  }
});
