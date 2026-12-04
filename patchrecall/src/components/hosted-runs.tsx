"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { PublicationPanel } from "@/components/hosted-publication";
import { ProjectSecrets } from "@/components/hosted-secrets";
import { QueryStatus, Time, saveHostedBlob } from "@/components/hosted-ui";
import { UsageSummary } from "@/components/hosted-workspace-data";
import { useHostedQuery } from "../hosted-console/hooks";
import { hostedFetch, type Access } from "../hosted-console/http";
import type { HostedProject, HostedRun } from "../../server/persistence/postgres/types";
import type { HostedJob, StagedRunPreview } from "../../server/persistence/postgres/scheduling-types";

const localTask = /^local-task-v1:[a-f0-9]{64}$/;

function taskTitle(run: HostedRun) { return localTask.test(run.task) ? "Private local repair" : run.task; }

const jobStates = {
  queued: "Queued", leased: "Starting", running: "Running", cancel_requested: "Cancelling", reconciliation_required: "Needs attention",
  completed: "Completed", failed: "Task failed", cancelled: "Cancelled",
};
const runnerOutcomes = { "awaiting-local-approval": "Awaiting local approval", "no-change": "No change proposed", "model-busy": "Model busy", "model-unavailable": "Model unavailable" };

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
        {canPublish && run.status === "draft" && localTask.test(run.task) && <StagedRunQueue run={run} prefix={prefix} access={access} onRefresh={onRefresh} onQueued={() => setRefreshed(value => value + 1)} />}
        {!canPublish && run.status === "draft" && localTask.test(run.task) && <p className="hc-hint">Queueing a run needs the member or owner role. Your access is read-only.</p>}</>}
  </section>;
}

export function ProjectRuns({ project, prefix, access, canPublish, owner }: { project: HostedProject; prefix: string; access: Access; canPublish: boolean; owner: boolean }) {
  const [refreshed, setRefreshed] = useState(0);
  const runs = useHostedQuery<HostedRun[]>(`${prefix}/runs?projectId=${project.id}`, { ...access, revision: access.revision + refreshed });
  const [selectedRun, setSelectedRun] = useState<string>();
  const run = runs.state === "ready" ? runs.data.find(value => value.id === selectedRun) ?? runs.data.at(-1) : undefined;
  return <section className="hc-run-pane" aria-labelledby="hc-run-title">
    <header className="hc-section-title"><h2 id="hc-run-title">Runs</h2><p>{project.name}</p></header>
    <ProjectSecrets project={project} prefix={prefix} access={access} canWrite={canPublish} />
    {runs.state !== "ready" ? <QueryStatus query={runs} loading="Loading project runs…" />
      : runs.data.length ? <ul className="hc-rows">{runs.data.toReversed().map(item => <li key={item.id}>
        <button className="hc-choice" type="button" aria-pressed={run?.id === item.id} aria-controls={run?.id === item.id ? "hc-selected-run" : undefined} onClick={() => setSelectedRun(item.id)}>
          <span>{taskTitle(item)}{localTask.test(item.task) && <span className="hc-run-ref hc-mono">Run {item.id.slice(0, 8)}</span>}</span>
          <Time value={item.createdAt} />
        </button>
        {run?.id === item.id && <RunDetails run={run} prefix={prefix} access={access} canPublish={canPublish} onRefresh={() => setRefreshed(value => value + 1)} />}
      </li>)}</ul> : <div className="hc-empty">
        <p className="hc-notice">No runs in this project yet.</p>
        <p className="hc-hint">A run appears here after a paired runner stages a repair for this project. {owner ? "Pair a device under Runner devices, then stage the repair on that device." : "Ask a workspace owner to pair a device."}</p>
      </div>}
  </section>;
}
