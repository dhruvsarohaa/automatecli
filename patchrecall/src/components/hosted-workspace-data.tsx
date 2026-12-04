"use client";

import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { QueryStatus, saveHostedBlob } from "@/components/hosted-ui";
import { useHostedQuery } from "../hosted-console/hooks";
import { hostedFetch, type Access } from "../hosted-console/http";
import { usdMicrounits } from "../hosted-console/format";
import type { WorkspaceDeletion, WorkspaceMembership, WorkspaceUsage } from "../../server/persistence/postgres/types";

export function UsageSummary({ prefix, access, review = false }: { prefix: string; access: Access; review?: boolean }) {
  const usage = useHostedQuery<WorkspaceUsage>(`${prefix}/usage`, access);
  if (usage.state !== "ready") return <QueryStatus query={usage} loading="Loading usage and budget…" />;
  const totals = usage.data;
  return <div className={review ? "hc-usage-review" : "hc-usage-body"}>
    {review && <h4>Workspace budget</h4>}
    <dl>
      {!review && <><dt>Shared tenant limit</dt><dd>{usdMicrounits(totals.tenantCapMicrounits)}</dd></>}
      <dt>Settled platform charges</dt><dd>{usdMicrounits(totals.settledMicrounits)}</dd>
      <dt>Unused reservations</dt><dd>{usdMicrounits(totals.reservedMicrounits)}</dd>
      <dt>Maximum unresolved cost</dt><dd>{usdMicrounits(totals.unresolvedMaxMicrounits)}</dd>
      {!review && <>
        <dt>Operations awaiting receipts</dt><dd>{totals.unresolvedOperations}</dd>
        <dt>Customer-funded receipts</dt><dd>{totals.customerReportedOperations}</dd>
      </>}
    </dl>
    {!review && <p>Lifetime totals for this workspace. Customer-funded charges appear on your provider’s invoice.</p>}
  </div>;
}

export function WorkspaceUsagePanel({ prefix, access }: { prefix: string; access: Access }) {
  const [open, setOpen] = useState(false);
  return <details className="hc-usage" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Usage and budget</summary>
    {open && <UsageSummary prefix={prefix} access={access} />}
  </details>;
}

function WorkspaceExport({ prefix, workspaceId, access, owner }: { prefix: string; workspaceId: string; access: Access; owner: boolean }) {
  const request = useRef<AbortController | null>(null);
  const [pending, setPending] = useState<"json" | "zip">();
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  useLayoutEffect(() => () => request.current?.abort(), []);
  async function download(format: "json" | "zip") {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(format);
    setMessage(undefined);
    try {
      const archive = format === "zip";
      const mime = archive ? "application/zip" : "application/json";
      const response = await hostedFetch(`${prefix}/${archive ? "export-archive" : "export"}`, access.token, controller.signal, undefined, archive ? 140_000 : 12_000);
      if (controller.signal.aborted) return;
      if (response.status === 401) { access.onExpired(); return; }
      if (response.status === 403) { access.onForbidden?.(); return; }
      if (!response.ok || !response.headers.get("content-type")?.startsWith(mime)) {
        const text = response.status === 400 ? "This workspace exceeds the export limit."
          : archive && response.status === 501 ? "Workspace archives are unavailable on this service."
          : archive && response.status === 429 ? "Another archive is being prepared. Try again."
          : archive && response.status === 409 ? "An artifact could not be verified. Try again after the artifact is restored."
          : "The download could not start. Try again.";
        setMessage({ text, error: true });
        return;
      }
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      saveHostedBlob(blob, `automatecli-workspace-${workspaceId}.${format}`);
      setMessage({ text: "Download started." });
    } catch {
      if (!controller.signal.aborted) setMessage({ text: "The download could not start. Try again.", error: true });
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setPending(undefined);
    }
  }
  return <div className="hc-data-body">
    <p>Download projects, runs, artifact metadata, execution history, and audit records as JSON.{owner && " The ZIP archive also includes confirmed artifact files and a checksum manifest."}</p>
    <div className="hc-data-actions">
      <Button size="small" variant="secondary" aria-disabled={Boolean(pending)} onClick={() => void download("json")}>
        {pending === "json" ? "Preparing download…" : "Download workspace metadata"}
      </Button>
      {owner && <Button size="small" variant="secondary" aria-disabled={Boolean(pending)} onClick={() => void download("zip")}>
        {pending === "zip" ? "Preparing archive…" : "Download workspace archive"}
      </Button>}
    </div>
    {message && <p role={message.error ? "alert" : "status"}>{message.text}</p>}
  </div>;
}

function WorkspaceDeletionForm({ prefix, workspaceName, access, onClose, onDeleted }: {
  prefix: string; workspaceName: string; access: Access; onClose: () => void; onDeleted: (receipt: WorkspaceDeletion) => void;
}) {
  const request = useRef<AbortController | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const [confirmation, setConfirmation] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  useLayoutEffect(() => { field.current?.focus(); return () => request.current?.abort(); }, []);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request.current || confirmation !== workspaceName) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setError("");
    try {
      const response = await hostedFetch(`${prefix}/deletion`, access.token, controller.signal, { confirmation });
      if (controller.signal.aborted) return;
      if (response.status === 401) { access.onExpired(); return; }
      if (response.status === 403) { access.onForbidden?.(); return; }
      if (!response.ok) { setError("The deletion request could not be confirmed. Retry to check its receipt."); return; }
      const receipt = await response.json() as WorkspaceDeletion;
      if (!controller.signal.aborted) onDeleted(receipt);
    } catch {
      if (!controller.signal.aborted) setError("The deletion request could not be confirmed. Retry to check its receipt.");
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }
  return <form className="hc-deletion-form" onSubmit={submit}>
    <p>Requesting deletion immediately removes access for all workspace members and paired runners. Data purge remains pending. You cannot cancel the request from this console.</p>
    <label htmlFor="hc-delete-name">Type {workspaceName} to confirm</label>
    <input id="hc-delete-name" ref={field} value={confirmation} onChange={event => setConfirmation(event.target.value)} readOnly={pending} autoComplete="off" aria-describedby={error ? "hc-delete-error" : undefined} />
    <div className="hc-data-actions">
      <Button type="submit" variant="danger" size="small" disabled={confirmation !== workspaceName || pending}>
        {pending ? "Requesting deletion…" : "Confirm deletion request"}
      </Button>
      <Button type="button" variant="secondary" size="small" disabled={pending} onClick={onClose}>Cancel</Button>
    </div>
    {error && <p className="hc-notice" id="hc-delete-error" role="alert">{error}</p>}
  </form>;
}

export function WorkspaceDataPanel({ prefix, workspace, access, onDeleted }: {
  prefix: string; workspace: WorkspaceMembership; access: Access; onDeleted: (receipt: WorkspaceDeletion) => void;
}) {
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const owner = workspace.role === "owner";
  return <details className="hc-data" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Workspace data</summary>
    {open && <>
      <WorkspaceExport prefix={prefix} workspaceId={workspace.id} access={access} owner={owner} />
      {owner && <div className="hc-data-deletion">
        {deleting ? <WorkspaceDeletionForm prefix={prefix} workspaceName={workspace.name} access={access} onDeleted={onDeleted} onClose={() => {
          setDeleting(false);
          requestAnimationFrame(() => trigger.current?.focus());
        }} /> : <Button ref={trigger} type="button" variant="secondary" size="small" onClick={() => setDeleting(true)}>Request workspace deletion</Button>}
      </div>}
    </>}
  </details>;
}
