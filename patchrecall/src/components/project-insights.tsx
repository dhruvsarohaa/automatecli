"use client";

import { useEffect, useState } from "react";
import { ArrowClockwise, ArrowRight, ArrowUpRight, Brain, CheckCircle, GitBranch, ListChecks, ShieldCheck, WarningCircle } from "@phosphor-icons/react";
import { RepositoryIntelligence, ProjectContext } from "./project-context";
import { Button } from "./ui/button";
import type { Project, ProjectOverview } from "../../server/types";
import type { GithubIssues, ProjectIssue } from "../../server/project-issues";
import type { scanSummary } from "../../server/security-scan";
import type { TestRecord } from "../../server/local-memory";

export async function resource<T>(route: string, signal?: AbortSignal, body?: unknown): Promise<T> {
  const response = await fetch(`/api/${route}`, body === undefined ? { signal, cache: "no-store" } : { method: "POST", signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Could not load project data. Try again.");
  return result;
}
export function useResource<T>(route: string, revision: number | string = 0) {
  const resourceKey = `${route}\0${revision}`;
  const [state, setState] = useState<{ resourceKey: string; data?: T; error?: string; loading: boolean }>({ resourceKey, loading: true });
  useEffect(() => {
    const controller = new AbortController();
    setState({ resourceKey, loading: true });
    void resource<T>(route, controller.signal).then(data => { if (!controller.signal.aborted) setState({ resourceKey, data, loading: false }); }).catch(error => { if (!controller.signal.aborted) setState({ resourceKey, error: error.message, loading: false }); });
    return () => controller.abort();
  }, [route, revision]);
  return state.resourceKey === resourceKey ? state : { data: undefined, error: undefined, loading: true };
}
export function LoadState({ loading, error }: { loading: boolean; error?: string }) {
  return loading ? <p className="insight-empty" role="status">Reading project evidence…</p> : error ? <p className="insight-notice" role="alert"><WarningCircle size={18} weight="regular" />{error}</p> : null;
}
export function Pager({ offset, total, onChange }: { offset: number; total: number; onChange: (offset: number) => void }) {
  return total > 20 ? <div className="insight-pager"><span>{offset + 1}–{Math.min(offset + 20, total)} of {total}</span><Button variant="secondary" size="small" disabled={!offset} onClick={() => onChange(Math.max(0, offset - 20))}>Previous</Button><Button variant="secondary" size="small" disabled={offset + 20 >= total} onClick={() => onChange(offset + 20)}>Next</Button></div> : null;
}
const date = (value: string) => new Date(value).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
function commandLabel(command: string) {
  const script = command.match(/\brun\s+(lint|build|test)\b/);
  if (command.includes("npm-cli.js") && script) return `npm run ${script[1]}`;
  if (/\s-m\s+pytest\b/.test(command)) return "pytest";
  if (/python(?:\.exe)?\s+-c\s/i.test(command)) return "Python inline check";
  return command.length > 120 ? command.slice(0, 117) + "…" : command;
}
type Overview = ProjectOverview & { memory?: { sha: string; files: number; indexedAt: string }; tests: { total: number; passed: number; failed: number } };
export function ProjectInsights({ project, version, onTask, onQuestion, onRun, onMemory, tab: selectedTab, onTabChange }: { project: Project; version: string; onTask: (task: string, securityPackage?: string) => void; onQuestion: (question: string) => void; onRun: (id: string) => void; onMemory: () => void; tab?: string; onTabChange?: (tab: string) => void }) {
  const [localTab, setLocalTab] = useState("overview");
  const tab = selectedTab ?? localTab;
  const setTab = (value: string) => { setLocalTab(value); onTabChange?.(value); };
  const [revision, setRevision] = useState(0);
  return <section className="project-insights" aria-label="Project intelligence">
    <div className="insight-toolbar"><div className="insight-tabs" role="group" aria-label="Project view">{["overview", "issues", "tests", "context"].map(value => <button key={value} aria-pressed={tab === value} onClick={() => setTab(value)}>{value === "overview" ? "Overview" : value === "issues" ? "Issues" : value === "context" ? "Context & privacy" : "Tests"}</button>)}</div><button className="icon-button" onClick={() => setRevision(value => value + 1)} aria-label="Refresh project evidence"><ArrowClockwise size={16} weight="regular" /></button></div>
    {tab === "context" && <ProjectContext key={project.id} project={project} />}
    {tab === "overview" && <OverviewPanel key={project.id} project={project} revision={`${revision}:${version}`} onMemory={onMemory} onQuestion={onQuestion} />}
    {tab === "issues" && <IssuesPanel key={project.id} project={project} revision={revision} onTask={onTask} />}
    {tab === "tests" && <TestsPanel key={project.id} project={project} revision={`${revision}:${version}`} onRun={onRun} />}
  </section>;
}
function OverviewPanel({ project, revision, onMemory, onQuestion }: { project: Project; revision: string; onMemory: () => void; onQuestion: (question: string) => void }) {
  const { data, error, loading } = useResource<Overview>(`projects/${project.id}/overview`, revision);
  return <div className="insight-content"><LoadState loading={loading} error={error} />{data && <>
    <RepositoryIntelligence project={project} /><div className="overview-snapshot"><span>Repository snapshot</span><span className="snapshot-label"><GitBranch size={16} weight="regular" />{data.commitSha ? data.commitSha.slice(0, 8) : "No commit"}</span></div>
    {data.snapshot.dirty && <p className="insight-caption">Local edits are present. This overview and context memory describe committed HEAD.</p>}
    <dl className="project-facts"><div><dt>Languages</dt><dd>{data.detected.language}</dd></div><div><dt>Project shape</dt><dd>{data.snapshot.files} source & documentation files · {data.modules.length || "No"} package manifests</dd></div><div><dt>Recorded checks</dt><dd>{data.tests.total ? `${data.tests.passed} passed · ${data.tests.failed} failed or incomplete` : "No checks recorded yet"}</dd></div></dl>
    <div className="overview-bottom"><p><Brain size={16} weight="regular" /><span>{data.memory ? `${data.memory.files} context files indexed` : "No committed context yet"}{data.snapshot.contextLimited && " · selected file limit"}</span></p><button className="text-link" onClick={onMemory}>Search memory<ArrowRight size={16} weight="regular" /></button></div>
    <div className="repository-questions"><h3>Ask about this repository</h3>{data.suggestedQuestions.map(question => <button key={question} className="text-link" onClick={() => onQuestion(question)}>{question}<ArrowRight size={16} weight="regular" /></button>)}</div>
    <details className="insight-details"><summary>Source, structure & configured checks</summary><div className="overview-detail-grid"><div><h3>Modules</h3>{data.modules.length ? data.modules.map(module => <p key={module.path}><code>{module.path}</code><strong>{module.name}</strong>{module.description && <span>{module.description}</span>}</p>) : <p>No package.json manifests found in the inspected files.</p>}<h3>Top-level structure</h3>{data.structure.map(directory => <p key={directory.path}><code>{directory.path}</code><span>{directory.files} files</span></p>)}</div><div><h3>Validation commands</h3>{project.checks.length ? project.checks.map((check, index) => <pre key={index}>{[check.command, ...check.args].join(" ")}</pre>) : <p>Add a command in Project settings.</p>}<h3>README</h3><p className="readme-excerpt">{data.readme.excerpt}</p></div></div><p className="insight-caption">Source: committed HEAD · inspected {date(data.snapshot.inspectedAt)}. Context indexes up to 400 selected files, 12,000 characters each. Recorded checks belong to their saved commits and are not a live checkout test.</p></details>
  </>}</div>;
}
function IssuesPanel({ project, revision, onTask }: { project: Project; revision: number; onTask: (task: string, securityPackage?: string) => void }) {
  const [difficulty, setDifficulty] = useState("all");
  const [available, setAvailable] = useState(false);
  const [source, setSource] = useState("all");
  const [offset, setOffset] = useState(0);
  const [scanning, setScanning] = useState(false), [scanned, setScanned] = useState(0), [scanError, setScanError] = useState("");
  const { data, error, loading } = useResource<{ issues: ProjectIssue[]; total: number; counts: Record<string, number>; github: Omit<GithubIssues, "issues"> & { count: number }; security: ReturnType<typeof scanSummary> }>(`projects/${project.id}/issues?difficulty=${difficulty}&source=${source}&offset=${offset}&available=${available}&refresh=${revision > 0}`, `${revision}:${scanned}`);
  async function scan() {
    if (scanning) return; setScanning(true); setScanError("");
    try { await resource<ReturnType<typeof scanSummary>>(`projects/${project.id}/security-scan`, undefined, {}); setOffset(0); setScanned(count => count + 1); }
    catch (failure) { setScanError((failure as Error).message); } finally { setScanning(false); }
  }
  const filtered = data?.issues || [];
  return <div className="insight-content"><div className="insight-heading"><div><h2>Open work</h2><p>Find open contribution work, easy first. Check the issue discussion and assignment before starting; difficulty is an estimate.</p></div></div><div className="insight-filters"><div className="filter-switch" role="group" aria-label="Issue difficulty">{["all", "easy", "medium", "hard"].map(value => <button key={value} aria-pressed={difficulty === value} onClick={() => { setDifficulty(value); setOffset(0); }}>{value === "all" ? "All" : `${value[0].toUpperCase() + value.slice(1)} (${data?.counts[value] || 0})`}</button>)}</div><label className="context-check" style={{ margin: 0 }}><input type="checkbox" checked={available} onChange={event => { setAvailable(event.target.checked); setOffset(0); }} /><span>Unassigned & unlocked GitHub issues</span></label><label className="compact-select"><span className="sr-only">Issue source</span><select value={source} onChange={event => { setSource(event.target.value); setOffset(0); }}><option value="all">All sources</option><option value="github">GitHub issues</option><option value="security">Security findings</option><option value="local">Local evidence</option></select></label></div><LoadState loading={loading} error={error} />
    {data && <SecurityScanRow security={data.security} scanning={scanning} error={scanError} onScan={() => void scan()} />}
    {data && <><p className={data.github.status === "unavailable" ? "insight-notice" : "insight-caption"}>{data.github.status === "available" ? `GitHub checked ${date(data.github.checkedAt!)} · ${data.github.count} open issues${data.github.truncated ? " · partial list" : ""}` : data.github.detail}{data.github.stale && " Cached issues may be outdated."}{data.github.truncated && ` ${data.github.detail}`}</p>{!filtered.length ? <div className="insight-empty"><CheckCircle size={18} weight="regular" /><p>{data.github.status === "unavailable" ? "No matching local or cached issues. GitHub could not be checked." : "No matching open work was found in the inspected sources."}</p><small>Source annotations are limited to indexed files. This is not a complete code audit.</small></div> : <div className="insight-list">{filtered.map(issue => <article key={issue.id} className="issue-row"><div className="issue-row-heading">{issue.severity && <span className="severity" data-severity={issue.severity}>{issue.severity}</span>}<span className={`difficulty difficulty-${issue.difficulty}`}>{issue.difficulty}</span><span className="insight-caption">{issue.source === "security" ? "Dependency vulnerability" : issue.source === "github" ? "GitHub issue" : issue.source === "annotation" ? "Source annotation" : issue.source === "check" ? "Recorded check" : issue.source === "review" ? "Review finding" : "Setup"}</span></div><h3>{issue.title}</h3>{issue.source === "github" && <p className="insight-caption">{issue.assigned ? "Assigned" : "Unassigned"}{issue.locked ? " · locked discussion" : " · check discussion before starting"}</p>}{issue.file && <code className="issue-file">{issue.file}{issue.line ? `:${issue.line}` : ""}</code>}<p className="issue-reason">{issue.reason}</p><div className="issue-actions"><details><summary>Details</summary><p className="issue-body">{issue.body || "No description provided."}</p>{issue.labels?.length ? <p className="insight-caption">Labels: {issue.labels.join(", ")}</p> : null}</details>{issue.url && <a className="text-link" target="_blank" rel="noreferrer" href={issue.url}>{issue.source === "security" ? "Advisory" : "GitHub"}<ArrowUpRight size={16} weight="regular" /></a>}<Button size="small" variant="secondary" disabled={issue.source === "security" && data.security.status !== "findings"} onClick={() => onTask(issue.source === "security" ? `Fix the dependency vulnerability: ${issue.title}\n${issue.url || ""}\n${issue.body}\nUpdate package.json and package-lock.json together, change only what the fix needs, keep the existing checks passing, and say which version resolves it.` : `Investigate and fix: ${issue.title}\n${issue.url || issue.file || ""}\n${issue.body.slice(0, 5000)}\nVerify the scope and add or run relevant regression checks.`, issue.securityPackage)}>Work on this<ArrowRight size={16} weight="regular" /></Button></div></article>)}</div>}<Pager offset={offset} total={data.total} onChange={setOffset} /></>}
  </div>;
}
/** Dependency scanning is always started by hand: it sends package names and versions to the npm registry. */
function SecurityScanRow({ security, scanning, error, onScan }: { security: ReturnType<typeof scanSummary>; scanning: boolean; error: string; onScan: () => void }) {
  const levels = (["critical", "high", "moderate", "low"] as const).filter(level => security.counts[level] > 0);
  const state = security.status === "never" ? "Dependencies have not been scanned"
    : security.status === "clean" ? "No known vulnerabilities in the lockfile"
    : security.status === "findings" ? `${security.total} vulnerable ${security.total === 1 ? "package" : "packages"}` : security.status === "stale" ? "Dependency evidence is out of date" : security.scannedAt ? "The last scan could not finish" : "This repository could not be scanned";
  return <div className="security-scan" data-status={security.status}>
    <ShieldCheck size={18} weight="regular" aria-hidden="true" />
    <div className="security-scan-copy">
      <strong>{state}</strong>
      {levels.length > 0 && <span className="security-scan-levels">{levels.map(level => <span key={level} className="severity" data-severity={level}>{security.counts[level]} {level}</span>)}</span>}
      <p className="insight-caption">{security.detail || (security.scannedAt ? `${security.scanner} · scanned ${date(security.scannedAt)}` : "Runs npm audit against package-lock.json. Package names and versions are sent to the npm registry; nothing is installed or changed.")}{security.detail && security.scannedAt ? ` Showing the scan from ${date(security.scannedAt)}.` : ""}</p>
      {security.source && <p className="insight-caption">Source <code>{security.source.revision?.slice(0, 12) || "local files"}</code> · lockfile <code>{security.source.lockfileSha256.slice(0, 12)}</code>{security.advisorySha256 && <> · advisories <code>{security.advisorySha256.slice(0, 12)}</code></>}{security.scannerVersion && <> · npm {security.scannerVersion}</>}</p>}
      {security.lastAttempt?.status === "failed" && <p className="insight-caption">Last attempt failed {date(security.lastAttempt.at)}. The last successful result is retained.</p>}
      {security.advisoryChanged && security.sourceUnchangedSincePreviousSuccess && <p className="insight-notice">The advisory feed changed while the source stayed the same. A finding disappearing from this feed does not prove a code fix.</p>}
      {error && <p className="insight-notice" role="alert">{error}</p>}
    </div>
    <Button size="small" variant="secondary" disabled={scanning} onClick={onScan}>{scanning ? "Scanning…" : security.status === "never" ? "Scan dependencies" : "Scan again"}</Button>
  </div>;
}
function TestsPanel({ project, revision, onRun }: { project: Project; revision: number | string; onRun: (id: string) => void }) {
  const [status, setStatus] = useState("all");
  const [offset, setOffset] = useState(0);
  const { data, error, loading } = useResource<{ records: TestRecord[]; total: number; counts: { total: number; passed: number; failed: number } }>(`projects/${project.id}/tests?status=${status}&offset=${offset}`, revision);
  return <div className="insight-content"><div className="insight-heading"><div><h2>Validation history</h2><p>Every recorded command, including baseline and repair attempts. Results belong to the saved snapshot.</p></div><ListChecks size={18} weight="regular" /></div><div className="filter-switch" role="group" aria-label="Check result">{["all", "passed", "failed"].map(value => <button key={value} aria-pressed={status === value} onClick={() => { setStatus(value); setOffset(0); }}>{value === "all" ? "All checks" : value === "passed" ? "Passed" : "Failed / incomplete"}</button>)}</div><LoadState loading={loading} error={error} />{data && <><p className="insight-caption">{data.counts.total} recorded · {data.counts.passed} passed · {data.counts.failed} failed or incomplete</p>{!data.records.length ? <div className="insight-empty"><ListChecks size={24} weight="regular" /><p>{status === "all" ? "No validation evidence yet." : "No checks match this filter."}</p><small>Run a coding task to record its baseline and candidate checks.</small></div> : <div className="insight-list">{data.records.map(check => <article className="test-row" key={check.id}><div className="test-heading"><span className={check.code === 0 && !check.error ? "check-result-pass" : "check-result-fail"}>{check.code === 0 && !check.error ? <CheckCircle size={16} weight="regular" /> : <WarningCircle size={16} weight="regular" />}{check.error ? "Incomplete" : check.code === 0 ? "Passed" : `Failed (${check.code ?? "no exit"})`}</span><span className="insight-caption">{date(check.at)}</span></div><h3><code>{commandLabel(check.command)}</code></h3><p className="insight-caption">{check.stage} · attempt {check.attempt} · <code>{check.commitSha?.slice(0, 12) || "No commit recorded"}</code></p><div className="test-actions"><details><summary>Command & recorded output</summary><pre>{check.command}</pre>{check.error && <p className="insight-notice">{check.error}</p>}<pre>{check.output || "No output was produced."}</pre><p className="insight-caption">Showing up to the last 12,000 characters.</p></details><button className="text-link" onClick={() => onRun(check.runId)}>Open run<ArrowRight size={16} weight="regular" /></button></div></article>)}</div>}<Pager offset={offset} total={data.total} onChange={setOffset} /></>}</div>;
}
