import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseDiffStats, formatRunOutcome, getRecentRunsSummary, formatRunDuration, groupRunsByDay, compareRuns } from "../server/history-summary";
import { Store } from "../server/store";
import { Api } from "../server/api";
import type { Run } from "../server/types";

test("parseDiffStats handles null, undefined, empty string, and malformed inputs", () => {
  assert.deepEqual(parseDiffStats(null), { additions: 0, deletions: 0 });
  assert.deepEqual(parseDiffStats(undefined), { additions: 0, deletions: 0 });
  assert.deepEqual(parseDiffStats(""), { additions: 0, deletions: 0 });
  assert.deepEqual(parseDiffStats(123 as any), { additions: 0, deletions: 0 });
});

test("parseDiffStats accurately counts additions and deletions while ignoring diff headers", () => {
  const diff = [
    "--- a/src/index.ts",
    "+++ b/src/index.ts",
    "@@ -1,5 +1,7 @@",
    "-const old = 1;",
    "+const updated = 2;",
    "+const extra = 3;",
    " const stable = 4;",
    "--- a/src/util.ts",
    "+++ b/src/util.ts",
    "@@ -10,3 +10,2 @@",
    "-deleteMe();",
    "+keepMe();",
  ].join("\n");

  const stats = parseDiffStats(diff);
  assert.equal(stats.additions, 3);
  assert.equal(stats.deletions, 2);
});

test("formatRunOutcome handles empty, null, and malformed run inputs safely", () => {
  assert.equal(formatRunOutcome(null), "No run data available");
  assert.equal(formatRunOutcome(undefined), "No run data available");
  assert.equal(formatRunOutcome({} as any), "No files changed, No checks run, Review not run.");
});

test("formatRunOutcome generates structured one-line outcome exactly matching spec", () => {
  const mockDiff = [
    "--- a/file1.ts",
    "+++ b/file1.ts",
    ...Array(42).fill("+addedLine();"),
    ...Array(7).fill("-removedLine();"),
  ].join("\n");

  const run: Partial<Run> = {
    status: "completed",
    changedFiles: ["src/a.ts", "src/b.ts", "src/c.ts"],
    diff: mockDiff,
    checks: [
      { command: { command: "npm", args: ["test"] }, code: 0, output: "pass", at: "" },
      { command: { command: "npm", args: ["run", "lint"] }, code: 0, output: "pass", at: "" },
    ],
    findings: [],
    reviewedSha: "sha12345",
  };

  const outcome = formatRunOutcome(run);
  assert.equal(outcome, "Changed 3 files (+42 −7), 2/2 checks passed, 0 review findings.");
});

test("formatRunOutcome handles stopped and blocked runs cleanly", () => {
  const stoppedRun: Partial<Run> = {
    status: "cancelled",
    changedFiles: ["index.ts"],
    diff: "+newCode();\n",
  };
  assert.equal(formatRunOutcome(stoppedRun), "Stopped by you · Changed 1 file (+1 −0)");

  const blockedRun: Partial<Run> = {
    status: "blocked",
    changedFiles: ["index.ts"],
    diff: "+fix();\n-broken();\n",
    checks: [
      { command: { command: "npm", args: ["test"] }, code: 1, output: "fail", at: "" },
    ],
    error: "Validation still fails at attempt limit",
  };
  assert.equal(formatRunOutcome(blockedRun), "Changed 1 file (+1 −1), 0/1 checks passed, blocked at attempt limit");
});

