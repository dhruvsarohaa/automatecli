import { useState, type ReactNode } from "react";
import { Brain, CheckCircle, TerminalWindow, Trash, WarningCircle } from "@phosphor-icons/react";
import { Button } from "./ui/button";
import { api } from "@/lib/api";
import type { CheckResult, Fact, Run } from "../../server/types";
import { checkLabel, checkPassed } from "../../server/diagnostics";
import { ErrorMessage, dateLabel } from "./workspace-shared";
import { checkIdentity } from "@/lib/evidence-presentation";

export function ActivityLog({ run }: { run: Run }) {
  const [events, setEvents] = useState<Run["events"]>([]);
  const [cursor, setCursor] = useState<number | null | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  async function load() {
    if (loading) return; setLoading(true); setError("");
    try {
      const page = await api<{ events: Run["events"]; nextBefore: number | null }>(`runs/${run.id}/events${cursor !== undefined && cursor !== null ? `?before=${cursor}` : ""}`, undefined, AbortSignal.timeout(10000));
      setEvents(previous => [...page.events, ...previous]); setCursor(page.nextBefore);
    } catch (error) { setError((error as Error).message); } finally { setLoading(false); }
  }
  const seen = new Set<string>();
  const visible = [...events, ...run.events].filter(event => { const key = JSON.stringify(event); if (seen.has(key)) return false; seen.add(key); return true; });
  return <details className="activity-log" onToggle={event => { if (event.currentTarget.open && cursor === undefined && !loading) void load(); }}><summary><TerminalWindow size={16} weight="regular" />Activity log<span>Recent evidence</span></summary><div>{error && <ErrorMessage message={error} />}{cursor !== null && <Button variant="secondary" size="small" disabled={loading} onClick={() => void load()}>{loading ? "Loading evidence…" : "Load older events"}</Button>}{visible.map((event, index) => <div className="log-line" key={index}><time>{new Date(event.at).toLocaleTimeString()}</time><pre>{event.message}</pre></div>)}</div></details>;
}
export function EmptyEvidence({ icon, text }: { icon: ReactNode; text: string }) { return <div className="empty-evidence">{icon}<p>{text}</p></div>; }
/** A candidate result only counts for the candidate when it ran on that exact commit; otherwise it is shown as a different commit's result. */
function CandidateCell({ check, candidateSha }: { check?: CheckResult; candidateSha: string }) {
  if (!check) return <td>Not run</td>;
  const identity = checkIdentity(check, candidateSha);
  if (identity.state === "match") return <td className={checkPassed(check) ? "check-pass" : "check-fail"}>{checkLabel(check)}</td>;
  return <td className="check-stale">{checkLabel(check)} · <span>{identity.state === "missing" ? "no commit recorded, so it is not tied to this candidate" : `ran on ${identity.text}`}</span></td>;
}
export function CheckComparison({ run }: { run: Run }) {
  if (!run.baseline) return <p className="diagnostic-caption">This historical run has no recorded baseline. Its candidate results are preserved; a before/after claim is unavailable.</p>;
  const baseline = run.baseline;
  const failures = baseline.checks.filter(check => !checkPassed(check));
  const review = run.phases.find(phase => phase.id === "review");
  const reviewed = Boolean(run.reviewedSha) && review?.status === "done";
  const verifying = run.kind === "verify";
  return <section className="check-comparison" aria-label={verifying ? "Base and head comparison" : "Baseline and candidate comparison"}>
    <h3>{verifying ? "Checks at base and head" : "Before and after repair"}</h3>
    <p>{!baseline.completedAt ? "Baseline incomplete. Results below show only commands captured so far." : verifying ? failures.length ? `${failures.length} of ${baseline.checks.length} check(s) did not pass at the base commit.` : "All checks passed at the base commit." : failures.length ? `${failures.length} of ${baseline.checks.length} baseline command(s) did not pass.` : "All baseline checks passed. No failing baseline was observed; this task can still add a feature or refactor."}</p>
    <div className="comparison-table-wrap"><table><caption className="sr-only">{verifying ? "Configured command outcomes at the base and head commits" : `Configured command outcomes before Coding engine edits and in candidate attempt ${run.attempt}`}</caption><thead><tr><th scope="col">Evidence</th><th scope="col">{verifying ? `Base · ${run.baseSha.slice(0, 8)}` : "Before repair"}</th><th scope="col">{verifying ? `Head · ${run.candidateSha.slice(0, 8)}` : `Candidate${run.attempt ? ` · ${run.attempt}` : ""}`}</th></tr></thead><tbody>
      {baseline.plan.map((command, index) => <tr key={index}><th scope="row"><span>Check {index + 1}</span><code>{command.command} {command.args.join(" ")}</code></th><td className={baseline.checks[index] ? checkPassed(baseline.checks[index]) ? "check-pass" : "check-fail" : ""}>{baseline.checks[index] ? checkLabel(baseline.checks[index]) : "Not run"}</td><CandidateCell check={run.checks[index]} candidateSha={run.candidateSha} /></tr>)}
      {!verifying && <tr><th scope="row">Code review</th><td>Not run on baseline</td><td>{reviewed ? `${run.findings.length} finding(s) · ${run.reviewedSha.slice(0, 8)}` : review?.status === "running" ? "Review in progress" : review?.status === "failed" ? "Review incomplete" : "Not yet run"}</td></tr>}
    </tbody></table></div>
    <small>Base <code>{run.baseSha.slice(0, 12)}</code> · Same configured commands and runtime selection. Results apply to these checks; no root cause is inferred.</small>
  </section>;
}
/** `expectedSha` is the commit these checks must belong to (the candidate); baseline checks pass none and only show theirs. */
export function CheckEvidence({ checks, prefix, expectedSha }: { checks: CheckResult[]; prefix: string; expectedSha?: string }) {
  return <>{checks.map((check, index) => {
    const outputId = `${prefix}-check-${index + 1}-output`;
    const identity = checkIdentity(check, expectedSha);
    return <details className="check-result" key={`${prefix}-${index}`} open={!checkPassed(check)}><summary><span className={checkPassed(check) ? "check-pass" : "check-fail"}>{checkPassed(check) ? <CheckCircle size={18} weight="regular" /> : <WarningCircle size={18} weight="regular" />}</span><code>{check.command.command} {check.command.args.join(" ")}</code><span>{checkLabel(check)}</span><span className="check-commit" data-identity={identity.state}>{identity.state === "missing" ? identity.text : <>Commit <code className="evidence-commit" title={identity.sha}>{identity.text}</code></>}</span></summary>
      {(identity.state === "different" || identity.state === "missing") && <p className="diagnostic-execution-error">This result is not tied to the candidate commit, so it does not count as evidence for it.</p>}
      {check.error && <p className="diagnostic-execution-error">{check.error} No successful completion is claimed.</p>}
      {Boolean(check.observations?.length) && <div className="diagnostic-observations"><h4>Observed output</h4><p>A reported location can be a stack frame or dependency; it does not establish the cause.</p><ul>{check.observations!.map((item, itemIndex) => <li key={itemIndex}><a href={`#${outputId}`}>Output line {item.outputLine}</a>{item.file && <code>{item.file}{item.line ? `:${item.line}` : ""}{item.column ? `:${item.column}` : ""}</code>}<span>{item.message}</span></li>)}</ul></div>}
      <pre id={outputId} tabIndex={0} aria-label={`Captured ${prefix} check ${index + 1} output`}>{check.output || "No output captured."}</pre>
    </details>;
  })}</>;
}
export function FactRow({ fact, onDelete }: { fact: Fact; onDelete?: () => void }) {
  return <article className="fact-row"><div className="fact-icon"><Brain size={16} weight="regular" /></div><div><p>{fact.fact}</p><div className="fact-provenance"><span>Fact {fact.uuid.slice(0, 8)}</span>{fact.validAt && <span>Valid {dateLabel(fact.validAt)}</span>}</div><details><summary>Source episodes · {fact.source.length}</summary>{fact.source.length ? fact.source.map(source => <code key={source}>{source}</code>) : <small>No source episode identifiers were returned.</small>}</details></div>{onDelete && <button className="icon-button" aria-label={`Forget fact: ${fact.fact.slice(0, 50)}`} onClick={onDelete}><Trash size={16} weight="regular" /></button>}</article>;
}
