"use client";
import { useEffect, useRef, useState } from "react";
import type { Run } from "../../server/types";
import type { MetricCategory, OperationStats, summarizeMetrics } from "../../server/run-metrics";
import { Timer } from "@phosphor-icons/react";
import { Button } from "./ui/button";

const labels: Record<MetricCategory, string> = { context: "Context selection", model: "Model requests", apply: "Applying edits", validation: "Validation commands", fallback: "Autonomous fallback", persistence: "State saves", review: "Review", agent: "Agent execution" };
const duration = (ms: number | null | undefined) => ms == null ? "Not measured" : ms < 1000 ? `${Math.round(ms)} ms` : ms < 60000 ? `${(ms / 1000).toFixed(1)} s` : `${(ms / 60000).toFixed(1)} min`;
function TimingTable({ operations }: { operations: Partial<Record<MetricCategory, OperationStats>> }) {
  return <div className="performance-table-wrap"><table className="performance-table"><caption className="sr-only">Measured operation durations</caption><thead><tr><th scope="col">Operation</th><th scope="col">Calls</th><th scope="col">Total</th><th scope="col">Average</th><th scope="col">Max</th><th scope="col">Failed / stopped</th></tr></thead><tbody>{(Object.keys(labels) as MetricCategory[]).map(category => {
    const stats = operations[category];
    return <tr key={category}><th scope="row">{labels[category]}</th><td>{stats?.calls ?? "—"}</td><td>{duration(stats?.totalMs)}</td><td>{duration(stats?.calls ? stats.totalMs / stats.calls : undefined)}</td><td>{duration(stats?.maxMs)}</td><td>{stats ? `${stats.failed} / ${stats.cancelled}` : "—"}</td></tr>;
  })}</tbody></table></div>;
}
export function RunPerformance({ run }: { run: Run }) {
  const metrics = run.metrics;
  return <details className="performance-disclosure"><summary><Timer size={16} weight="regular" aria-hidden="true" />Execution timing<span>{metrics ? `${duration(metrics.durationMs)} recorded${metrics.active ? " · running" : ""}` : "Historical run · not measured"}</span></summary>{metrics ? <>
    <dl className="performance-facts"><div><dt>Outcome</dt><dd>{metrics.outcome.replaceAll("-", " ")}</dd></div><div><dt>Edit executions</dt><dd data-lead={metrics.counters.editExecutions != null}>{metrics.counters.editExecutions}</dd></div><div><dt>Format corrections</dt><dd>{metrics.counters.corrections}</dd></div><div><dt>Autonomous fallbacks</dt><dd>{metrics.counters.fallbacks} / {metrics.counters.editExecutions}</dd></div></dl>
    {metrics.incomplete && <p className="evidence-qualifier">Timing was interrupted by a process restart. Recorded duration is a lower bound and is excluded from latency percentiles.</p>}
    <p className="evidence-qualifier">Recorded processing time excludes waiting for your decision. Running-session time is added when the operation settles. Categories can overlap: model review is part of both model and review time. Agent execution includes its internal work; individual model calls inside an external CLI are not observable.</p>
    <p className="evidence-qualifier">Phase corrections use the same source; phased edits do not launch an autonomous fallback. Local save timings include lock wait and disk work; the newest flush measurement is stored in the next snapshot.</p>
    <TimingTable operations={metrics.operations} />
  </> : <p className="evidence-qualifier">This run predates timing instrumentation. No timings or fallback counts have been inferred from its logs.</p>}</details>;
}
type Summary = ReturnType<typeof summarizeMetrics> & { persistence?: OperationStats };
export function PerformanceReport({ initiallyOpen = false }: { initiallyOpen?: boolean }) {
  const [report, setReport] = useState<Summary | null>(null), [loading, setLoading] = useState(false), [error, setError] = useState("");
  const [expanded, setExpanded] = useState(initiallyOpen);
  const busy = useRef(false);
  useEffect(() => { if (initiallyOpen) void load(); }, [initiallyOpen]);
  async function load() {
    if (busy.current) return; busy.current = true; setLoading(true); setError("");
    try {
      const response = await fetch("/api/metrics", { cache: "no-store", signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw Error("The performance report could not be loaded. Try again.");
      setReport(await response.json());
    } catch (error) { setError((error as Error).message); } finally { busy.current = false; setLoading(false); }
  }
  return <details className="performance-disclosure" open={expanded} onToggle={event => { setExpanded(event.currentTarget.open); if (event.currentTarget.open && !report && !loading) void load(); }}><summary>Performance report <span>Measured runs only</span></summary><Button variant="secondary" size="small" disabled={loading} onClick={() => void load()}>{loading ? "Loading…" : "Refresh measurements"}</Button>{error && <p role="alert">{error}</p>}{report && <>
    <dl className="performance-facts"><div><dt>Measured / historical</dt><dd data-lead={report.measuredRuns != null}>{report.measuredRuns} / {report.unmeasuredRuns}</dd></div><div><dt>Verified candidates / settled runs</dt><dd>{report.verifiedCandidates} / {report.settledRuns}</dd></div><div><dt>User-finished runs</dt><dd>{report.completedRuns}</dd></div><div><dt>Median / p95 processing time</dt><dd>{duration(report.p50Ms)} / {duration(report.p95Ms)}</dd></div><div><dt>Median verified candidate</dt><dd>{duration(report.successfulP50Ms)}</dd></div><div><dt>Fallback frequency</dt><dd>{report.fallbackRate == null ? "No edit samples" : `${report.fallbacks} / ${report.editExecutions} · ${Math.round(report.fallbackRate * 100)}%`}</dd></div><div><dt>Format corrections</dt><dd>{report.corrections}</dd></div><div><dt>No-change outcomes</dt><dd>{report.noChangeRuns}</dd></div></dl>
    <p className="evidence-qualifier">{report.timedRuns} settled runs have complete session timing. {report.incompleteRuns} runs have interrupted timing and are excluded from latency percentiles.</p>
    <p className="evidence-qualifier">Verified candidates passed configured checks and review for the same commit with no findings. No-change and failed outcomes remain in the settled-run denominator. Percentiles describe these measured runs; they are not a before/after speed comparison.</p>
    <TimingTable operations={report.operations} />
    {report.persistence && <p className="evidence-qualifier">Current server: {report.persistence.calls} saves; {report.persistence.failed} failed; average {duration(report.persistence.calls ? report.persistence.totalMs / report.persistence.calls : null)}. These server totals reset on restart.</p>}
  </>}{!report && !loading && !error && <p className="evidence-qualifier">Open this report to load measurements.</p>}</details>;
}
