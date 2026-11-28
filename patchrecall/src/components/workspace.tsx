"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { motion, useReducedMotion } from "motion/react";
import { ArrowRight, ArrowUpRight, ArrowClockwise, ArrowsLeftRight, Brain, Check, CheckCircle, ClockCounterClockwise, Code, Copy, Cpu, DownloadSimple, FileCode, FolderSimple, GearSix, GitBranch, GitDiff, GitPullRequest, GithubLogo, ListChecks, MagnifyingGlass, PencilSimple, Plus, PushPin, ShieldCheck, Stack, Stop, TerminalWindow, Trash, WarningCircle, WarningOctagon, X } from "@phosphor-icons/react";
import { Button } from "./ui/button";
import { Modal } from "./ui/dialog";
import { ContributionAction, ContributionsView } from "./contribution";
import { EngineSettings as EnginesView } from "./engine-settings";
import { ProjectInsights } from "./project-insights";
import { MemoryExplorer } from "./memory-explorer";
import { ConnectProjectDialog } from "./project-connection";
import { FolderSource, FolderRunActions } from "./folder-source";
import { ProjectReadiness, ImportActivity } from "./project-readiness";
import { ReviewCoverage } from "./execution-profile";
import { CandidateReceipt } from "./candidate-receipt";
import { VerifyEntry } from "./verify-entry";
import { VerifyResult } from "./verify-result";
import { candidateVerified, historyReason, historyStatusLabel } from "@/lib/evidence-presentation";
import { cn } from "@/lib/utils";
import { runTitle, stageTitle, statusTone } from "@/lib/verify-presentation";
import { RunPerformance, PerformanceReport } from "./run-performance";
import { ThemeControl } from "./theme-control";
import { RecoveryText } from "./recovery-text";
import { connectionsRoute } from "../../server/ui-routes";
import { clearSubmittedDraft, emptyDraft, retainProjectDrafts, updateProjectDraft, type ProjectDraft, type ProjectDrafts } from "@/lib/project-drafts";
import { currentRun, WorkspacePoller } from "@/lib/workspace-sync";
import { isPhaseApplied, phaseStatusLabel } from "../../server/phase-status";
import type { CheckResult, EngineStatus, Fact, MemoryReceipt, PhaseId, Project, Run, Settings, StoreData } from "../../server/types";
import { checkLabel, checkPassed } from "../../server/diagnostics";
import { getRunStatusInfo } from "../../server/status";
import { formatRunOutcome, getRecentRunsSummary, formatRunDuration, groupRunsByDay, compareRuns, type RunComparisonResult } from "../../server/history-summary";

