import { DownloadSimple } from "@phosphor-icons/react";
import type { Run } from "../../server/types";
import { verifyVerdictLabels } from "../../server/status";
import { checkPassed } from "../../server/diagnostics";
import { recordedVerifyVerdict } from "../../server/verification";
import { connectionsRoute } from "../../server/ui-routes";
import { integrityChecked, needsReviewerSetup, reviewerView } from "@/lib/verify-presentation";

const short = (sha: string) => sha.slice(0, 8);

/** What a verify run concluded and the evidence behind it. Check results and review findings stay in the tabs below. */
export function VerifyResult({ run, onOpenEngines, onOpenContext }: { run: Run; onOpenEngines?: () => void; onOpenContext?: () => void }) {
  const verify = run.verify;
  if (run.kind !== "verify" || !verify) return null;
  const verdict = recordedVerifyVerdict(run);
  const finished = Boolean(verdict) && run.status !== "cancelled";
  const review = run.phases.find(phase => phase.id === "review");
  const reviewer = reviewerView(verify.reviewer, review?.status, finished);
  const total = run.baseline?.plan.length ?? 0;
  // Only checks that actually ran are counted, so an unfinished side never reads as failures.
  const side = (results: Run["checks"], where: string) => results.length >= total ? `${results.filter(checkPassed).length} of ${total} at ${where}` : results.length ? `${results.filter(checkPassed).length} of ${results.length} run so far at ${where}` : `Not run yet at ${where}`;
  return <>
    <section className="candidate-receipt verify-verdict" data-verified={verdict?.status === "verified" ? "true" : "false"} data-verdict={verdict?.status ?? "pending"} aria-label="Verification result">
      <div className="candidate-receipt-heading"><span>Verification result</span><strong>{verdict ? verifyVerdictLabels[verdict.status] : run.status === "cancelled" ? "Stopped" : "In progress"}</strong></div>
      <dl>
        <div><dt>Head</dt><dd>{verify.headRef} <code title={run.candidateSha}>{short(run.candidateSha)}</code></dd></div>
        <div><dt>Base</dt><dd>{verify.baseRef ?? "Merge base"} <code title={run.baseSha}>{short(run.baseSha)}</code></dd></div>
        <div><dt>Checks passing</dt><dd>{total ? `${side(run.baseline?.checks ?? [], "base")} · ${side(run.checks, "head")}` : "None configured"}</dd></div>
      </dl>
      {finished && verdict && <ul className="verify-reasons" aria-label="Reasons">{verdict.reasons.map((reason, index) => <li key={index}>{reason}</li>)}</ul>}
      {finished && needsReviewerSetup(run) && <p className="verify-setup">No reviewer could run for this project. Choose a review model that runs on this machine in <button type="button" className="text-link" onClick={onOpenEngines}>{connectionsRoute.label}</button>, or allow hosted review in <button type="button" className="text-link" onClick={onOpenContext}>Project context</button>.</p>}
    </section>
    <section className="verify-facts" aria-label="Verification details">
      <dl>
        <div><dt>Test integrity</dt><dd>{verify.integrity.length ? <ul>{verify.integrity.map((flag, index) => <li key={index}><code>{flag.file}</code> {flag.reason}</li>)}</ul> : integrityChecked(run) ? "No deterministic test-integrity flags. Semantic weakening can still require human review." : "Not checked yet."}</dd></div>
        <div><dt>Reviewer</dt><dd>{reviewer.summary}{reviewer.details.length > 0 && <small>{reviewer.details.join(" · ")}</small>}{reviewer.disclosure && <small className="verify-disclosure">{reviewer.disclosure}</small>}</dd></div>
        <div><dt>Evidence</dt><dd>{verdict ? <span className="verify-downloads"><a className="text-link" href={`/api/runs/${run.id}/evidence.md`} download><DownloadSimple size={16} weight="regular" />evidence.md</a><a className="text-link" href={`/api/runs/${run.id}/evidence.json`} download><DownloadSimple size={16} weight="regular" />evidence.json</a></span> : "Written when the run finishes."}</dd></div>
      </dl>
    </section>
  </>;
}
