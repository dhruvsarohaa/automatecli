"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowClockwise, ArrowRight, DownloadSimple, FolderSimple, WarningCircle } from "@phosphor-icons/react";
import { api } from "@/lib/api";
import { Button } from "./ui/button";
import { Modal } from "./ui/dialog";
import type { FolderApplyResult, FolderInspection, Project, Run } from "../../server/types";
import type { FolderRecoverySummary } from "../../server/folder-apply-journal";

const size = (bytes: number) => bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
function Failure({ error }: { error: string }) { return error ? <div className="error-message" role="alert"><WarningCircle size={18} weight="regular" /><span>{error}</span></div> : null; }

export function FolderImportForm({ initialPath = "", onConnected, onCancel }: { initialPath?: string; onConnected: (id: string) => Promise<void>; onCancel: () => void }) {
  const [folder, setFolder] = useState(initialPath);
  const [preview, setPreview] = useState<FolderInspection | null>(null);
  const [excluded, setExcluded] = useState<string[]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const [pending, setPending] = useState(""); const [error, setError] = useState("");
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const selected = preview?.files.filter(file => !excluded.includes(file.path)) || [];
  const inspect = async () => {
    controller.current?.abort(); const request = new AbortController(); controller.current = request;
    setPending("inspect"); setError(""); setPreview(null); setExcluded([]); setConfirmed(false);
    try { setPreview(await api<FolderInspection>("folders/inspect", { path: folder.trim() }, request.signal)); }
    catch (error) { if (!request.signal.aborted) setError((error as Error).message); }
    finally { if (!request.signal.aborted) setPending(""); }
  };
  return <form className="folder-import" aria-busy={!!pending} onSubmit={async event => {
    event.preventDefault();
    if (!preview) { await inspect(); return; }
    const request = new AbortController(); controller.current = request; setPending("copy"); setError("");
    try {
      const project = await api<Project>("folders/import", { inspectionId: preview.id, fingerprint: preview.fingerprint, exclude: excluded, ...(preview.existingProjectId ? { projectId: preview.existingProjectId, expectedSnapshotId: preview.existingSnapshotId } : {}) }, request.signal);
      await onConnected(project.id);
    } catch (error) { if (!request.signal.aborted) setError((error as Error).message); }
    finally { if (!request.signal.aborted) setPending(""); }
  }}>
    <label className="field"><span>Folder on this machine</span><input aria-label="Folder on this machine" autoFocus required maxLength={2000} value={folder} disabled={!!pending} placeholder="C:/Projects/my-project" onChange={event => { setFolder(event.target.value); setPreview(null); setError(""); }} /><small>Use an absolute path on the machine running AutomateCLI. Files saved to disk are included; unsaved editor buffers cannot be read.</small></label>
    <div className="connection-explainer"><FolderSimple size={18} weight="regular" /><div><strong>Inspect and create a separate copy</strong><p>Your original stays in place. Git is initialized only in an application-owned copy. Inspection runs no project scripts and contacts no models.</p></div></div>
    {preview && <section className="folder-inspection" aria-label="Folder inspection">
      <div className="folder-summary"><h3>{preview.blockers.length ? "Inspection needs attention" : "Ready to create a separate copy"}</h3><span>{selected.length} selected · {size(selected.reduce((total, file) => total + file.bytes, 0))}</span></div>
      <code className="folder-root">{preview.root}</code>
      {!!preview.blockers.length && <div role="alert" className="folder-blockers"><strong>Resolve these before importing</strong><ul>{preview.blockers.map((blocker, index) => <li key={index}>{blocker}</li>)}</ul></div>}
      <details open className="folder-file-details"><summary>Included files · {selected.length} of {preview.files.length}</summary><div className="folder-file-list">{preview.files.map(file => <label key={file.path}><input type="checkbox" aria-label={`Include ${file.path}`} checked={!excluded.includes(file.path)} disabled={!!pending} onChange={event => setExcluded(current => event.target.checked ? current.filter(value => value !== file.path) : [...current, file.path])} /><code>{file.path}</code><small>{size(file.bytes)}</small></label>)}{!preview.files.length && <p>No importable source files.</p>}</div></details>
      <details className="folder-file-details"><summary>Excluded entries · {preview.excluded.length}</summary><div className="folder-file-list">{preview.excluded.map(file => <div key={file.path}><code>{file.path}</code><small>{file.reason}</small></div>)}{!preview.excluded.length && <p>No entries matched the exclusion rules.</p>}</div></details>
      <p className="folder-help">Built-in rules exclude common credentials, dependencies, build output, nested repositories, and links. They do not interpret .gitignore or detect every secret. Review this list before copying. Limits: 5,000 files, 2 MiB per file, 50 MiB total.</p>
      <div className="folder-plan"><h3>Execution plan</h3><p>{preview.configuration.runtime?.toolchain || "Custom commands"} · {preview.configuration.language}</p>{preview.configuration.checks.length ? <><strong>Detected checks</strong><ul>{preview.configuration.checks.map((check, index) => <li key={index}><code>{[check.command, ...check.args].join(" ")}</code></li>)}</ul></> : <p className="folder-blockers">No reliable check was detected. You can import and inspect; configure a check in Project settings before repairing.</p>}{!!preview.configuration.setup.length && <details><summary>Dependency setup · runs only when you start a task</summary>{preview.configuration.setup.map((command, index) => <p key={index}><code>{[command.command, ...command.args].join(" ")}</code></p>)}</details>}<p>Commands will be detected again from the selected copy. Deselecting configuration files may change this plan. After import, review Project settings and the execution profile before starting.</p></div>
      {preview.existingProjectId && <label className="folder-confirm"><input type="checkbox" checked={confirmed} disabled={!!pending} onChange={event => setConfirmed(event.target.checked)} /><span>I confirm this is the same project: <strong>{preview.existingProjectName}</strong>. Create a new source revision and keep its history and memory.<code>{preview.existingProjectId}</code></span></label>}
      <p className="folder-help">Fingerprint <code>{preview.fingerprint.slice(0, 16)}</code> · inspection expires in 10 minutes. Source changes require a fresh inspection.</p>
    </section>}
    {pending && <p role="status" className="connection-progress"><ArrowClockwise className="rotating" size={16} weight="regular" />{pending === "inspect" ? "Reading files and detecting available checks…" : "Copying selected source and recording its starting revision…"}</p>}
    <Failure error={error} />
    <div className="modal-actions"><Button type="button" variant="secondary" onClick={() => { controller.current?.abort(); onCancel(); }}>{pending ? "Cancel operation" : "Cancel"}</Button>{preview && <Button type="button" variant="secondary" onClick={inspect} disabled={!!pending}>Inspect again</Button>}<Button disabled={!!pending || !folder.trim() || !!preview && (!!preview.blockers.length || !selected.length || !!preview.existingProjectId && !confirmed)}>{preview ? preview.existingProjectId ? "Create new source revision" : "Create separate copy" : "Inspect folder"}<ArrowRight size={16} weight="regular" /></Button></div>
  </form>;
}

