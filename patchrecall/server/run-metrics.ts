import type { Run } from "./types";
import type { RetryCause } from "./retry";

export const metricCategories = ["context", "model", "apply", "validation", "fallback", "persistence", "review", "agent"] as const;
export type MetricCategory = typeof metricCategories[number];
export type OperationStats = { calls: number; failed: number; cancelled: number; totalMs: number; maxMs: number; lastMs: number };
export type RunMetrics = {
  version: 1; startedAt: string; updatedAt: string; durationMs: number; sessions: number; active: boolean; incomplete?: boolean;
  outcome: "running" | "candidate-ready" | "findings" | "completed" | "no-change" | "blocked" | "cancelled";
  operations: Partial<Record<MetricCategory, OperationStats>>;
  counters: { editExecutions: number; corrections: number; fallbacks: number; /** Model HTTP requests repeated after a transient failure. */ retries?: number; retriesByCause?: Partial<Record<RetryCause, number>> };
  samples: { category: MetricCategory; purpose?: string; phase?: number; attempt: number; ms: number; status: "ok" | "failed" | "cancelled"; at: string }[];
};
export const emptyStats = (): OperationStats => ({ calls: 0, failed: 0, cancelled: 0, totalMs: 0, maxMs: 0, lastMs: 0 });
export function metricsFor(run: Run): RunMetrics {
  return run.metrics ||= { version: 1, startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), durationMs: 0, sessions: 0, active: false, outcome: "running", operations: {}, counters: { editExecutions: 0, corrections: 0, fallbacks: 0 }, samples: [] };
}
/** Counts one retried model request, so the performance view and the reliability report can see it. */
export function recordRetryMetric(run: Run, cause: RetryCause) {
  const counters = metricsFor(run).counters;
  counters.retries = (counters.retries ?? 0) + 1;
  const byCause = counters.retriesByCause ||= {};
  byCause[cause] = (byCause[cause] ?? 0) + 1;
}
export function addTiming(stats: OperationStats, ms: number, status: "ok" | "failed" | "cancelled") {
  ms = Math.max(0, Number.isFinite(ms) ? ms : 0);
  stats.calls++; stats.totalMs += ms; stats.lastMs = ms; stats.maxMs = Math.max(stats.maxMs, ms);
  if (status === "failed") stats.failed++; if (status === "cancelled") stats.cancelled++;
}
export function beginTiming(run: Run, category: MetricCategory, purpose?: string, phase?: number) {
  const metrics = metricsFor(run), start = performance.now(), attempt = run.attempt;
  let finished = false;
  return (status: "ok" | "failed" | "cancelled" = "ok") => {
    if (finished) return; finished = true;
    const ms = Math.max(0, performance.now() - start), at = new Date().toISOString();
    addTiming(metrics.operations[category] ||= emptyStats(), ms, status);
    metrics.samples.push({ category, purpose, phase, attempt, ms, status, at });
    if (metrics.samples.length > 60) metrics.samples.splice(0, metrics.samples.length - 60);
    metrics.updatedAt = at;
  };
}
export async function measureRun<T>(run: Run, category: MetricCategory, operation: () => Promise<T>, options: { purpose?: string; phase?: number; signal?: AbortSignal; passed?: (result: T) => boolean } = {}): Promise<T> {
  const finish = beginTiming(run, category, options.purpose, options.phase);
  try { const result = await operation(); finish(options.passed?.(result) === false ? "failed" : "ok"); return result; }
  catch (error) { finish(options.signal?.aborted && options.signal.reason?.name !== "PhaseDeadlineError" ? "cancelled" : "failed"); throw error; }
}
export function measureRunSync<T>(run: Run, category: MetricCategory, operation: () => T): T {
  const finish = beginTiming(run, category);
  try { const result = operation(); finish(); return result; } catch (error) { finish("failed"); throw error; }
}
export function beginRunSession(run: Run) {
  const metrics = metricsFor(run), start = performance.now(); metrics.active = true; metrics.outcome = "running"; metrics.sessions++;
  let finished = false;
  return () => {
    if (finished) return; finished = true;
    metrics.durationMs += Math.max(0, performance.now() - start); metrics.active = false; metrics.updatedAt = new Date().toISOString();
    metrics.outcome = run.status === "awaiting_memory" ? "candidate-ready" : run.status === "awaiting_fix" ? "findings" : run.status === "cancelled" ? "cancelled" : run.status === "completed" ? (!run.diff && run.implementationPhases?.every(phase => phase.status === "no-change-needed") ? "no-change" : "completed") : "blocked";
  };
}
export function summarizeMetrics(runs: Run[]) {
  const measured = runs.filter(run => run.metrics), settled = measured.filter(run => !run.metrics!.active), timed = settled.filter(run => !run.metrics!.incomplete);
  const verified = (run: Run) => Boolean(run.candidateSha && run.candidateSha === run.reviewedSha && run.phases.some(phase => phase.id === "review" && phase.status === "done") && run.checks.length && run.checks.every(check => check.code === 0 && !check.error) && !run.findings.length);
  const successful = settled.filter(run => ["candidate-ready", "completed"].includes(run.metrics!.outcome) && verified(run));
  const percentile = (values: number[], p: number) => { values.sort((a, b) => a - b); return values.length ? values[Math.ceil(values.length * p) - 1] : null; };
  const operations: Partial<Record<MetricCategory, OperationStats>> = {};
  let editExecutions = 0, corrections = 0, fallbacks = 0;
  for (const run of measured) {
    const m = run.metrics!; editExecutions += m.counters.editExecutions; corrections += m.counters.corrections; fallbacks += m.counters.fallbacks;
    for (const category of metricCategories) {
      const source = m.operations[category]; if (!source) continue;
      const dest = operations[category] ||= emptyStats(); dest.calls += source.calls; dest.failed += source.failed; dest.cancelled += source.cancelled; dest.totalMs += source.totalMs; dest.maxMs = Math.max(dest.maxMs, source.maxMs); dest.lastMs = source.lastMs;
    }
  }
  return { measuredRuns: measured.length, unmeasuredRuns: runs.length - measured.length, settledRuns: settled.length, timedRuns: timed.length, incompleteRuns: measured.filter(run => run.metrics!.incomplete).length, verifiedCandidates: successful.length, completedRuns: settled.filter(run => run.status === "completed").length, noChangeRuns: settled.filter(run => run.metrics!.outcome === "no-change").length, successfulRate: settled.length ? successful.length / settled.length : null, fallbackRate: editExecutions ? fallbacks / editExecutions : null, editExecutions, corrections, fallbacks, p50Ms: percentile(timed.map(run => run.metrics!.durationMs), .5), p95Ms: percentile(timed.map(run => run.metrics!.durationMs), .95), successfulP50Ms: percentile(successful.filter(run => !run.metrics!.incomplete).map(run => run.metrics!.durationMs), .5), operations };
}
