"use client";

import { useState, type FormEvent } from "react";
import { ArrowClockwise, ArrowRight, Brain, MagnifyingGlass, PencilSimple, PushPin, Trash } from "@phosphor-icons/react";
import { Button } from "./ui/button";
import { memoryRecordPreview } from "@/lib/memory-preview";
import { Modal } from "./ui/dialog";
import { LoadState, Pager, resource, useResource } from "./project-insights";
import type { MemoryDocument } from "../../server/local-memory";
import type { MemoryReceipt, Project } from "../../server/types";

const kinds = [["knowledge", "Knowledge"], ["context", "Repository context"], ["overview", "Model overviews"], ["accepted", "Accepted lessons"], ["outcome", "Checked outcomes"], ["test", "Test evidence"], ["diagnostic", "Diagnostics"], ["preference", "Working preferences"], ["intent", "Project goals"], ["all", "Everything"]];
type Results = { documents: MemoryDocument[]; total: number; elapsedMs: number; revision?: { sha: string; files: number; indexedAt: string } };
export function MemoryExplorer({ project, onConnect, onRun, onError }: { project?: Project; onConnect: () => void; onRun: (id: string) => void; onError: (message: string) => void }) {
  if (!project) return <><div className="page-title"><div><h1>Project memory</h1><p>Context and evidence, ready for the next change.</p></div></div><section className="insight-empty"><Brain size={24} weight="regular" /><h2>Connect a project to build its memory</h2><p>Committed context is indexed when you add a repository. Run evidence and accepted lessons stay with it.</p><Button onClick={onConnect}>Connect project<ArrowRight size={16} weight="regular" /></Button></section></>;
  return <ProjectMemory key={project.id} project={project} onRun={onRun} onError={onError} />;
}
function ProjectMemory({ project, onRun, onError }: { project: Project; onRun: (id: string) => void; onError: (message: string) => void }) {
  const [input, setInput] = useState("");
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("knowledge");
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [pending, setPending] = useState(false);
  const [editing, setEditing] = useState<MemoryDocument | null>(null);
  const [note, setNote] = useState("");
  const [deleting, setDeleting] = useState<MemoryDocument | null>(null);
  const { data, loading, error } = useResource<Results>(`projects/${project.id}/memory/index?query=${encodeURIComponent(query)}&kind=${kind}&offset=${offset}`, revision);
  async function mutate(route: string, value: unknown) {
    setPending(true);
    try { await resource(route, undefined, value); setRevision(current => current + 1); setEditing(null); setDeleting(null); } catch (error) { onError((error as Error).message); } finally { setPending(false); }
  }
  function search(event: FormEvent) { event.preventDefault(); setOffset(0); setQuery(input.trim()); setRevision(current => current + 1); }
  return <>
    <div className="page-title"><div><h1>Project memory</h1><p>{project.name} · searchable context, lessons and validation evidence.</p></div><Button variant="secondary" size="small" onClick={() => setRevision(current => current + 1)}><ArrowClockwise size={16} weight="regular" />Refresh index</Button></div>
    <MemoryStorage onError={onError} />
    <div className="memory-search-surface"><form onSubmit={search} className="memory-index-search"><MagnifyingGlass size={18} weight="regular" /><label className="sr-only" htmlFor="memory-query">Search project memory</label><input id="memory-query" value={input} maxLength={2000} onChange={event => setInput(event.target.value)} placeholder="Search a file, convention, failure or test…" /><Button type="submit" disabled={loading}>Search<ArrowRight size={16} weight="regular" /></Button></form><div className="memory-index-controls"><label><span>Show</span><select aria-label="Memory category" value={kind} onChange={event => { setKind(event.target.value); setOffset(0); }}>{kinds.map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label><p>Local full-text search · pinned results first</p></div></div>
    <LoadState loading={loading} error={error} />
    {data && <><div className="memory-result-summary" role="status"><span>{data.total} {data.total === 1 ? "result" : "results"}{query && ` for “${query}”`} · {data.elapsedMs} ms retrieval</span><span>{data.revision ? `${data.revision.files} context files · ${data.revision.sha.slice(0, 8)}` : "No committed context"}</span></div>{!data.documents.length ? <div className="insight-empty"><Brain size={24} weight="regular" /><h2>{query ? "No matching evidence" : "No entries in this view yet"}</h2><p>{query ? "Try a file name or a shorter term, or choose Everything." : "Repository context appears after indexing. Run checks and accepted lessons appear as you work."}</p></div> : <div className="memory-index-results">{data.documents.map(document => <article className="memory-document" key={document.id}><div className="memory-document-meta"><span className="evidence-kind">{document.kind === "overview" ? "Model interpretation" : document.kind === "context" ? "Static inspection" : kinds.find(([kind]) => kind === document.kind)?.[1] || document.kind}</span>{document.commitSha && <code className="evidence-commit" title={document.commitSha}>{document.commitSha.slice(0, 12)}</code>}{Boolean(document.pinned) && <span><PushPin size={16} weight="regular" />Pinned</span>}</div><h2>{document.title}</h2><MemoryPreview body={document.body} /><p className="evidence-qualifier">{document.source} · {new Date(document.updatedAt).toLocaleString()}</p><div className="memory-document-footer"><details><summary>View context & source</summary><pre>{document.body}</pre></details><div className="memory-document-actions">{document.runId && <button className="text-link" onClick={() => onRun(document.runId!)}>Open run<ArrowRight size={16} weight="regular" /></button>}<button className="icon-button" disabled={pending} aria-label={`${document.pinned ? "Unpin" : "Pin"} ${document.title}`} onClick={() => void mutate(`projects/${project.id}/memory/pin`, { id: document.id, pinned: !document.pinned })}><PushPin size={16} weight={document.pinned ? "fill" : "regular"} /></button>{document.kind === "accepted" && <button className="icon-button" aria-label={`Edit lesson: ${document.title}`} onClick={() => { setEditing(document); setNote(document.body); }}><PencilSimple size={16} weight="regular" /></button>}<button className="icon-button" aria-label={`Remove from recall: ${document.title}`} onClick={() => setDeleting(document)}><Trash size={16} weight="regular" /></button></div></div></article>)}</div>}<Pager offset={offset} total={data.total} onChange={setOffset} /><p className="insight-caption memory-index-note evidence-qualifier">Knowledge includes committed repository context, explicitly accepted lessons and checked candidates. Diagnostics and raw test output are separate views. Search matches words and prefixes; it does not infer semantic similarity.</p></>}
    <Modal open={Boolean(editing)} onOpenChange={open => { if (!open) setEditing(null); }} title="Edit accepted lesson" description="Update the knowledge used by future local recall."><label className="field"><span>Lesson</span><textarea rows={6} value={note} maxLength={6000} onChange={event => setNote(event.target.value)} /></label><Button disabled={pending || !note.trim()} onClick={() => editing && void mutate(`projects/${project.id}/memory/edit`, { id: editing.id, note })}>{pending ? "Saving…" : "Save lesson"}</Button></Modal>
    <Modal open={Boolean(deleting)} onOpenChange={open => { if (!open) setDeleting(null); }} title="Remove from local recall?" description="The entry will be hidden from local search and future task context. Run artifacts and any external graph copies remain available."><p>{deleting?.title}</p><div className="dialog-actions"><Button variant="secondary" disabled={pending} onClick={() => setDeleting(null)}>Keep entry</Button><Button variant="danger" disabled={pending} onClick={() => deleting && void mutate("memory/delete", { projectId: project.id, uuid: deleting.id })}>{pending ? "Removing…" : "Remove from recall"}</Button></div></Modal>
  </>;
}

function MemoryStorage({ onError }: { onError: (message: string) => void }) {
  const [revision, setRevision] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const { data, error } = useResource<{ saved: number; pending: number; syncEnabled: boolean; records: MemoryReceipt[] }>("memory/journal", revision);
  return <details className="memory-storage"><summary>Storage & optional graph sync<span>{data ? data.syncEnabled ? `${data.pending} pending` : "Local memory" : "Details"}</span></summary>{error && <p role="alert">{error}</p>}{data && <><p>{data.saved} durable run records in the workspace. Committed context and checks also live in the local index. {data.syncEnabled ? "Graph synchronization retries in the background. Task recall uses the local index." : "Graph synchronization is off. Enable it in Engines if needed."}</p>{data.syncEnabled && <Button variant="secondary" size="small" disabled={syncing} onClick={async () => { setSyncing(true); try { await resource("memory/sync", undefined, {}); setRevision(current => current + 1); } catch (error) { onError((error as Error).message); } finally { setSyncing(false); } }}>{syncing ? "Synchronizing…" : "Sync local journal to graph"}</Button>}{data.syncEnabled && data.records.filter(record => record.status === "pending").slice(0, 10).map(record => <p key={record.id}>{record.error || "Queued for synchronization"}</p>)}</>}</details>;
}

function MemoryPreview({ body }: { body: string }) {
  const preview = memoryRecordPreview(body);
  return <><p className={`memory-document-preview${preview.structured ? " memory-document-prose" : ""}`}>{preview.text}</p>{preview.qualification && <p className="memory-document-qualification">{preview.qualification}</p>}</>;
}
