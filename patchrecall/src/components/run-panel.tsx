import { useEffect, useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import { ArrowClockwise, ArrowRight, ArrowUpRight, Brain, Check, CheckCircle, Code, Copy, DownloadSimple, FileCode, GitBranch, ListChecks, Stop, WarningCircle, WarningOctagon, GearSix } from "@phosphor-icons/react";
import { Button } from "./ui/button";
import { ContributionAction } from "./contribution";
import { ReviewCoverage } from "./execution-profile";
import { CandidateReceipt } from "./candidate-receipt";
import { VerifyResult } from "./verify-result";
import { RunPerformance } from "./run-performance";
import { RecoveryText } from "./recovery-text";
import { ActivityLog, CheckComparison, CheckEvidence, EmptyEvidence, FactRow } from "./run-evidence";
import { runAnnouncement } from "@/lib/run-progress";
import type { RunStatusAction } from "../../server/status";
import { ErrorMessage, Status, dateLabel, finishExplanation, stageName, stages, stoppedPhase } from "./workspace-shared";
import { candidateVerified, historyStatusLabel } from "@/lib/evidence-presentation";
import { cn } from "@/lib/utils";
import { runTitle, stageTitle } from "@/lib/verify-presentation";
import { isPhaseApplied, phaseStatusLabel } from "../../server/phase-status";
import { getRunStatusInfo } from "../../server/status";
import type { PhaseId, Run } from "../../server/types";

/** The one remedy a run status offers. Every kind the status can carry is drawn, so a blocked run never names a fix that has no button. */
function StatusAction({ action, setStage, onOpenSettings }: { action: RunStatusAction; setStage: (value: PhaseId) => void; onOpenSettings?: () => void }) {
  if (action.kind === "view_check") return <Button size="small" variant="secondary" onClick={() => setStage("validate")}><ListChecks size={16} weight="regular" />{action.label}</Button>;
  if (action.kind === "link") return <a className="inline-action-btn" href={action.href} target="_blank" rel="noreferrer">{action.label}<ArrowUpRight size={16} weight="regular" /></a>;
  if (action.kind === "settings" && onOpenSettings) return <Button size="small" variant="secondary" onClick={onOpenSettings}><GearSix size={16} weight="regular" />{action.label}</Button>;
  return null;
}

export function RunPanel({ run, stage: requestedStage, setStage, pending, onAction, onOpenEngines, onOpenContext, onOpenSettings, staleReason }: { run: Run; stage: PhaseId; setStage: (value: PhaseId) => void; pending: string; onAction: (action: string, note?: string) => Promise<void>; onOpenEngines?: () => void; onOpenContext?: () => void; onOpenSettings?: () => void; staleReason?: string }) {
  const [note, setNote] = useState(""); const [copied, setCopied] = useState(false); const [copyFailed, setCopyFailed] = useState(false);
  const reducedMotion = useReducedMotion();
  useEffect(() => { setNote(""); setCopied(false); setCopyFailed(false); }, [run.id]);
  // Keep the selected tab in view inside the tab strip (it scrolls sideways on phones) without scrolling the page.
  useEffect(() => {
    const tab = document.getElementById(`tab-${requestedStage}`), strip = tab?.parentElement;
    if (!tab || !strip || strip.scrollWidth <= strip.clientWidth) return;
    if (tab.offsetLeft < strip.scrollLeft || tab.offsetLeft + tab.offsetWidth > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = tab.offsetLeft - (strip.clientWidth - tab.offsetWidth) / 2;
  }, [requestedStage, run.id]);
  const evidenceStages = stages.filter(item => run.phases.some(phase => phase.id === item.id));
  const stage = evidenceStages.some(item => item.id === requestedStage) ? requestedStage : evidenceStages[0]?.id || "edit";
  const phase = run.phases.find(phase => phase.id === stage) || { status: "pending", detail: "No phase evidence is available." };
  const statusInfo = getRunStatusInfo(run);
  const canAccept = candidateVerified(run);
  const verifying = run.kind === "verify";
  const blockedBanner = run.status === "blocked" && !(verifying && run.verify?.verdict);
  const stop = stoppedPhase(run);
  const stopName = stop ? stageName(run, stop.id) : "";
  const notReached = Boolean(stop) && phase.status === "pending";
  // Each tab carries its phase's state as a small dot, so the tabs alone show how far the run got (the rail is hidden on phones).
  const tabState = (id: PhaseId) => { const status = run.phases.find(item => item.id === id)?.status; return status === "pending" && stop ? "not-reached" : status === "done" && stop && id === "remember" ? "recorded" : status; };
  return <section className="run-panel" aria-label={`${verifying ? "Verification" : "Run"} ${run.id.slice(0, 8)}`}>
    <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">{runAnnouncement(run)}</p>
    {staleReason && <div className="connection-notice run-stale-notice" role="status"><WarningCircle size={16} weight="regular" /><span>These details may be out of date. The last refresh of this run failed: {staleReason}</span></div>}
    <div className="run-panel-header">
      <div className="run-status-cluster">
        <span className="section-heading">{verifying ? "Verification" : "Current attempt"}</span>
        <Status status={run.status} run={run} compact />
        {statusInfo.action && !blockedBanner && <span className="status-inline-action"><StatusAction action={statusInfo.action} setStage={setStage} onOpenSettings={onOpenSettings} /></span>}
        {!verifying && run.status === "awaiting_memory" && (
          <span className="status-inline-action">
            <Button size="small" variant="secondary" title={finishExplanation} disabled={Boolean(pending)} onClick={() => onAction("finish")}>
              Finish (keep evidence)
            </Button>
            <Button size="small" disabled={Boolean(pending) || !canAccept} onClick={() => {
              const el = document.getElementById("memory-note");
              if (el) {
                el.focus();
                el.scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth", block: "center" });
              } else {
                setStage("remember");
                requestAnimationFrame(() => document.getElementById("memory-note")?.focus());
              }
            }}>
              Add convention
            </Button>
          </span>
        )}
      </div>
      <span className="run-id" title={`Run ${run.id}`}>{run.id.slice(0, 8)}</span>
    </div>
    {blockedBanner && (
      <div className="status-action-banner status-action-blocked" role="alert">
        <div className="status-banner-content">
          <WarningOctagon size={18} weight="regular" />
          <div>
            {/* The status beside "Current attempt" already says Blocked, so the banner names where the run stopped. */}
            <strong>{stop ? `Stopped at ${stopName}` : historyStatusLabel(run)}</strong>
            <p><RecoveryText message={statusInfo.explanation} /></p>
          </div>
        </div>
        {statusInfo.action && <div className="status-banner-actions"><StatusAction action={statusInfo.action} setStage={setStage} onOpenSettings={onOpenSettings} /></div>}
      </div>
    )}
    <h2 className="run-task">{runTitle(run)}</h2><div className="run-meta"><span><GitBranch size={16} weight="regular" />{verifying ? run.verify?.headRef : run.branch}</span><span>{dateLabel(run.createdAt)}</span>{run.status === "running" && <button className="text-link" onClick={() => onAction("cancel")} disabled={pending === "cancel"}><Stop size={16} weight="regular" />Stop run</button>}</div>
    {run.error && run.status !== "blocked" && <ErrorMessage message={run.error} />}
    {!verifying && run.executionRecovery && ["blocked", "failed", "cancelled"].includes(run.status) && <div className="run-action-bar"><p>{run.executionRecovery.reason}</p><Button size="small" disabled={Boolean(pending) || run.executionRecovery.decision !== "available"} onClick={() => onAction("resume")}>Resume {run.executionRecovery.stage}<ArrowRight size={16} weight="regular" /></Button></div>}
    {!verifying && !run.executionRecovery && run.phaseResume && ["blocked", "failed", "cancelled"].includes(run.status) && <div className="run-action-bar"><p>Completed phase work is preserved. Resume checks that this candidate is unchanged before continuing.</p><Button size="small" disabled={Boolean(pending)} onClick={() => onAction("resume")}>Resume phase {run.implementationPhases?.[run.phaseResume.index]?.number ?? run.phaseResume.index + 1}<ArrowRight size={16} weight="regular" /></Button></div>}
    {verifying ? <><VerifyResult run={run} onOpenEngines={onOpenEngines} onOpenContext={onOpenContext} /><div className="verify-section"><CheckComparison run={run} /></div></> : <CandidateReceipt run={run} />}
    <div className="evidence-tabs" role="tablist" aria-label="Run evidence">{evidenceStages.map((item, index) => <button role="tab" tabIndex={stage === item.id ? 0 : -1} aria-selected={stage === item.id} aria-controls={`evidence-${item.id}`} id={`tab-${item.id}`} key={item.id} onClick={() => setStage(item.id)} onKeyDown={event => { const offset = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0; if (offset) { event.preventDefault(); const next = evidenceStages[(index + offset + evidenceStages.length) % evidenceStages.length].id; setStage(next); document.getElementById(`tab-${next}`)?.focus(); } }} className={cn(stage === item.id && "selected")} data-state={tabState(item.id)}><i className="tab-state" aria-hidden="true" />{stageName(run, item.id)}{tabState(item.id) === "failed" && <span className="sr-only">, stopped here</span>}{tabState(item.id) === "not-reached" && <span className="sr-only">, not reached</span>}{item.id === "review" && run.findings.length > 0 && <span>{run.findings.length}</span>}</button>)}</div>
    <motion.div key={stage} className="evidence-content" role="tabpanel" id={`evidence-${stage}`} aria-labelledby={`tab-${stage}`} initial={{ opacity: .75 }} animate={{ opacity: 1 }} transition={{ duration: reducedMotion ? .08 : .16 }}>
      <div className="evidence-label"><strong>{stageTitle(run, stage, stages.find(item => item.id === stage)?.title || "")}</strong><span className={cn("phase-state", `phase-${notReached ? "not-reached" : phase.status}`)}>{notReached ? "not reached" : phase.status}</span></div>
      {stage === "prepare" && <EmptyEvidence icon={<GitBranch size={24} weight="regular" />} text={`${phase.detail}. Dependency setup output is preserved in the activity log. Baseline commit: ${run.baseSha.slice(0, 12)}.`} />}
      {stage === "diagnose" && <>{!verifying && <CheckComparison run={run} />}<p className="diagnostic-caption">Locations and messages below are extracted from failing command output. They are observations, not a proven cause.</p>{run.baseline?.checks.length ? <CheckEvidence checks={run.baseline.checks} prefix="baseline" /> : <EmptyEvidence icon={<ListChecks size={24} weight="regular" />} text={phase.detail} />}</>}
      {stage === "recall" && <>{run.facts.length ? run.facts.map(fact => <FactRow key={fact.uuid} fact={fact} />) : <EmptyEvidence icon={<Brain size={24} weight="regular" />} text={phase.status === "done" ? "No matching project memory was found. This run starts with repository context." : phase.detail} />}</>}
      {stage === "edit" && <>
        {run.implementationPhases && run.implementationPhases.length > 0 && (
          <div className="edit-phases-tracker">
            <div className="edit-tracker-header">
              <span className="edit-tracker-title">Implementation progress</span>
              <span className="edit-tracker-status">
                {run.implementationPhases.some(p => p.status === "building")
                  ? `Building Phase ${run.implementationPhases.find(p => p.status === "building")?.number} of ${run.implementationPhases.length}`
                  : `${run.implementationPhases.filter(isPhaseApplied).length} of ${run.implementationPhases.length} phase outcomes · ${run.implementationPhases.filter(p => p.status === "verified").length} checked + reviewed`}
              </span>
            </div>
            <div className="edit-tracker-progress-bar">
              <div
                className="edit-tracker-progress-fill"
                style={{ width: `${Math.round((run.implementationPhases.filter(isPhaseApplied).length / run.implementationPhases.length) * 100)}%` }}
              />
            </div>
            <div className="edit-tracker-stepper">
              {run.implementationPhases.map(p => (
                <div key={p.id || p.number} data-phase-status={p.status} className={cn("tracker-step-card", p.status === "completed" && "step-card-completed", p.status === "building" && "step-card-building", p.status === "pending" && "step-card-pending")}>
                  <div className="step-card-lead">
                    <span className="step-card-icon">
                      {p.status === "verified" ? <Check size={16} weight="regular" /> : p.status === "building" ? <ArrowClockwise className="spin" size={16} weight="regular" /> : p.number}
                    </span>
                    <strong className="step-card-title">Phase {p.number}: {p.title}</strong>
                    <div className="phase-evidence-meta">
                      <span className={cn("step-card-badge", `badge-${p.status}`)}>
                        {phaseStatusLabel(p)}
                      </span>
                      {p.validation?.candidateSha && <code className="evidence-commit" title={p.validation.candidateSha}>{p.validation.candidateSha.slice(0, 12)}</code>}
                    </div>
                  </div>
                  {p.description && <p className="step-card-desc">{p.description.split("\n")[0]?.replace(/^[-*]\s*/, "")}</p>}
                  {p.error && <p className="phase-failure-detail">{p.error}</p>}
                  {!!p.attempts?.length && <details className="phase-attempts"><summary>{p.attempts.length} operation(s) · {Math.round(p.attempts.reduce((sum, attempt) => sum + (attempt.elapsedMs || 0), 0) / 1000)}s</summary>{p.attempts.map((attempt, index) => <p key={index}>Attempt {attempt.attempt} · {attempt.operation} · {attempt.status}{attempt.elapsedMs !== undefined && ` · ${(attempt.elapsedMs / 1000).toFixed(1)}s`}{attempt.error && ` — ${attempt.error}`}{attempt.reason && ` — ${attempt.reason}`}</p>)}</details>}
                </div>
              ))}
            </div>
          </div>
        )}
        {run.diff ? <><div className="diff-heading"><span>{run.changedFiles.length} changed file(s)</span><a className="text-link" href={`/api/runs/${run.id}/patch`} download><DownloadSimple size={16} weight="regular" />Download patch</a></div><div className="diff-view"><pre>{run.diff.split("\n").map((line, index) => <span key={index} className={cn("diff-line", line.startsWith("+") && "diff-add", line.startsWith("-") && "diff-remove", line.startsWith("@@") && "diff-location")}>{line || " "}</span>)}</pre></div></> : <EmptyEvidence icon={<FileCode size={24} weight="regular" />} text={phase.status === "running" ? "Coding engine is building the implementation phases. Active progress is displayed above." : notReached ? `No patch was made. The run stopped at ${stopName}, before Coding engine edited any code.` : phase.status === "failed" ? `No patch was kept. ${phase.detail || "The edit did not complete."}` : "The patch will appear after Coding engine completes its edits."} />}
      </>}
      {stage === "validate" && <>{!verifying && <CheckComparison run={run} />}{run.checks.length ? <CheckEvidence checks={run.checks} prefix={`candidate-${run.attempt}`} expectedSha={run.candidateSha} /> : <EmptyEvidence icon={<ListChecks size={24} weight="regular" />} text={notReached ? `No candidate checks ran. The run stopped at ${stopName}, so there is no candidate to check.` : "Candidate results appear after Coding engine edits. A passing baseline does not claim the candidate passed."} />}</>}
      {stage === "review" && <><ReviewCoverage run={run} />{run.integrity?.flags.map(flag => <ErrorMessage key={`${flag.file}:${flag.kind}`} message={`Test integrity: ${flag.file}: ${flag.reason}`} />)}{run.reviewError && <ErrorMessage message={run.reviewError} />}{run.reviewedSha && <p className="review-sha">Reviewed commit <code>{run.reviewedSha.slice(0, 12)}</code></p>}{run.findings.map(finding => <article className="finding" key={finding.id}><div><span className="finding-severity">{finding.severity}</span><code>{finding.file}{finding.line ? `:${finding.line}` : ""}</code></div><p>{finding.body}</p></article>)}{!run.findings.length && <EmptyEvidence icon={phase.status === "done" ? <CheckCircle size={24} weight="regular" /> : <Code size={24} weight="regular" />} text={phase.status === "done" ? "The configured reviewer returned no findings for this candidate. This feedback is not a guarantee of correctness." : notReached ? `No review ran. The run stopped at ${stopName}, so there is no candidate to review.` : phase.detail || "Review findings appear after the checks pass."} />}</>}
      {stage === "plan" && (
        <div className="plan-display-container">
          {run.implementationPhases && run.implementationPhases.length > 0 ? (
            <div className="plan-phases-breakdown">
              <div className="phases-overview-header">
                <h3>Implementation Phases</h3>
                <span className="phases-overview-count">
                  {run.implementationPhases.filter(isPhaseApplied).length} of {run.implementationPhases.length} phase outcomes
                </span>
              </div>
              <div className="phases-cards-grid">
                {run.implementationPhases.map(p => (
                  <div key={p.id || p.number} data-phase-status={p.status} className={cn("plan-phase-card", p.status === "completed" && "card-completed", p.status === "building" && "card-building", p.status === "pending" && "card-pending")}>
                    <div className="plan-phase-card-top">
                      <div className="plan-phase-title-wrap">
                        <span className="plan-phase-num">
                          {p.status === "verified" ? <Check size={16} weight="regular" /> : p.status === "building" ? <ArrowClockwise className="spin" size={16} weight="regular" /> : p.number}
                        </span>
                        <h4>Phase {p.number}: {p.title}</h4>
                      </div>
                      <div className="phase-evidence-meta">
                        <span className={cn("phase-status-pill", `pill-${p.status}`)}>
                          {phaseStatusLabel(p)}
                        </span>
                        {p.validation?.candidateSha && <code className="evidence-commit" title={p.validation.candidateSha}>{p.validation.candidateSha.slice(0, 12)}</code>}
                      </div>
                    </div>
                    {p.description && (
                      <div className="plan-phase-body">
                        {p.description.split("\n").filter(Boolean).map((line, idx) => (
                          <p key={idx}>{line.replace(/^[-*]\s*/, "")}</p>
                        ))}
                      </div>
                    )}
                    {p.error && <p className="phase-failure-detail">{p.error}</p>}
                    {!!p.acceptanceCriteria?.length && <details className="phase-attempts"><summary>Acceptance criteria</summary>{p.acceptanceCriteria.map((criterion, index) => <p key={index}>{criterion}</p>)}<p>Verification reflects configured candidate checks and bounded review; these criteria are not an exhaustive proof.</p></details>}
                  </div>
                ))}
              </div>
              {run.implementationPlan && (
                <details className="raw-plan-disclosure">
                  <summary>Full implementation plan & regression checks</summary>
                  <pre>{run.implementationPlan}</pre>
                </details>
              )}
            </div>
          ) : (
            run.implementationPlan ? <>
              <h3>Implementation phases</h3>
              <pre>{run.implementationPlan}</pre>
            </> : <EmptyEvidence icon={<ListChecks size={24} weight="regular" />} text={phase.status === "failed" ? `No plan was produced. ${phase.detail || "Planning did not complete."}` : notReached ? `No plan was made. The run stopped at ${stopName}.` : "The plan will appear after context is selected."} />
          )}
        </div>
      )}
      {run.contextPacket && <details className="insight-details"><summary>Context packet · {run.contextPacket.characters.toLocaleString()} characters · {run.contextPacket.policy}</summary><p>Historical ledger: {run.contextPacket.checks.passed} passed; {run.contextPacket.checks.failed} failed or incomplete.</p><p>Attached context paths: {run.contextPacket.files.join(", ") || "No file excerpts selected"}</p><pre>{run.contextPacket.text}</pre><p>This packet limits attached text. Public/account tools may inspect more of their allowed workspace; only local-only and the scoped API adapter enforce the described disclosure boundaries.</p></details>}
      {stage === "edit" && run.kind === "ask" && <section className="repository-answer" aria-label="Repository answer"><div className="evidence-provenance"><span className="source-badge">Model interpretation</span>{run.baseSha && <code className="commit-tag" title={run.baseSha}>{run.baseSha.slice(0, 12)}</code>}</div><p>Read-only answer from committed source. No code changes, test passes or completed candidate review are claimed.</p>{run.answer ? <div className="answer-prose">{run.answer}</div> : <p>The answer will appear after the source question completes.</p>}</section>}
      {stage === "remember" && <>{run.memoryReceipts?.length ? <div className="memory-receipts"><p>Important outcomes are saved automatically. Diagnostic history is kept separate from checked solutions.</p>{run.memoryReceipts.map(receipt => <div key={receipt.id}><span>{receipt.kind === "accepted" ? "Accepted convention" : receipt.kind === "diagnostic" ? "Diagnostic outcome" : "Checked candidate"}</span><Status status={receipt.status === "pending" ? "blocked" : "completed"}>{receipt.status === "synced" ? "Graph synchronized" : ["local", "local_only"].includes(receipt.status) ? "Saved locally" : "Saved locally · sync pending"}</Status>{receipt.error && <small>{receipt.error}</small>}</div>)}</div> : <EmptyEvidence icon={<Brain size={24} weight="regular" />} text={phase.status === "skipped" ? "This historical run predates automatic memory. Its existing evidence is preserved." : "Run outcomes will be saved automatically, with their verification status and source commit."} />}{run.memoryNote && <div className="accepted-note"><CheckCircle size={18} weight="regular" /><p>{run.memoryNote}</p><small>{phase.detail}</small></div>}</>}
    </motion.div>
    {!verifying && run.status === "awaiting_fix" && <div className="run-action-bar"><p>{run.findings.length} review finding(s) and {run.integrity?.flags.length ?? 0} test-integrity flag(s) to inspect. {run.attempt >= run.settings.maxAttempts ? "The attempt limit has been reached." : "Send them to Coding engine for another attempt."}</p><div><Button variant="secondary" size="small" disabled={Boolean(pending)} onClick={() => onAction("finish")}>Finish with findings</Button><Button size="small" disabled={Boolean(pending) || run.attempt >= run.settings.maxAttempts} onClick={() => onAction("fix")}>Repair findings<ArrowRight size={16} weight="regular" /></Button></div></div>}
    {!verifying && run.status === "awaiting_memory" && <div className="remember-form"><label htmlFor="memory-note">Add an accepted convention</label><p>{canAccept ? "The outcome is already saved. Add a specific lesson to accept it as a project convention, or finish without one. Finishing keeps the candidate and recorded evidence." : "This candidate has no complete matching check and review evidence. Finish to keep it as diagnostics; an accepted convention requires completed checks and review."}</p>{run.reviewError && <ErrorMessage message={run.reviewError} />}<textarea disabled={!canAccept} id="memory-note" rows={3} maxLength={6000} value={note} onChange={event => setNote(event.target.value)} placeholder="For this project, preserve… Its commit and check results will be attached." /><div><Button variant="secondary" size="small" title={finishExplanation} disabled={Boolean(pending)} onClick={() => onAction("finish")}>Finish (keep evidence)</Button><Button size="small" disabled={!canAccept || !note.trim() || Boolean(pending)} onClick={() => onAction("remember", note)}>Accept convention<Brain size={16} weight="regular" /></Button></div></div>}
    {!verifying && run.kind !== "ask" && ["awaiting_memory", "completed"].includes(run.status) && run.candidateSha && <ContributionAction run={run} />}
    {run.worktree && <div className="worktree-path"><span>Worktree</span><code>{run.worktree}</code><button className="icon-button" aria-label="Copy worktree path" onClick={async () => { try { await navigator.clipboard.writeText(run.worktree); setCopied(true); setTimeout(() => setCopied(false), 1800); } catch { setCopyFailed(true); } }}>{copied ? <Check size={16} weight="regular" /> : <Copy size={16} weight="regular" />}</button>{copyFailed && <small role="status">Copy was blocked by the browser. Select the path to copy it.</small>}</div>}
    <RunPerformance run={run} />
    <ActivityLog key={run.id} run={run} />
  </section>;
}