export function FolderSource({ project, onUpdated }: { project: Project; onUpdated: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  if (!project.folder) return null;
  return <section className="folder-source-panel" aria-label="Imported folder source"><div><h2>Working from a separate copy</h2><p>{project.folder.snapshots.length} source revision(s). Repairs use the imported files; changes to the original need a fresh import.</p></div><dl><div><dt>Original folder</dt><dd><code>{project.source?.location}</code></dd></div><div><dt>Managed copy</dt><dd><code>{project.path}</code></dd></div></dl><Button variant="secondary" size="small" onClick={() => setOpen(true)}><ArrowClockwise size={16} weight="regular" />Import latest files</Button><Modal open={open} onOpenChange={setOpen} title="Import a new source revision" description="Inspect the current files and confirm this project's identity. Previous runs retain their original snapshots."><FolderImportForm initialPath={project.source?.location} onCancel={() => setOpen(false)} onConnected={async () => { await onUpdated(); setOpen(false); }} /></Modal></section>;
}

export function FolderRunActions({ run, project }: { run: Run; project: Project }) {
  const [open, setOpen] = useState(false); const [pending, setPending] = useState(false); const [error, setError] = useState(""); const [result, setResult] = useState<FolderApplyResult | undefined>(run.folderApply);
  if (!run.sourceSnapshotId || !project.folder) return null;
  const ready = ["completed", "awaiting_memory", "awaiting_fix"].includes(run.status) && !!run.candidateSha && !!run.checks.length && run.checks.every(check => check.code === 0 && !check.error && check.commitSha === run.candidateSha);
  return <section className="folder-run-actions" aria-label="Folder result"><h3>Return changes to your folder</h3><p>Repairs are in a separate copy. Download the patch, changed files, and original import manifest, or finish this run and apply with conflict checks.</p><div className="folder-action-buttons"><Button size="small" variant="secondary" disabled={!ready || pending} onClick={async () => {
    setPending(true); setError(""); try { const response = await fetch(`/api/runs/${run.id}/folder-export`); if (!response.ok) throw new Error((await response.json()).error); const url = URL.createObjectURL(await response.blob()); const anchor = document.createElement("a"); anchor.href = url; anchor.download = `automatecli-folder-${run.id.slice(0, 8)}.zip`; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); } catch (error) { setError((error as Error).message); } finally { setPending(false); }
  }}><DownloadSimple size={16} weight="regular" />Download changed files</Button><Button size="small" disabled={!ready || run.status !== "completed" || pending || result?.status === "applied"} onClick={() => { setError(""); setOpen(true); }}>Review & apply to original<ArrowRight size={16} weight="regular" /></Button></div>
    {run.status !== "completed" && <p className="folder-help">Finish the run before applying. Download remains available once candidate checks pass.</p>}
    {result && <div role="status" className="folder-apply-result">{result.status === "applied" && <div className="evidence-provenance"><span className="source-badge">Applied</span>{run.candidateSha && <code className="commit-tag" title={run.candidateSha}>{run.candidateSha.slice(0, 12)}</code>}</div>}<strong>{result.status === "applied" ? `${result.applied.length} file change(s) applied` : result.status === "restored" ? "Original files restored" : result.status === "partial" ? "Apply stopped after a partial change" : "Original-folder conflict"}</strong>{!!result.applied.length && <details><summary>Applied files · {result.applied.length}</summary>{result.applied.map(file => <p key={file}><code>{file}</code></p>)}</details>}{result.backupDirectory && <p>Original file backups: <code>{result.backupDirectory}</code></p>}{result.conflicts.map((item, index) => <p key={index}><code>{item.path}</code>: {item.reason}</p>)}</div>}
    <FolderRecoveries run={run} refreshKey={result?.at} onRestored={summary => setResult({ status: "restored", candidateSha: summary.candidateSha, snapshotId: summary.snapshotId, at: new Date().toISOString(), applied: [], conflicts: [], backupDirectory: summary.backupDirectory })} />
    <Failure error={error} />
    <Modal open={open} onOpenChange={setOpen} title="Apply this candidate to the original?" description="Each changed file must still match the imported version. Existing new-file destinations block the apply."><div className="folder-apply-confirm"><dl><dt>Destination</dt><dd><code>{project.source?.location}</code></dd><dt>Candidate</dt><dd><code>{run.candidateSha}</code></dd><dt>Review</dt><dd>{run.reviewedSha === run.candidateSha ? `${run.findings.length} review finding(s)` : "Unreviewed candidate"}</dd></dl><p>Configured checks passed for this candidate. This does not guarantee correctness. Changed originals are preserved in a backup folder. A late conflict can stop after some files; the result identifies applied files and recovery paths.</p><Failure error={error} /><div className="modal-actions"><Button variant="secondary" disabled={pending} onClick={() => setOpen(false)}>Cancel</Button><Button disabled={pending} onClick={async () => {
      setPending(true); setError(""); try {
        const response = await fetch(`/api/runs/${run.id}/folder-apply`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ candidateSha: run.candidateSha, snapshotId: run.sourceSnapshotId }) });
        const value = await response.json(); if (value.status) { setResult(value); setOpen(false); } else if (!response.ok) throw new Error(value.error || "Apply failed.");
      } catch (error) { setError((error as Error).message); } finally { setPending(false); }
    }}>{pending ? "Checking & applying…" : "Apply with conflict checks"}<ArrowRight size={16} weight="regular" /></Button></div></div></Modal>
  </section>;
}

