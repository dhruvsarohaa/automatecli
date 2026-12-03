"use client";
import { useState } from "react";
import { ArrowUpRight, Check, Copy, Code } from "@phosphor-icons/react";
import type { DeclaredCommand, RepositorySummary } from "../../server/repository-summary";
import type { Analysis } from "../../server/project-intelligence";
import type { ClaimEvidence } from "../../server/claim-evidence";
import { ClaimSources } from "./claim-evidence";

function Sources({ files, claim }: { files: string[]; claim?: ClaimEvidence }) {
  if (claim) return <ClaimSources claim={claim} />;
  return files.length ? <details className="guide-sources"><summary>Source files ({files.length})</summary><ul>{files.map(file => <li key={file}><code>{file}</code></li>)}</ul></details> : null;
}

// Identical recorded checks (the same command passing on several runs) read as one line with a run count; every run's evidence stays attached.
function groupChecks(checks: { id: string; text: string }[], claims: Map<string, ClaimEvidence>) {
  const groups = new Map<string, { id: string; text: string; count: number; claim?: ClaimEvidence }>();
  checks.forEach((check, index) => {
    const claim = claims.get(`/gettingStarted/recordedChecks/${index}`), group = groups.get(check.text);
    if (!group) { groups.set(check.text, { id: check.id, text: check.text, count: 1, claim }); return; }
    group.count++;
    if (claim?.status === "referenced") group.claim = group.claim?.status === "referenced" ? { ...group.claim, basis: [...new Set([...group.claim.basis, ...claim.basis])], references: [...group.claim.references, ...claim.references] } : claim;
  });
  return [...groups.values()];
}

function Command({ command, claim, reasonClaim }: { command: DeclaredCommand & { reason?: string }; claim?: ClaimEvidence; reasonClaim?: ClaimEvidence }) {
  const [copied, setCopied] = useState("");
  async function copy() {
    try { await navigator.clipboard.writeText(command.command); setCopied("Copied"); }
    catch { setCopied("Select the command to copy it"); }
  }
  return <article className="guide-command">
    <div className="guide-command-heading"><h4>{command.label}</h4><span>{command.purpose}</span><button type="button" onClick={copy} aria-label={`Copy ${command.label} in ${command.directory}`}>{copied === "Copied" ? <Check size={16} weight="regular" /> : <Copy size={16} weight="regular" />}Copy</button></div>
    {command.reason && <><p>{command.reason}</p><ClaimSources claim={reasonClaim} /></>}
    <pre><code>{command.command}</code></pre>
    <div className="guide-command-source"><span>In <code>{command.directory}</code></span><span>From <code>{command.source}{command.line ? `:${command.line}` : ""}</code></span></div>
    <ClaimSources claim={claim} />
    <span className="sr-only" role="status">{copied}</span>
  </article>;
}