test("getRecentRunsSummary aggregates statistics across the last 5 runs", () => {
  const emptySummary = getRecentRunsSummary([]);
  assert.equal(emptySummary.totalRuns, 0);
  assert.match(emptySummary.summaryText, /No runs recorded yet/);

  const runs: Partial<Run>[] = [
    {
      id: "r1",
      status: "completed",
      changedFiles: ["a.ts", "b.ts"],
      diff: "+a\n+b\n-c\n", // +2, -1
      checks: [{ command: { command: "test", args: [] }, code: 0, output: "", at: "" }],
      findings: [],
    },
    {
      id: "r2",
      status: "awaiting_memory",
      changedFiles: ["c.ts"],
      diff: "+c\n+d\n", // +2, -0
      checks: [{ command: { command: "test", args: [] }, code: 0, output: "", at: "" }],
      findings: [{ id: "f1", file: "c.ts", severity: "low", body: "note" }],
    },
    {
      id: "r3",
      status: "blocked",
      changedFiles: [],
      diff: "",
      checks: [{ command: { command: "test", args: [] }, code: 1, output: "", at: "" }],
      findings: [],
    },
  ];

  const summary = getRecentRunsSummary(runs);
  assert.equal(summary.totalRuns, 3);
  assert.equal(summary.successfulRuns, 2);
  assert.equal(summary.blockedOrFailedRuns, 1);
  assert.equal(summary.totalAdditions, 4);
  assert.equal(summary.totalDeletions, 1);
  assert.equal(summary.totalFilesModified, 3);
  assert.equal(summary.checksPassed, 2);
  assert.equal(summary.checksTotal, 3);
  assert.equal(summary.findingsTotal, 1);
  assert.match(summary.summaryText, /In the last 3 runs: 2\/3 checks passed/);
});

test("formatRunDuration formats elapsed run time safely and handles edge cases", () => {
  assert.equal(formatRunDuration(null), "0s");
  assert.equal(formatRunDuration(undefined), "0s");
  assert.equal(formatRunDuration("invalid-date"), "0s");
  assert.equal(formatRunDuration("2026-10-23T10:00:00.000Z", undefined, "running"), "Running");

  // 45 seconds duration
  const start = "2026-10-23T10:00:00.000Z";
  const end45s = "2026-10-23T10:00:45.000Z";
  assert.equal(formatRunDuration(start, end45s, "completed"), "45s");

  // Long runs read in hours and minutes
  assert.equal(formatRunDuration(start, "2026-10-23T18:06:25.000Z", "completed"), "8h 6m");
  assert.equal(formatRunDuration(start, "2026-10-23T12:00:10.000Z", "completed"), "2h");

  // 1 minute 24 seconds duration
  const end84s = "2026-10-23T10:01:24.000Z";
  assert.equal(formatRunDuration(start, end84s, "completed"), "1m 24s");

  // Exact 2 minutes duration
  const end120s = "2026-10-23T10:02:00.000Z";
  assert.equal(formatRunDuration(start, end120s, "completed"), "2m");
});

test("groupRunsByDay groups runs by day header and handles null/empty safely", () => {
  assert.deepEqual(groupRunsByDay(null), []);
  assert.deepEqual(groupRunsByDay([]), []);
  assert.deepEqual(groupRunsByDay([null as any, {} as any]), []);

  const now = new Date();
  const todayIso = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 10, 0, 0).toISOString();
  const todayLaterIso = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 14, 0, 0).toISOString();
  const yesterdayIso = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 11, 0, 0).toISOString();

  const runs = [
    { id: "r1", createdAt: todayLaterIso },
    { id: "r2", createdAt: todayIso },
    { id: "r3", createdAt: yesterdayIso },
  ];

  const groups = groupRunsByDay(runs);
  assert.equal(groups.length, 2);
  assert.match(groups[0].dayLabel, /^Today · /);
  assert.equal(groups[0].runs.length, 2);
  assert.match(groups[1].dayLabel, /^Yesterday · /);
  assert.equal(groups[1].runs.length, 1);
});