function FolderRecoveries({ run, refreshKey, onRestored }: { run: Run; refreshKey?: string; onRestored: (summary: FolderRecoverySummary) => void }) {
  const [operations, setOperations] = useState<FolderRecoverySummary[]>([]);
  const [selected, setSelected] = useState<FolderRecoverySummary | null>(null);
  const [confirmed, setConfirmed] = useState(false), [pending, setPending] = useState(false), [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/runs/${run.id}/folder-recovery`, { signal: controller.signal }).then(async response => {
      const value = await response.json(); if (!response.ok) throw Error(value.error || "Could not inspect folder recovery.");
      setOperations(value.operations); setSelected(current => current ? value.operations.find((operation: FolderRecoverySummary) => operation.operationId === current.operationId) || null : null); setError("");
    }).catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [run.id, refreshKey, revision]);
  return <div aria-label="Folder recovery" aria-busy={pending}>
    <Failure error={error} />
    {error && <Button size="small" variant="secondary" onClick={() => setRevision(value => value + 1)}>Reload recovery</Button>}
    {operations.map(operation => <div className="folder-apply-result" key={operation.operationId}>
      <strong>{operation.status === "restored" ? "Original files restored" : operation.status === "invalid" ? "Recovery needs manual inspection" : "Retained folder apply"}</strong>
      <p>{operation.applied.length} applied path(s) · {operation.restored.length} original path(s) · {operation.conflicts.length} conflict(s)</p>
      <details><summary>Current paths · {operation.paths.length}</summary>{operation.paths.map(item => <p key={item.path}><code>{item.path}</code> — {item.current}{item.reason ? `: ${item.reason}` : ""}</p>)}</details>
      {operation.conflicts.map((conflict, index) => <p key={index}><code>{conflict.path}</code>: {conflict.reason}</p>)}
      <p>Retained backup folder: <code>{operation.backupDirectory}</code></p>
      {operation.status !== "restored" && <Button size="small" variant="secondary" disabled={pending || operation.status === "invalid" || !operation.paths.some(item => item.canRestore)} onClick={() => { setSelected(operation); setConfirmed(false); setError(""); }}>Review backup recovery</Button>}
    </div>)}
    <Modal open={!!selected} onOpenChange={open => { if (!open && !pending) setSelected(null); }} title="Restore original files from backups?" description="Only verified originals and exact operation-owned candidate files can be restored. Intervening edits remain untouched.">
      {selected && <div className="folder-apply-confirm">
        <p>This rolls back the selected apply. It does not reapply the repair.</p>
        <details open><summary>Paths to inspect · {selected.paths.length}</summary>{selected.paths.map(item => <p key={item.path}><code>{item.path}</code> — {item.canRestore ? "Verified for recovery" : "Preserved conflict"}{item.reason ? `: ${item.reason}` : ""}</p>)}</details>
        <label className="folder-confirm"><input type="checkbox" checked={confirmed} disabled={pending} onChange={event => setConfirmed(event.target.checked)} /><span>I reviewed these paths and want to restore their verified originals.</span></label>
        <Failure error={error} />
        <div className="modal-actions"><Button variant="secondary" disabled={pending} onClick={() => setSelected(null)}>Cancel</Button><Button disabled={!confirmed || pending} onClick={async () => {
          setPending(true); setError("");
          try {
            const response = await fetch(`/api/runs/${run.id}/folder-recovery`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ confirmed: true, operationId: selected.operationId, expectedRevision: selected.revision, expectedDigest: selected.digest, candidateSha: selected.candidateSha, snapshotId: selected.snapshotId }) });
            const value = await response.json(); if (!response.ok) throw Error(value.error || "Recovery could not complete. Reload the current paths.");
            setOperations(current => current.map(operation => operation.operationId === value.operationId ? value : operation)); setSelected(null); if (value.status === "restored") onRestored(value);
          } catch (error) { setError((error as Error).message); setConfirmed(false); setRevision(value => value + 1); }
          finally { setPending(false); }
        }}>{pending ? "Restoring verified originals…" : "Restore verified originals"}</Button></div>
      </div>}
    </Modal>
  </div>;
}
