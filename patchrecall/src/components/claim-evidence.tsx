import type { ClaimEvidence, EvidenceBasis } from "../../server/claim-evidence";

const labels: Record<EvidenceBasis, string> = { documented_intent: "Documented intent", code_visible: "Visible in code", configured_infrastructure: "Configured", recorded_test: "Recorded check", inspection: "Static inspection" };

export function ClaimSources({ claim }: { claim?: ClaimEvidence }) {
  if (!claim || claim.status === "unverified" || !claim.references.length) return <span className="claim-unverified">Unverified · evidence not attached</span>;
  return <details className="claim-evidence">
    <summary>{claim.basis.map(basis => <span className="claim-basis" key={basis}>{labels[basis]}</span>)}<span>Evidence ({claim.references.length})</span></summary>
    <ul>{claim.references.map(reference => <li key={reference.id}>
      {reference.file && <code className="claim-location">{reference.file}{reference.startLine ? `:${reference.startLine}${reference.endLine && reference.endLine !== reference.startLine ? `–${reference.endLine}` : ""}` : ""}</code>}
      {reference.symbol && <p>Symbol: <code>{reference.symbol.name}</code> <span>({reference.symbol.kind}, lines {reference.symbol.startLine}–{reference.symbol.endLine})</span></p>}
      <p className="claim-revision">Commit <code>{reference.commitSha.slice(0, 12) || "not recorded"}</code></p>
      {reference.test && <dl className="claim-test"><div><dt>Result</dt><dd data-outcome={reference.test.outcome}>{reference.test.outcome}</dd></div><div><dt>Run</dt><dd><code>{reference.test.runId}</code></dd></div><div><dt>Attempt</dt><dd>{reference.test.stage} · {reference.test.attempt}</dd></div><div><dt>Recorded</dt><dd><time dateTime={reference.test.at}>{new Date(reference.test.at).toLocaleString()}</time></dd></div></dl>}
      {reference.quote && <pre><code>{reference.quote}</code></pre>}
      <p className="evidence-qualifier">{reference.qualification}</p>
    </li>)}</ul>
  </details>;
}
