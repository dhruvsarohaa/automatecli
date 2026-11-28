import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beginRunSession, beginTiming, measureRun, metricsFor, summarizeMetrics } from "../server/run-metrics";
import { Store } from "../server/store";
import { WorkspacePoller } from "../src/lib/workspace-sync";
import type { Run } from "../server/types";
import { persistedRun } from "./fixtures/persisted-run";

function run(id = "metrics"): Run {
  return persistedRun({ id, status: "running", attempt: 1, phases: [{ id: "edit", status: "running", detail: "Building" }] });
}
test("timings capture success, nonzero validation, errors and cancellation without source data", async () => {
  const r = run();
  assert.equal(await measureRun(r, "model", async () => { await delay(5); return "private model response"; }, { purpose: "edit", phase: 1 }), "private model response");
  await measureRun(r, "validation", async () => ({ code: 1 }), { passed: result => result.code === 0 });
  await assert.rejects(measureRun(r, "apply", async () => { throw Error("private source details"); }));
  const controller = new AbortController(); controller.abort();
  await assert.rejects(measureRun(r, "model", async () => { throw controller.signal.reason; }, { signal: controller.signal }));
  assert.ok(r.metrics!.operations.model!.totalMs > 0); assert.equal(r.metrics!.operations.model!.calls, 2);
  assert.equal(r.metrics!.operations.model!.cancelled, 1); assert.equal(r.metrics!.operations.validation!.failed, 1); assert.equal(r.metrics!.operations.apply!.failed, 1);
  assert.ok(!JSON.stringify(r.metrics).includes("private"));
});
test("samples stay bounded and timing/session completion is idempotent", async () => {
  const r = run(), finishSession = beginRunSession(r);
  for (let i = 0; i < 100; i++) { const finish = beginTiming(r, "context"); finish(); finish("failed"); }
  await delay(5); r.status = "awaiting_memory"; finishSession(); finishSession();
  assert.equal(r.metrics!.samples.length, 60); assert.equal(r.metrics!.operations.context!.calls, 100); assert.equal(r.metrics!.operations.context!.failed, 0);
  assert.equal(r.metrics!.sessions, 1); assert.equal(r.metrics!.active, false); assert.equal(r.metrics!.outcome, "candidate-ready"); assert.ok(r.metrics!.durationMs > 0);
});
test("aggregate report separates verified work, no-change, failures, historical and interrupted samples", () => {
  const success = run("success"); const sm = metricsFor(success); sm.durationMs = 100; sm.outcome = "candidate-ready";
  sm.counters = { editExecutions: 2, corrections: 1, fallbacks: 0 };
  success.candidateSha = success.reviewedSha = "candidate"; success.baseSha = "base"; success.integrity = { baseSha: "base", candidateSha: "candidate", flags: [] }; success.checks = [{ command: { command: "npm", args: ["test"] }, code: 0, commitSha: "candidate", output: "", at: "" }]; success.phases.push({ id: "review", status: "done", detail: "Reviewed" });
  const failure = run("failure"); const fm = metricsFor(failure); fm.durationMs = 300; fm.outcome = "blocked"; fm.counters = { editExecutions: 2, corrections: 0, fallbacks: 1 };
  const noChange = run("no-change"); const nm = metricsFor(noChange); nm.durationMs = 200; nm.outcome = "no-change"; noChange.status = "completed";
  const interrupted = run("interrupted"); const im = metricsFor(interrupted); im.durationMs = 0; im.incomplete = true; im.outcome = "blocked";
  const report = summarizeMetrics([success, failure, noChange, interrupted, run("historical")]);
  assert.equal(report.measuredRuns, 4); assert.equal(report.unmeasuredRuns, 1); assert.equal(report.verifiedCandidates, 1); assert.equal(report.noChangeRuns, 1);
  assert.equal(report.successfulRate, .25); assert.equal(report.fallbackRate, .25); assert.equal(report.corrections, 1);
  assert.equal(report.p50Ms, 200); assert.equal(report.p95Ms, 300); assert.equal(report.successfulP50Ms, 100); assert.equal(report.incompleteRuns, 1);
  success.reviewedSha = "stale"; assert.equal(summarizeMetrics([success]).verifiedCandidates, 0);
  assert.equal(summarizeMetrics([]).p50Ms, null); assert.equal(summarizeMetrics([]).fallbackRate, null);
});
test("run metrics survive persistence; restart marks incomplete session timing instead of inventing duration", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "metrics-store-"));
  try {
    const store = new Store(directory); await store.load(); const r = run(); store.data.runs.push(r); beginRunSession(r);
    await measureRun(r, "context", async () => {}); await store.save(r); await store.save(r);
    const saved = JSON.parse(await readFile(store.stateFile, "utf8")); assert.equal(saved.runs[0].metrics.operations.context.calls, 1); assert.ok(saved.runs[0].metrics.operations.persistence.calls >= 1);
    const reloaded = new Store(directory); await reloaded.load();
    const metrics = reloaded.data.runs[0].metrics!; assert.equal(metrics.active, false); assert.equal(metrics.incomplete, true); assert.equal(metrics.outcome, "blocked"); assert.equal(summarizeMetrics(reloaded.data.runs).p50Ms, null);
    assert.ok(store.persistence.measurements!.calls >= 2);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
test("polling catches synchronous read errors and request deadlines without overlapping refreshes", async () => {
  let errors = 0, healthy = 0;
  const sync = new WorkspacePoller(() => { throw Error("sync error"); }, () => healthy++, () => errors++, () => 60000);
  await sync.refresh(); sync.stop(); assert.equal(errors, 1); assert.equal(healthy, 0);
  let aborted = false;
  const timeout = new WorkspacePoller(signal => new Promise<void>((_resolve, reject) => { signal.addEventListener("abort", () => { aborted = true; reject(signal.reason); }, { once: true }); }), () => healthy++, () => errors++, () => 60000, 20);
  const first = timeout.refresh(); assert.equal(timeout.refresh(), first); await first; timeout.stop();
  assert.equal(aborted, true); assert.equal(errors, 2); assert.equal(healthy, 0);
});
