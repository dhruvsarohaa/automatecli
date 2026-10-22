"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ArrowRight, ArrowUpRight, ArrowClockwise, Brain, Check, CheckCircle, ClockCounterClockwise, Code, Copy, Cpu, DownloadSimple, FileCode, FolderSimple, GearSix, GitBranch, GithubLogo, ListChecks, MagnifyingGlass, Plus, Stack, Stop, TerminalWindow, Trash, WarningCircle, X } from "@phosphor-icons/react";
import { Button } from "./ui/button";
import { Modal } from "./ui/dialog";
import { cn } from "@/lib/utils";
import type { CheckResult, EngineStatus, Fact, MemoryReceipt, PhaseId, Project, Run, Settings, StoreData } from "../../server/types";
import { checkLabel, checkPassed } from "../../server/diagnostics";

type View = "workspace" | "memory" | "history" | "engines";
const stages: { id: PhaseId; title: string; engine: string; description: string }[] = [
  { id: "prepare", title: "Prepare worktree", engine: "Git + your toolchain", description: "Clean checkout and configured dependency setup." },
  { id: "diagnose", title: "Diagnose baseline", engine: "Your configured checks", description: "Observed results before Aider changes code." },
  { id: "recall", title: "Recall context", engine: "Graphiti", description: "Relevant knowledge from earlier work." },
  { id: "edit", title: "Repair or implement", engine: "Aider", description: "Your task, observed failures, and recalled context." },
  { id: "validate", title: "Run the checks", engine: "Your toolchain", description: "The validation commands you choose." },
  { id: "review", title: "Review the patch", engine: "Greptile", description: "Repository-aware feedback on the commit." },
  { id: "remember", title: "Retain & accept knowledge", engine: "Graphiti + local journal", description: "Automatic evidence; explicitly accepted conventions." },
];
const statusText: Record<string, string> = { running: "In progress", awaiting_fix: "Review needs attention", awaiting_memory: "Ready for your decision", completed: "Finished", blocked: "Needs setup or attention", failed: "Failed", cancelled: "Stopped" };
async function api<T>(route: string, data?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api/${route}`, data === undefined ? { cache: "no-store", signal } : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data), signal });
  const result = await response.json(); if (!response.ok) throw new Error(result.error || "The request failed."); return result as T;
}
function dateLabel(value: string) { return new Date(value).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }); }
function ErrorMessage({ message, close }: { message: string; close?: () => void }) {
  return <div className="error-message" role="alert"><WarningCircle size={19} /><span>{message}</span>{close && <button aria-label="Dismiss error" onClick={close}><X size={17} /></button>}</div>;
}
function Status({ status, children }: { status: string; children?: ReactNode }) { return <span className={cn("status", `status-${status}`)}><span className="status-dot" />{children || statusText[status] || status}</span>; }
function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) { return <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>; }

export function Workspace() {
  const [state, setState] = useState<StoreData | null>(null);
  const [view, setView] = useState<View>("workspace");
  const [projectId, setProjectId] = useState("");
  const [runId, setRunId] = useState("");
  const [task, setTask] = useState("");
  const [connectOpen, setConnectOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [engines, setEngines] = useState<EngineStatus[]>([]);
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const [stage, setStage] = useState<PhaseId>("edit");
  const reducedMotion = useReducedMotion();
  const refresh = useCallback(async () => { const next = await api<StoreData>("state"); setState(next); setProjectId(current => current || next.projects[0]?.id || ""); }, []);
  useEffect(() => { void refresh().catch(error => setError(error.message)); }, [refresh]);
  const running = state?.runs.some(run => run.status === "running");
  const memoryPending = state?.runs.some(run => run.memoryReceipts?.some(receipt => receipt.status === "pending"));
  useEffect(() => { if (!running && !memoryPending) return; const timer = setInterval(() => { void refresh().catch(error => setError(error.message)); }, running ? 1200 : 5000); return () => clearInterval(timer); }, [running, memoryPending, refresh]);
  const project = state?.projects.find(project => project.id === projectId);
  const runs = state?.runs.filter(run => run.projectId === projectId) || [];
  const run = runs.find(run => run.id === runId) || runs[0];
  const engineCount = engines.filter(engine => engine.id !== "git" && engine.ready).length;
  async function perform(name: string, operation: () => Promise<void>) { setPending(name); setError(""); try { await operation(); } catch (error) { setError((error as Error).message); } finally { setPending(""); } }
  const checkEngines = () => perform("health", async () => { const result = await api<{ engines: EngineStatus[] }>("health", {}); setEngines(result.engines); });
  async function startTask(event: FormEvent) {
    event.preventDefault(); await perform("run", async () => { const result = await api<Run>("runs", { projectId, task }); setRunId(result.id); setStage("diagnose"); setTask(""); await refresh(); });
  }
  async function action(action: string, note?: string) { if (!run) return; await perform(action, async () => { await api(`runs/${run.id}/action`, { action, note }); await refresh(); if (action === "fix") setStage("edit"); if (action === "remember") setStage("remember"); }); }
  function selectProject(id: string) { setProjectId(id); setRunId(""); }
  async function prepareProject(redetect = false) { if (!project) return; await perform("prepare", async () => { await api(`projects/${project.id}/prepare`, { redetect, probeModel: true }); await refresh(); }); }

  return <div className="app-shell">
    <aside className="sidebar">
      <a className="brand" href="/" aria-label="AutomateCLI home"><span className="brand-mark"><Stack size={24} weight="duotone" /></span><span>AutomateCLI<span className="brand-caption">Repair. Review. Remember.</span></span></a>
      <div className="workspace-label"><span className="local-indicator" />Local workspace</div>
      <nav aria-label="Main navigation">{([
        ["workspace", Code, "Workbench"], ["memory", Brain, "Project memory"], ["history", ClockCounterClockwise, "Run history"], ["engines", Cpu, "Engines & attribution"],
      ] as const).map(([id, Icon, label]) => <button key={id} className={cn("nav-item", view === id && "active")} onClick={() => setView(id)}><Icon size={19} /><span>{label}</span>{id === "engines" && <span className="nav-count">{engines.length ? `${engineCount}/3` : "—"}</span>}</button>)}</nav>
      <div className="repository-label"><span>Repositories</span><button className="rail-icon" onClick={() => setConnectOpen(true)} aria-label="Connect repository"><Plus size={17} /></button></div>
      <div className="repository-list">{state?.projects.map(repository => <button key={repository.id} onClick={() => { selectProject(repository.id); setView("workspace"); }} className={cn("repository-item", repository.id === projectId && "selected")}><FolderSimple size={17} /><span>{repository.name}</span></button>)}{state && !state.projects.length && <p className="rail-empty">Clone from GitHub or connect a local repository.</p>}</div>
      <div className="sidebar-footer"><div className="engine-dots"><i /><i /><i /></div><p>Three engines.<br /><strong>One continuous workflow.</strong></p><span className="build-version">LOCAL · v0.1</span></div>
    </aside>

    <main className="main-shell">
      <header className="topbar"><div className="breadcrumb"><span>Workspace</span><span className="slash">/</span><strong>{{ workspace: "Workbench", memory: "Project memory", history: "Run history", engines: "Engines & attribution" }[view]}</strong></div><div className="topbar-right"><span className="local-badge"><span />On your machine</span><button className="icon-button" aria-label="Open engine settings" onClick={() => setView("engines")}><GearSix size={19} /></button></div></header>
      {error && <div className="global-error"><ErrorMessage message={error} close={() => setError("")} /></div>}
      {!state ? <div className="loading-page"><div className="loading-line" /><p>Opening your local workspace…</p></div> : <AnimatePresence mode="wait" initial={false}><motion.div className="page-content" key={view} initial={reducedMotion ? false : { opacity: .6, y: 5 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: .5 }} transition={{ duration: .16 }}>
        {view === "workspace" && <>
          <div className="page-title"><div><h1>{project ? project.name : "From a code problem to a checked repair."}</h1><p>{project ? "Make the change. Inspect the evidence. Keep the knowledge." : "AI-assisted code repair, review, testing, and project memory."}</p></div>{project && <Button variant="secondary" size="small" onClick={() => setProfileOpen(true)}><GearSix size={16} />Repository settings</Button>}</div>
          <div className="workbench-grid"><div className="primary-column">
            <section className="composer" aria-label="New coding task"><div className="composer-heading"><span className="section-heading">What are we changing?</span>{project && <span className="branch-tag"><GitBranch size={14} />{project.baseBranch}</span>}</div>
              <form onSubmit={startTask}><label htmlFor="task" className="sr-only">Describe your coding task</label><textarea id="task" value={task} onChange={event => setTask(event.target.value)} placeholder={project ? "Describe a bug, a refactor, or the feature you want to build…" : "Connect a repository, then describe your first change…"} disabled={!project || running} minLength={10} maxLength={12000} /><div className="composer-footer"><span><GitBranch size={15} />Changes stay in a separate branch</span><Button type="submit" disabled={!project || task.trim().length < 10 || running || pending === "run"}>{pending === "run" ? "Starting…" : "Run task"}<ArrowRight size={17} /></Button></div></form>
            </section>
            {!project && <section className="onboarding"><div className="onboarding-symbol"><FolderSimple size={31} weight="duotone" /></div><h2>Paste a GitHub URL.<br />Or bring a local project.</h2><p>AutomateCLI detects the toolchain, prepares a clean working copy, and checks the services your repair needs.</p><Button onClick={() => setConnectOpen(true)}><Plus size={17} />Connect repository</Button><div className="language-line">Java<span />TypeScript<span />Python<span />Go<span />Rust<span />and more</div></section>}
            {project && <ReadinessPanel project={project} pending={pending === "prepare"} onCheck={() => prepareProject()} onDetect={() => prepareProject(true)} onSettings={() => setProfileOpen(true)} onEngines={() => setView("engines")} />}
            {project && !run && <section className="first-run"><div className="first-run-top"><TerminalWindow size={25} /><h2>Your first run starts here.</h2></div><p>Each attempt leaves a trail: the context used, the patch produced, the checks run, and the feedback returned.</p><div className="setup-summary"><span><CheckCircle size={17} />Repository connected</span><button onClick={() => setProfileOpen(true)}>{project.checks.length ? `${project.checks.length} check(s) configured` : "Choose validation commands"}<ArrowUpRight size={15} /></button><button onClick={() => setView("engines")}>{engines.length ? `${engineCount} of 3 engines ready` : "Set up your engines"}<ArrowUpRight size={15} /></button></div></section>}
            {run && <RunPanel run={run} stage={stage} setStage={setStage} pending={pending} onAction={action} />}
          </div><aside className="evidence-column"><section className="workflow-panel"><div className="panel-heading"><h2>The workflow</h2><span className="quiet-label">{run ? `Attempt ${run.attempt}` : "Seven connected steps"}</span></div><div className="workflow-steps">{stages.filter(item => !run || run.phases.some(phase => phase.id === item.id)).map((item, index) => {
            const phase = run?.phases.find(phase => phase.id === item.id);
            return <button key={item.id} onClick={() => { if (run) setStage(item.id); }} className={cn("workflow-step", phase?.status === "running" && "step-running", phase?.status === "done" && "step-done", run && stage === item.id && "step-selected")} aria-disabled={!run}><span className="step-number">{phase?.status === "done" ? <Check size={14} weight="bold" /> : index + 1}</span><span><strong>{item.title}</strong><small>{item.engine}</small><span className="step-description">{phase?.status === "running" ? phase.detail : item.description}</span></span>{phase?.status === "failed" && <WarningCircle className="phase-error" size={16} />}</button>;
          })}</div></section><section className="context-note"><Brain size={22} /><h3>Every outcome leaves evidence.</h3><p>Important details are saved automatically. Checked outcomes and accepted conventions inform future tasks; failures stay in diagnostic history.</p><button className="text-link" onClick={() => setView("memory")}>Explore project memory<ArrowRight size={15} /></button></section></aside></div>
          <footer className="workspace-footer"><span>Powered by <a href="https://github.com/Aider-AI/aider" target="_blank" rel="noreferrer">Aider</a><span className="footer-dot">·</span><a href="https://www.greptile.com" target="_blank" rel="noreferrer">Greptile</a><span className="footer-dot">·</span><a href="https://github.com/getzep/graphiti" target="_blank" rel="noreferrer">Graphiti</a></span><span>Built on your existing toolchain</span></footer>
        </>}
        {view === "memory" && <MemoryView project={project} onConnect={() => setConnectOpen(true)} onError={setError} />}
        {view === "history" && <><div className="page-title"><div><h1>Every attempt, accounted for.</h1><p>Revisit the patch, checks, and knowledge behind each change.</p></div></div><div className="history-table"><div className="history-table-head"><span>Task / repository</span><span>Status</span><span>Started</span></div>{state.runs.map(item => <button key={item.id} className="history-row" onClick={() => { setProjectId(item.projectId); setRunId(item.id); setView("workspace"); }}><span><strong>{item.task}</strong><small>{item.projectName} · {item.branch}</small></span><Status status={item.status} /><span>{dateLabel(item.createdAt)}<ArrowUpRight size={16} /></span></button>)}{!state.runs.length && <div className="table-empty"><ClockCounterClockwise size={30} /><h2>No attempts yet.</h2><p>Completed and interrupted runs will appear here with their evidence.</p><Button variant="secondary" onClick={() => setView("workspace")}>Open workbench<ArrowRight size={16} /></Button></div>}</div></>}
        {view === "engines" && <EnginesView settings={state.settings} engines={engines} checking={pending === "health"} onCheck={checkEngines} onSave={async settings => { await api("settings", settings); await refresh(); setEngines([]); }} onError={setError} />}
      </motion.div></AnimatePresence>}
    </main>
    <ConnectDialog open={connectOpen} onOpenChange={setConnectOpen} onAdd={async (input, signal) => { const added = await api<Project>("projects", input, signal); await refresh(); setProjectId(added.id); setRunId(""); setView("workspace"); setConnectOpen(false); }} />
    {project && <ProjectDialog open={profileOpen} onOpenChange={setProfileOpen} project={project} onSave={async update => { await api(`projects/${project.id}`, update); await refresh(); setProfileOpen(false); }} />}
  </div>;
}

function ConnectDialog({ open, onOpenChange, onAdd }: { open: boolean; onOpenChange: (value: boolean) => void; onAdd: (input: { path?: string; url?: string }, signal: AbortSignal) => Promise<void> }) {
  const [source, setSource] = useState<"github" | "local">("github"); const [value, setValue] = useState("");
  const [pending, setPending] = useState(false); const [error, setError] = useState("");
  const controller = useRef<AbortController | null>(null);
  const close = (next: boolean) => { if (!next) controller.current?.abort(); onOpenChange(next); };
  return <Modal open={open} onOpenChange={close} title="Connect a repository" description="Clone from GitHub or use a project already on this machine."><form aria-busy={pending} onSubmit={async event => { event.preventDefault(); setPending(true); setError(""); controller.current = new AbortController(); try { await onAdd(source === "github" ? { url: value.trim() } : { path: value.trim() }, controller.current.signal); setValue(""); } catch (error) { if ((error as Error).name !== "AbortError") setError((error as Error).message); } finally { setPending(false); controller.current = null; } }}>
    <div className="source-switch" role="group" aria-label="Repository source"><button type="button" aria-pressed={source === "github"} disabled={pending} onClick={() => { setSource("github"); setValue(""); setError(""); }}><GithubLogo size={18} />GitHub URL</button><button type="button" aria-pressed={source === "local"} disabled={pending} onClick={() => { setSource("local"); setValue(""); setError(""); }}><FolderSimple size={18} />Local folder</button></div>
    <Field label={source === "github" ? "GitHub repository URL" : "Repository directory"} hint={source === "github" ? "Private repositories use your existing Git credentials. Clones are managed in the application's data directory." : "Use the absolute repository-root path. Local edits are preserved; tasks start from committed HEAD."}><input autoFocus key={source} disabled={pending} value={value} onChange={event => setValue(event.target.value)} placeholder={source === "github" ? "https://github.com/owner/repository" : "C:/Projects/your-project"} required maxLength={2000} /></Field>
    <div className="connection-explainer"><GitBranch size={19} /><div><strong>Setup is detected for you.</strong><p>We identify dependency and validation commands, check engine access, and show any permissions or tools that still need attention.</p></div></div>
    {pending && <p className="connection-progress" role="status"><ArrowClockwise className="rotating" size={16} />{source === "github" ? "Cloning repository and checking its setup… Large repositories can take several minutes." : "Inspecting repository and checking its setup…"}</p>}
    {error && <ErrorMessage message={error} />}<div className="modal-actions"><Button variant="secondary" type="button" onClick={() => close(false)}>{pending ? "Cancel connection" : "Cancel"}</Button><Button disabled={pending || !value.trim()}>{pending ? "Connecting…" : source === "github" ? "Clone & connect" : "Connect folder"}<ArrowRight size={16} /></Button></div>
  </form></Modal>;
}

function ReadinessPanel({ project, pending, onCheck, onDetect, onSettings, onEngines }: { project: Project; pending: boolean; onCheck: () => void; onDetect: () => void; onSettings: () => void; onEngines: () => void }) {
  const report = project.readiness;
  const blockers = report?.items.filter(item => item.status === "action_required").length || 0;
  return <section className="readiness-panel" aria-label="Repository readiness"><div className="readiness-heading"><div><h2>Repository readiness</h2><p>{project.language} · {project.runtime?.mode === "container" ? "Container runtime" : "Local runtime"}{project.managed ? " · Managed GitHub clone" : " · Local repository"}</p></div><Button variant="secondary" size="small" onClick={onCheck} disabled={pending}><ArrowClockwise className={pending ? "rotating" : ""} size={15} />{pending ? "Checking…" : "Check readiness"}</Button></div>
    {project.sourceUrl && <a className="repository-source" href={project.sourceUrl.replace(/\.git$/, "")} target="_blank" rel="noreferrer"><GithubLogo size={14} />{project.sourceUrl.replace("https://github.com/", "").replace(/\.git$/, "")}<ArrowUpRight size={13} /></a>}
    {report ? <><p className={cn("readiness-summary", blockers > 0 && "readiness-blocked")} role="status">{blockers ? `${blockers} item(s) need attention before coding.` : "Preflight checked. Dependencies install automatically when a task starts."}</p><div className="readiness-items">{report.items.map(item => <details key={item.id} open={item.status === "action_required"}><summary>{item.status === "ready" ? <CheckCircle size={16} /> : <WarningCircle size={16} />}<span>{item.name}</span><small>{item.status === "ready" ? "Checked" : item.status === "warning" ? "See details" : "Action needed"}</small></summary><p>{item.detail}</p>{item.url ? <a className="text-link" href={item.url} target="_blank" rel="noreferrer">{item.action || "Open setup"}<ArrowUpRight size={13} /></a> : item.action && /settings|validation|image/i.test(item.detail) ? <button className="text-link" onClick={onSettings}>Repository settings<ArrowRight size={13} /></button> : item.action && /models|credentials|engines/i.test(item.action) ? <button className="text-link" onClick={onEngines}>Open Engines<ArrowRight size={13} /></button> : null}</details>)}</div></> : <p className="readiness-summary">Check the repository, tools, model requests, review access, and memory before running.</p>}
    {!!project.runtime?.notes.length && <details className="setup-notes"><summary>Detected setup notes</summary>{project.runtime.notes.map(note => <p key={note}>{note}</p>)}</details>}
    <div className="readiness-footer"><span>Live access checks use small model requests.</span><button className="text-link" onClick={onDetect} disabled={pending}>Detect setup again<ArrowClockwise size={13} /></button></div>
  </section>;
}
function ProjectDialog({ open, onOpenChange, project, onSave }: { open: boolean; onOpenChange: (value: boolean) => void; project: Project; onSave: (value: unknown) => Promise<void> }) {
  const [name, setName] = useState(project.name); const [base, setBase] = useState(project.baseBranch);
  const [runtime, setRuntime] = useState<"host" | "container">(project.runtime?.mode || "host"); const [image, setImage] = useState(project.runtime?.image || "");
  const [checks, setChecks] = useState(JSON.stringify(project.checks, null, 2)); const [setup, setSetup] = useState(JSON.stringify(project.setup, null, 2));
  const [error, setError] = useState(""); const [pending, setPending] = useState(false);
  useEffect(() => { setName(project.name); setBase(project.baseBranch); setRuntime(project.runtime?.mode || "host"); setImage(project.runtime?.image || ""); setChecks(JSON.stringify(project.checks, null, 2)); setSetup(JSON.stringify(project.setup, null, 2)); setError(""); }, [project.id, open]);
  return <Modal open={open} onOpenChange={onOpenChange} title="Repository settings" description={project.path}><form onSubmit={async event => { event.preventDefault(); setError(""); setPending(true); try { await onSave({ name, baseBranch: base, setup: JSON.parse(setup), checks: JSON.parse(checks), runtime: { mode: runtime, image: runtime === "container" ? image.trim() : undefined } }); } catch (error) { setError((error as Error).message); } finally { setPending(false); } }}>
    <div className="form-grid"><Field label="Display name"><input value={name} onChange={event => setName(event.target.value)} required /></Field><Field label="Repository branch" hint="Each task captures committed HEAD and creates a fixed comparison branch automatically."><input value={base} readOnly /></Field></div>
    <div className="form-grid"><Field label="Validation runtime"><select value={runtime} onChange={event => setRuntime(event.target.value as "host" | "container")}><option value="host">Local toolchain</option><option value="container">Docker container</option></select></Field>{runtime === "container" && <Field label="Container image" hint="Commands must use executable paths available inside this image."><input value={image} onChange={event => setImage(event.target.value)} placeholder="image:version" required /></Field>}</div>
    <Field label="Validation commands" hint='JSON array, for example [{"command":"cargo","args":["test"]}]. Commands must exit; avoid watch mode.'><textarea className="code-input" rows={7} value={checks} onChange={event => setChecks(event.target.value)} spellCheck={false} /></Field>
    <Field label="Worktree setup commands" hint="Detected dependency installation runs automatically before coding. Use {worktree} for the run directory. Saving preserves these commands until you choose Detect setup again."><textarea className="code-input" rows={4} value={setup} onChange={event => setSetup(event.target.value)} spellCheck={false} /></Field>
    {error && <ErrorMessage message={error} />}<div className="modal-actions"><Button variant="secondary" type="button" onClick={() => onOpenChange(false)}>Cancel</Button><Button disabled={pending}>{pending ? "Saving…" : "Save settings"}<Check size={16} /></Button></div>
  </form></Modal>;
}

function RunPanel({ run, stage: requestedStage, setStage, pending, onAction }: { run: Run; stage: PhaseId; setStage: (value: PhaseId) => void; pending: string; onAction: (action: string, note?: string) => Promise<void> }) {
  const [note, setNote] = useState(""); const [copied, setCopied] = useState(false);
  const reducedMotion = useReducedMotion();
  useEffect(() => { setNote(""); setCopied(false); }, [run.id]);
  const evidenceStages = stages.filter(item => run.phases.some(phase => phase.id === item.id));
  const stage = evidenceStages.some(item => item.id === requestedStage) ? requestedStage : evidenceStages[0]?.id || "edit";
  const phase = run.phases.find(phase => phase.id === stage) || { status: "pending", detail: "No phase evidence is available." };
  return <section className="run-panel"><div className="run-panel-header"><div><span className="section-heading">Current attempt</span><Status status={run.status} /></div><span className="run-id">{run.id.slice(0, 8)}</span></div><h2 className="run-task">{run.task}</h2><div className="run-meta"><span><GitBranch size={14} />{run.branch}</span><span>{dateLabel(run.createdAt)}</span>{run.status === "running" && <button className="text-link" onClick={() => onAction("cancel")} disabled={pending === "cancel"}><Stop size={13} weight="fill" />Stop run</button>}</div>
    {run.error && <ErrorMessage message={run.error} />}
    <div className="evidence-tabs" role="tablist" aria-label="Run evidence">{evidenceStages.map((item, index) => <button role="tab" tabIndex={stage === item.id ? 0 : -1} aria-selected={stage === item.id} aria-controls={`evidence-${item.id}`} id={`tab-${item.id}`} key={item.id} onClick={() => setStage(item.id)} onKeyDown={event => { const offset = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0; if (offset) { event.preventDefault(); const next = evidenceStages[(index + offset + evidenceStages.length) % evidenceStages.length].id; setStage(next); document.getElementById(`tab-${next}`)?.focus(); } }} className={cn(stage === item.id && "selected")}>{({ prepare: "Prepare", diagnose: "Diagnose", recall: "Context", edit: "Patch", validate: "Checks", review: "Review", remember: "Memory" })[item.id]}{item.id === "review" && run.findings.length > 0 && <span>{run.findings.length}</span>}</button>)}</div>
    <motion.div key={stage} className="evidence-content" role="tabpanel" id={`evidence-${stage}`} aria-labelledby={`tab-${stage}`} initial={reducedMotion ? false : { opacity: .72, clipPath: "inset(0 0 5px 0)" }} animate={{ opacity: 1, clipPath: "inset(0 0 0px 0)" }} transition={{ duration: reducedMotion ? 0 : .18, ease: [0.16, 1, 0.3, 1] }}>
      <div className="evidence-label"><strong>{stages.find(item => item.id === stage)?.title}</strong><span className={cn("phase-state", `phase-${phase.status}`)}>{phase.status}</span></div>
      {stage === "prepare" && <EmptyEvidence icon={<GitBranch size={27} />} text={`${phase.detail}. Dependency setup output is preserved in the activity log. Baseline commit: ${run.baseSha.slice(0, 12)}.`} />}
      {stage === "diagnose" && <><CheckComparison run={run} /><p className="diagnostic-caption">Locations and messages below are extracted from failing command output. They are observations, not a proven cause.</p>{run.baseline?.checks.length ? <CheckEvidence checks={run.baseline.checks} prefix="baseline" /> : <EmptyEvidence icon={<ListChecks size={27} />} text={phase.detail} />}</>}
      {stage === "recall" && <>{run.facts.length ? run.facts.map(fact => <FactRow key={fact.uuid} fact={fact} />) : <EmptyEvidence icon={<Brain size={27} />} text={phase.status === "done" ? "No matching project memory was found. This run starts with repository context." : phase.detail} />}</>}
      {stage === "edit" && <>{run.diff ? <><div className="diff-heading"><span>{run.changedFiles.length} changed file(s)</span><a className="text-link" href={`/api/runs/${run.id}/patch`} download><DownloadSimple size={15} />Download patch</a></div><div className="diff-view"><pre>{run.diff.split("\n").map((line, index) => <span key={index} className={cn("diff-line", line.startsWith("+") && "diff-add", line.startsWith("-") && "diff-remove", line.startsWith("@@") && "diff-location")}>{line || " "}</span>)}</pre></div></> : <EmptyEvidence icon={<FileCode size={27} />} text={phase.status === "running" ? "Aider is preparing the patch. Its output appears in the activity log below." : "The patch will appear after Aider makes a change."} />}</>}
      {stage === "validate" && <><CheckComparison run={run} />{run.checks.length ? <CheckEvidence checks={run.checks} prefix={`candidate-${run.attempt}`} /> : <EmptyEvidence icon={<ListChecks size={27} />} text="Candidate results appear after Aider edits. A passing baseline does not claim the candidate passed." />}</>}
      {stage === "review" && <>{run.reviewedSha && <p className="review-sha">Reviewed commit <code>{run.reviewedSha.slice(0, 12)}</code></p>}{run.findings.map(finding => <article className="finding" key={finding.id}><div><span className="finding-severity">{finding.severity}</span><code>{finding.file}{finding.line ? `:${finding.line}` : ""}</code></div><p>{finding.body}</p></article>)}{!run.findings.length && <EmptyEvidence icon={phase.status === "done" ? <CheckCircle size={27} /> : <Code size={27} />} text={phase.status === "done" ? "Greptile returned no findings for this candidate. This is review feedback, not a guarantee of correctness." : "Greptile findings will appear here after the checks pass."} />}</>}
      {stage === "remember" && <>{run.memoryReceipts?.length ? <div className="memory-receipts"><p>Important outcomes are saved automatically. Diagnostic history is kept separate from checked solutions.</p>{run.memoryReceipts.map(receipt => <div key={receipt.id}><span>{receipt.kind === "accepted" ? "Accepted convention" : receipt.kind === "diagnostic" ? "Diagnostic outcome" : "Checked candidate"}</span><Status status={receipt.status === "synced" ? "completed" : "blocked"}>{receipt.status === "synced" ? "Graph synchronized" : "Saved locally · sync pending"}</Status>{receipt.error && <small>{receipt.error}</small>}</div>)}</div> : <EmptyEvidence icon={<Brain size={27} />} text={phase.status === "skipped" ? "This historical run predates automatic memory. Its existing evidence is preserved." : "Run outcomes will be saved automatically, with their verification status and source commit."} />}{run.memoryNote && <div className="accepted-note"><CheckCircle size={20} /><p>{run.memoryNote}</p><small>{phase.detail}</small></div>}</>}
    </motion.div>
    {run.status === "awaiting_fix" && <div className="run-action-bar"><p>{run.findings.length} finding(s) to inspect. {run.attempt >= run.settings.maxAttempts ? "The attempt limit has been reached." : "Send them to Aider for another attempt."}</p><div><Button variant="secondary" size="small" disabled={Boolean(pending)} onClick={() => onAction("finish")}>Finish with findings</Button><Button size="small" disabled={Boolean(pending) || run.attempt >= run.settings.maxAttempts} onClick={() => onAction("fix")}>Repair findings<ArrowRight size={15} /></Button></div></div>}
    {run.status === "awaiting_memory" && <div className="remember-form"><label htmlFor="memory-note">Add an accepted convention</label><p>The outcome is already saved. Add a specific lesson if you want it treated as an approved project convention.</p><textarea id="memory-note" rows={3} maxLength={6000} value={note} onChange={event => setNote(event.target.value)} placeholder="For this project, preserve… Its commit and check results will be attached." /><div><Button variant="ghost" size="small" disabled={Boolean(pending)} onClick={() => onAction("finish")}>Finish run</Button><Button size="small" disabled={!note.trim() || Boolean(pending)} onClick={() => onAction("remember", note)}>Accept convention<Brain size={16} /></Button></div></div>}
    {run.worktree && <div className="worktree-path"><span>Worktree</span><code>{run.worktree}</code><button className="icon-button" aria-label="Copy worktree path" onClick={async () => { await navigator.clipboard.writeText(run.worktree); setCopied(true); setTimeout(() => setCopied(false), 1800); }}>{copied ? <Check size={15} /> : <Copy size={15} />}</button></div>}
    <details className="activity-log"><summary><TerminalWindow size={16} />Activity log<span>{run.events.length} events</span></summary><div>{run.events.map((event, index) => <div className="log-line" key={index}><time>{new Date(event.at).toLocaleTimeString()}</time><pre>{event.message}</pre></div>)}</div></details>
  </section>;
}
function EmptyEvidence({ icon, text }: { icon: ReactNode; text: string }) { return <div className="empty-evidence">{icon}<p>{text}</p></div>; }
function CheckComparison({ run }: { run: Run }) {
  if (!run.baseline) return <p className="diagnostic-caption">This historical run has no recorded baseline. Its candidate results are preserved; a before/after claim is unavailable.</p>;
  const baseline = run.baseline;
  const failures = baseline.checks.filter(check => !checkPassed(check));
  const review = run.phases.find(phase => phase.id === "review");
  const reviewed = Boolean(run.reviewedSha) && review?.status === "done";
  return <section className="check-comparison" aria-label="Baseline and candidate comparison">
    <h3>Before and after repair</h3>
    <p>{!baseline.completedAt ? "Baseline incomplete. Results below show only commands captured so far." : failures.length ? `${failures.length} of ${baseline.checks.length} baseline command(s) did not pass.` : "All baseline checks passed. No failing baseline was observed; this task can still add a feature or refactor."}</p>
    <div className="comparison-table-wrap"><table><caption className="sr-only">Configured command outcomes before Aider edits and in candidate attempt {run.attempt}</caption><thead><tr><th scope="col">Evidence</th><th scope="col">Before repair</th><th scope="col">Candidate{run.attempt ? ` · ${run.attempt}` : ""}</th></tr></thead><tbody>
      {baseline.plan.map((command, index) => <tr key={index}><th scope="row"><span>Check {index + 1}</span><code>{command.command} {command.args.join(" ")}</code></th><td className={baseline.checks[index] ? checkPassed(baseline.checks[index]) ? "check-pass" : "check-fail" : ""}>{baseline.checks[index] ? checkLabel(baseline.checks[index]) : "Not run"}</td><td className={run.checks[index] ? checkPassed(run.checks[index]) ? "check-pass" : "check-fail" : ""}>{run.checks[index] ? checkLabel(run.checks[index]) : "Not run"}</td></tr>)}
      <tr><th scope="row">Greptile review</th><td>Not run on baseline</td><td>{reviewed ? `${run.findings.length} finding(s) · ${run.reviewedSha.slice(0, 8)}` : review?.status === "running" ? "Review in progress" : review?.status === "failed" ? "Review incomplete" : "Not yet run"}</td></tr>
    </tbody></table></div>
    <small>Base <code>{run.baseSha.slice(0, 12)}</code> · Same configured commands and runtime selection. Results apply to these checks; no root cause is inferred.</small>
  </section>;
}
function CheckEvidence({ checks, prefix }: { checks: CheckResult[]; prefix: string }) {
  return <>{checks.map((check, index) => {
    const outputId = `${prefix}-check-${index + 1}-output`;
    return <details className="check-result" key={`${prefix}-${index}`} open={!checkPassed(check)}><summary><span className={checkPassed(check) ? "check-pass" : "check-fail"}>{checkPassed(check) ? <CheckCircle size={18} /> : <WarningCircle size={18} />}</span><code>{check.command.command} {check.command.args.join(" ")}</code><span>{checkLabel(check)}</span></summary>
      {check.error && <p className="diagnostic-execution-error">{check.error} No successful completion is claimed.</p>}
      {Boolean(check.observations?.length) && <div className="diagnostic-observations"><h4>Observed output</h4><p>A reported location can be a stack frame or dependency; it does not establish the cause.</p><ul>{check.observations!.map((item, itemIndex) => <li key={itemIndex}><a href={`#${outputId}`}>Output line {item.outputLine}</a>{item.file && <code>{item.file}{item.line ? `:${item.line}` : ""}{item.column ? `:${item.column}` : ""}</code>}<span>{item.message}</span></li>)}</ul></div>}
      <pre id={outputId} tabIndex={0} aria-label={`Captured ${prefix} check ${index + 1} output`}>{check.output || "No output captured."}</pre>
    </details>;
  })}</>;
}
function FactRow({ fact, onDelete }: { fact: Fact; onDelete?: () => void }) {
  return <article className="fact-row"><div className="fact-icon"><Brain size={17} /></div><div><p>{fact.fact}</p><div className="fact-provenance"><span>Fact {fact.uuid.slice(0, 8)}</span>{fact.validAt && <span>Valid {dateLabel(fact.validAt)}</span>}</div><details><summary>Source episodes · {fact.source.length}</summary>{fact.source.length ? fact.source.map(source => <code key={source}>{source}</code>) : <small>No source episode identifiers were returned.</small>}</details></div>{onDelete && <button className="icon-button" aria-label={`Forget fact: ${fact.fact.slice(0, 50)}`} onClick={onDelete}><Trash size={17} /></button>}</article>;
}
function JournalStatus({ onError }: { onError: (message: string) => void }) {
  const [journal, setJournal] = useState<{ saved: number; pending: number; records: (MemoryReceipt & { runId: string; projectId: string })[] } | null>(null);
  const [syncing, setSyncing] = useState(false);
  useEffect(() => { let mounted = true; const load = () => { void api<NonNullable<typeof journal>>("memory/journal").then(value => { if (mounted) setJournal(value); }).catch(error => { if (mounted) onError(error.message); }); }; load(); const timer = setInterval(load, 8000); return () => { mounted = false; clearInterval(timer); }; }, [onError]);
  return <section className="journal-panel" aria-label="Automatic memory retention"><div><Brain size={22} /><h2>Important details are retained automatically.</h2></div><p>Every finished, blocked, or stopped run is written to a local evidence journal. Graphiti synchronization retries in the background; diagnostic failures are kept separate from checked solutions.</p>
    {journal ? <><div className="journal-status-line"><span>{journal.saved} local record(s)</span><Status status={journal.pending ? "blocked" : "completed"}>{journal.pending ? `${journal.pending} awaiting graph sync` : "No pending synchronization"}</Status><Button variant="secondary" size="small" disabled={syncing || !journal.pending} onClick={async () => { setSyncing(true); try { setJournal(await api("memory/sync", {})); } catch (error) { onError((error as Error).message); } finally { setSyncing(false); } }}><ArrowClockwise className={syncing ? "rotating" : ""} size={15} />{syncing ? "Synchronizing…" : "Retry graph sync"}</Button></div>{journal.pending > 0 && <details className="setup-notes"><summary>Pending synchronization details</summary>{journal.records.filter(record => record.status === "pending").map(record => <p key={record.id}><code>{record.runId.slice(0, 8)}</code> · {record.error || "Waiting for synchronization"}{record.attempts >= 8 ? " Automatic retries paused; retry manually after resolving the issue." : ""}</p>)}</details>}</> : <p role="status">Reading local memory journal…</p>}
  </section>;
}

