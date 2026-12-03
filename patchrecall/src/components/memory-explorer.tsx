"use client";

import { useState, type FormEvent } from "react";
import { ArrowClockwise, ArrowRight, Brain, MagnifyingGlass, PencilSimple, PushPin, Trash } from "@phosphor-icons/react";
import { Button } from "./ui/button";
import { memoryRecordPreview } from "@/lib/memory-preview";
import { Modal } from "./ui/dialog";
import { LoadState, Pager, resource, useResource } from "./project-insights";
import type { MemoryDocument } from "../../server/local-memory";
import type { Fact, MemoryReceipt, Project, Settings } from "../../server/types";
import { graphAllowed, graphMemoryEnabled, graphRecallEnabled } from "../../server/context-policy";

const kinds = [["knowledge", "Knowledge"], ["context", "Repository context"], ["overview", "Model overviews"], ["accepted", "Accepted lessons"], ["outcome", "Checked outcomes"], ["test", "Test evidence"], ["diagnostic", "Diagnostics"], ["preference", "Working preferences"], ["intent", "Project goals"], ["all", "Everything"]];
type Results = { documents: MemoryDocument[]; total: number; elapsedMs: number; revision?: { sha: string; files: number; indexedAt: string } };
export function MemoryExplorer({ project, settings, onConnect, onRun, onError }: { project?: Project; settings?: Settings; onConnect: () => void; onRun: (id: string) => void; onError: (message: string) => void }) {
  if (!project) return <><div className="page-title"><div><h1>Project memory</h1><p>Context and evidence, ready for the next change.</p></div></div><section className="insight-empty"><Brain size={24} weight="regular" /><h2>Connect a project to build its memory</h2><p>Committed context is indexed when you add a repository. Run evidence and accepted lessons stay with it.</p><Button onClick={onConnect}>Connect project<ArrowRight size={16} weight="regular" /></Button></section></>;
  return <ProjectMemory key={project.id} project={project} settings={settings} onRun={onRun} onError={onError} />;
}
function ProjectMemory({ project, settings, onRun, onError }: { project: Project; settings?: Settings; onRun: (id: string) => void; onError: (message: string) => void }) {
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
    <div className="page-title"><div><h1>Project memory</h1><p>{project.name} · searchable context, lessons and validation evidence</p></div><Button variant="secondary" size="small" onClick={() => setRevision(current => current + 1)}><ArrowClockwise size={16} weight="regular" />Refresh index</Button></div>
    <MemoryStorage project={project} settings={settings} onError={onError} />
    <GraphMemory project={project} enabled={Boolean(settings && graphMemoryEnabled(settings) && graphAllowed(project))} />
    <div className="memory-search-surface"><form onSubmit={search} className="memory-index-search"><MagnifyingGlass size={18} weight="regular" /><label className="sr-only" htmlFor="memory-query">Search project memory</label><input id="memory-query" value={input} maxLength={2000} onChange={event => setInput(event.target.value)} placeholder="Search files, conventions, failures or tests" /><Button type="submit" disabled={loading}>Search<ArrowRight size={16} weight="regular" /></Button></form><div className="memory-index-controls"><label><span>Show</span><select aria-label="Memory category" value={kind} onChange={event => { setKind(event.target.value); setOffset(0); }}>{kinds.map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label><p>Local full-text search · pinned results first</p></div></div>
    <LoadState loading={loading} error={error} />
    {data && <><div className="memory-result-summary" role="status"><span>{data.total} {data.total === 1 ? "result" : "results"}{query && ` for “${query}”`} · {data.elapsedMs} ms retrieval</span><span>{data.revision ? `${data.revision.files} context files · ${data.revision.sha.slice(0, 8)}` : "No committed context"}</span></div>{!data.documents.length ? <div className="insight-empty"><Brain size={24} weight="regular" /><h2>{query ? "No matching evidence" : "No entries in this view yet"}</h2><p>{query ? "Try a file name or a shorter term, or choose Everything." : "Repository context appears after indexing. Run checks and accepted lessons appear as you work."}</p></div> : <div className="memory-index-results">{data.documents.map(document => <article className="memory-document" key={document.id}><div className="memory-document-meta"><span className="evidence-kind">{document.kind === "overview" ? "Model interpretation" : document.kind === "context" ? "Static inspection" : kinds.find(([kind]) => kind === document.kind)?.[1] || document.kind}</span>{document.commitSha && <code className="evidence-commit" title={document.commitSha}>{document.commitSha.slice(0, 12)}</code>}{Boolean(document.pinned) && <span><PushPin size={16} weight="regular" />Pinned</span>}</div><h2>{document.title}</h2><MemoryPreview body={document.body} /><p className="evidence-qualifier">{document.source} · {new Date(document.updatedAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</p><div className="memory-document-footer"><details><summary>View context & source</summary><pre>{document.body}</pre></details><div className="memory-document-actions">{document.runId && <button className="text-link" onClick={() => onRun(document.runId!)}>Open run<ArrowRight size={16} weight="regular" /></button>}<button className="icon-button" disabled={pending} aria-label={`${document.pinned ? "Unpin" : "Pin"} ${document.title}`} onClick={() => void mutate(`projects/${project.id}/memory/pin`, { id: document.id, pinned: !document.pinned })}><PushPin size={16} weight={document.pinned ? "fill" : "regular"} /></button>{document.kind === "accepted" && <button className="icon-button" aria-label={`Edit lesson: ${document.title}`} onClick={() => { setEditing(document); setNote(document.body); }}><PencilSimple size={16} weight="regular" /></button>}<button className="icon-button" aria-label={`Remove from recall: ${document.title}`} onClick={() => setDeleting(document)}><Trash size={16} weight="regular" /></button></div></div></article>)}</div>}<Pager offset={offset} total={data.total} onChange={setOffset} /><p className="insight-caption memory-index-note evidence-qualifier">Knowledge includes committed repository context, explicitly accepted lessons and checked candidates. Diagnostics and raw test output are separate views. Search matches words and prefixes; it does not infer semantic similarity.</p></>}
    <Modal open={Boolean(editing)} onOpenChange={open => { if (!open) setEditing(null); }} title="Edit accepted lesson" description="Update the knowledge used by future local recall."><label className="field"><span>Lesson</span><textarea rows={6} value={note} maxLength={6000} onChange={event => setNote(event.target.value)} /></label><Button disabled={pending || !note.trim()} onClick={() => editing && void mutate(`projects/${project.id}/memory/edit`, { id: editing.id, note })}>{pending ? "Saving…" : "Save lesson"}</Button></Modal>
    <Modal open={Boolean(deleting)} onOpenChange={open => { if (!open) setDeleting(null); }} title="Remove from local recall?" description="The entry will be hidden from local search and future task context. Run artifacts and any external graph copies remain available."><p>{deleting?.title}</p><div className="dialog-actions"><Button variant="secondary" disabled={pending} onClick={() => setDeleting(null)}>Keep entry</Button><Button variant="danger" disabled={pending} onClick={() => deleting && void mutate("memory/delete", { projectId: project.id, uuid: deleting.id })}>{pending ? "Removing…" : "Remove from recall"}</Button></div></Modal>
  </>;
}

function MemoryStorage({ project, settings, onError }: { project: Project; settings?: Settings; onError: (message: string) => void }) {
  const [revision, setRevision] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const { data, error } = useResource<{ saved: number; pending: number; syncEnabled: boolean; records: MemoryReceipt[] }>("memory/journal", revision);
  return <details className="memory-storage"><summary>Storage & optional graph sync<span>{data ? data.syncEnabled ? `${data.pending} pending` : "Local memory" : "Details"}</span></summary>{error && <p role="alert">{error}</p>}{data && <><p>{data.saved} durable run records in the workspace. Committed context and checks also live in the local index. {data.syncEnabled ? "Graph synchronization retries in the background for permitted public-source records." : "Graph synchronization is off. Enable it in Connections if needed."} {settings && graphRecallEnabled(settings) && graphAllowed(project) ? "Task recall also uses the graph under the selected recall policy." : "Task recall uses the local index."}</p>{data.syncEnabled && <Button variant="secondary" size="small" disabled={syncing} onClick={async () => { setSyncing(true); try { await resource("memory/sync", undefined, {}); setRevision(current => current + 1); } catch (error) { onError((error as Error).message); } finally { setSyncing(false); } }}>{syncing ? "Synchronizing…" : "Sync local journal to graph"}</Button>}{data.syncEnabled && data.records.filter(record => record.status === "pending").slice(0, 10).map(record => <p key={record.id}>{record.error || "Queued for synchronization"}</p>)}</>}</details>;
}

function GraphMemory({ project, enabled }: { project: Project; enabled: boolean }) {
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<"verified" | "diagnostics">("verified");
  const [facts, setFacts] = useState<Fact[] | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState<Fact | null>(null);
  async function search(event: FormEvent) {
    event.preventDefault(); setPending(true); setMessage(""); setError("");
    try {
      const result = await resource<{ facts: Fact[]; elapsedMs: number }>("memory", undefined, { projectId: project.id, query, scope, source: "graph" });
      setFacts(result.facts); setMessage(`${result.facts.length} graph result(s) · ${result.elapsedMs}ms`);
    } catch (failure) { setError((failure as Error).message); } finally { setPending(false); }
  }
  async function remove() {
    if (!deleting) return;
    setPending(true); setMessage(""); setError("");
    try {
      const result = await resource<{ removedFromRecall: boolean; detail: string; error?: string }>("memory/delete", undefined, { projectId: project.id, uuid: deleting.uuid, source: "graph" });
      if (result.removedFromRecall) setFacts(current => current?.filter(fact => fact.uuid !== deleting.uuid) || []);
      setMessage(result.detail); setError(result.error || ""); setDeleting(null);
    } catch (failure) { setError((failure as Error).message); } finally { setPending(false); }
  }
  return <details className="memory-storage graph-memory-explorer"><summary>External graph records<span>{enabled ? "Optional search" : "Graph access off"}</span></summary>
    <p>Graph search uses the configured memory service for a permitted public-source project. Retrieved facts retain their provenance and validity; returning a fact does not verify it against the current commit.</p>
    {!enabled ? <p>Graph access is off for this project. Persistent local search remains available below.</p> : <>
      <form className="graph-memory-search" onSubmit={search}>
        <label className="field"><span>Search graph memory</span><input value={query} maxLength={2000} required onChange={event => setQuery(event.target.value)} placeholder="Search existing graph facts" /></label>
        <label className="field"><span>Graph scope</span><select value={scope} onChange={event => setScope(event.target.value as typeof scope)}><option value="verified">Project knowledge</option><option value="diagnostics">Diagnostics</option></select></label>
        <Button type="submit" disabled={pending || !query.trim()}>{pending ? "Working…" : "Search graph"}<MagnifyingGlass size={16} weight="regular" /></Button>
      </form>
      {message && <p role="status">{message}</p>}{error && <p className="graph-memory-error" role="alert">{error}</p>}
      {facts?.map(fact => <article className="graph-memory-fact" key={fact.uuid}><div><p>{fact.fact}</p><small>{fact.kind || "Legacy graph fact"}{fact.commitSha && <> · <code title={fact.commitSha}>{fact.commitSha.slice(0, 12)}</code></>}</small><details><summary>Source & validity</summary><p>{fact.source.join(", ") || "Source not supplied"}</p><p>Valid from: {fact.validAt || "Not supplied"} · Invalid from: {fact.invalidAt || "Not supplied"}</p><code>{fact.uuid}</code></details></div><button className="icon-button" disabled={pending} aria-label={`Delete graph fact: ${fact.uuid}`} onClick={() => setDeleting(fact)}><Trash size={16} weight="regular" /></button></article>)}
      <Modal open={Boolean(deleting)} onOpenChange={open => { if (!open) setDeleting(null); }} title="Delete graph fact?" description="The app will request deletion from the external graph and hide the fact from future recall with a local tombstone. If external deletion fails, its result will be shown. Run artifacts remain available."><p>{deleting?.fact}</p><div className="dialog-actions"><Button variant="secondary" disabled={pending} onClick={() => setDeleting(null)}>Keep fact</Button><Button variant="danger" disabled={pending} onClick={() => void remove()}>{pending ? "Deleting…" : "Delete graph fact"}</Button></div></Modal>
    </>}
  </details>;
}

function MemoryPreview({ body }: { body: string }) {
  const preview = memoryRecordPreview(body);
  return <><p className={`memory-document-preview${preview.structured ? " memory-document-prose" : ""}`}>{preview.text}</p>{preview.qualification && <p className="memory-document-qualification">{preview.qualification}</p>}</>;
}
