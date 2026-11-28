"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import type { HostedJob } from "../../server/persistence/postgres/scheduling-types";
import type { PublicationOperation, PublicationPreview } from "../../server/hosted/publication/types";

type Grant = { id: string; repositoryId: string; repository?: string; status: "active" | "revoked" };
type Props = { job: HostedJob; canPublish: boolean; request: (route: string, signal: AbortSignal, body?: object) => Promise<Response>; onExpired: () => void; onForbidden?: () => void };
const stageLabels = { prepared: "Approved and queued", "push-intent": "Branch delivery in progress", "branch-confirmed": "Branch confirmed", "pr-intent": "Draft delivery in progress", "pr-confirmed": "Draft confirmed", complete: "Publication complete", "reconciliation-required": "Delivery needs reconciliation", aborted: "Publication stopped" };
const messages: Record<string, string> = {
  publication_service_not_enabled: "Publication is unavailable for this service.",
  policy_blocked: "Repository policy needs attention. Check contribution requirements and any required AI disclosure.",
  revision_conflict: "The preview changed or was already used. Review current publication activity.",
  approval_invalid: "The preview or verified evidence is no longer eligible. Request a fresh preview.",
  grant_revoked: "Repository access has expired or been revoked.",
  reconciliation_required: "A previous delivery needs reconciliation before another approval.",
};

export function PublicationPanel({ job, canPublish, request, onExpired, onForbidden }: Props) {
  const [open, setOpen] = useState(false);
  const [ready, setReady] = useState(false);
  const [grants, setGrants] = useState<Grant[]>([]);
  const [operations, setOperations] = useState<PublicationOperation[]>([]);
  const [preview, setPreview] = useState<PublicationPreview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const controller = useRef<AbortController | null>(null);
  const previewHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => { if (preview) previewHeading.current?.focus(); }, [preview]);

  async function read<T>(route: string, signal: AbortSignal, body?: object): Promise<T> {
    const response = await request(route, signal, body);
    const data = await response.json().catch(() => null);
    signal.throwIfAborted();
    if (response.ok && data !== null) return data as T;
    if (response.status === 401) onExpired();
    if (response.status === 403 && data?.error === "access_denied") onForbidden?.();
    throw new Error(messages[data?.error] || "The service could not confirm this request.");
  }

  async function perform(action: (signal: AbortSignal) => Promise<void>) {
    if (controller.current) return;
    const pending = new AbortController();
    controller.current = pending;
    setBusy(true);
    setError("");
    try { await action(pending.signal); }
    catch (cause) { if (!pending.signal.aborted) setError(cause instanceof Error ? cause.message : "Publication request failed."); }
    finally { controller.current = null; if (!pending.signal.aborted) setBusy(false); }
  }

  async function load(signal: AbortSignal) {
    const [activity, repos] = await Promise.all([
      read<PublicationOperation[]>(`publications?jobId=${job.id}`, signal),
      canPublish ? read<Grant[]>(`repository-grants?projectId=${job.projectId}`, signal) : [],
    ]);
    signal.throwIfAborted();
    setOperations(activity);
    setGrants(repos.filter(grant => grant.status === "active"));
    setReady(true);
  }

  function refresh() {
    setOpen(true);
    void perform(async signal => { setReady(false); setPreview(undefined); setOperations([]); await load(signal); });
  }

  function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    void perform(async signal => {
      const result = await read<PublicationPreview>("publication-previews", signal, {
        jobId: job.id, grantId: fields.get("grant"), action: fields.get("action"),
        title: fields.get("title"), body: fields.get("body"), policyConfirmed: fields.has("policy"), claSigned: fields.has("cla"),
      });
      if (result.target.kind !== "remote-pr" || result.jobId !== job.id) throw new Error("The service returned a preview for a different execution.");
      setPreview(result);
    });
  }

  function approve(selected: PublicationPreview) {
    void perform(async signal => {
      setPreview(undefined);
      setReady(false);
      setOperations([]);
      try {
        const operation = await read<PublicationOperation>(`publication-previews/${selected.id}/approve`, signal, { expectedRevision: selected.revision });
        setOperations([operation]);
        setReady(true);
      } catch (cause) {
        await load(signal).catch(() => {});
        throw cause;
      }
    });
  }

  if (!open) return <Button className="hc-publish-trigger" variant="secondary" size="small" onClick={refresh}>Publication</Button>;
  const target = preview?.target.kind === "remote-pr" ? preview.target : undefined;
  const inFlight = operations.some(operation => !["complete", "aborted"].includes(operation.stage));
  return <section className="hc-publish" aria-label="Publication">
    <div className="hc-publish-heading"><h4>Publication</h4><Button variant="ghost" size="small" disabled={busy} onClick={refresh}>Refresh publication</Button></div>
    {busy && <p role="status">Waiting for publication service…</p>}
    {error && <p role="alert">{error}</p>}
    {operations.map(operation => <p className="hc-publish-operation" key={operation.id}><strong>{stageLabels[operation.stage]}{operation.pull ? ` · PR #${operation.pull.number}` : ""}</strong><code>{operation.id}</code></p>)}
    {preview && target ? <div className="hc-publish-preview">
      <h5 ref={previewHeading} tabIndex={-1}>{preview.action === "draft-pr" ? "Review new draft" : `Review draft #${preview.pullNumber ?? ""} update`}</h5>
      <dl>
        <dt>Repository</dt><dd>{preview.repository}</dd>
        <dt>Source</dt><dd><code>{target.headOwner}:{target.headRef}</code></dd>
        <dt>Target</dt><dd><code>{target.baseRef} · {target.baseSha}</code></dd>
        {target.expectedHeadSha && <><dt>Current head</dt><dd><code>{target.expectedHeadSha}</code></dd></>}
        <dt>Candidate</dt><dd><code>{preview.candidateSha}</code></dd>
        <dt>Tree</dt><dd><code>{preview.treeSha}</code></dd>
        <dt>Expires</dt><dd><time dateTime={preview.expiresAt}>{new Date(preview.expiresAt).toLocaleString()}</time></dd>
      </dl>
      <strong>{preview.title}</strong><p className="hc-publish-body">{preview.body || "Empty description"}</p>
      <Button size="small" disabled={busy} onClick={() => approve(preview)}>Approve this draft</Button>
      <Button size="small" variant="ghost" disabled={busy} onClick={() => setPreview(undefined)}>Discard preview</Button>
    </div> : ready && !inFlight && canPublish && (grants.length ? <form className="hc-publish-form" method="post" onSubmit={prepare}>
      <label>Repository<select aria-label="Repository" name="grant" required defaultValue=""><option value="" disabled>Select a repository</option>{grants.map(grant => <option key={grant.id} value={grant.id}>{grant.repository ?? `Repository ${grant.repositoryId}`}</option>)}</select></label>
      <label>Draft action<select aria-label="Draft action" name="action"><option value="draft-pr">Create draft pull request</option><option value="update-pr">Update existing draft</option></select></label>
      <label>Title<input name="title" required minLength={5} maxLength={200} /></label>
      <label>Description<textarea name="body" rows={4} maxLength={20000} /></label>
      <label className="hc-publish-check"><input type="checkbox" name="policy" />I confirmed the repository’s contribution policy.</label>
      <label className="hc-publish-check"><input type="checkbox" name="cla" />I signed the required contributor agreement, where applicable.</label>
      <Button size="small" type="submit" disabled={busy}>Prepare draft preview</Button>
    </form> : <p>No active repository access for this project.</p>)}
    {ready && !canPublish && !operations.length && <p>No publication activity for this run.</p>}
  </section>;
}
