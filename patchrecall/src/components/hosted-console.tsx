"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { PublicationPanel } from "@/components/hosted-publication";
import type { HostedProject, HostedRun, HostedRunnerDevice, HostedRunnerPairing, WorkspaceDeletion, WorkspaceDirectory, WorkspaceMembership, WorkspaceUsage } from "../../server/persistence/postgres/types";
import type { HostedJob, StagedRunPreview } from "../../server/persistence/postgres/scheduling-types";

const directoryPath = "/hosted/v1/workspaces";
const localTask = /^local-task-v1:[a-f0-9]{64}$/;
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const roles = { owner: "Owner", member: "Member", viewer: "Viewer" };
type Query<T> = { state: "loading" } | { state: "ready"; data: T } | { state: "error"; message: string };
type Access = { token: string; revision: number; onExpired: () => void; onForbidden?: () => void };

function hostedFetch(path: string, token: string, signal: AbortSignal, body?: object, timeoutMs = 12_000) {
  return fetch(path, {
    headers: { Accept: "application/json", Authorization: `Bearer ${token}`, ...(body && { "Content-Type": "application/json" }) },
    ...(body && { method: "POST", body: JSON.stringify(body) }),
    cache: "no-store", credentials: "omit", redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
  });
}

function useHostedQuery<T>(path: string, { token, revision, onExpired, onForbidden }: Access) {
  const request = useMemo(() => ({ path, token, revision, onExpired, onForbidden }), [path, token, revision, onExpired, onForbidden]);
  const [settled, setSettled] = useState<{ request: typeof request; result: Query<T> }>();

  useEffect(() => {
    const controller = new AbortController();
    const finish = (result: Query<T>) => { if (!controller.signal.aborted) setSettled({ request, result }); };
    async function read() {
      try {
        const response = await hostedFetch(request.path, request.token, controller.signal);
        if (controller.signal.aborted) return;
        if (response.ok) {
          finish({ state: "ready", data: await response.json() as T });
          return;
        }
        const { error } = await response.json().catch(() => ({}));
        if (controller.signal.aborted) return;
        if (response.status === 401) request.onExpired();
        if (response.status === 403 && error === "access_denied") request.onForbidden?.();
        const message = response.status === 403 ? "Your access to this view has changed."
          : error === "runner_enrollment_not_enabled" ? "Device enrollment is unavailable for this service."
          : error === "execution_configuration_required" ? "This draft is waiting for an approved execution configuration from its runner."
          : error === "invalid_input" ? "This listing exceeds the service limit."
          : "The service could not load this view. Refresh to try again.";
        finish({ state: "error", message });
      } catch {
        finish({ state: "error", message: "The service could not load this view. Refresh to try again." });
      }
    }
    void read();
    return () => controller.abort();
  }, [request]);

  return settled?.request === request ? settled.result : { state: "loading" } as const;
}

function Time({ value }: { value: string }) {
  return <time className="hc-mono" dateTime={value}>{dateFormat.format(new Date(value))}</time>;
}

function QueryStatus({ query, loading }: { query: Exclude<Query<unknown>, { state: "ready" }>; loading: string }) {
  return query.state === "loading" ? <p className="hc-notice" role="status">{loading}</p>
    : <p className="hc-notice" role="alert">{query.message}</p>;
}

function taskTitle(run: HostedRun) { return localTask.test(run.task) ? "Private local repair" : run.task; }

const jobStates = {
  queued: "Queued", leased: "Starting", running: "Running", cancel_requested: "Cancelling", reconciliation_required: "Needs attention",
  completed: "Completed", failed: "Task failed", cancelled: "Cancelled",
};
const runnerOutcomes = { "awaiting-local-approval": "Awaiting local approval", "no-change": "No change proposed", "model-busy": "Model busy", "model-unavailable": "Model unavailable" };
const deviceStates = { pending: "Pairing pending", online: "Online", offline: "Offline", expired: "Expired", revoked: "Revoked" };

function saveHostedBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  try { anchor.click(); }
  finally { anchor.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 1_000); }
}

function JobSupport({ jobId, prefix, access }: { jobId: string; prefix: string; access: Access }) {
  const request = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  useLayoutEffect(() => () => request.current?.abort(), []);

  async function download() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setMessage(undefined);
    try {
      const response = await hostedFetch(`${prefix}/jobs/${jobId}/support`, access.token, controller.signal);
      if (controller.signal.aborted) return;
      if (response.status === 401) { access.onExpired(); return; }
      if (response.status === 403) { access.onForbidden?.(); return; }
      if (!response.ok || !response.headers.get("content-type")?.startsWith("application/json")) throw new Error("Support download failed.");
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      saveHostedBlob(blob, `automatecli-support-${jobId}.json`);
      setMessage({ text: "Download started." });
    } catch {
      if (!controller.signal.aborted) setMessage({ text: "Support details could not be downloaded. Try again.", error: true });
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  return <div className="hc-support">
    <Button size="small" variant="secondary" aria-disabled={pending} onClick={() => void download()}>
      {pending ? "Preparing download…" : "Download support details"}
    </Button>
    {message && <span role={message.error ? "alert" : "status"}>{message.text}</span>}
  </div>;
}

function JobReceipt({ job, prefix, access, canPublish }: { job: HostedJob; prefix: string; access: Access; canPublish: boolean }) {
  const label = job.runnerOutcome ? runnerOutcomes[job.runnerOutcome] : jobStates[job.queueStatus];
  const verified = job.queueStatus === "completed" && job.verification.status === "verified";
  const tone = job.queueStatus === "failed" || job.queueStatus === "reconciliation_required" || job.runnerOutcome === "awaiting-local-approval" ? "attention" : "neutral";
  return <li className="hc-receipt">
    <div className="hc-receipt-title"><span className="hc-pill" data-tone={tone}>{label}</span>
      {verified && <span className="hc-pill" data-tone="success">Runner evidence verified</span>}</div>
    <div className="hc-receipt-meta"><span>{job.runnerOutcome ? "Last reported by runner" : "Local runner"}</span><Time value={job.updatedAt} /></div>
    <JobSupport key={`support-${access.revision}`} jobId={job.id} prefix={prefix} access={access} />
    {verified && <PublicationPanel key={access.revision} job={job} canPublish={canPublish} request={(route, signal, body) => hostedFetch(`${prefix}/${route}`, access.token, signal, body)} onExpired={access.onExpired} onForbidden={access.onForbidden} />}
  </li>;
}

function StagedRunQueue({ run, prefix, access, onQueued, onRefresh }: { run: HostedRun; prefix: string; access: Access; onQueued: () => void; onRefresh: () => void }) {
  const [review, setReview] = useState(false);
  return review ? <StagedRunReview run={run} prefix={prefix} access={access} onQueued={onQueued} onRefresh={onRefresh} onClose={() => setReview(false)} />
    : <Button size="small" variant="secondary" onClick={() => setReview(true)}>Review runner configuration</Button>;
}

function StagedRunReview({ run, prefix, access, onQueued, onRefresh, onClose }: { run: HostedRun; prefix: string; access: Access; onQueued: () => void; onRefresh: () => void; onClose: () => void }) {
  const preview = useHostedQuery<StagedRunPreview>(`${prefix}/runs/${run.id}/runner-preview`, access);
  const pending = useRef<AbortController | null>(null);
  const [status, setStatus] = useState<"ready" | "pending" | "refresh">("ready");
  const [message, setMessage] = useState("");
  useEffect(() => () => pending.current?.abort(), []);
  async function queue(details: StagedRunPreview) {
    if (pending.current || status !== "ready") return;
    const controller = new AbortController();
    pending.current = controller;
    setStatus("pending");
    try {
      const response = await hostedFetch(`${prefix}/jobs`, access.token, controller.signal, {
        runId: run.id, expectedRunRevision: run.revision, idempotencyKey: `browser-${run.id}`, executionMode: "local",
        expectedTemplateRevision: details.templateRevision,
      });
      if (controller.signal.aborted) return;
      if (response.ok) { onQueued(); return; }
      const error = (await response.json().catch(() => null))?.error;
      if (controller.signal.aborted) return;
      if (response.status === 401) access.onExpired();
      if (response.status === 403 && error === "access_denied") access.onForbidden?.();
      setMessage(response.status === 409 ? "The draft or execution configuration changed, or the run is already queued. Refresh the run." : "The run could not be queued. Refresh its execution history.");
      setStatus("refresh");
    } catch {
      if (!controller.signal.aborted) {
        setMessage("Queueing could not be confirmed. Refresh the run to check its status.");
        setStatus("refresh");
      }
    } finally { pending.current = null; }
  }
  return <section className="hc-publish hc-publish-preview" aria-label="Local runner configuration">
    {preview.state !== "ready" ? <QueryStatus query={preview} loading="Loading runner configuration…" /> : <>
      {status !== "refresh" && <dl>
        <dt>Execution</dt><dd>Paired local device</dd>
        <dt>Device ID</dt><dd><code>{preview.data.runnerId}</code></dd>
        <dt>Source alias</dt><dd><code>{preview.data.alias}</code></dd>
        <dt>Staged base</dt><dd><code>{preview.data.baseSha}</code></dd>
        <dt>Model</dt><dd><code>{preview.data.model}</code> via loopback Ollama</dd>
        <dt>Sharing</dt><dd>{preview.data.sharing === "metadata-only" ? "Metadata only" : "Approved candidate evidence"}</dd>
        <dt>Runtime limit</dt><dd>{preview.data.deadlineSeconds} seconds</dd>
        <dt>Platform charge</dt><dd>USD 0.00</dd>
      </dl>}
      {status !== "refresh" && <UsageSummary prefix={prefix} access={access} review />}
      {status === "refresh" ? <Button size="small" onClick={onRefresh}>Refresh run</Button>
        : <Button size="small" disabled={status === "pending"} onClick={() => void queue(preview.data)}>{status === "pending" ? "Queueing…" : "Queue on this runner"}</Button>}
      {message && <p role="alert">{message}</p>}
    </>}
    <Button size="small" variant="ghost" disabled={status === "pending"} onClick={onClose}>Close review</Button>
  </section>;
}

function RunDetails({ run, prefix, access, canPublish, onRefresh }: { run: HostedRun; prefix: string; access: Access; canPublish: boolean; onRefresh: () => void }) {
  const [refreshed, setRefreshed] = useState(0);
  const jobs = useHostedQuery<HostedJob[]>(`${prefix}/jobs?runId=${run.id}`, { ...access, revision: access.revision + refreshed });
  return <section className="hc-detail" id="hc-selected-run" aria-labelledby="hc-execution-title">
    <h3 id="hc-execution-title">Execution</h3>
    <div className="hc-receipt-meta"><span>{run.status === "cancelled" ? "Cancelled" : "Run requested"}</span><Time value={run.createdAt} /></div>
    {jobs.state !== "ready" ? <QueryStatus query={jobs} loading="Loading execution history…" />
      : jobs.data.length ? <ul className="hc-rows">{jobs.data.toReversed().map(job => <JobReceipt key={job.id} job={job} prefix={prefix} access={access} canPublish={canPublish} />)}</ul>
      : <><p className="hc-notice">No execution has been submitted for this run.</p>
        {canPublish && run.status === "draft" && localTask.test(run.task) && <StagedRunQueue run={run} prefix={prefix} access={access} onRefresh={onRefresh} onQueued={() => setRefreshed(value => value + 1)} />}</>}
  </section>;
}

function ProjectRuns({ project, prefix, access, canPublish }: { project: HostedProject; prefix: string; access: Access; canPublish: boolean }) {
  const [refreshed, setRefreshed] = useState(0);
  const runs = useHostedQuery<HostedRun[]>(`${prefix}/runs?projectId=${project.id}`, { ...access, revision: access.revision + refreshed });
  const [selectedRun, setSelectedRun] = useState<string>();
  const run = runs.state === "ready" ? runs.data.find(value => value.id === selectedRun) ?? runs.data.at(-1) : undefined;
  return <section className="hc-run-pane" aria-labelledby="hc-run-title">
    <header className="hc-section-title"><h2 id="hc-run-title">Runs</h2><p>{project.name}</p></header>
    {runs.state !== "ready" ? <QueryStatus query={runs} loading="Loading project runs…" />
      : runs.data.length ? <ul className="hc-rows">{runs.data.toReversed().map(item => <li key={item.id}>
        <button className="hc-choice" type="button" aria-pressed={run?.id === item.id} aria-controls={run?.id === item.id ? "hc-selected-run" : undefined} onClick={() => setSelectedRun(item.id)}>
          <span>{taskTitle(item)}{localTask.test(item.task) && <span className="hc-run-ref hc-mono">Run {item.id.slice(0, 8)}</span>}</span>
          <Time value={item.createdAt} />
        </button>
        {run?.id === item.id && <RunDetails run={run} prefix={prefix} access={access} canPublish={canPublish} onRefresh={() => setRefreshed(value => value + 1)} />}
      </li>)}</ul> : <p className="hc-notice">No runs in this project yet.</p>}
  </section>;
}

function PairDevice({ prefix, access, onPaired, onClose }: { prefix: string; access: Access; onPaired: () => void; onClose: () => void }) {
  const pending = useRef<AbortController | null>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const codeField = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<Query<HostedRunnerPairing> | null>(null);
  const codeReady = state?.state === "ready";
  useEffect(() => {
    if (codeReady) codeField.current?.focus();
    else nameField.current?.focus();
  }, [codeReady]);
  useEffect(() => () => { pending.current?.abort(); }, []);

  async function pair(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const label = String(new FormData(event.currentTarget).get("label") ?? "").trim();
    if (!label) { setState({ state: "error", message: "Enter a device name." }); return; }
    const controller = new AbortController();
    pending.current = controller;
    setState({ state: "loading" });
    const finish = (result: Query<HostedRunnerPairing>) => { if (!controller.signal.aborted) setState(result); };
    try {
      const reply = await hostedFetch(`${prefix}/runner-pairings`, access.token, controller.signal, { label });
      const body = await reply.json();
      if (controller.signal.aborted) return;
      if (reply.ok) {
        finish({ state: "ready", data: body });
        onPaired();
      } else {
        if (reply.status === 401) access.onExpired();
        if (reply.status === 403 && body.error === "access_denied") access.onForbidden?.();
        const message = reply.status === 429 ? "This workspace has reached its device enrollment limit."
          : reply.status === 400 ? "Use a shorter device name without control characters."
          : "The service could not issue a pairing code.";
        finish({ state: "error", message });
      }
    } catch {
      finish({ state: "error", message: "The service did not confirm a pairing code. Refresh the device list before trying again." });
    } finally { pending.current = null; }
  }

  if (state?.state === "ready") return <div className="hc-pair" aria-labelledby="hc-pair-title">
    <h3 id="hc-pair-title">Pairing code</h3>
    <input ref={codeField} aria-labelledby="hc-pair-title" className="hc-mono" value={state.data.pairingCode} readOnly autoComplete="off" onFocus={event => event.currentTarget.select()} />
    <p>Expires <Time value={state.data.expiresAt} />.</p>
    <p>On your runner, run this command from the launcher directory.</p>
    <code className="hc-pair-command">node runner-launcher.mjs run register --origin {window.location.origin}</code>
    <p>Enter the pairing code, then confirm this workspace ID.</p>
    <label htmlFor="hc-pair-workspace">Workspace ID</label>
    <textarea id="hc-pair-workspace" className="hc-mono hc-pair-identity" rows={2} value={state.data.workspaceId} readOnly onFocus={event => event.currentTarget.select()} />
    <Button size="small" variant="secondary" onClick={onClose}>Done</Button>
  </div>;

  return <form className="hc-pair" method="post" onSubmit={pair}>
    <label htmlFor="hc-device-name">Device name</label>
    <input ref={nameField} id="hc-device-name" name="label" autoComplete="off" maxLength={120} required />
    {state?.state === "error" && <p className="hc-notice" role="alert">{state.message}</p>}
    <div className="hc-pair-actions">
      <Button size="small" type="submit" disabled={state?.state === "loading"}>{state?.state === "loading" ? "Issuing code…" : "Get pairing code"}</Button>
      <Button size="small" type="button" variant="ghost" onClick={onClose} disabled={state?.state === "loading"}>Cancel</Button>
    </div>
  </form>;
}

function RunnerDevices({ prefix, access }: { prefix: string; access: Access }) {
  const [pairing, setPairing] = useState(false);
  const [deviceRevision, setDeviceRevision] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const pairButton = useRef<HTMLButtonElement>(null);
  // Device enrollment needs owner authority. A device-only denial can occur after a role change.
  const devices = useHostedQuery<HostedRunnerDevice[]>(`${prefix}/runner-devices`, { ...access, revision: access.revision + deviceRevision, onForbidden: undefined });
  return <aside className="hc-device-pane" aria-labelledby="hc-device-title">
    <header className="hc-section-title"><h2 id="hc-device-title" ref={heading} tabIndex={-1}>Runner devices</h2></header>
    {pairing ? <PairDevice prefix={prefix} access={access} onPaired={() => setDeviceRevision(value => value + 1)} onClose={() => {
      setPairing(false);
      requestAnimationFrame(() => (pairButton.current ?? heading.current)?.focus());
    }} /> : devices.state === "ready" && <Button ref={pairButton} className="hc-device-pair" size="small" variant="secondary" onClick={() => setPairing(true)}>Pair a device</Button>}
    {devices.state !== "ready" ? <QueryStatus query={devices} loading="Loading runner devices…" />
      : devices.data.length ? <ul className="hc-rows">{devices.data.map(device => <li className="hc-device" key={device.id}>
        <h3>{device.label}</h3>
        <span className="hc-pill" data-tone={device.connection === "online" ? "success" : device.connection === "offline" ? "attention" : "neutral"}>
          {deviceStates[device.connection]}
        </span>
        {device.lastSeenAt && <p>Last seen <Time value={device.lastSeenAt} /></p>}
      </li>)}</ul> : <p className="hc-notice">No devices paired yet.</p>}
  </aside>;
}

function usdMicrounits(value: string) {
  const digits = value.padStart(7, "0");
  const whole = BigInt(digits.slice(0, -6)).toLocaleString("en-US");
  const fraction = digits.slice(-6).replace(/0+$/, "").padEnd(2, "0");
  return `USD ${whole}.${fraction}`;
}

function UsageSummary({ prefix, access, review = false }: { prefix: string; access: Access; review?: boolean }) {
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

function WorkspaceUsagePanel({ prefix, access }: { prefix: string; access: Access }) {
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
    <p>Requesting deletion immediately removes access for all workspace members and paired runners. Data purge remains pending.</p>
    <label htmlFor="hc-delete-name">Type {workspaceName} to confirm</label>
    <input id="hc-delete-name" ref={field} value={confirmation} onChange={event => setConfirmation(event.target.value)} readOnly={pending} autoComplete="off" />
    <div className="hc-data-actions">
      <Button type="submit" variant="danger" size="small" disabled={confirmation !== workspaceName || pending}>
        {pending ? "Requesting deletion…" : "Confirm deletion request"}
      </Button>
      <Button type="button" variant="secondary" size="small" disabled={pending} onClick={onClose}>Cancel</Button>
    </div>
    {error && <p className="hc-notice" role="alert">{error}</p>}
  </form>;
}

function WorkspaceDataPanel({ prefix, workspace, access, onDeleted }: {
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

function NewProjectForm({ prefix, access, onCreated, onClose }: { prefix: string; access: Access; onCreated: (project: HostedProject) => void; onClose: () => void }) {
  const [state, setState] = useState<{ state: "loading" } | { state: "error"; message: string }>();
  const pending = useRef<AbortController | null>(null);
  const nameField = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => { nameField.current?.focus(); }, []);
  useEffect(() => () => { pending.current?.abort(); }, []);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const form = new FormData(event.currentTarget);
    const name = String(form.get("name") ?? "").trim(), description = String(form.get("description") ?? "").trim();
    if (!name) { setState({ state: "error", message: "Enter a project name." }); return; }
    const controller = new AbortController();
    pending.current = controller;
    setState({ state: "loading" });
    try {
      const reply = await hostedFetch(`${prefix}/projects`, access.token, controller.signal, { name, ...(description && { description }) });
      const body = await reply.json().catch(() => ({}));
      if (controller.signal.aborted) return;
      if (reply.ok) { setState(undefined); onCreated(body as HostedProject); return; }
      if (reply.status === 401) access.onExpired();
      if (reply.status === 403 && body.error === "access_denied") access.onForbidden?.();
      setState({ state: "error", message: reply.status === 400 ? "Use a shorter name (160 characters) and description (2,000 characters)."
        : reply.status === 403 ? "Only workspace owners and members can create projects." : "The service could not create the project." });
    } catch {
      if (!controller.signal.aborted) setState({ state: "error", message: "The service did not confirm the project. Refresh before trying again." });
    } finally { pending.current = null; }
  }

  return <form className="hc-pair" method="post" onSubmit={create}>
    <label htmlFor="hc-project-name">Project name</label>
    <input ref={nameField} id="hc-project-name" name="name" autoComplete="off" maxLength={160} required />
    <label htmlFor="hc-project-description">Description (optional)</label>
    <input id="hc-project-description" name="description" autoComplete="off" maxLength={2000} />
    {state?.state === "error" && <p className="hc-notice" role="alert">{state.message}</p>}
    <div className="hc-pair-actions">
      <Button size="small" type="submit" disabled={state?.state === "loading"}>{state?.state === "loading" ? "Creating…" : "Create project"}</Button>
      <Button size="small" type="button" variant="ghost" onClick={onClose} disabled={state?.state === "loading"}>Cancel</Button>
    </div>
  </form>;
}

function WorkspaceView({ workspace, access, onDeleted }: {
  workspace: WorkspaceMembership; access: Access; onDeleted: (receipt: WorkspaceDeletion) => void;
}) {
  const prefix = `${directoryPath}/${workspace.id}`;
  const [projectRevision, setProjectRevision] = useState(0);
  const [creating, setCreating] = useState(false);
  const projects = useHostedQuery<HostedProject[]>(`${prefix}/projects`, { ...access, revision: access.revision + projectRevision });
  const [projectId, setProjectId] = useState<string>();
  const project = projects.state === "ready" ? projects.data.find(value => value.id === projectId) ?? projects.data[0] : undefined;
  return <>
    <header className="hc-workspace-title"><p>{roles[workspace.role]}</p><h1>{workspace.name}</h1></header>
    {workspace.role !== "viewer" && <WorkspaceUsagePanel prefix={prefix} access={access} />}
    <WorkspaceDataPanel prefix={prefix} workspace={workspace} access={access} onDeleted={onDeleted} />
    <div className="hc-workspace" data-owner={workspace.role === "owner"}>
      <nav className="hc-project-pane" aria-labelledby="hc-project-title">
        <header className="hc-section-title"><h2 id="hc-project-title">Projects</h2>
          {workspace.role !== "viewer" && !creating && <Button size="small" variant="secondary" onClick={() => setCreating(true)}>New project</Button>}</header>
        {creating && <NewProjectForm prefix={prefix} access={access} onClose={() => setCreating(false)} onCreated={created => {
          setCreating(false); setProjectId(created.id); setProjectRevision(value => value + 1);
        }} />}
        {projects.state !== "ready" ? <QueryStatus query={projects} loading="Loading projects…" />
          : projects.data.length ? <ul className="hc-rows">{projects.data.map(item => <li key={item.id}>
            <button type="button" className="hc-choice" aria-pressed={project?.id === item.id} onClick={() => setProjectId(item.id)}>{item.name}</button>
          </li>)}</ul> : <p className="hc-notice">No projects in this workspace yet.</p>}
      </nav>
      {project && <ProjectRuns key={project.id} project={project} prefix={prefix} access={access} canPublish={workspace.role !== "viewer"} />}
      {workspace.role === "owner" && <RunnerDevices prefix={prefix} access={access} />}
    </div>
  </>;
}

function WorkspaceSession({ token, onExpired, onDisconnect, disconnectLabel = "Disconnect" }: { token: string; onExpired: () => void; onDisconnect: () => void; disconnectLabel?: string }) {
  const [revision, setRevision] = useState(0);
  const [pages, setPages] = useState<(string | null)[]>([null]);
  const [selected, setSelected] = useState<string>();
  const [changed, setChanged] = useState(false);
  const [deletion, setDeletion] = useState<{ name: string; receipt: WorkspaceDeletion }>();
  const revoked = useCallback(() => {
    setChanged(true);
    setPages([null]);
    setSelected(undefined);
    setRevision(value => value + 1);
  }, []);
  const cursor = pages.at(-1);
  const directory = useHostedQuery<WorkspaceDirectory>(cursor ? `${directoryPath}?after=${cursor}` : directoryPath,
    { token, revision, onExpired, onForbidden: onExpired });
  const workspaces = directory.state === "ready" ? directory.data.workspaces : [];
  const workspace = workspaces.find(value => value.id === selected) ?? (changed ? undefined : workspaces[0]);

  return <>
    <header className="hc-bar">
      <Brand />
      <div className="hc-session-actions">
        <label className="hc-selector">Workspace
          <select aria-label="Workspace" value={workspace?.id ?? ""} disabled={!workspaces.length} onChange={event => { setSelected(event.target.value); setChanged(false); }}>
            {!workspace && <option value="" disabled>{workspaces.length ? "Select workspace" : "No workspace selected"}</option>}
            {workspaces.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        <Button variant="secondary" onClick={() => setRevision(value => value + 1)}>Refresh</Button>
        <Button variant="ghost" onClick={onDisconnect}>{disconnectLabel}</Button>
      </div>
    </header>
    <main className="hc-content">
      {deletion && <p className="hc-notice hc-deletion-receipt" role="status">
        Deletion requested for {deletion.name}. {deletion.receipt.status === "local_purge_complete" ? "Local purge complete." : "Purge pending."} <Time value={deletion.receipt.requestedAt} />
      </p>}
      {changed && <p className="hc-notice hc-access-notice" role="alert">Workspace access changed. Select an available workspace.</p>}
      {directory.state !== "ready" ? <QueryStatus query={directory} loading="Loading your workspaces…" /> : <>
        {(pages.length > 1 || directory.data.nextCursor) && <nav className="hc-page-controls" aria-label="Workspace pages">
          <Button size="small" variant="secondary" disabled={pages.length <= 1} onClick={() => { setPages(value => value.slice(0, -1)); setSelected(undefined); }}>Previous workspaces</Button>
          <Button size="small" variant="secondary" disabled={!directory.data.nextCursor} onClick={() => { setPages(value => [...value, directory.data.nextCursor]); setSelected(undefined); }}>More workspaces</Button>
        </nav>}
        {!workspaces.length && <p className="hc-notice">No accessible workspaces on this page.</p>}
        {workspace && <WorkspaceView key={workspace.id} workspace={workspace} access={{ token, revision, onExpired, onForbidden: revoked }} onDeleted={receipt => {
          setDeletion({ name: workspace.name, receipt });
          setSelected(undefined);
          setChanged(false);
          setPages([null]);
          setRevision(value => value + 1);
        }} />}
      </>}
    </main>
  </>;
}

function Brand() { return <div className="hc-brand"><strong>AutomateCLI</strong><span>Hosted</span></div>; }

/** With `signIn`, the console uses provider sign-in instead of an operator-issued session token. */
export type ConsoleSignIn = { initialToken?: string; message?: string; start(): void; end(token: string): void };

/** After a refused or ended session the provider would sign the same account straight back in, so this screen also
 * offers a provider sign-out (`onSignOut`). While a sign-out is under way it offers nothing to click. */
export function ConsoleSignInScreen({ message, leaving, onSignIn, onSignOut }: { message: string; leaving: boolean; onSignIn: () => void; onSignOut?: () => void }) {
  return <>
    <header className="hc-bar"><Brand /></header>
    <main className="hc-entry">
      {leaving ? <><h1>Signing out</h1><p role="status">Ending your session…</p></> : <>
        <h1>Sign in to your workspace</h1>
        <p>Use the account your workspace owner enrolled.</p>
        {message && <p className="hc-notice" role="alert">{message}</p>}
        <div className="hc-entry-actions">
          <Button onClick={onSignIn}>Sign in</Button>
          {onSignOut && <Button variant="secondary" onClick={onSignOut}>Sign out</Button>}
        </div>
      </>}
    </main>
  </>;
}

export function HostedConsole({ signIn }: { signIn?: ConsoleSignIn } = {}) {
  const [token, setToken] = useState(signIn?.initialToken ?? "");
  const [message, setMessage] = useState(signIn?.message ?? "");
  const [ended, setEnded] = useState("");
  const [leaving, setLeaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const onExpired = useCallback(() => {
    setToken("");
    if (signIn) setEnded(token);
    setMessage(signIn ? "Your session ended, or this account is not enrolled. Sign in again, or sign out to use a different account." : "Your workspace session ended. Connect with a current session token.");
  }, [signIn, token]);
  const leave = (current: string) => { setToken(""); setEnded(""); setMessage(""); setLeaving(true); signIn?.end(current); };

  function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!window.isSecureContext) { setMessage("Connect through a secure service address."); return; }
    const value = input.current?.value.trim() ?? "";
    if (!/^[A-Za-z0-9._~+/\-]+=*$/.test(value)) { setMessage("Enter a valid workspace session token."); return; }
    if (input.current) input.current.value = "";
    setMessage("");
    setToken(value);
  }

  return <div className="hc" data-lenis-prevent>
    {token ? <WorkspaceSession token={token} onExpired={onExpired} disconnectLabel={signIn ? "Sign out" : "Disconnect"}
      onDisconnect={() => { if (signIn) leave(token); else { setToken(""); setMessage(""); } }} /> : signIn ? <ConsoleSignInScreen message={message} leaving={leaving}
      onSignIn={() => signIn.start()} onSignOut={ended ? () => leave(ended) : undefined} /> : <>
      <header className="hc-bar"><Brand /></header>
      <main className="hc-entry">
        <h1>Connect to your workspace</h1>
        <p>Use a session token issued by your workspace operator.</p>
        <form className="hc-entry-form" method="post" onSubmit={connect}>
          <label htmlFor="hc-token">Session token</label>
          <input ref={input} id="hc-token" type="password" autoComplete="off" required maxLength={8192} spellCheck={false} />
          {message && <p className="hc-notice" role="alert">{message}</p>}
          <Button type="submit">Connect</Button>
        </form>
      </main>
    </>}
  </div>;
}