function MemoryView({ project, onConnect, onError }: { project?: Project; onConnect: () => void; onError: (error: string) => void }) {
  const [query, setQuery] = useState(""); const [facts, setFacts] = useState<Fact[] | null>(null); const [pending, setPending] = useState(false); const [deleting, setDeleting] = useState<Fact | null>(null);
  const [scope, setScope] = useState<"verified" | "diagnostics">("verified");
  const search = useRef<AbortController | null>(null);
  const context = useRef("");
  context.current = `${project?.id || ""}:${scope}`;
  useEffect(() => {
    search.current?.abort(); search.current = null;
    setFacts(null); setQuery(""); setPending(false); setDeleting(null);
    return () => { search.current?.abort(); search.current = null; };
  }, [project?.id]);
  async function recall(event: FormEvent) {
    event.preventDefault(); if (!project || pending) return;
    const controller = new AbortController(); const requestedContext = context.current;
    search.current = controller; setPending(true);
    try {
      const result = await api<{ facts: Fact[] }>("memory", { projectId: project.id, query, scope }, controller.signal);
      if (!controller.signal.aborted && requestedContext === context.current) setFacts(result.facts);
    } catch (error) {
      if (!controller.signal.aborted && requestedContext === context.current) onError((error as Error).message);
    } finally {
      if (search.current === controller) { search.current = null; setPending(false); }
    }
  }
  return <><div className="page-title"><div><h1>Knowledge worth keeping.</h1><p>Search what Graphiti remembers about {project ? project.name : "your project"}.</p></div><Brain className="title-icon" size={33} weight="duotone" /></div>
    <JournalStatus onError={onError} />
    {!project ? <div className="table-empty"><Brain size={35} /><h2>Memory starts with a project.</h2><p>Each repository has its own context, sources, and accepted lessons.</p><Button onClick={onConnect}><Plus size={16} />Connect repository</Button></div> : <>
      <Field label="Memory collection"><select value={scope} disabled={pending} onChange={event => { setScope(event.target.value as typeof scope); setFacts(null); }}><option value="verified">Checked outcomes & accepted conventions</option><option value="diagnostics">Diagnostic history · not verified solutions</option></select></Field>
      <form className="memory-search" onSubmit={recall}><MagnifyingGlass size={20} /><label htmlFor="memory-query" className="sr-only">Search project memory</label><input id="memory-query" value={query} disabled={pending} onChange={event => setQuery(event.target.value)} placeholder="Ask about a convention, an earlier fix, or an architectural decision…" required maxLength={2000} /><Button disabled={pending || !query.trim()}>{pending ? "Searching…" : "Recall"}<ArrowRight size={16} /></Button></form>
      <div className="memory-scope"><FolderSimple size={15} />{project.name}<span>Repository-scoped · Graphiti</span></div><div className="memory-results">{facts === null ? <div className="table-empty"><Brain size={34} /><h2>A useful question is a good start.</h2><p>Search by meaning. Recalled facts include their source episode identifiers and validity information.</p></div> : facts.length ? <><div className="results-count">{facts.length} relevant fact(s)</div>{facts.map(fact => <FactRow key={fact.uuid} fact={fact} onDelete={() => setDeleting(fact)} />)}</> : <div className="table-empty"><MagnifyingGlass size={30} /><h2>No matching memory.</h2><p>Try a different question, or record accepted knowledge after a coding run.</p></div>}</div>
    </>}
    <Modal open={Boolean(deleting)} onOpenChange={open => { if (!open) setDeleting(null); }} title="Forget this fact?" description="This deletes the Graphiti fact. Source episodes and the local evidence journal remain; this is not a complete data-erasure operation."><p className="delete-preview">{deleting?.fact}</p><div className="modal-actions"><Button variant="secondary" onClick={() => setDeleting(null)}>Keep fact</Button><Button variant="danger" disabled={pending} onClick={async () => { if (!deleting || !project) return; setPending(true); try { await api("memory/delete", { projectId: project.id, uuid: deleting.uuid }); setFacts(current => current?.filter(fact => fact.uuid !== deleting.uuid) || []); setDeleting(null); } catch (error) { onError((error as Error).message); } finally { setPending(false); } }}>{pending ? "Removing…" : "Forget fact"}<Trash size={16} /></Button></div></Modal>
  </>;
}

