"use client";

import { useEffect, useState } from "react";
import { ArrowClockwise, ArrowRight, Brain } from "@phosphor-icons/react";
import { api } from "@/lib/api";
import { Button } from "./ui/button";
import type { LearningRecord } from "../../server/learning";

type RecordSummary = Pick<LearningRecord, "id" | "role" | "runId" | "attempt" | "disposition" | "evidence"> & { fixture: boolean };
type Inbox = { enabled: boolean; automaticWeightUpdates: false; records: RecordSummary[] };

export function LearningInbox({ onRun }: { onRun?: (id: string) => void }) {
  const [inbox, setInbox] = useState<Inbox>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);
  const [limit, setLimit] = useState(10);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError("");
    void api<Inbox>("learning", undefined, controller.signal).then(data => { if (!controller.signal.aborted) setInbox(data); }).catch(error => { if (!controller.signal.aborted) setError(error.message); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [revision]);
  return <details className="connection-disclosure learning-inbox"><summary><Brain size={18} weight="regular" /><span><strong>Learning inbox</strong><small>Local examples · manual approval before training</small></span><ArrowRight size={16} weight="regular" /></summary><div className="disclosure-content">
    <p className="learning-qualification">Examples start in quarantine. Rights approval, independent checks and human labels are required before the local training pipeline uses them. Queries do not automatically update model weights.</p>
    <div className="learning-record-heading"><p role="status">{loading ? "Reading local examples…" : inbox ? `${inbox.records.length} example(s) · new capture ${inbox.enabled ? "enabled" : "disabled"}` : "Inbox unavailable"}</p><Button type="button" size="small" variant="secondary" disabled={loading} onClick={() => setRevision(value => value + 1)}><ArrowClockwise size={16} weight="regular" />Refresh inbox</Button></div>
    {error && <p className="insight-notice" role="alert">{error}</p>}
    {inbox && !inbox.records.length && <p className="learning-qualification">Repair and review attempts will appear here when learning capture is enabled. Repository questions do not create training examples.</p>}
    {inbox?.records.slice(0, limit).map(record => <article key={record.id} className="learning-record"><div className="learning-record-heading"><h3>{record.role === "fixer" ? "Repair example" : "Review example"} · attempt {record.attempt}</h3><span>{record.disposition === "quarantine" ? "Quarantined" : record.disposition === "approved" ? "Manually approved" : "Rejected"}</span></div><div className="learning-record-meta"><code title={record.evidence.candidateSha}>{record.evidence.candidateSha?.slice(0, 12) || "No immutable candidate"}</code><span>{record.evidence.checkCount} recorded check(s)</span><span>{record.fixture ? "Fixture evidence" : "Recorded run evidence"}</span></div><p className="learning-qualification">{record.evidence.checksPassed ? "Candidate checks passed." : "Complete matching check evidence is unavailable."} {record.evidence.reviewedSha === record.evidence.candidateSha && !!record.evidence.reviewedSha ? `${record.evidence.findings} review finding(s) recorded.` : "No complete matching review is recorded."} These examples reconstruct supervision from local evidence; they are not a transcript of every engine request.</p>{record.evidence.limitations.length > 0 && <details><summary>Capture limitations</summary><ul>{record.evidence.limitations.map((limitation, index) => <li key={index}>{limitation}</li>)}</ul></details>}{onRun && <Button type="button" size="small" variant="secondary" onClick={() => onRun(record.runId)}>Open run evidence<ArrowRight size={16} weight="regular" /></Button>}</article>)}
    {inbox && inbox.records.length > limit && <Button type="button" variant="secondary" size="small" onClick={() => setLimit(value => value + 10)}>Show more examples</Button>}
  </div></details>;
}