type View = "overview" | "workspace" | "memory" | "history" | "contributions" | "performance" | "engines";
const stages: { id: PhaseId; title: string; engine: string; description: string }[] = [
  { id: "prepare", title: "Prepare", engine: "Git + your toolchain", description: "Clean checkout and configured dependency setup." },
  { id: "diagnose", title: "Baseline", engine: "Your configured checks", description: "Observed results before Coding engine changes code." },
  { id: "recall", title: "Recall", engine: "Local memory", description: "Relevant repository context and knowledge from earlier work." },
  { id: "plan", title: "Plan", engine: "Planning model", description: "Implementation phases from the selected local context." },
  { id: "edit", title: "Edit", engine: "Coding engine", description: "Your task, observed failures, and recalled context." },
  { id: "validate", title: "Checks", engine: "Your toolchain", description: "The validation commands you choose." },
  { id: "review", title: "Review", engine: "Configured reviewer", description: "Repository-aware feedback on the commit." },
  { id: "remember", title: "Save outcome", engine: "Persistent local memory", description: "Automatic evidence; explicitly accepted conventions." },
];
const statusText: Record<string, string> = {
  running: "In progress",
  awaiting_fix: "Review needs attention",
  awaiting_memory: "Finished: awaiting your decision",
  completed: "Finished",
  blocked: "Blocked: needs setup or attention",
  failed: "Failed",
  cancelled: "Stopped",
};
/** The phase a finished run stopped at. Phases after it never ran, so they read as not reached rather than as waiting. */
function stoppedPhase(run: Run) { return ["blocked", "failed", "cancelled"].includes(run.status) ? run.phases.find(phase => phase.status === "failed") : undefined; }
/** One name per phase, shared by the progress rail and the evidence tabs. */
function stageName(run: Run, id: PhaseId) { return run.kind === "ask" && id === "edit" ? "Answer" : stageTitle(run, id, stages.find(item => item.id === id)?.title || id); }
const finishExplanation ="Candidate checks passed and review completed. Add an accepted convention, or finish without one. The candidate and recorded evidence are kept.";
async function api<T>(route: string, data?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api/${route}`, data === undefined ? { cache: "no-store", signal } : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data), signal });
  const result = await response.json(); if (!response.ok) throw new Error(result.error || "The request failed."); return result as T;
}
function dateLabel(value: string) { return new Date(value).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }); }
function ErrorMessage({ message, close }: { message: string; close?: () => void }) {
  return <div className="error-message" role="alert"><WarningCircle size={18} weight="regular" /><span><RecoveryText message={message} /></span>{close && <button aria-label="Dismiss error" onClick={close}><X size={16} weight="regular" /></button>}</div>;
}
function Status({ status, run, children, compact = false }: { status: string; run?: Run | Partial<Run> | null; children?: ReactNode; compact?: boolean }) {
  const info = run ? getRunStatusInfo(run) : null;
  const label = compact && run ? historyStatusLabel(run) : info ? info.label : (children || statusText[status] || status);
  const iconName = info ? info.iconName : (status as any);

  let iconNode = <span className="status-dot" />;
  if (iconName === "completed") {
    iconNode = <span className="status-icon"><CheckCircle size={16} weight="regular" /></span>;
  } else if (iconName === "running") {
    iconNode = <span className="status-icon"><ArrowClockwise className="rotating" size={16} weight="regular" /></span>;
  } else if (iconName === "awaiting_memory") {
    iconNode = <span className="status-icon"><CheckCircle size={16} weight="regular" /></span>;
  } else if (iconName === "awaiting_fix") {
    iconNode = <span className="status-icon"><ListChecks size={16} weight="regular" /></span>;
  } else if (iconName === "blocked") {
    iconNode = <span className="status-icon"><WarningOctagon size={16} weight="regular" /></span>;
  } else if (iconName === "failed") {
    iconNode = <span className="status-icon"><WarningCircle size={16} weight="regular" /></span>;
  } else if (iconName === "cancelled") {
    iconNode = <span className="status-icon"><Stop size={16} weight="regular" /></span>;
  }

  return (
    <span className={cn("status", `status-${statusTone(run, status)}`)} title={historyReason(run) || (run?.status === "awaiting_memory" ? finishExplanation : info?.explanation || (typeof label === "string" ? label : undefined))}>
      {iconNode}
      <span>{label}</span>
    </span>
  );
}
function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) { return <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>; }

export function Workspace() {
  const [state, setState] = useState<StoreData | null>(null);
  const [view, setView] = useState<View>("workspace");
  const [projectTab, setProjectTab] = useState("overview");
  const [projectId, setProjectId] = useState("");
  const [runId, setRunId] = useState("");
  const [runDetail, setRunDetail] = useState<Run | null>(null);
  const [drafts, setDrafts] = useState<ProjectDrafts>({});
  const draft = drafts[projectId] ?? emptyDraft;
  const { task, securityPackage, followUpOf, taskKind } = draft;
  const editDraft = (patch: Partial<ProjectDraft>, id = projectId) => setDrafts(current => updateProjectDraft(current, id, patch));
  const setTask = (task: string) => editDraft({ task });
  const setTaskKind = (taskKind: ProjectDraft["taskKind"]) => editDraft({ taskKind });
  const [connectOpen, setConnectOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [engines, setEngines] = useState<EngineStatus[]>([]);
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const [connection, setConnection] = useState({ reconnecting: false, lastSuccess: "", error: "" });
  const poller = useRef<WorkspacePoller | null>(null);
  const selection = useRef({ projectId, runId, view }); selection.current = { projectId, runId, view };
  const snapshot = useRef(state); snapshot.current = state;
  const [stage, setStage] = useState<PhaseId>("edit");
  const reducedMotion = useReducedMotion();
  const refresh = useCallback(async () => { await poller.current?.refresh(); }, []);
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("view") === "connections") setView("engines");
  }, []);
  useEffect(() => {
    const loop = new WorkspacePoller(async signal => {
      const next = await api<StoreData>("state/lightweight", undefined, signal);
      if (signal.aborted) return;
      setState(previous => ({ ...next, runs: [...next.runs, ...(previous?.runs || []).filter(run => !next.runs.some(item => item.id === run.id))] }));
      setProjectId(current => next.projects.some(project => project.id === current) ? current : next.projects[0]?.id || "");
      setDrafts(current => retainProjectDrafts(current, next.projects.map(project => project.id)));
      const selected = { ...selection.current };
      const id = selected.runId || next.runs.find(run => run.projectId === (selected.projectId || next.projects[0]?.id))?.id;
      if (id && selected.view === "workspace") {
        const value = await api<Run>(`runs/${id}`, undefined, signal);
        if (!signal.aborted && selected.projectId === selection.current.projectId && selected.runId === selection.current.runId) setRunDetail(value);
      }
    }, () => setConnection({ reconnecting: false, lastSuccess: new Date().toISOString(), error: "" }), error => setConnection(previous => ({ ...previous, reconnecting: true, error: (error as Error).message })), () => snapshot.current?.runs.some(run => run.status === "running") ? 1200 : 5000);
    poller.current = loop; void loop.refresh();
    return () => { loop.stop(); poller.current = null; };
  }, []);
  useEffect(() => { void refresh(); }, [projectId, runId, view, refresh]);
  const running = state?.runs.some(run => run.status === "running");
  const project = state?.projects.find(project => project.id === projectId);
  const runs = state?.runs.filter(run => run.projectId === projectId) || [];
  const summaryRun = runs.find(run => run.id === runId) || runs[0];
  const run = currentRun(summaryRun, runDetail);
  const stop = run ? stoppedPhase(run) : undefined;
  // A run that stopped opens on the phase it stopped at, once per stop, unless the way it was opened already chose a phase.
  const stageChosenFor = useRef("");
  const shownStop = useRef("");
  useEffect(() => {
    if (!run || !stop) return;
    const key = `${run.id}:${stop.id}`;
    if (shownStop.current === key || stageChosenFor.current === run.id) return;
    shownStop.current = key; setStage(stop.id);
  }, [run?.id, stop?.id]);
  const engineCount = engines.filter(engine => engine.id !== "git" && engine.ready).length;
  async function perform(name: string, operation: () => Promise<void>) { setPending(name); setError(""); try { await operation(); } catch (error) { setError((error as Error).message); } finally { setPending(""); } }
  const checkEngines = () => perform("health", async () => { const result = await api<{ engines: EngineStatus[] }>("health", {}); setEngines(result.engines); });
  async function startTask(event: FormEvent) {
    event.preventDefault();
    if (!project || pending === "run" || running) return;
    const submitted = draft, destination = projectId;
    await perform("run", async () => {
      const result = await api<Run>("runs", { projectId: destination, task: submitted.task, kind: submitted.taskKind, securityPackage: submitted.taskKind === "change" && submitted.securityPackage ? submitted.securityPackage : undefined, followUpOf: submitted.taskKind === "change" && submitted.followUpOf ? submitted.followUpOf : undefined });
      setDrafts(current => clearSubmittedDraft(current, destination, submitted));
      if (selection.current.projectId === destination) { setRunId(result.id); setStage(submitted.taskKind === "ask" ? "edit" : "diagnose"); }
      await refresh();
    });
  }
  async function action(action: string, note?: string) { if (!run) return; await perform(action, async () => { await api(`runs/${run.id}/action`, { action, note }); await refresh(); if (action === "fix") setStage("edit"); if (action === "remember") setStage("remember"); }); }
  function selectProject(id: string) { setProjectId(id); setRunId(""); }
  function openProject(tab = "overview") { setProjectTab(tab); setView("overview"); }
  function draftTask(value: string, security = "", followUp = "", id = projectId) { editDraft({ taskKind: "change", securityPackage: security, followUpOf: followUp, task: value }, id); setView("workspace"); requestAnimationFrame(() => document.getElementById("task")?.focus()); }
  function draftQuestion(value: string) { editDraft({ taskKind: "ask", securityPackage: "", followUpOf: "", task: value }); setView("workspace"); requestAnimationFrame(() => document.getElementById("task")?.focus()); }
  async function openLearningRun(id: string) {
    await perform("open-run", async () => {
      const selected = await api<Run>(`runs/${id}`);
      setState(previous => previous && ({ ...previous, runs: [selected, ...previous.runs.filter(item => item.id !== id)] }));
      stageChosenFor.current = id; setProjectId(selected.projectId); setRunId(id); setRunDetail(selected);
      setStage(selected.kind === "ask" ? "edit" : "review"); setView("workspace");
    });
  }
  async function prepareProject(redetect = false) { if (!project) return; await perform("prepare", async () => { await api(`projects/${project.id}/prepare`, { redetect, probeModel: true }); await refresh(); }); }

  return <div className="app-shell">
    <aside className="sidebar">
      <a className="brand" href="/" aria-label="AutomateCLI home"><span className="brand-mark"><Stack size={20} weight="regular" /></span><span>AutomateCLI</span></a>
      <div className="workspace-label">Personal workspace</div>
      <nav aria-label="Main navigation">{([
        ["overview", FolderSimple, "Project"], ["workspace", Code, "Workbench"], ["memory", Brain, "Memory"], ["history", ClockCounterClockwise, "History"], ["contributions", GitPullRequest, "Contributions"], ["performance", ListChecks, "Performance"], ["engines", Cpu, connectionsRoute.label],
      ] as const).map(([id, Icon, label]) => <button key={id} className={cn("nav-item", view === id && "active")} aria-current={view === id ? "page" : undefined} onClick={() => setView(id)}>{view === id && <motion.span className="nav-selection" layoutId="workspace-navigation" transition={reducedMotion ? { duration: 0 } : { type: "spring", bounce: 0, duration: .3 }} />}<Icon size={18} weight="regular" /><span>{label}</span></button>)}</nav>
      <div className="repository-label"><span>Projects</span><button className="rail-icon" onClick={() => setConnectOpen(true)} aria-label="Connect repository"><Plus size={16} weight="regular" /></button></div>
      <div className="repository-list">{state?.projects.map(repository => <button key={repository.id} title={repository.name} onClick={() => { selectProject(repository.id); setProjectTab("overview"); setView("overview"); }} className={cn("repository-item", repository.id === projectId && "selected")}><FolderSimple size={16} weight="regular" /><span>{repository.name.split("/").at(-1)}</span></button>)}{state && !state.projects.length && <button className="rail-empty rail-connect" onClick={() => setConnectOpen(true)}>Add your first project<Plus size={16} weight="regular" /></button>}</div>
      <button className="sidebar-add" onClick={() => setConnectOpen(true)}><Plus size={16} weight="regular" />Connect repository</button>
      <div className="sidebar-footer"><div><strong>Runs on your machine</strong><p>You control the connections</p></div></div>
    </aside>
    <main className="main-shell">
      <header className="topbar"><div className="breadcrumb"><span>{project?.name.split("/").at(-1) || "Workspace"}</span><span className="slash">/</span><strong>{{ overview: "Project", workspace: "Workbench", memory: "Memory", history: "History", contributions: "Contributions", performance: "Performance", engines: connectionsRoute.label }[view]}</strong></div><div className="topbar-right"><ThemeControl /><span className="local-badge" data-connection={connection.reconnecting ? "reconnecting" : connection.lastSuccess ? "connected" : "connecting"} role="status" title={connection.lastSuccess ? `Last connected ${new Date(connection.lastSuccess).toLocaleTimeString()}` : "Connecting to your local workspace"}><span />{connection.reconnecting ? "Reconnecting" : connection.lastSuccess ? "Connected locally" : "Connecting"}</span><button className="icon-button" aria-label="Open engine settings" onClick={() => setView("engines")}><GearSix size={18} weight="regular" /></button></div></header>
      {error && <div className="global-error"><ErrorMessage message={error} close={() => setError("")} /></div>}
      {connection.reconnecting && <div className="connection-notice" role="status"><WarningCircle size={16} weight="regular" /><span>Reconnecting to the local server. Showing retained progress.{connection.lastSuccess && ` Last connected ${new Date(connection.lastSuccess).toLocaleTimeString()}.`}</span><button className="text-link" onClick={() => void refresh()}>Retry now</button></div>}
      {state?.persistence?.status === "error" && <div className="global-error"><ErrorMessage message={`Local save failed: ${state.persistence.error}. Keep the app open; evidence is retained in memory while persistence recovers.`} /></div>}
      {state?.recovery && <div className="connection-notice" role="status"><WarningCircle size={16} weight="regular" /><span>Local state was restored from a backup. {state.recovery.reason}<br />Backup: <code>{state.recovery.restoredFrom}</code>{state.recovery.preservedState && <> · Original state: <code>{state.recovery.preservedState}</code></>}</span></div>}
      {!state ? <div className="loading-page"><div className="loading-line" /><p>Opening your workspace…</p></div> : <motion.div className={cn("page-content", "view-" + view)} key={view} initial={{ opacity: .75 }} animate={{ opacity: 1 }} transition={{ duration: reducedMotion ? .08 : .16 }}>
        {view === "overview" && <><div className="page-title"><div><h1>{project?.name.split("/").at(-1) || "Your next project starts here"}</h1><p>{project?.name || "Connect a repository to understand it, find open work and build with context."}</p></div>{project ? <Button variant="secondary" size="small" onClick={() => setProfileOpen(true)}><GearSix size={16} weight="regular" />Project settings</Button> : <Button onClick={() => setConnectOpen(true)}>Connect repository<Plus size={16} weight="regular" /></Button>}</div><ImportActivity operations={state.imports || []} onCancel={id => void perform("cancel-import", async () => { await api(`imports/${id}/cancel`, {}); await refresh(); })} onOpen={id => { selectProject(id); openProject(); }} />{project && <><WorkspaceFlows active="overview" onProject={() => openProject()} onWorkbench={() => setView("workspace")} /><FolderSource project={project} onUpdated={refresh} /><ProjectInsights key={project.id} project={project} version={`${runs[0]?.updatedAt || ""}:${project.folder?.snapshotId || ""}`} onQuestion={draftQuestion} tab={projectTab} onTabChange={setProjectTab} onMemory={() => setView("memory")} onRun={id => { stageChosenFor.current = id; setRunId(id); setView("workspace"); setStage("validate"); }} onTask={draftTask} /></>}</>}
        {view === "workspace" && <>
          <div className="page-title"><div><h1>Workbench</h1><p>{project ? `${project.name} · your task, its progress and its evidence` :"Connect a repository, describe a task, then inspect its patch, checks and review evidence."}</p></div>{project && <Button variant="secondary" size="small" onClick={() => openProject()}><FolderSimple size={16} weight="regular" />Explore project</Button>}</div>
          {project && <div className="workbench-context"><span><GitBranch size={16} weight="regular" />{project.baseBranch}</span><span><Cpu size={16} weight="regular" />{state.settings.codingConnection?.mode === "account" ? ({ codex: "Codex CLI", claude: "Claude Code", antigravity: "Antigravity" })[state.settings.codingConnection.tool || "codex"] : state.settings.model || "Choose a model"}</span><button onClick={() => openProject("context")}>{project.contextPolicy === "public" ? "Public context" : project.contextPolicy === "local-only" ? "Local-only context" : project.contextPolicy === "scoped" ? "Scoped context" : "Set context policy"}<ArrowUpRight size={16} weight="regular" /></button></div>}
          {!project ? <div className="welcome-workbench">
            <section className="welcome-connect"><div className="welcome-symbol"><FolderSimple size={24} weight="regular" /></div><h2>Connect a repository to start</h2><p>Connect a local repository or a GitHub project.<br />Your changes get their own branch, with checks and review built in.</p><Button onClick={() => setConnectOpen(true)}>Connect project<Plus size={16} weight="regular" /></Button><span className="welcome-footnote">Your original checkout stays yours.</span></section>
            <div className="welcome-bottom"><div><h3>A workflow you can inspect</h3><p>From first instruction to checked candidate, with the details one step away.</p></div><ol className="welcome-sequence"><li><Code size={18} weight="regular" /><span>Make the change</span></li><li><ListChecks size={18} weight="regular" /><span>Check the result</span></li><li><Brain size={18} weight="regular" /><span>Keep the context</span></li></ol></div>
            <button className="welcome-tools" onClick={() => setView("engines")}><Cpu size={18} weight="regular" /><span><strong>Bring your own intelligence</strong><small>Local models, API keys, Codex, Claude Code & Antigravity</small></span><ArrowRight size={18} weight="regular" /></button>
          </div> : <><div className={cn("workbench-grid", !run && "workbench-idle")}><div className="primary-column">
            <section className="composer" aria-label="New repository task"><div className="composer-heading"><span className="section-heading">{taskKind === "ask" ? "Ask about this repository" : taskKind === "verify" ? "Verify a branch" : "Describe a change"}</span></div>
              <div className="query-modes" role="group" aria-label="Task mode"><button type="button" aria-pressed={taskKind === "change"} disabled={running} onClick={() => setTaskKind("change")}><Code size={18} weight="regular" />Change code</button><button type="button" aria-pressed={taskKind === "ask"} disabled={running} onClick={() => setTaskKind("ask")}><MagnifyingGlass size={18} weight="regular" />Ask repository</button><button type="button" aria-pressed={taskKind === "verify"} disabled={running} onClick={() => setTaskKind("verify")}><ShieldCheck size={18} weight="regular" />Verify branch</button></div>{taskKind === "verify" ? <VerifyEntry key={project.id} project={project} disabled={Boolean(running)} onStarted={async started => { setRunId(started.id); setStage("diagnose"); await refresh(); }} /> : <form onSubmit={startTask}><label htmlFor="task" className="sr-only">{taskKind === "ask" ? "Ask a repository question" : "Describe your coding task"}</label><textarea id="task" value={task} onChange={event => setTask(event.target.value)} placeholder={taskKind === "ask" ? "Ask how the committed source works, or where a behavior is implemented…" : "Describe a fix or a feature"} disabled={running} minLength={taskKind === "ask" ? 3 : 10} maxLength={12000} /><div className="composer-footer"><span><GitBranch size={16} weight="regular" />{taskKind === "ask" ? "Committed source · no edits or checks" : followUpOf && task.trim() ? "Starts from the pull request's commit · adds to it after your approval" : securityPackage && task.trim() ? `Separate branch · re-scans ${securityPackage} as a check` : "Changes use a separate branch"}</span><Button type="submit" disabled={task.trim().length < (taskKind === "ask" ? 3 : 10) || running || pending === "run"}>{pending === "run" ? "Starting…" : taskKind === "ask" ? "Ask repository" : "Run task"}<ArrowRight size={16} weight="regular" /></Button></div></form>}
            </section>
            {run && <><RunPanel run={run} stage={stage} setStage={setStage} pending={pending} onAction={action} onOpenEngines={() => setView("engines")} onOpenContext={() => openProject("context")} />{run.kind !== "verify" && <FolderRunActions run={run} project={project} />}</>}
            {!run && <div className="ready-workbench"><CheckCircle size={18} weight="regular" /><div><h2>Describe your next task</h2><p>Describe one change above. Your patch, checks and review will appear here.</p></div><button className="text-link" onClick={() => setView("engines")}>Manage connections<ArrowRight size={16} weight="regular" /></button></div>}
            <details className="project-setup-disclosure"><summary>Source and execution setup<ArrowRight size={16} weight="regular" /></summary><ProjectReadiness project={project} settings={state.settings} pending={pending === "prepare" || pending === "inspect"} onInspect={() => void perform("inspect", async () => { await api(`projects/${project.id}/inspect`, {}); await refresh(); })} onCheck={() => void prepareProject()} onDetect={() => void prepareProject(true)} onSettings={() => setProfileOpen(true)} onEngines={() => setView("engines")} /></details>
            <div className="project-feature-links"><button onClick={() => openProject()}><FolderSimple size={16} weight="regular" /><span>Repository overview</span><ArrowRight size={16} weight="regular" /></button><button onClick={() => openProject("issues")}><GithubLogo size={16} weight="regular" /><span>Open issues</span><ArrowRight size={16} weight="regular" /></button><button onClick={() => openProject("tests")}><ListChecks size={16} weight="regular" /><span>Validation history</span><ArrowRight size={16} weight="regular" /></button></div>
          </div>{run && <aside className="evidence-column"><section className="workflow-panel"><div className="panel-heading"><h2>Progress</h2>{run.kind !== "verify" && run.attempt > 0 && <span className="quiet-label">Attempt {run.attempt}</span>}</div><div className="workflow-steps">{stages.filter(item => run.phases.some(phase => phase.id === item.id)).map((item, index) => {
            const phase = run.phases.find(phase => phase.id === item.id);
            const buildingPhase = item.id === "edit" && run.implementationPhases?.find(p => p.status === "building");
            // After a stop, later phases never ran, and Save outcome only recorded the failure: neither is a success.
            const notReached = Boolean(stop) && phase?.status === "pending";
            const recorded = Boolean(stop) && item.id === "remember" && phase?.status === "done";
            const stepDesc = buildingPhase
              ? `Phase ${buildingPhase.number}/${run.implementationPhases!.length}`
              : phase?.status === "running"
              ? "In progress"
              : phase?.status === "failed" ? stop ? "Stopped here" : "Failed"
              : notReached ? "Not reached"
              : recorded ? "Diagnostic saved"
              : undefined;
            return <button key={item.id} onClick={() => setStage(item.id)} className={cn("workflow-step", phase?.status === "running" && "step-running", phase?.status === "done" && !recorded && "step-done", phase?.status === "failed" && "step-failed", notReached && "step-not-reached", recorded && "step-recorded", stage === item.id && "step-selected")} aria-current={stage === item.id ? "step" : undefined}><span className="step-number">{phase?.status === "done" ? <Check size={16} weight="bold" /> : phase?.status === "failed" ? <X size={16} weight="bold" /> : index + 1}</span><span><strong>{stageName(run, item.id)}</strong>{stepDesc && <span className="step-description">{stepDesc}</span>}</span></button>;
          })}</div></section><button className="memory-shortcut" onClick={() => setView("memory")}><Brain size={18} weight="regular" /><span>Project memory</span><ArrowRight size={16} weight="regular" /></button></aside>}</div></>}
          <footer className="workspace-footer"><span>Changes are kept for your review. Nothing is merged automatically.</span><button className="text-link" onClick={() => setView("engines")}>Manage connections<ArrowUpRight size={16} weight="regular" /></button></footer>
        </>}
        {view === "memory" && <MemoryExplorer project={project} settings={state.settings} onConnect={() => setConnectOpen(true)} onError={setError} onRun={id => { setRunId(id); setView("workspace"); }} />}
        {view === "history" && <><HistoryView runs={state.runs} onSelectRun={(id, pId) => { setProjectId(pId); setRunId(id); setView("workspace"); }} onOpenWorkbench={() => setView("workspace")} />{state.runs.length < (state.runPage?.total || 0) && <Button variant="secondary" disabled={pending === "history"} onClick={() => void perform("history", async () => { const page = await api<StoreData>(`runs/history?offset=${state.runs.length}`); setState(previous => previous ? { ...previous, runs: [...previous.runs, ...page.runs.filter(run => !previous.runs.some(item => item.id === run.id))] } : previous); })}>Load older runs</Button>}</>}
        {view === "engines" && <EnginesView settings={state.settings} engines={engines} checking={pending === "health"} onCheck={checkEngines} onSave={async settings => { await api("settings", settings); await refresh(); setEngines([]); }} onError={setError} onRun={id => void openLearningRun(id)} />}
        {view === "contributions" && <ContributionsView onRun={(id, pId) => { setProjectId(pId); setRunId(id); setView("workspace"); }} onFollowUp={(value, id, pId) => { selectProject(pId); draftTask(value, "", id, pId); }} />}
        {view === "performance" && <><div className="page-title"><div><h1>See where the time goes</h1><p>Local measurements for execution, corrections and verified outcomes</p></div></div><PerformanceReport initiallyOpen /></>}
      </motion.div>}
    </main>
    <ConnectProjectDialog open={connectOpen} onOpenChange={setConnectOpen} onProgress={() => void refresh()} onConnected={async id => { await refresh(); setProjectId(id); setRunId(""); setProjectTab("overview"); setView("overview"); }} />
    {project && <ProjectDialog open={profileOpen} onOpenChange={setProfileOpen} project={project} onSave={async update => { await api("projects/" + project.id, update); await refresh(); setProfileOpen(false); }} />}
  </div>;
}

function WorkspaceFlows({ active, onProject, onWorkbench }: { active: "overview" | "workspace"; onProject: () => void; onWorkbench: () => void }) {
  return <nav className="workspace-flows" aria-label="AutomateCLI workflows"><button className={cn("flow-link", active === "overview" && "flow-current")} onClick={onProject}><span className="flow-icon"><Brain size={18} weight="regular" /></span><span><strong>Understand the repository</strong><small>Read · map · explore · store · retrieve</small></span><ArrowUpRight size={16} weight="regular" /></button><button className={cn("flow-link", active === "workspace" && "flow-current")} onClick={onWorkbench}><span className="flow-icon"><Code size={18} weight="regular" /></span><span><strong>Build with context</strong><small>Plan · edit · validate · review · remember</small></span><ArrowRight size={16} weight="regular" /></button></nav>;
}


function CompareRunsModal({
  open,
  onOpenChange,
  runA,
  runB,
  onSelectRun,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  runA: Run;
  runB: Run;
  onSelectRun: (runId: string, projectId: string) => void;
}) {
  const comp = compareRuns(runA, runB);

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Side-by-side run comparison"
      description="Contrast code changes, checks, duration, attempts, and memory context across two runs."
    >
      <div className="compare-modal-body">
        {/* Contrast Summary Banner */}
        <div className="compare-contrast-banner">
          <Brain size={18} weight="regular" />
          <div>
            <strong>Memory Context Contrast:</strong>
            <p>{comp.contrast.memorySummary}</p>
          </div>
        </div>

        {/* 2-Column Comparison Grid */}
        <div className="compare-two-columns">
          {/* Column A */}
          <div className="compare-run-column">
            <div className="column-header">
              <span className="column-run-tag">Run A · {comp.runA.id.slice(0, 8)}</span>
              <Status status={comp.runA.status} run={runA} compact />
            </div>
            <strong className="compare-task-title">{comp.runA.task}</strong>
            <div className="compare-meta-line">
              <span>{comp.runA.projectName}</span>
              <span>·</span>
              <code>{comp.runA.branch}</code>
            </div>

            {/* Memory Card */}
            <div className="compare-section-card">
              <h4>Memory & Recalled Context</h4>
              <div className="compare-stat-row">
                <span>Facts recalled:</span>
                <strong className={cn(comp.runA.memoryFactsCount > 0 ? "highlight-active" : "highlight-muted")}>
                  {comp.runA.memoryFactsCount} fact(s)
                </strong>
              </div>
              {comp.runA.memoryFacts.length > 0 ? (
                <ul className="compare-facts-list">
                  {comp.runA.memoryFacts.map((f, i) => (
                    <li key={i}>{f}</li>
                  ))}
                </ul>
              ) : (
                <small className="muted-text">No facts recalled (memory cold/off).</small>
              )}
              {comp.runA.memoryNote && (
                <div className="compare-note-box">
                  <small>Accepted convention:</small>
                  <p>{comp.runA.memoryNote}</p>
                </div>
              )}
            </div>

            {/* Checks Card */}
            <div className="compare-section-card">
              <h4>Validation Checks</h4>
              <div className="compare-stat-row">
                <span>Passed checks:</span>
                <strong>{comp.runA.checksPassed}/{comp.runA.checksTotal} passed</strong>
              </div>
            </div>

            {/* Review Findings */}
            <div className="compare-section-card">
              <h4>Review Gatekeeper</h4>
              <div className="compare-stat-row">
                <span>Findings:</span>
                <strong>{comp.runA.findingsCount} finding(s)</strong>
              </div>
            </div>

            {/* Work & Efficiency */}
            <div className="compare-section-card">
              <h4>Work & Code Changes</h4>
              <div className="compare-stat-row">
                <span>Duration:</span>
                <strong>{comp.runA.duration}</strong>
              </div>
              <div className="compare-stat-row">
                <span>Attempts:</span>
                <strong>{comp.runA.attempts} att.</strong>
              </div>
              <div className="compare-stat-row">
                <span>Files changed:</span>
                <strong>{comp.runA.filesChanged} file(s)</strong>
              </div>
              <div className="compare-stat-row">
                <span>Lines changed:</span>
                <span className="diff-lines-text">
                  <span className="diff-add">+{comp.runA.diffStats.additions}</span>{" "}
                  <span className="diff-del">−{comp.runA.diffStats.deletions}</span>
                </span>
              </div>
            </div>

            <Button
              variant="secondary"
              size="small"
              onClick={() => onSelectRun(runA.id, runA.projectId)}
            >
              Open Run A in Workbench <ArrowRight size={16} weight="regular" />
            </Button>
          </div>

          {/* Column B */}
          <div className="compare-run-column">
            <div className="column-header">
              <span className="column-run-tag">Run B · {comp.runB.id.slice(0, 8)}</span>
              <Status status={comp.runB.status} run={runB} compact />
            </div>
            <strong className="compare-task-title">{comp.runB.task}</strong>
            <div className="compare-meta-line">
              <span>{comp.runB.projectName}</span>
              <span>·</span>
              <code>{comp.runB.branch}</code>
            </div>

            {/* Memory Card */}
            <div className="compare-section-card">
              <h4>Memory & Recalled Context</h4>
              <div className="compare-stat-row">
                <span>Facts recalled:</span>
                <strong className={cn(comp.runB.memoryFactsCount > 0 ? "highlight-active" : "highlight-muted")}>
                  {comp.runB.memoryFactsCount} fact(s)
                </strong>
              </div>
              {comp.runB.memoryFacts.length > 0 ? (
                <ul className="compare-facts-list">
                  {comp.runB.memoryFacts.map((f, i) => (
                    <li key={i}>{f}</li>
                  ))}
                </ul>
              ) : (
                <small className="muted-text">No facts recalled (memory cold/off).</small>
              )}
              {comp.runB.memoryNote && (
                <div className="compare-note-box">
                  <small>Accepted convention:</small>
                  <p>{comp.runB.memoryNote}</p>
                </div>
              )}
            </div>

            {/* Checks Card */}
            <div className="compare-section-card">
              <h4>Validation Checks</h4>
              <div className="compare-stat-row">
                <span>Passed checks:</span>
                <strong>{comp.runB.checksPassed}/{comp.runB.checksTotal} passed</strong>
              </div>
            </div>

            {/* Review Findings */}
            <div className="compare-section-card">
              <h4>Review Gatekeeper</h4>
              <div className="compare-stat-row">
                <span>Findings:</span>
                <strong>{comp.runB.findingsCount} finding(s)</strong>
              </div>
            </div>

            {/* Work & Efficiency */}
            <div className="compare-section-card">
              <h4>Work & Code Changes</h4>
              <div className="compare-stat-row">
                <span>Duration:</span>
                <strong>{comp.runB.duration}</strong>
              </div>
              <div className="compare-stat-row">
                <span>Attempts:</span>
                <strong>{comp.runB.attempts} att.</strong>
              </div>
              <div className="compare-stat-row">
                <span>Files changed:</span>
                <strong>{comp.runB.filesChanged} file(s)</strong>
              </div>
              <div className="compare-stat-row">
                <span>Lines changed:</span>
                <span className="diff-lines-text">
                  <span className="diff-add">+{comp.runB.diffStats.additions}</span>{" "}
                  <span className="diff-del">−{comp.runB.diffStats.deletions}</span>
                </span>
              </div>
            </div>

            <Button
              variant="secondary"
              size="small"
              onClick={() => onSelectRun(runB.id, runB.projectId)}
            >
              Open Run B in Workbench <ArrowRight size={16} weight="regular" />
            </Button>
          </div>
        </div>
      </div>
      <div className="modal-actions">
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          Close comparison
        </Button>
      </div>
    </Modal>
  );
}

function HistoryView({
  runs,
  onSelectRun,
  onOpenWorkbench,
}: {
  runs: Run[];
  onSelectRun: (runId: string, projectId: string) => void;
  onOpenWorkbench: () => void;
}) {
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "finished" | "blocked" | "running">("all");
  const [selectedForCompare, setSelectedForCompare] = useState<string[]>([]);
  const [compareModalOpen, setCompareModalOpen] = useState(false);

  // Status counts
  const allCount = runs.length;
  const finishedCount = runs.filter(r => r.status === "completed" || r.status === "awaiting_memory").length;
  const blockedCount = runs.filter(r => r.status === "blocked" || r.status === "failed" || r.status === "awaiting_fix").length;
  const runningCount = runs.filter(r => r.status === "running").length;

  // Filter runs by status tab
  const statusFiltered = runs.filter(run => {
    if (statusFilter === "finished") return run.status === "completed" || run.status === "awaiting_memory";
    if (statusFilter === "blocked") return run.status === "blocked" || run.status === "failed" || run.status === "awaiting_fix";
    if (statusFilter === "running") return run.status === "running";
    return true;
  });

  // Filter runs by search query
  const q = search.trim().toLowerCase();
  const filteredRuns = !q ? statusFiltered : statusFiltered.filter(run => {
    return (
      (run.task && run.task.toLowerCase().includes(q)) ||
      (run.projectName && run.projectName.toLowerCase().includes(q)) ||
      (run.branch && run.branch.toLowerCase().includes(q)) ||
      (run.candidateSha && run.candidateSha.toLowerCase().includes(q)) ||
      (run.baseSha && run.baseSha.toLowerCase().includes(q)) ||
      (run.memoryNote && run.memoryNote.toLowerCase().includes(q))
    );
  });

  // Group by day
  const dayGroups = groupRunsByDay(filteredRuns);

  // Selected runs for compare
  const runA = runs.find(r => r.id === selectedForCompare[0]);
  const runB = runs.find(r => r.id === selectedForCompare[1]);

  function toggleCompare(runId: string) {
    setSelectedForCompare(curr => {
      if (curr.includes(runId)) {
        return curr.filter(id => id !== runId);
      }
      if (curr.length >= 2) {
        return [curr[1], runId];
      }
      return [...curr, runId];
    });
  }

  return (
    <>
      <div className="page-title">
        <div>
          <h1>Run history</h1>
          <p>Your changes and their outcomes, in one place</p>
        </div>
      </div>

      {runs.length > 0 && <details className="page-disclosure history-overview"><summary>Activity summary</summary><RecentRunsCard runs={runs} onSelectRun={onSelectRun} /></details>}
      <PerformanceReport />

      {/* History Toolbar: Filter tabs & Search box */}
      <div className="history-toolbar">
        <div className="history-filter-pills" role="tablist" aria-label="Filter runs by status">
          <button
            type="button"
            role="tab"
            aria-selected={statusFilter === "all"}
            className={cn("pill-btn", statusFilter === "all" && "pill-btn-active")}
            onClick={() => setStatusFilter("all")}
          >
            All ({allCount})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={statusFilter === "finished"}
            className={cn("pill-btn", statusFilter === "finished" && "pill-btn-active")}
            onClick={() => setStatusFilter("finished")}
          >
            Finished ({finishedCount})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={statusFilter === "blocked"}
            className={cn("pill-btn", statusFilter === "blocked" && "pill-btn-active")}
            onClick={() => setStatusFilter("blocked")}
          >
            Blocked ({blockedCount})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={statusFilter === "running"}
            className={cn("pill-btn", statusFilter === "running" && "pill-btn-active")}
            onClick={() => setStatusFilter("running")}
          >
            Running ({runningCount})
          </button>
        </div>

        <div className="history-search-wrap">
          <MagnifyingGlass size={16} weight="regular" />
          <input
            type="text"
            className="history-search-input"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search runs, branches or SHAs"
            aria-label="Search run history"
          />
          {search && (
            <button
              type="button"
              className="icon-button"
              aria-label="Clear search"
              onClick={() => setSearch("")}
            >
              <X size={16} weight="regular" />
            </button>
          )}
        </div>
      </div>

      {/* Floating/Docked Compare Bar when runs are selected */}
      {selectedForCompare.length > 0 && (
        <div className="history-compare-bar" role="status" aria-live="polite">
          <div className="compare-bar-content">
            <ArrowsLeftRight size={18} weight="regular" />
            {selectedForCompare.length === 1 ? (
              <span>
                Selected <strong>{runA?.task.slice(0, 40)}…</strong> — select 1 more run to compare side by side.
              </span>
            ) : (
              <span>
                Selected 2 runs: <strong>{runA?.id.slice(0, 8)}</strong> vs <strong>{runB?.id.slice(0, 8)}</strong>
              </span>
            )}
          </div>
          <div className="compare-bar-actions">
            {selectedForCompare.length === 2 && (
              <Button
                variant="default"
                size="small"
                onClick={() => setCompareModalOpen(true)}
              >
                <GitDiff size={16} weight="regular" />
                Compare side by side
              </Button>
            )}
            <Button
              variant="secondary"
              size="small"
              onClick={() => setSelectedForCompare([])}
            >
              Clear selection
            </Button>
          </div>
        </div>
      )}

      {/* Grouped History List */}
      <div className="history-table">
        <div className="history-table-head">
          <span className="th-compare">Select</span>
          <span>Task / repository</span>
          <span>Status</span>
          <span className="th-stats">Duration & stats</span>
        </div>

        {dayGroups.length === 0 ? (
          <div className="table-empty">
            <ClockCounterClockwise size={24} weight="regular" />
            <h2>{search || statusFilter !== "all" ? "No matching runs found" : "No attempts yet"}</h2>
            <p>
              {search || statusFilter !== "all"
                ? `No runs matched your active filters (${statusFilter !== "all" ? `Status: ${statusFilter}` : ""} ${search ? `Query: "${search}"` : ""}).`
                : "Completed and interrupted runs will appear here with their evidence."}
            </p>
            {search || statusFilter !== "all" ? (
              <Button
                variant="secondary"
                size="small"
                onClick={() => {
                  setSearch("");
                  setStatusFilter("all");
                }}
              >
                Reset filters
              </Button>
            ) : (
              <Button variant="secondary" onClick={onOpenWorkbench}>
                Open workbench<ArrowRight size={16} weight="regular" />
              </Button>
            )}
          </div>
        ) : (
          dayGroups.map(group => (
            <div key={group.dayKey} className="history-day-section">
              <div className="history-day-header">
                <h3>{group.dayLabel}</h3>
                <span>{group.runs.length} run{group.runs.length === 1 ? "" : "s"}</span>
              </div>

              {group.runs.map(item => {
                const isSelected = selectedForCompare.includes(item.id);
                const duration = formatRunDuration(item.createdAt, item.updatedAt, item.status);
                const filesCount = Array.isArray(item.changedFiles) ? item.changedFiles.length : 0;
                const attemptsCount = typeof item.attempt === "number" ? item.attempt : 1;
                const timeOfDay = new Date(item.createdAt).toLocaleTimeString(undefined, {
                  hour: "2-digit",
                  minute: "2-digit",
                });

                return (
                  <div key={item.id} className={cn("history-row-wrap", isSelected && "history-row-selected")}>
                    <label className="compare-checkbox-col">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => toggleCompare(item.id)}
                        aria-label={`Select run ${item.id.slice(0, 8)} for comparison`}
                        title={isSelected ? "Deselect for comparison" : "Select for side-by-side comparison"}
                      />
                    </label>
                    <button
                      type="button"
                      className="history-row"
                      onClick={() => onSelectRun(item.id, item.projectId)}
                    >
                      <span className="history-task-col">
                        <strong>{runTitle(item)}</strong>
                        <span className="history-outcome-line">{historyReason(item) || formatRunOutcome(item)}</span>
                        <small>{item.projectName} · {item.branch}</small>
                      </span>

                      <Status status={item.status} run={item} compact />

                      <span className="history-stats-col">
                        <div className="row-metrics-chips">
                          <span className="row-metric-badge" title="Run duration">{duration}</span>
                          <span className="row-metric-badge" title="Files modified in candidate">{filesCount} file{filesCount === 1 ? "" : "s"}</span>
                        </div>
                        <span className="row-time-text">{timeOfDay}<ArrowUpRight size={16} weight="regular" /></span>
                      </span>
                    </button>
                  </div>
                );
              })}
            </div>
          ))
        )}
      </div>

      {/* Compare Modal */}
      {runA && runB && (
        <CompareRunsModal
          open={compareModalOpen}
          onOpenChange={setCompareModalOpen}
          runA={runA}
          runB={runB}
          onSelectRun={(id, pId) => {
            onSelectRun(id, pId);
            setCompareModalOpen(false);
          }}
        />
      )}
    </>
  );
}

function RecentRunsCard({ runs, onSelectRun }: { runs: Run[]; onSelectRun?: (runId: string, projectId: string) => void }) {
  if (!runs.length) return null;
  const summary = getRecentRunsSummary(runs);
  const sample = runs.slice(0, 5);

  return (
    <section className="recent-runs-card" aria-label="Recent run outcomes">
      <div className="recent-runs-header">
        <div className="recent-runs-title-group">
          <ClockCounterClockwise size={18} weight="regular" />
          <div>
            <h2>What happened in the last {summary.totalRuns} run{summary.totalRuns === 1 ? "" : "s"}</h2>
            <p className="recent-runs-subtext">{summary.summaryText}</p>
          </div>
        </div>
      </div>
      <div className="recent-runs-metrics-grid">
        <div className="recent-metric-tile">
          <span className="metric-label">Validation checks</span>
          <strong className="metric-val">
            {summary.checksTotal > 0 ? `${summary.checksPassed}/${summary.checksTotal}` : "None run"}
          </strong>
          <small className="metric-hint">
            {summary.checksTotal > 0 ? `${Math.round((summary.checksPassed / summary.checksTotal) * 100)}% pass rate` : "No checks configured"}
          </small>
        </div>
        <div className="recent-metric-tile">
          <span className="metric-label">Lines changed</span>
          <strong className="metric-val">
            +{summary.totalAdditions} <span className="metric-diff-del">−{summary.totalDeletions}</span>
          </strong>
          <small className="metric-hint">{summary.totalFilesModified} file modification(s)</small>
        </div>
        <div className="recent-metric-tile">
          <span className="metric-label">Review findings</span>
          <strong className="metric-val">{summary.findingsTotal}</strong>
          <small className="metric-hint">
            {summary.findingsTotal === 0 ? "No findings recorded" : `${summary.findingsTotal} finding(s) reported`}
          </small>
        </div>
        <div className="recent-metric-tile">
          <span className="metric-label">Run outcomes</span>
          <strong className="metric-val">
            {summary.successfulRuns}/{summary.totalRuns}
          </strong>
          <small className="metric-hint">
            {summary.blockedOrFailedRuns > 0 ? `${summary.blockedOrFailedRuns} blocked / failed` : "All runs ready"}
          </small>
        </div>
      </div>
      <div className="recent-runs-mini-stream">
        <span className="mini-stream-label">Recent outcomes</span>
        <div className="mini-stream-chips">
          {sample.map(item => (
            <button
              key={item.id}
              type="button"
              className="mini-run-chip"
              onClick={() => onSelectRun?.(item.id, item.projectId)}
              title={`${item.task} — ${historyReason(item) || formatRunOutcome(item)}`}
            >
              <Status status={item.status} run={item} compact />
              <span className="chip-task">{runTitle(item)}</span>
              <span className="chip-outcome">{historyReason(item) || formatRunOutcome(item)}</span>
            </button>
          ))}
        </div>
      </div>
    </section>
  );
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
    {error && <ErrorMessage message={error} />}<div className="modal-actions"><Button variant="secondary" type="button" onClick={() => onOpenChange(false)}>Cancel</Button><Button disabled={pending}>{pending ? "Saving…" : "Save settings"}<Check size={16} weight="regular" /></Button></div>
  </form></Modal>;
}

export function RunPanel({ run, stage: requestedStage, setStage, pending, onAction, onOpenEngines, onOpenContext }: { run: Run; stage: PhaseId; setStage: (value: PhaseId) => void; pending: string; onAction: (action: string, note?: string) => Promise<void>; onOpenEngines?: () => void; onOpenContext?: () => void }) {
  const [note, setNote] = useState(""); const [copied, setCopied] = useState(false);
  const reducedMotion = useReducedMotion();
  useEffect(() => { setNote(""); setCopied(false); }, [run.id]);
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
  const stop = stoppedPhase(run);
  const stopName = stop ? stageName(run, stop.id) : "";
  const notReached = Boolean(stop) && phase.status === "pending";
  // Each tab carries its phase's state as a small dot, so the tabs alone show how far the run got (the rail is hidden on phones).
  const tabState = (id: PhaseId) => { const status = run.phases.find(item => item.id === id)?.status; return status === "pending" && stop ? "not-reached" : status === "done" && stop && id === "remember" ? "recorded" : status; };
  return <section className="run-panel">
    <div className="run-panel-header">
      <div className="run-status-cluster">
        <span className="section-heading">{verifying ? "Verification" : "Current attempt"}</span>
        <Status status={run.status} run={run} compact />
        {statusInfo.action && (
          <span className="status-inline-action">
            {statusInfo.action.kind === "view_check" && (
              <Button size="small" variant="secondary" onClick={() => setStage("validate")}>
                <ListChecks size={16} weight="regular" />
                {statusInfo.action.label}
              </Button>
            )}
            {statusInfo.action.kind === "link" && (
              <a className="inline-action-btn" href={statusInfo.action.href} target="_blank" rel="noreferrer">
                {statusInfo.action.label}
                <ArrowUpRight size={16} weight="regular" />
              </a>
            )}
          </span>
        )}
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
    {run.status === "blocked" && !(verifying && run.verify?.verdict) && (
      <div className="status-action-banner status-action-blocked" role="alert">
        <div className="status-banner-content">
          <WarningOctagon size={18} weight="regular" />
          <div>
            {/* The status beside "Current attempt" already says Blocked, so the banner names where the run stopped. */}
            <strong>{stop ? `Stopped at ${stopName}` : historyStatusLabel(run)}</strong>
            <p><RecoveryText message={statusInfo.explanation} /></p>
          </div>
        </div>
        <div className="status-banner-actions">
          {statusInfo.action?.kind === "view_check" && (
            <Button size="small" variant="secondary" onClick={() => setStage("validate")}>
              <ListChecks size={16} weight="regular" />
              {statusInfo.action.label}
            </Button>
          )}
          {statusInfo.action?.kind === "link" && (
            <a className="inline-action-btn" href={statusInfo.action.href} target="_blank" rel="noreferrer">
              {statusInfo.action.label}
              <ArrowUpRight size={16} weight="regular" />
            </a>
          )}
        </div>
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
      {stage === "validate" && <>{!verifying && <CheckComparison run={run} />}{run.checks.length ? <CheckEvidence checks={run.checks} prefix={`candidate-${run.attempt}`} /> : <EmptyEvidence icon={<ListChecks size={24} weight="regular" />} text={notReached ? `No candidate checks ran. The run stopped at ${stopName}, so there is no candidate to check.` : "Candidate results appear after Coding engine edits. A passing baseline does not claim the candidate passed."} />}</>}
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
    {run.worktree && <div className="worktree-path"><span>Worktree</span><code>{run.worktree}</code><button className="icon-button" aria-label="Copy worktree path" onClick={async () => { await navigator.clipboard.writeText(run.worktree); setCopied(true); setTimeout(() => setCopied(false), 1800); }}>{copied ? <Check size={16} weight="regular" /> : <Copy size={16} weight="regular" />}</button></div>}
    <RunPerformance run={run} />
    <ActivityLog key={run.id} run={run} />
  </section>;
}
function ActivityLog({ run }: { run: Run }) {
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
function EmptyEvidence({ icon, text }: { icon: ReactNode; text: string }) { return <div className="empty-evidence">{icon}<p>{text}</p></div>; }
function CheckComparison({ run }: { run: Run }) {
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
      {baseline.plan.map((command, index) => <tr key={index}><th scope="row"><span>Check {index + 1}</span><code>{command.command} {command.args.join(" ")}</code></th><td className={baseline.checks[index] ? checkPassed(baseline.checks[index]) ? "check-pass" : "check-fail" : ""}>{baseline.checks[index] ? checkLabel(baseline.checks[index]) : "Not run"}</td><td className={run.checks[index] ? checkPassed(run.checks[index]) ? "check-pass" : "check-fail" : ""}>{run.checks[index] ? checkLabel(run.checks[index]) : "Not run"}</td></tr>)}
      {!verifying && <tr><th scope="row">Code review</th><td>Not run on baseline</td><td>{reviewed ? `${run.findings.length} finding(s) · ${run.reviewedSha.slice(0, 8)}` : review?.status === "running" ? "Review in progress" : review?.status === "failed" ? "Review incomplete" : "Not yet run"}</td></tr>}
    </tbody></table></div>
    <small>Base <code>{run.baseSha.slice(0, 12)}</code> · Same configured commands and runtime selection. Results apply to these checks; no root cause is inferred.</small>
  </section>;
}
function CheckEvidence({ checks, prefix }: { checks: CheckResult[]; prefix: string }) {
  return <>{checks.map((check, index) => {
    const outputId = `${prefix}-check-${index + 1}-output`;
    return <details className="check-result" key={`${prefix}-${index}`} open={!checkPassed(check)}><summary><span className={checkPassed(check) ? "check-pass" : "check-fail"}>{checkPassed(check) ? <CheckCircle size={18} weight="regular" /> : <WarningCircle size={18} weight="regular" />}</span><code>{check.command.command} {check.command.args.join(" ")}</code><span>{checkLabel(check)}</span></summary>
      {check.error && <p className="diagnostic-execution-error">{check.error} No successful completion is claimed.</p>}
      {Boolean(check.observations?.length) && <div className="diagnostic-observations"><h4>Observed output</h4><p>A reported location can be a stack frame or dependency; it does not establish the cause.</p><ul>{check.observations!.map((item, itemIndex) => <li key={itemIndex}><a href={`#${outputId}`}>Output line {item.outputLine}</a>{item.file && <code>{item.file}{item.line ? `:${item.line}` : ""}{item.column ? `:${item.column}` : ""}</code>}<span>{item.message}</span></li>)}</ul></div>}
      <pre id={outputId} tabIndex={0} aria-label={`Captured ${prefix} check ${index + 1} output`}>{check.output || "No output captured."}</pre>
    </details>;
  })}</>;
}
function FactRow({ fact, onDelete }: { fact: Fact; onDelete?: () => void }) {
  return <article className="fact-row"><div className="fact-icon"><Brain size={16} weight="regular" /></div><div><p>{fact.fact}</p><div className="fact-provenance"><span>Fact {fact.uuid.slice(0, 8)}</span>{fact.validAt && <span>Valid {dateLabel(fact.validAt)}</span>}</div><details><summary>Source episodes · {fact.source.length}</summary>{fact.source.length ? fact.source.map(source => <code key={source}>{source}</code>) : <small>No source episode identifiers were returned.</small>}</details></div>{onDelete && <button className="icon-button" aria-label={`Forget fact: ${fact.fact.slice(0, 50)}`} onClick={onDelete}><Trash size={16} weight="regular" /></button>}</article>;
}
