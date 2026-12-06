import type { Run } from "../../server/types";
import { candidateEligibility } from "../../server/verification";
import { checkPassed } from "../../server/diagnostics";

/** A summary of recorded evidence; the detailed checks and review remain in their tabs. */
export function CandidateReceipt({ run }: { run: Run }) {
  if (run.kind === "ask" || (!run.candidateSha && !run.reviewedSha && !run.checks.length)) return null;
  const eligibility = candidateEligibility(run), verified = eligibility.eligible;
  const passed = run.checks.filter(checkPassed).length;
  const review = run.phases.find(phase => phase.id === "review");
  const reviewText = run.reviewError ? "Review incomplete" : review?.status === "skipped" ? "Review skipped" : review?.status === "running" ? "Review in progress" : review?.status === "failed" ? "Review incomplete" : review?.status === "done" && run.reviewedSha ? `${run.findings.length} review finding${run.findings.length === 1 ? "" : "s"}` : "Review not recorded";
  const mismatchedChecks = run.checks.some(check => !run.candidateSha || check.commitSha !== run.candidateSha);
  return <section className="candidate-receipt" data-verified={verified ? "true" : "false"} aria-label="Candidate evidence receipt">
    <div className="candidate-receipt-heading"><span>Candidate evidence</span><strong>{verified ? "Checks passed · review clear" : "Evidence not verified"}</strong></div>
    <dl>
      <div><dt>Candidate</dt><dd>{run.candidateSha ? <code title={run.candidateSha}>{run.candidateSha.slice(0, 12)}</code> : "Not recorded"}</dd></div>
      <div><dt>Checks</dt><dd>{run.checks.length ? `${passed} of ${run.checks.length} recorded passed` : "None recorded"}</dd></div>
      <div><dt>Review</dt><dd>{reviewText}{run.reviewedSha && <> · <code title={run.reviewedSha}>{run.reviewedSha.slice(0, 12)}</code></>}</dd></div>
    </dl>
    {mismatchedChecks && <p>Some check commits are missing or differ from the candidate.</p>}
    {run.candidateSha && run.reviewedSha && run.candidateSha !== run.reviewedSha && <p>The reviewed commit differs from the candidate.</p>}
    {/* Every reason the candidate is not verified is listed once; the two identity notes above already state their own. */}
    {!verified && <ul className="receipt-reasons" aria-label="Why this candidate is not verified">{eligibility.blockers.filter(blocker => !(blocker.code === "check_identity" && mismatchedChecks) && !(blocker.code === "review" && run.candidateSha && run.reviewedSha && run.candidateSha !== run.reviewedSha)).map((blocker, index) => <li key={index}>{blocker.reason}</li>)}</ul>}
  </section>;
}
