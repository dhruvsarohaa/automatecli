const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const before = path.join(__dirname, 'ui-before-integration');
const report = [];
function edit(file, transform) {
  const source = fs.readFileSync(path.join(root, file), 'utf8');
  const destination = path.join(before, file);
  fs.mkdirSync(path.dirname(destination), {recursive:true});
  fs.writeFileSync(destination, source, {flag:'wx'});
  const result = transform(source);
  fs.writeFileSync(path.join(root, file), result);
  report.push(file);
}
function replace(source, from, to) {
  if (!source.includes(from) || source.indexOf(from) !== source.lastIndexOf(from)) throw new Error('Expected one source anchor: ' + from.slice(0, 100));
  return source.replace(from, to);
}

edit('patchrecall/src/components/workspace.tsx', source => {
  source = replace(source, 'import { historyStatusLabel }', 'import { ConnectProjectDialog } from "./project-connection";\nimport { FolderSource, FolderRunActions } from "./folder-source";\nimport { ProjectReadiness, ImportActivity } from "./project-readiness";\nimport { candidateVerified, historyStatusLabel }');
  source = replace(source, '  const [task, setTask] = useState("");', '  const [task, setTask] = useState("");\n  const [taskKind, setTaskKind] = useState<"change" | "ask">("change");');
  source = replace(source, 'api<Run>("runs", { projectId, task }); setRunId(result.id); setStage("diagnose");', 'api<Run>("runs", { projectId, task, kind: taskKind }); setRunId(result.id); setStage(taskKind === "ask" ? "edit" : "diagnose");');
  source = replace(source, 'function draftTask(value: string) { setTask(value);', 'function draftTask(value: string) { setTaskKind("change"); setTask(value);');
  source = replace(source, '  async function prepareProject(', '  function draftQuestion(value: string) { setTaskKind("ask"); setTask(value); setView("workspace"); requestAnimationFrame(() => document.getElementById("task")?.focus()); }\n  async function prepareProject(');
  source = replace(source, '{project && <><WorkspaceFlows', '<ImportActivity operations={state.imports || []} onCancel={id => void perform("cancel-import", async () => { await api(`imports/${id}/cancel`, {}); await refresh(); })} onOpen={id => { selectProject(id); openProject(); }} />{project && <><WorkspaceFlows');
  source = replace(source, '<ProjectInsights key={project.id} project={project} version={runs[0]?.updatedAt || ""}', '<FolderSource project={project} onUpdated={refresh} /><ProjectInsights key={project.id} project={project} version={`${runs[0]?.updatedAt || ""}:${project.folder?.snapshotId || ""}`} onQuestion={draftQuestion}');
  source = replace(source, '<section className="composer" aria-label="New coding task"><div className="composer-heading"><span className="section-heading">What would you like to change?</span>', '<section className="composer" aria-label="New repository task"><div className="composer-heading"><span className="section-heading">{taskKind === "ask" ? "What would you like to know?" : "What would you like to change?"}</span>');
  source = replace(source, '<form onSubmit={startTask}><label htmlFor="task" className="sr-only">Describe your coding task</label>', '<div className="query-modes" role="group" aria-label="Task mode"><button type="button" aria-pressed={taskKind === "change"} disabled={running} onClick={() => setTaskKind("change")}><Code size={18} weight="regular" />Change code</button><button type="button" aria-pressed={taskKind === "ask"} disabled={running} onClick={() => setTaskKind("ask")}><MagnifyingGlass size={18} weight="regular" />Ask repository</button></div><form onSubmit={startTask}><label htmlFor="task" className="sr-only">{taskKind === "ask" ? "Ask a repository question" : "Describe your coding task"}</label>');
  source = replace(source, 'placeholder="Describe a fix, a feature, or a better way to do something…" disabled={running} minLength={10}', 'placeholder={taskKind === "ask" ? "Ask how the committed source works, or where a behavior is implemented…" : "Describe a fix, a feature, or a better way to do something…"} disabled={running} minLength={taskKind === "ask" ? 3 : 10}');
  source = replace(source, '<GitBranch size={16} weight="regular" />A separate branch. Every time.</span><Button type="submit" disabled={task.trim().length < 10 || running || pending === "run"}>{pending === "run" ? "Starting…" : "Run task"}', '<GitBranch size={16} weight="regular" />{taskKind === "ask" ? "Committed source · no edits or checks" : "A separate branch. Every time."}</span><Button type="submit" disabled={task.trim().length < (taskKind === "ask" ? 3 : 10) || running || pending === "run"}>{pending === "run" ? "Starting…" : taskKind === "ask" ? "Ask repository" : "Run task"}');
  source = replace(source, '{run && <RunPanel run={run} stage={stage} setStage={setStage} pending={pending} onAction={action} />}', '{run && <><RunPanel run={run} stage={stage} setStage={setStage} pending={pending} onAction={action} /><FolderRunActions run={run} project={project} /></>}');
  source = replace(source, '<ReadinessPanel project={project} pending={pending === "prepare"} onCheck={() => prepareProject()} onDetect={() => prepareProject(true)} onSettings={() => setProfileOpen(true)} onEngines={() => setView("engines")} />', '<details className="project-setup-disclosure"><summary>Source and execution setup<ArrowRight size={16} weight="regular" /></summary><ProjectReadiness project={project} settings={state.settings} pending={pending === "prepare" || pending === "inspect"} onInspect={() => void perform("inspect", async () => { await api(`projects/${project.id}/inspect`, {}); await refresh(); })} onCheck={() => void prepareProject()} onDetect={() => void prepareProject(true)} onSettings={() => setProfileOpen(true)} onEngines={() => setView("engines")} /></details>');
  source = replace(source, '    <ConnectDialog open={connectOpen} onOpenChange={setConnectOpen} onAdd={async (input, signal) => { const added = await api<Project>("projects", input, signal); await refresh(); setProjectId(added.id); setRunId(""); setProjectTab("overview"); setView("overview"); setConnectOpen(false); }} />', '    <ConnectProjectDialog open={connectOpen} onOpenChange={setConnectOpen} onProgress={() => void refresh()} onConnected={async id => { await refresh(); setProjectId(id); setRunId(""); setProjectTab("overview"); setView("overview"); }} />');
  // The shared source/capability components retain the former controls and their actions.
  const oldStart = source.indexOf('\nfunction ConnectDialog('), oldEnd = source.indexOf('\nfunction ProjectDialog(', oldStart);
  if (oldStart < 0 || oldEnd < 0) throw new Error('Missing replaced connection/readiness components');
  source = source.slice(0, oldStart) + '\n' + source.slice(oldEnd);
  source = replace(source, '  const statusInfo = getRunStatusInfo(run);\n  return <section className="run-panel">', '  const statusInfo = getRunStatusInfo(run);\n  const canAccept = candidateVerified(run);\n  return <section className="run-panel">');
  source = replace(source, '<Button size="small" disabled={Boolean(pending)} onClick={() => {\n              const el = document.getElementById("memory-note");', '<Button size="small" disabled={Boolean(pending) || !canAccept} onClick={() => {\n              const el = document.getElementById("memory-note");');
  source = replace(source, 'el.scrollIntoView({ behavior: "smooth", block: "center" });', 'el.scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth", block: "center" });');
  source = replace(source, '      {stage === "remember" && <>', '      {stage === "edit" && run.kind === "ask" && <section className="repository-answer" aria-label="Repository answer"><div className="evidence-provenance"><span className="source-badge">Model interpretation</span>{run.baseSha && <code className="commit-tag" title={run.baseSha}>{run.baseSha.slice(0, 12)}</code>}</div><p>Read-only answer from committed source. No code changes, test passes or completed candidate review are claimed.</p>{run.answer ? <div className="answer-prose">{run.answer}</div> : <p>The answer will appear after the source question completes.</p>}</section>}\n      {stage === "remember" && <>');
  source = replace(source, 'receipt.status === "local" ? "Saved locally" : "Saved locally · sync pending"', '["local", "local_only"].includes(receipt.status) ? "Saved locally" : "Saved locally · sync pending"');
  source = replace(source, '<p>The outcome is already saved. Add a specific lesson to accept it as a project convention, or finish without one. Finishing keeps the candidate and recorded evidence.</p><textarea id="memory-note"', '<p>{canAccept ? "The outcome is already saved. Add a specific lesson to accept it as a project convention, or finish without one. Finishing keeps the candidate and recorded evidence." : "This candidate has no complete matching check and review evidence. Finish to keep it as diagnostics; an accepted convention requires completed checks and review."}</p>{run.reviewError && <ErrorMessage message={run.reviewError} />}<textarea disabled={!canAccept} id="memory-note"');
  source = replace(source, 'disabled={!note.trim() || Boolean(pending)} onClick={() => onAction("remember", note)}', 'disabled={!canAccept || !note.trim() || Boolean(pending)} onClick={() => onAction("remember", note)}');
  return source;
});

