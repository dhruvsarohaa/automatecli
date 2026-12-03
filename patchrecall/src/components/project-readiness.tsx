"use client";

import { ArrowClockwise, ArrowRight, ArrowUpRight, CheckCircle, FolderSimple, WarningCircle } from "@phosphor-icons/react";
import { Button } from "./ui/button";
import { projectCapabilities, projectSource } from "../../server/project-capabilities";
import { ExecutionProfile } from "./execution-profile";
import { graphAllowed, graphMemoryEnabled, graphRecallEnabled } from "../../server/context-policy";
import type { Capability, ImportOperation, Project, Settings } from "../../server/types";

const labels: Record<Capability["status"], string> = { ready: "Ready", needs_action: "Needs setup", not_checked: "Not checked", unavailable: "Not available" };

export function ProjectReadiness({ project, settings, pending, onInspect, onCheck, onDetect, onSettings, onEngines }: {
  project: Project; settings: Settings; pending: boolean; onInspect: () => void; onCheck: () => void;
  onDetect: () => void; onSettings: () => void; onEngines: () => void;
}) {
  const source = projectSource(project);
  const capabilities = project.capabilities || projectCapabilities(project, settings);
  const report = project.readiness;
  const graphRecall = graphRecallEnabled(settings) && graphAllowed(project);
  const memoryPolicy = graphRecall
    ? settings.memoryPolicy === "optional" ? "local recall with optional graph recall" : report?.policy?.memory === "transient_fallback" ? "local recall with graph recall; transient failure fallback is enabled" : "local recall with graph recall required for repairs"
    : graphMemoryEnabled(settings) && graphAllowed(project) ? "persistent local recall; optional graph synchronization" : "persistent local recall; no graph access";
  const rows = [["inspection", "Inspect source"], ["repair", "Repair with checks"], ["review", "Review changes"], ["memory", "Recall project memory"], ["publication", "Publish a proposal"]] as const;
  return <section className="project-readiness" aria-labelledby="project-readiness-title">
    <div className="project-readiness-heading"><div><h2 id="project-readiness-title">Project overview</h2><div className="evidence-provenance"><span className="source-badge">Static inspection</span><code className="commit-tag" title={report?.inspection?.revision || source.initialRevision}>{report?.inspection?.revision?.slice(0, 12) || source.initialRevision?.slice(0, 12) || "Not captured"}</code></div><p>Source inspection and engine access are separate.</p></div>
      <Button variant="secondary" size="small" onClick={onInspect} disabled={pending}><FolderSimple size={16} weight="regular" />{pending ? "Working…" : "Inspect source"}</Button>
    </div>
    <dl className="project-source-facts">
      <div><dt>Source</dt><dd>{source.kind === "local_folder" ? "Imported local folder" : source.kind === "local_git" ? "Local Git folder" : "Remote Git repository"}<small>{source.kind === "local_folder" ? "App-managed snapshot · original folder preserved" : source.ownership === "application" ? "App-managed clone" : source.ownership === "user" ? "Your original checkout" : "Existing managed checkout · ownership not reverified"}</small></dd></div>
      <div><dt>Starting revision</dt><dd><code>{report?.inspection?.revision?.slice(0, 12) || source.initialRevision?.slice(0, 12) || "Not captured"}</code><small>{report?.inspection?.revision ? "Inspected HEAD; captured again for each run" : "Inspect source to check the current revision"}</small></dd></div>
      <div><dt>Toolchain</dt><dd>{project.runtime?.toolchain || project.language}<small>{project.runtime?.mode === "container" ? "Container checks" : "Host checks"} · {project.language}</small></dd></div>
      <div><dt>Validation</dt><dd>{project.checks.length ? `${project.checks.length} configured command${project.checks.length === 1 ? "" : "s"}` : "No checks configured"}<small>Configuration is not a passing result</small></dd></div>
    </dl>
    <div className="project-source-location"><span>{source.kind === "remote_git" ? "Remote" : "Directory"}</span><code>{source.location}</code></div>
    <ExecutionProfile settings={settings} runtime={project.runtime?.mode === "container" ? "Docker container" : "Host toolchain"} onConfigure={onEngines} />
    <div className="capability-list" aria-label="Project capabilities">{rows.map(([id, title]) => {
      const capability = capabilities[id];
      const action = id === "inspection" ? onInspect : capability.action === "settings" ? onSettings : capability.action === "engines" ? onEngines : onCheck;
      const actionLabel = id === "inspection" ? "Inspect source" : capability.action === "settings" ? "Project settings" : capability.action === "engines" ? "Open Connections" : "Check readiness";
      return <div key={id} className="capability-row"><div className="capability-title"><strong>{title}</strong><span className={`capability-state capability-${capability.status}`}>{capability.status === "ready" ? <CheckCircle size={16} weight="regular" /> : capability.status === "needs_action" ? <WarningCircle size={16} weight="regular" /> : null}{labels[capability.status]}</span></div><p>{capability.detail}</p>{capability.action && <button className="text-link" onClick={action} disabled={pending}>{actionLabel}<ArrowRight size={16} weight="regular" /></button>}</div>;
    })}</div>
    <details className="project-check-plan" open={!project.checks.length}><summary>Configured checks and execution policy</summary>
      {project.checks.length ? <ul>{project.checks.map((check, index) => <li key={index}><code>{[check.command, ...check.args].join(" ")}</code></li>)}</ul> : <p>No validation command is configured. You can inspect this project; repair requires a check.</p>}
      <p>Review: {settings.engineRegistry?.review === "none" ? "explicitly skipped" : settings.reviewPolicy === "best_effort" ? "best effort; unavailable review stays explicitly unreviewed" : "required"}. Memory: {memoryPolicy}. Source inspection needs neither.</p>
    </details>
    {report?.scope === "repair" && <details className="project-check-plan"><summary>Preflight evidence · {new Date(report.checkedAt).toLocaleString()}</summary><div className="readiness-items">{report.items.map(item => <details key={item.id}><summary><span>{item.name}</span><small>{item.status.replaceAll("_", " ")}</small></summary><p>{item.detail}</p>{item.url && <a className="text-link" href={item.url} target="_blank" rel="noreferrer">{item.action || "Open setup"}<ArrowUpRight size={16} weight="regular" /></a>}</details>)}</div></details>}
    {!!project.runtime?.notes.length && <details className="project-check-plan"><summary>Detected setup notes</summary>{project.runtime.notes.map(note => <p key={note}>{note}</p>)}</details>}
    <div className="project-readiness-footer"><span>{report ? `Source ${report.inspection?.ready ? "inspected" : "needs attention"} · ${new Date(report.checkedAt).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"})}` : "Source has not been inspected this session"}</span><button className="text-link" onClick={onCheck} disabled={pending}><ArrowClockwise size={16} weight="regular" />Check readiness</button><button className="text-link" onClick={onDetect} disabled={pending}>Detect setup again<ArrowRight size={16} weight="regular" /></button><small>Readiness checks may use small model requests. Source inspection uses none.</small></div>
  </section>;
}

export function ImportActivity({ operations, onCancel, onOpen }: { operations: ImportOperation[]; onCancel: (id: string) => void; onOpen: (id: string) => void }) {
  const visible = operations.slice(0, 3);
  if (!visible.length) return null;
  return <section className="import-activity" aria-label="Recent repository imports"><details open={visible.some(item => item.status !== "completed")}><summary>Recent imports<span>{visible.length}</span></summary>{visible.map(operation => <div className="import-activity-row" key={operation.id}><div><strong>{operation.status === "running" ? "Connecting" : operation.status[0].toUpperCase() + operation.status.slice(1)}</strong><code>{operation.source.url || operation.source.path}</code>{operation.error && <p>{operation.error}</p>}</div>{operation.status === "running" ? <button className="text-link" onClick={() => onCancel(operation.id)}>Cancel connection</button> : operation.projectId ? <button className="text-link" onClick={() => onOpen(operation.projectId!)}>Open project<ArrowRight size={16} weight="regular" /></button> : null}</div>)}</details></section>;
}
