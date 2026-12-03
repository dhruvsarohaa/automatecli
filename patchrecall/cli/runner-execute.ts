import { randomUUID } from "node:crypto";
import { mkdir, open, readFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { claimFileLock } from "../server/store-lock";
import { runnerControlEvent, type RunnerBinding, type RunnerControlEvent, type RunnerLeaseDelivery, type RunnerResultEvent } from "../server/protocol/runner";
import { RunnerClient, RunnerRequestError } from "./runner-client";
import { authorizeRunnerTask, localPath, readLocalRunnerJson, runnerAttemptDirectory, type RunnerPolicy } from "./runner-policy";
import { executeRunnerWorkflow } from "./runner-workflow";
import { RunnerModelUnavailable } from "./runner-model";
import type { RunnerFailureOutcome } from "../server/protocol/schemas";
import { redact } from "../server/process";
import { preparedResultSchema, PREPARED_RESULT_MAX_BYTES, sendPreparedResult } from "./runner-result";

type LocalDelivery = RunnerLeaseDelivery & { reportsOutcomes?: true };

async function persist(file: string, item: unknown) {
  const handle = await open(file, "wx", 0o600);
  try { await handle.writeFile(JSON.stringify(item)); await handle.sync(); }
  finally { await handle.close(); }
}

export async function runStagedLease(client: RunnerClient, binding: RunnerBinding, credential: string, policy: RunnerPolicy,
  directory: string, delivery: LocalDelivery, stopped: AbortSignal) {
  const { job, lease } = delivery;
  const leaseIdentity = { jobId: delivery.jobId, attemptId: delivery.attemptId, leaseId: lease.id, fence: lease.fencingToken };
  // Bind the reservation to the attempt, even when a restarted client gets the same lease again.
  const work = runnerAttemptDirectory(directory, delivery.jobId, delivery.attemptId);
  const terminalFile = path.join(work, "terminal.json");
  const preparedFile = path.join(work, "prepared-result.json");
  const approvedSource = job.policy.sourceSharing === "approved-source";
  const cancel = new AbortController(), stopRenewal = new AbortController();
  const signal = AbortSignal.any([stopped, cancel.signal]);
  let expires = Math.min(Date.parse(job.deadlineAt), Date.parse(lease.expiresAt));
  let timer: ReturnType<typeof setTimeout>;
  const arm = () => {
    clearTimeout(timer);
    if (expires <= Date.now()) cancel.abort();
    else timer = setTimeout(() => cancel.abort(), expires - Date.now());
  };
  const live = () => { if (Date.now() >= expires) cancel.abort(); signal.throwIfAborted(); };
  async function send(event: RunnerControlEvent | RunnerResultEvent) {
    for (let retry = 0;; retry++) {
      live();
      try {
        if (event.type === "artifacts-committed" || event.type === "evidence-recorded") return await client.reportLeaseResult(binding, credential, leaseIdentity, event, signal);
        return await client.reportLeaseEvent(binding, credential, leaseIdentity, event, signal);
      }
      catch (error) {
        if (retry >= 2 || !(error instanceof RunnerRequestError) || !error.retryable) throw error;
        await sleep(200 * (retry + 1), undefined, { signal });
      }
    }
  }
  async function completeSharedResult(prepared: Parameters<typeof sendPreparedResult>[0]) {
    const event = await sendPreparedResult(prepared, job, leaseIdentity, client, binding, credential, send, signal);
    await persist(terminalFile, { leaseId: lease.id, fence: lease.fencingToken, event });
    await send(event);
  }
  arm();
  const renewals = (async () => {
    const renewing = AbortSignal.any([signal, stopRenewal.signal]);
    try {
      while (!renewing.aborted) {
        const seconds = Math.min(delivery.heartbeatSeconds * 1_000, Math.floor((expires - Date.now()) / 2));
        await sleep(Math.max(0, seconds), undefined, { signal: renewing });
        live();
        const next = await client.renewLease(binding, credential, leaseIdentity, renewing);
        expires = Math.min(Date.parse(job.deadlineAt), Date.parse(next.lease.expiresAt));
        arm();
      }
    } catch (error) { if (!renewing.aborted) cancel.abort(error); }
  })();
  const eventHeader = (sequence: number) => ({ scope: job.scope, occurredAt: new Date().toISOString(), sequence, dedupId: randomUUID() });
  try {
    live();
    // Only locally staged, matching task commitments are executable here.
    let reserved = true;
    await mkdir(work, { mode: 0o700 }).catch(error => { if (error.code !== "EEXIST") throw error; reserved = false; });
    await localPath(work, "directory");
    if (!reserved) {
      // A terminal receipt can be replayed. An interrupted producer is never
      // restarted by guessing which commands already ran.
      const terminal = await localPath(terminalFile, "file").then(file => readFile(file, "utf8")).catch(() => undefined);
      if (!terminal && approvedSource && delivery.lastSequence >= 1) {
        const prepared = await readLocalRunnerJson(preparedFile, preparedResultSchema, PREPARED_RESULT_MAX_BYTES)
          .catch(() => { throw new Error("A previous local attempt needs reconciliation."); });
        await authorizeRunnerTask(directory, binding, policy, delivery);
        await completeSharedResult(prepared);
        return { state: "result-replayed" as const, jobId: delivery.jobId, attemptId: delivery.attemptId, runId: job.scope.runId, candidateSha: prepared.evidence.candidate.sha };
      }
      if (!terminal) throw new Error("A previous local attempt needs reconciliation.");
      const saved = JSON.parse(terminal);
      if (saved.leaseId !== lease.id || saved.fence !== lease.fencingToken) throw new Error("The local receipt belongs to a different lease.");
      const event = runnerControlEvent.parse(saved.event);
      if (event.type !== "completed" && event.type !== "failed") throw new Error("The local receipt is not terminal.");
      if (event.runnerOutcome && !delivery.reportsOutcomes) throw new Error("Replaying this receipt requires a service that supports runner outcomes.");
      await send(event);
      return { state: "receipt-replayed" as const, jobId: delivery.jobId };
    }
    if (delivery.lastSequence !== 0) throw new Error("A remote attempt already began before local reservation.");

    // A lease outside the staged authorization is settled as a generic failure.
    // Do not transmit the selected paths, task, checks, or diagnostic text.
    let task;
    try { task = await authorizeRunnerTask(directory, binding, policy, delivery); }
    catch {
      const event = { ...eventHeader(1), type: "failed", reason: "execution-failed" } as const;
      await persist(terminalFile, { leaseId: lease.id, fence: lease.fencingToken, event });
      await send(event);
      return { state: "policy-refused" as const, jobId: delivery.jobId };
    }
    const started = { ...eventHeader(1), type: "started" } as const;
    await persist(path.join(work, "started.json"), { leaseId: lease.id, fence: lease.fencingToken, event: started });
    await send(started);
    live();
    let execution: Awaited<ReturnType<typeof executeRunnerWorkflow>> | undefined;
    let failureOutcome: RunnerFailureOutcome | undefined;
    try { execution = await executeRunnerWorkflow(task, delivery, work, signal); }
    catch (error) {
      live();
      if (error instanceof RunnerModelUnavailable) failureOutcome = "model-unavailable";
      await persist(path.join(work, "failure.json"), { message: redact(error instanceof Error ? error.message : "Local workflow failed.").slice(0, 4_096) });
    }
    live();
    const { prepared, ...result } = execution ?? {};
    if (execution) await persist(path.join(work, "result.json"), result);
    if (prepared) {
      await persist(preparedFile, prepared);
      await completeSharedResult(prepared);
      return { state: "candidate-shared" as const, jobId: delivery.jobId, attemptId: delivery.attemptId, runId: job.scope.runId,
        evidenceDirectory: execution?.evidenceDirectory, candidateSha: prepared.evidence.candidate.sha };
    }
    const runnerOutcome = approvedSource ? undefined : execution?.runnerOutcome ?? failureOutcome;
    const event: RunnerControlEvent = !approvedSource && execution && execution.outcome !== "needs-attention"
      ? { ...eventHeader(2), type: "completed", ...(delivery.reportsOutcomes ? { runnerOutcome: execution.outcome === "candidate-ready" ? "awaiting-local-approval" : "no-change" } : {}) }
      : { ...eventHeader(2), type: "failed", reason: "execution-failed", ...(delivery.reportsOutcomes && runnerOutcome ? { runnerOutcome } : {}) };
    await persist(terminalFile, { leaseId: lease.id, fence: lease.fencingToken, event });
    await send(event);
    return { state: execution?.outcome ?? "local-failure", jobId: delivery.jobId, attemptId: delivery.attemptId, runId: job.scope.runId,
      ...(runnerOutcome ? { runnerOutcome } : {}),
      ...(execution ? { evidenceDirectory: execution.evidenceDirectory, candidateSha: execution.candidateSha } : {}) };
  } finally {
    stopRenewal.abort();
    clearTimeout(timer!);
    await renewals;
  }
}

export async function startRunnerExecution(client: RunnerClient, binding: RunnerBinding, credential: string, policy: RunnerPolicy,
  directory: string, signal: AbortSignal, once: boolean, onResult: (result: { state: string; jobId?: string }) => void, selection: true | "approved-source" = true) {
  const unlock = await claimFileLock(path.join(directory, "executor.lock"), 500, false);
  try {
    let backoff = 1_000;
    while (!signal.aborted) {
      let delivery: LocalDelivery | null;
      try { delivery = await client.pullLease(binding, credential, signal, selection); }
      catch (error) {
        if (signal.aborted) break;
        if (once || !(error instanceof RunnerRequestError) || !error.retryable) throw error;
        onResult({ state: "disconnected" });
        await sleep(backoff, undefined, { signal }).catch(error => { if (!signal.aborted) throw error; });
        backoff = Math.min(backoff * 2, 30_000);
        continue;
      }
      backoff = 1_000;
      if (delivery) onResult(await runStagedLease(client, binding, credential, policy, directory, delivery, signal));
      if (once) { if (!delivery) onResult({ state: "idle" }); return; }
      await sleep(1_000, undefined, { signal }).catch(error => { if (!signal.aborted) throw error; });
    }
  } finally { await unlock(); }
}