edit('patchrecall/src/components/project-insights.tsx', source => {
  source = replace(source, 'version, onTask, onRun, onMemory, tab: selectedTab', 'version, onTask, onQuestion, onRun, onMemory, tab: selectedTab');
  source = replace(source, 'onTask: (task: string) => void; onRun:', 'onTask: (task: string) => void; onQuestion: (question: string) => void; onRun:');
  source = replace(source, '<OverviewPanel key={project.id} project={project} revision={revision} onMemory={onMemory} />', '<OverviewPanel key={project.id} project={project} revision={`${revision}:${version}`} onMemory={onMemory} onQuestion={onQuestion} />');
  source = replace(source, 'function OverviewPanel({ project, revision, onMemory }: { project: Project; revision: number; onMemory: () => void })', 'function OverviewPanel({ project, revision, onMemory, onQuestion }: { project: Project; revision: string; onMemory: () => void; onQuestion: (question: string) => void })');
  source = replace(source, '    <details className="insight-details"><summary>Source, structure & configured checks</summary>', '    <div className="repository-questions"><h3>Ask about this repository</h3>{data.suggestedQuestions.map(question => <button key={question} className="text-link" onClick={() => onQuestion(question)}>{question}<ArrowRight size={16} weight="regular" /></button>)}</div>\n    <details className="insight-details"><summary>Source, structure & configured checks</summary>');
  return source;
});

edit('patchrecall/src/components/folder-source.tsx', source => source.replace('<strong>Inspect. Copy. Repair.</strong>', '<strong>Inspect and create a separate copy</strong>'));
edit('patchrecall/src/components/project-connection.tsx', source => source.replace('<strong>Inspect first. Set up engines when you need them.</strong>', '<strong>Inspect first and set up engines when you need them</strong>'));

fs.writeFileSync(path.join(__dirname, 'wired-feature-files.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report));