test("compareRuns creates side-by-side comparison contrasting memory on vs memory off", () => {
  const runA: Partial<Run> = {
    id: "run-mem-on",
    task: "Fix tax calculation precision",
    projectName: "finance-app",
    branch: "patchrecall/tax-fix",
    status: "completed",
    createdAt: "2026-10-23T10:00:00.000Z",
    updatedAt: "2026-10-23T10:01:15.000Z",
    attempt: 1,
    changedFiles: ["tax.ts"],
    diff: "+taxCalculation(4);\n-taxCalculation(2);\n",
    checks: [{ command: { command: "npm", args: ["test"] }, code: 0, output: "pass", at: "" }],
    findings: [],
    facts: [
      { uuid: "f1", fact: "Always round financial values to 4 decimal places.", source: [] },
      { uuid: "f2", fact: "Use BigDecimal for monetary conversions.", source: [] },
    ],
    memoryNote: "Always round financial values to 4 decimal places.",
  };

  const runB: Partial<Run> = {
    id: "run-mem-off",
    task: "Fix tax calculation precision",
    projectName: "finance-app",
    branch: "patchrecall/tax-fix-cold",
    status: "blocked",
    createdAt: "2026-10-23T09:00:00.000Z",
    updatedAt: "2026-10-23T09:03:00.000Z",
    attempt: 3,
    changedFiles: ["tax.ts", "util.ts"],
    diff: "+calc();\n",
    checks: [{ command: { command: "npm", args: ["test"] }, code: 1, output: "fail", at: "" }],
    findings: [{ id: "find1", file: "tax.ts", severity: "high", body: "Precision loss" }],
    facts: [], // Cold / Memory Off
  };

  const result = compareRuns(runA, runB);

  assert.equal(result.runA.id, "run-mem-on");
  assert.equal(result.runA.memoryFactsCount, 2);
  assert.equal(result.runA.checksPassed, 1);
  assert.equal(result.runA.attempts, 1);

  assert.equal(result.runB.id, "run-mem-off");
  assert.equal(result.runB.memoryFactsCount, 0);
  assert.equal(result.runB.checksPassed, 0);
  assert.equal(result.runB.attempts, 3);

  // Assert contrast summaries highlight memory on vs memory off
  assert.match(result.contrast.memorySummary, /Memory active on Run A \(2 facts recalled\) vs cold\/no memory on Run B \(0 facts\)/);
  assert.match(result.contrast.checksSummary, /Run A passed 1\/1 checks; Run B passed 0\/1 checks/);
  assert.match(result.contrast.attemptsSummary, /Run A required 1 attempt\(s\) \(1m 15s\); Run B required 3 attempt\(s\) \(3m\)/);
});

test("Api exposes GET /api/runs/compare?a=:id&b=:id endpoint", async () => {
  const storeDir = await mkdtemp(path.join(tmpdir(), "store-compare-test-"));
  try {
    const store = new Store(storeDir);
    await store.load();

    const runA: Run = {
      id: "run-comp-1",
      projectId: "proj-1",
      projectName: "my-app",
      task: "Task Alpha",
      createdAt: "2026-10-23T10:00:00.000Z",
      updatedAt: "2026-10-23T10:01:00.000Z",
      status: "completed",
      phases: [],
      attempt: 1,
      branch: "attempt-1",
      worktree: "/tmp",
      baseSha: "shaA",
      candidateSha: "shaA",
      reviewedSha: "shaA",
      settings: {} as any,
      facts: [{ uuid: "f1", fact: "Fact A", source: [] }],
      findings: [],
      checks: [{ command: { command: "test", args: [] }, code: 0, output: "", at: "" }],
      diff: "+code",
      changedFiles: ["a.ts"],
      events: [],
    };

    const runB: Run = {
      id: "run-comp-2",
      projectId: "proj-1",
      projectName: "my-app",
      task: "Task Beta",
      createdAt: "2026-10-23T10:00:00.000Z",
      updatedAt: "2026-10-23T10:02:00.000Z",
      status: "blocked",
      phases: [],
      attempt: 2,
      branch: "attempt-2",
      worktree: "/tmp",
      baseSha: "shaB",
      candidateSha: "shaB",
      reviewedSha: "shaB",
      settings: {} as any,
      facts: [],
      findings: [],
      checks: [{ command: { command: "test", args: [] }, code: 1, output: "", at: "" }],
      diff: "",
      changedFiles: [],
      events: [],
    };

    store.data.runs.push(runA, runB);
    await store.save();

    const api = new Api(store, "http://127.0.0.1:3000");

    // 1. Success compare
    {
      let status = 0;
      let payload = "";
      const req: any = { method: "GET", url: "/api/runs/compare?a=run-comp-1&b=run-comp-2", headers: { host: "127.0.0.1:3000" } };
      const res: any = { writeHead: (c: number) => { status = c; }, end: (d: string) => { payload = d; }, setHeader: () => {} };
      await api.handle(req, res);
      assert.equal(status, 200);
      const data = JSON.parse(payload);
      assert.equal(data.runA.id, "run-comp-1");
      assert.equal(data.runB.id, "run-comp-2");
      assert.ok(data.contrast.memorySummary);
    }

    // 2. Missing params -> 400
    {
      let status = 0;
      let payload = "";
      const req: any = { method: "GET", url: "/api/runs/compare?a=run-comp-1", headers: { host: "127.0.0.1:3000" } };
      const res: any = { writeHead: (c: number) => { status = c; }, end: (d: string) => { payload = d; }, setHeader: () => {} };
      await api.handle(req, res);
      assert.equal(status, 400);
    }

    // 3. Unknown run -> 404
    {
      let status = 0;
      let payload = "";
      const req: any = { method: "GET", url: "/api/runs/compare?a=run-comp-1&b=unknown-run", headers: { host: "127.0.0.1:3000" } };
      const res: any = { writeHead: (c: number) => { status = c; }, end: (d: string) => { payload = d; }, setHeader: () => {} };
      await api.handle(req, res);
      assert.equal(status, 404);
    }
  } finally {
    await rm(storeDir, { recursive: true, force: true });
  }
});


