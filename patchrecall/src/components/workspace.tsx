"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { motion, useReducedMotion } from "motion/react";
import { ArrowRight, ArrowUpRight, Brain, Check, CheckCircle, ClockCounterClockwise, Code, Cpu, FolderSimple, GearSix, GitBranch, GitPullRequest, GithubLogo, ListChecks, MagnifyingGlass, Plus, ShieldCheck, Stack, WarningCircle, X } from "@phosphor-icons/react";
import { Button } from "./ui/button";
import { ContributionsView } from "./contribution";
import { EngineSettings as EnginesView } from "./engine-settings";
import { ProjectInsights } from "./project-insights";
import { MemoryExplorer } from "./memory-explorer";
import { ConnectProjectDialog } from "./project-connection";
import { FolderSource, FolderRunActions } from "./folder-source";
import { ProjectReadiness, ImportActivity } from "./project-readiness";
import { VerifyEntry } from "./verify-entry";
import { PerformanceReport } from "./run-performance";
import { ThemeControl } from "./theme-control";
import { HistoryView } from "./history-view";
import { ProjectDialog } from "./project-dialog";
import { RunPanel } from "./run-panel";
import { ErrorMessage, stageName, stages, stoppedPhase } from "./workspace-shared";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { connectionsRoute } from "../../server/ui-routes";
import { clearSubmittedDraft, emptyDraft, retainProjectDrafts, updateProjectDraft, type ProjectDraft, type ProjectDrafts } from "@/lib/project-drafts";
import { currentRun, selectedRunId, WorkspacePoller } from "@/lib/workspace-sync";
import type { EngineStatus, PhaseId, Run, StoreData } from "../../server/types";

/** Kept importable from here so existing consumers and tests do not depend on the file split. */
export { RunPanel };