interface EngineAttributionData {
  registered: { repair: string[]; review: string[]; memory: string[] };
  attributions: {
    id: string;
    role: "repair" | "review" | "memory";
    name: string;
    adapter: string;
    authors: string;
    license: string;
    url: string;
    description: string;
    notice: string;
  }[];
  notices: {
    name: string;
    license: string;
    authors: string;
    url: string;
    note: string;
  }[];
  current: {
    repair?: string;
    review?: string;
    memory?: string;
  };
}

function EnginesView({ settings, engines, checking, onCheck, onSave, onError }: { settings: Settings; engines: EngineStatus[]; checking: boolean; onCheck: () => void; onSave: (settings: Settings) => Promise<void>; onError: (error: string) => void }) {
  const [form, setForm] = useState(settings); const [saving, setSaving] = useState(false); const [saved, setSaved] = useState(false);
  const [commands, setCommands] = useState(JSON.stringify({ aider: settings.aider, greptile: settings.greptile, python: settings.python }, null, 2));
  const [environment, setEnvironment] = useState<{ envFile: string; keys: { name: string; present: boolean }[] } | null>(null);
  const [attributionData, setAttributionData] = useState<EngineAttributionData | null>(null);

  useEffect(() => {
    void api<{ envFile: string; keys: { name: string; present: boolean }[] }>("environment").then(setEnvironment).catch(error => onError(error.message));
    void api<EngineAttributionData>("engines").then(setAttributionData).catch(error => onError(error.message));
  }, [onError]);

  function update<K extends keyof Settings>(key: K, value: Settings[K]) { setForm(current => ({ ...current, [key]: value })); setSaved(false); }

  return <><div className="page-title"><div><h1>Three engines. One workflow.</h1><p>Your existing tools do the work. AutomateCLI coordinates handoffs and tracks evidence.</p></div><Button variant="secondary" onClick={onCheck} disabled={checking}><ArrowClockwise className={checking ? "rotating" : ""} size={17} />{checking ? "Checking…" : "Check connections"}</Button></div>
    <div className="engine-status-list">{[ { id: "aider", name: "Aider", role: "Code editing & repair", icon: Code }, { id: "greptile", name: "Greptile", role: "Hosted code review", icon: ListChecks }, { id: "graphiti", name: "Graphiti", role: "Persistent project memory", icon: Brain } ].map(item => {
      const status = engines.find(engine => engine.id === item.id); const Icon = item.icon;
      return <div className="engine-status-row" key={item.id}><div className="engine-symbol"><Icon size={23} /></div><div><strong>{item.name}</strong><span>{item.role}</span></div><Status status={status?.ready ? "completed" : status ? "blocked" : "pending"}>{status?.ready ? "Available" : status ? "Needs attention" : "Not checked"}</Status>{status && <p>{status.detail}</p>}</div>;
    })}</div>
    <div className="settings-grid"><form className="settings-form" onSubmit={async event => { event.preventDefault(); setSaving(true); setSaved(false); try { const parsed = JSON.parse(commands); await onSave({ ...form, aider: parsed.aider, greptile: parsed.greptile, python: parsed.python }); setSaved(true); } catch (error) { onError((error as Error).message); } finally { setSaving(false); } }}>
      <section><h2>Engine adapters & registry</h2><p>Select which registered engine adapter coordinates each workflow phase.</p>
        <div className="form-grid">
          <Field label="Repair adapter" hint="Executes repair and code edits"><select value={form.engineRegistry?.repair || "aider"} onChange={e => update("engineRegistry", { ...form.engineRegistry, repair: e.target.value })}>{(attributionData?.registered.repair || ["aider"]).map(id => <option key={id} value={id}>{id}</option>)}</select></Field>
          <Field label="Review adapter" hint="Performs structured code review"><select value={form.engineRegistry?.review || "greptile"} onChange={e => update("engineRegistry", { ...form.engineRegistry, review: e.target.value })}>{(attributionData?.registered.review || ["greptile"]).map(id => <option key={id} value={id}>{id}</option>)}</select></Field>
        </div>
        <Field label="Memory adapter" hint="Episodic and graph knowledge storage"><select value={form.engineRegistry?.memory || "graphiti"} onChange={e => update("engineRegistry", { ...form.engineRegistry, memory: e.target.value })}>{(attributionData?.registered.memory || ["graphiti"]).map(id => <option key={id} value={id}>{id}</option>)}</select></Field>
      </section>
      <section><h2>Coding model</h2><p>Use the provider/model identifier accepted by your installed Aider version.</p><Field label="Aider model" hint="Model access and quota come from your own provider account."><input value={form.model} onChange={event => update("model", event.target.value)} placeholder="provider/model-name" /></Field></section>
      <section><h2>Memory models</h2><p>Configure extraction, embeddings, and reranking explicitly.</p><Field label="Provider"><select value={form.memoryProvider} onChange={event => update("memoryProvider", event.target.value as Settings["memoryProvider"])}><option value="gemini">Google Gemini</option><option value="openai">OpenAI</option><option value="compatible">OpenAI-compatible endpoint</option></select></Field><div className="form-grid"><Field label="Extraction model"><input value={form.memoryModel} onChange={event => update("memoryModel", event.target.value)} placeholder="Your available model" /></Field><Field label="Embedding model"><input value={form.embeddingModel} onChange={event => update("embeddingModel", event.target.value)} placeholder="Your embedding model" /></Field></div><Field label="Reranking model"><input value={form.rerankerModel} onChange={event => update("rerankerModel", event.target.value)} placeholder="Your reranking model" /></Field>
      {form.memoryProvider === "compatible" && <div className="inline-note"><WarningCircle size={18} /><p>This endpoint must support structured extraction, embeddings, and log-probability reranking. An available chat endpoint alone is insufficient.</p></div>}
      {form.memoryProvider !== "gemini" && <div className="form-grid"><Field label="LLM endpoint" hint="Leave blank for the provider default."><input value={form.memoryBaseUrl} onChange={event => update("memoryBaseUrl", event.target.value)} placeholder="https://…/v1" /></Field><Field label="Embedding endpoint"><input value={form.embeddingBaseUrl} onChange={event => update("embeddingBaseUrl", event.target.value)} placeholder="https://…/v1" /></Field></div>}</section>
      <section><h2>Run limits</h2><div className="form-grid"><Field label="Maximum attempts" hint="Includes validation repairs and review repairs."><input type="number" min={1} max={5} value={form.maxAttempts} onChange={event => update("maxAttempts", Number(event.target.value))} /></Field><Field label="Command timeout (seconds)"><input type="number" min={30} max={1800} value={form.timeoutSeconds} onChange={event => update("timeoutSeconds", Number(event.target.value))} /></Field></div></section>
      <details className="command-settings"><summary>Executable configuration</summary><p>Executable paths and argument arrays. No shell interpolation. For an npm CLI on Windows, use Node and the CLI's JavaScript entry point.</p><label htmlFor="commands" className="sr-only">Engine commands as JSON</label><textarea id="commands" className="code-input" rows={13} value={commands} spellCheck={false} onChange={event => { setCommands(event.target.value); setSaved(false); }} /></details>
      <div className="settings-actions"><span role="status">{saved && <><CheckCircle size={16} />Settings saved. Check connections again.</>}</span><Button disabled={saving}>{saving ? "Saving…" : "Save configuration"}<Check size={17} /></Button></div>
    </form><aside className="setup-guide"><h2>Before your first run</h2><ol><li><strong>Install the engines</strong><p>From the application directory:</p><code>npm run setup:engines</code><p>This installs Aider and Graphiti in separate environments, plus the Greptile CLI.</p></li><li><strong>Configure credentials</strong><p>Edit the existing <code>.env.local</code>. Use <code>.env.example</code> only when creating a new file; preserve existing keys and database credentials. Restart after changes.</p></li><li><strong>Sign in to Greptile</strong><p>Use the configured CLI with <code>login</code>, and enable the repository in your Greptile account.</p></li><li><strong>Connect your repository</strong><p>Paste a GitHub URL or choose a local folder. Dependency setup and validation commands are detected; Repository readiness shows external actions still needed.</p></li></ol>
      {environment && <div className="environment-status"><h3>Credential presence</h3>{environment.keys.map(key => <div key={key.name}><code>{key.name}</code><span>{key.present ? "Set" : "Missing"}</span></div>)}<small>Values never leave the local service. Restart after editing your environment file.</small></div>}
      <a className="text-link" href="https://www.greptile.com/pricing" target="_blank" rel="noreferrer">Check Greptile access & limits<ArrowUpRight size={15} /></a>
    </aside></div>
    <section className="attribution-section" aria-label="Engines & attribution">
      <h2>Upstream engines & third-party notices</h2>
      <p className="attribution-disclaimer">AutomateCLI integrates these independently distributed projects. It does not claim authorship of their engines or training of their models. Engine source was not copied into this application; their distributions retain their own licenses. Node and Python dependency packages retain the licenses shipped with their distributions.</p>
      <div className="attribution-cards">
        {(attributionData?.attributions || [
          { id: "aider", role: "repair" as const, name: "Aider", adapter: "AiderRepairEngine", authors: "Paul Gauthier and contributors", license: "Apache License 2.0", url: "https://github.com/Aider-AI/aider", description: "Edits code using the task, baseline failures, and recalled context in an isolated worktree.", notice: "Copyright Paul Gauthier and contributors. Licensed under Apache 2.0." },
          { id: "greptile", role: "review" as const, name: "Greptile", adapter: "GreptileReviewEngine", authors: "Greptile AI", license: "Proprietary CLI / MIT workflows", url: "https://www.greptile.com", description: "Hosted repository-aware code review service comparing candidate changes against merge base.", notice: "The CLI and hosted review service remain subject to their distributed terms. Public workflows: MIT License." },
          { id: "graphiti", role: "memory" as const, name: "Graphiti", adapter: "GraphitiMemoryEngine", authors: "Zep Software, Inc. and contributors", license: "Apache License 2.0", url: "https://github.com/getzep/graphiti", description: "Dynamic knowledge graph memory backed by Neo4j, providing episodic extraction and semantic search.", notice: "Copyright Zep Software, Inc. and contributors. Licensed under Apache 2.0." },
        ]).map(item => (
          <article key={item.id} className="attribution-card">
            <div className="attribution-header">
              <div><strong>{item.name}</strong><span className="attribution-role">{item.role} · adapter: <code>{item.adapter}</code></span></div>
              <span className="license-badge">{item.license}</span>
            </div>
            <p className="attribution-desc">{item.description}</p>
            <p className="attribution-authors"><small>Authors: {item.authors}</small></p>
            <p className="attribution-notice"><small>{item.notice}</small></p>
            <a className="text-link" href={item.url} target="_blank" rel="noreferrer">Upstream project<ArrowUpRight size={13} /></a>
          </article>
        ))}
      </div>
      <div className="third-party-notices">
        <h3>Additional third-party components & assets</h3>
        <ul>
          {(attributionData?.notices || [
            { name: "shadcn/ui composition pattern", license: "MIT License", authors: "shadcn", url: "https://github.com/shadcn-ui/ui", note: "Follows the common composition pattern using Radix Slot and class-variance-authority." },
            { name: "IBM Plex Fonts", license: "SIL Open Font License", authors: "IBM", url: "https://github.com/IBM/plex", note: "IBM Plex Sans and IBM Plex Mono distributed by Fontsource under the SIL Open Font License." },
          ]).map(notice => (
            <li key={notice.name}>
              <strong>{notice.name}</strong> ({notice.license}, {notice.authors}) — {notice.note}{" "}
              <a className="text-link" href={notice.url} target="_blank" rel="noreferrer">Source<ArrowUpRight size={12} /></a>
            </li>
          ))}
        </ul>
      </div>
    </section>
  </>;
}