export function RepositoryGuide({ summary, issueEvidence, claimEvidence = [] }: { summary: RepositorySummary; issueEvidence?: Analysis["issueEvidence"]; claimEvidence?: ClaimEvidence[] }) {
  const claims = new Map(claimEvidence.map(claim => [claim.path, claim]));
  const unknowns = summary.unknowns.filter(unknown => unknown.area !== "Inspection scope");
  const inspectionLimits = summary.unknowns.filter(unknown => unknown.area === "Inspection scope");
  return <div className="repository-guide">
    <section aria-labelledby="guide-features" className="guide-section">
      <h3 id="guide-features">Core features</h3>
      {summary.coreFeatures.length ? <ul className="guide-features">{summary.coreFeatures.map((feature, index) => <li key={`${feature.name}-${index}`}><h4>{feature.name}</h4><p>{feature.description}</p><ClaimSources claim={claims.get(`/coreFeatures/${index}/description`)} /></li>)}</ul> : <p className="guide-empty">Concrete user capabilities are not established by the selected evidence yet.</p>}
    </section>

    <section aria-labelledby="guide-workflows" className="guide-section">
      <h3 id="guide-workflows">Main workflows</h3>
      {summary.mainWorkflows.length ? <div className="guide-workflows">{summary.mainWorkflows.map((workflow, index) => <article className="guide-workflow" key={`${workflow.name}-${index}`}><h4>{workflow.name}</h4><p><strong>Input:</strong> {workflow.input}</p><ClaimSources claim={claims.get(`/mainWorkflows/${index}/input`)} /><ol>{workflow.steps.map((step, stepIndex) => <li key={stepIndex}>{step}<ClaimSources claim={claims.get(`/mainWorkflows/${index}/steps/${stepIndex}`)} /></li>)}</ol><p className="guide-result"><strong>Result:</strong> {workflow.result}</p><ClaimSources claim={claims.get(`/mainWorkflows/${index}/result`)} /></article>)}</div> : <p className="guide-empty">The selected evidence does not yet establish a user workflow from input to result.</p>}
    </section>

    <section aria-labelledby="guide-architecture" className="guide-section">
      <h3 id="guide-architecture">Architecture</h3>
      {summary.architecture.length ? <div className="studio-architecture">{summary.architecture.map((part, index) => <article key={part.name} className={`studio-module studio-module-${index % 4} guide-area`}><div className="guide-area-heading"><span className="module-symbol"><Code size={18} weight="regular" /></span><h4>{part.name}</h4></div><p>{part.responsibility}</p><ClaimSources claim={claims.get(`/architecture/${index}/responsibility`)} />{part.connections.length > 0 && <ul className="guide-connections">{part.connections.map((connection, connectionIndex) => <li key={connectionIndex}><strong>{connection.target}:</strong> {connection.description}<ClaimSources claim={claims.get(`/architecture/${index}/connections/${connectionIndex}/description`)} /></li>)}</ul>}</article>)}</div> : <p className="guide-empty">No component responsibilities have been established within the inspected scope.</p>}
    </section>

    <section aria-labelledby="guide-start" className="guide-section">
      <h3 id="guide-start">Getting started</h3>
      {summary.gettingStarted.prerequisites.length > 0 && <ul className="guide-prerequisites">{summary.gettingStarted.prerequisites.map((prerequisite, index) => <li key={index}><p>{prerequisite.description}</p><ClaimSources claim={claims.get(`/gettingStarted/prerequisites/${index}/description`)} /></li>)}</ul>}
      <p className="guide-caption evidence-qualifier">Commands are declared in repository files. This overview has not run them.</p>
      {summary.gettingStarted.commands.length ? <div className="guide-commands">{summary.gettingStarted.commands.map((command, index) => <Command key={command.id} command={command} claim={claims.get(`/gettingStarted/commands/${index}`)} reasonClaim={claims.get(`/gettingStarted/commands/${index}/reason`)} />)}</div> : <p className="guide-empty">No declared commands were selected. Check Unknowns for missing setup or validation evidence.</p>}
      {!!summary.gettingStarted.recordedChecks?.length && <div className="guide-recorded-checks"><h4>Recorded checks at this commit</h4><p className="guide-caption evidence-qualifier">Saved outcomes apply to their recorded snapshots, not automatically to the current checkout or every feature.</p>{groupChecks(summary.gettingStarted.recordedChecks, claims).map(group => <article key={group.id}><p>{group.text}{group.count > 1 && <span className="guide-check-count"> · {group.count} runs</span>}</p><ClaimSources claim={group.claim} /></article>)}</div>}
    </section>

    <section aria-labelledby="guide-contribute" className="guide-section">
      <h3 id="guide-contribute">Contribution starting points</h3>
      {issueEvidence && <p className="guide-caption evidence-qualifier">{issueEvidence.status === "available" ? `${issueEvidence.count} open GitHub issues in the fetched list${issueEvidence.truncated ? " (partial)" : ""}.` : issueEvidence.stale ? "Cached issue references may have changed or closed." : "Open GitHub issues could not be established."}{issueEvidence.checkedAt && ` Checked ${new Date(issueEvidence.checkedAt).toLocaleString()}.`}</p>}
      {summary.contributionStartingPoints.length ? <div className="guide-contributions">{summary.contributionStartingPoints.map((point, index) => <article key={`${point.title}-${index}`}><h4>{point.title}</h4><p>{point.description}</p><ClaimSources claim={claims.get(`/contributionStartingPoints/${index}/description`)} />{point.issues.length > 0 && <ul className="guide-issues">{point.issues.map(issue => <li key={issue.id}>{issue.url ? <a href={issue.url} target="_blank" rel="noreferrer">{issue.title}<ArrowUpRight size={16} weight="regular" /></a> : <span>{issue.title}</span>}<small>{issue.difficulty} · {issue.assigned ? "assigned" : "unassigned"}{issue.locked ? " · locked discussion" : ""}</small></li>)}</ul>}{point.checks.length > 0 && <details className="guide-checks"><summary>Relevant declared checks ({point.checks.length})</summary>{point.checks.map((command, checkIndex) => <Command key={command.id} command={command} claim={claims.get(`/contributionStartingPoints/${index}/checks/${checkIndex}`)} />)}</details>}</article>)}</div> : <p className="guide-empty">A contribution area has not been mapped to inspected files or fetched issues yet.</p>}
    </section>

    <section aria-labelledby="guide-unknowns" className="guide-section guide-unknowns">
      <h3 id="guide-unknowns">Unknowns</h3>
      {unknowns.length ? <ul>{unknowns.map((unknown, index) => <li key={index}><h4>{unknown.area}</h4><p>{unknown.detail}</p><Sources files={unknown.files} /></li>)}</ul> : <p className="guide-caption evidence-qualifier">No additional conflicts were reported in the selected evidence. Inspection limits still apply.</p>}
      {inspectionLimits.length > 0 && <details className="guide-inspection-limits"><summary>Inspection limits ({inspectionLimits.length})</summary><ul>{inspectionLimits.map((unknown, index) => <li key={index}>{unknown.detail}</li>)}</ul></details>}
    </section>
  </div>;
}