type View = "overview" | "workspace" | "memory" | "history" | "contributions" | "performance" | "engines";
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
  // A run's details failing to load must not read as a lost connection: the state read succeeded, so say which run is stale.
  const [detailError, setDetailError] = useState<{ id: string; message: string } | null>(null);
  // Callers refresh because something just changed, so they get a read that starts after the change, not one already in flight.
  const refresh = useCallback(async () => { await poller.current?.refresh({ fresh: true }); }, []);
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
      const id = selectedRunId(selection.current, next);
      if (id && selection.current.view === "workspace") {
        let value: Run;
        try { value = await api<Run>(`runs/${id}`, undefined, signal); } catch (error) {
          if (signal.aborted) throw error;
          setDetailError({ id, message: (error as Error).message }); return;
        }
        // The user may have moved to another run while this was in flight; only the run now selected may take the details.
        if (!signal.aborted && selectedRunId(selection.current, next) === id) { setRunDetail(value); setDetailError(null); }
      }
    }, () => setConnection({ reconnecting: false, lastSuccess: new Date().toISOString(), error: "" }), error => setConnection(previous => ({ ...previous, reconnecting: true, error: (error as Error).message })), () => snapshot.current?.runs.some(run => run.status === "running") ? 1200 : 5000);
    poller.current = loop; void loop.refresh();
    return () => { loop.stop(); poller.current = null; };
  }, []);
  // Changing project, run or view reads again at once instead of waiting for the next poll. The first render is already covered by the poller's first read.
  const lastSelection = useRef<string | null>(null);
  useEffect(() => {
    const key = `${projectId}|${runId}|${view}`;
    if (lastSelection.current !== null && lastSelection.current !== key) void refresh();
    lastSelection.current = key;
  }, [projectId, runId, view, refresh]);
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
    <a className="skip-link" href="#workspace-main">Skip to content</a>
    <aside className="sidebar" aria-label="Workspace">
      <a className="brand" href="/" aria-label="AutomateCLI home"><span className="brand-mark"><Stack size={20} weight="regular" /></span><span>AutomateCLI</span></a>
      <div className="workspace-label">Personal workspace</div>
      <nav aria-label="Main navigation">{([
        ["overview", FolderSimple, "Project"], ["workspace", Code, "Workbench"], ["memory", Brain, "Memory"], ["history", ClockCounterClockwise, "History"], ["contributions", GitPullRequest, "Contributions"], ["performance", ListChecks, "Performance"], ["engines", Cpu, connectionsRoute.label],
      ] as const).map(([id, Icon, label]) => <button key={id} className={cn("nav-item", view === id && "active")} aria-current={view === id ? "page" : undefined} onClick={() => setView(id)}>{view === id && <motion.span className="nav-selection" layoutId="workspace-navigation" transition={reducedMotion ? { duration: 0 } : { type: "spring", bounce: 0, duration: .3 }} />}<Icon size={18} weight="regular" /><span>{label}</span></button>)}</nav>
      <div className="repository-label"><span>Projects</span><button className="rail-icon" onClick={() => setConnectOpen(true)} aria-label="Connect repository"><Plus size={16} weight="regular" /></button></div>
      <div className="repository-list" role="group" aria-label="Projects">{state?.projects.map(repository => <button key={repository.id} title={repository.name} onClick={() => { selectProject(repository.id); setProjectTab("overview"); setView("overview"); }} aria-current={repository.id === projectId ? "true" : undefined} className={cn("repository-item", repository.id === projectId && "selected")}><FolderSimple size={16} weight="regular" /><span>{repository.name.split("/").at(-1)}</span></button>)}{state && !state.projects.length && <button className="rail-empty rail-connect" onClick={() => setConnectOpen(true)}>Add your first project<Plus size={16} weight="regular" /></button>}</div>
      <button className="sidebar-add" onClick={() => setConnectOpen(true)}><Plus size={16} weight="regular" />Connect repository</button>
      <div className="sidebar-footer"><div><strong>Runs on your machine</strong><p>You control the connections</p></div></div>
    </aside>
    <main className="main-shell" id="workspace-main" tabIndex={-1}>
      <header className="topbar"><div className="breadcrumb"><span>{project?.name.split("/").at(-1) || "Workspace"}</span><span className="slash">/</span><strong>{{ overview: "Project", workspace: "Workbench", memory: "Memory", history: "History", contributions: "Contributions", performance: "Performance", engines: connectionsRoute.label }[view]}</strong></div><div className="topbar-right"><ThemeControl /><span className="local-badge" data-connection={connection.reconnecting ? "reconnecting" : connection.lastSuccess ? "connected" : "connecting"} role="status" title={connection.lastSuccess ? `Last connected ${new Date(connection.lastSuccess).toLocaleTimeString()}` : "Connecting to your local workspace"}><span />{connection.reconnecting ? "Reconnecting" : connection.lastSuccess ? "Connected locally" : "Connecting"}</span><button className="icon-button" aria-label="Open engine settings" onClick={() => setView("engines")}><GearSix size={18} weight="regular" /></button></div></header>
      {error && <div className="global-error"><ErrorMessage message={error} close={() => setError("")} /></div>}
      {connection.reconnecting && state && <div className="connection-notice" role="status"><WarningCircle size={16} weight="regular" /><span>Reconnecting to the local server. Showing retained progress.{connection.lastSuccess && ` Last connected ${new Date(connection.lastSuccess).toLocaleTimeString()}.`}</span><button className="text-link" onClick={() => void refresh()}>Retry now</button></div>}
      {state?.persistence?.status === "error" && <div className="global-error"><ErrorMessage message={`Local save failed: ${state.persistence.error}. Keep the app open; evidence is retained in memory while persistence recovers.`} /></div>}
      {state?.recovery && <div className="connection-notice" role="status"><WarningCircle size={16} weight="regular" /><span>Local state was restored from a backup. {state.recovery.reason}<br />Backup: <code>{state.recovery.restoredFrom}</code>{state.recovery.preservedState && <> · Original state: <code>{state.recovery.preservedState}</code></>}</span></div>}
      {!state ? (connection.reconnecting ? <div className="loading-page loading-failed" role="alert"><WarningCircle size={24} weight="regular" /><h2>Could not open your workspace</h2><p>{connection.error || "The local server did not answer."} Nothing was changed. The page keeps trying; you can also try now.</p><Button variant="secondary" size="small" onClick={() => void refresh()}>Try again</Button></div> : <div className="loading-page" role="status"><div className="loading-line" /><p>Opening your workspace…</p></div>) : <motion.div className={cn("page-content", "view-" + view)} key={view} initial={{ opacity: .75 }} animate={{ opacity: 1 }} transition={{ duration: reducedMotion ? .08 : .16 }}>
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
            {run && <><RunPanel run={run} stage={stage} setStage={setStage} pending={pending} onAction={action} onOpenEngines={() => setView("engines")} onOpenContext={() => openProject("context")} onOpenSettings={() => setProfileOpen(true)} staleReason={detailError?.id === run.id ? detailError.message : undefined} />{run.kind !== "verify" && <FolderRunActions run={run} project={project} />}</>}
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