test("formatRunOutcome states a verify run's verdict reason, but a stopped verify run reads as stopped", () => {
  const run: Partial<Run> = { kind: "verify", status: "completed", changedFiles: ["a.ts"], verify: { headRef: "fix-branch", integrity: [], verdict: { status: "verified", reasons: ["All 2 check(s) pass on the candidate commit abc12345."] } } };
  assert.equal(formatRunOutcome(run), "All 2 check(s) pass on the candidate commit abc12345.");
  assert.match(formatRunOutcome({ ...run, status: "cancelled" }), /^Stopped by you/);
});

test("history text does not turn missing evidence into success", () => {
  const blocked = (id: string): Partial<Run> => ({ id, status: "blocked", changedFiles: [], diff: "", checks: [], findings: [] });
  const noChecks = getRecentRunsSummary([blocked("a"), blocked("b")]);
  assert.match(noChecks.summaryText, /no checks recorded/);
  assert.doesNotMatch(noChecks.summaryText, /100%|0\/0/);
  assert.match(getRecentRunsSummary([blocked("a")]).summaryText, /no checks recorded/);
  // A review is bound to the commit it read: findings of an earlier commit say nothing about this candidate.
  const stale = formatRunOutcome({ status: "completed", changedFiles: ["a.ts"], diff: "+a\n", checks: [{ command: { command: "npm", args: ["test"] }, code: 0, output: "", at: "" }], findings: [], candidateSha: "new", reviewedSha: "old" });
  assert.match(stale, /review covers an earlier commit/);
  assert.doesNotMatch(stale, /0 review findings/);
});

test("run comparison counts recalled lessons, not the repository context every run receives", () => {
  const withContextOnly: Partial<Run> = { id: "a", facts: [{ uuid: "c1", fact: "Repository context: README", source: [], kind: "context" }] };
  const withLesson: Partial<Run> = { id: "b", facts: [{ uuid: "o1", fact: "Checked candidate: earlier fix", source: ["run-1"], kind: "checked" }] };
  const result = compareRuns(withContextOnly, withLesson);
  assert.equal(result.runA.memoryFactsCount, 0);
  assert.match(result.contrast.memorySummary, /Cold\/no memory on Run A \(0 facts\) vs memory active on Run B \(1 facts recalled\)/);
});
