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
/** Replaceable collaborators, so lease handling can be tested without a model or a repository. */
export type RunnerExecutionDeps = { authorize: typeof authorizeRunnerTask; execute: typeof executeRunnerWorkflow };
const realDeps: RunnerExecutionDeps = { authorize: authorizeRunnerTask, execute: executeRunnerWorkflow };

const leaseReasons = new Set(["cancel_requested", "lease_stale", "lease-expired"]);
/** The service cancelled the lease, or it stale or expired. The job is lost, but the runner itself is healthy. */
function leaseLoss(reason: unknown) {
  if (reason instanceof RunnerRequestError) return reason.reason !== undefined && leaseReasons.has(reason.reason);
  return reason instanceof DOMException && reason.name === "AbortError";
}

async function persist(file: string, item: unknown) {
  const handle = await open(file, "wx", 0o600);
  try { await handle.writeFile(JSON.stringify(item)); await handle.sync(); }
  finally { await handle.close(); }
}

export async function runStagedLease(client: RunnerClient, binding: RunnerBinding, credential: string, policy: RunnerPolicy,
  directory: string, delivery: LocalDelivery, stopped: AbortSignal, deps: RunnerExecutionDeps = realDeps) {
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
  // True while this invocation holds the reservation and has no durable terminal or prepared result yet.
  // Only then can a stop or restart settle the attempt as failed without losing a replayable result.
  let owned = false, startedSent = false;
  async function persistTerminal(event: RunnerControlEvent) {
    owned = false;
    await persist(terminalFile, { leaseId: lease.id, fence: lease.fencingToken, event });
  }
  async function completeSharedResult(prepared: Parameters<typeof sendPreparedResult>[0]) {
    const event = await sendPreparedResult(prepared, job, leaseIdentity, client, binding, credential, send, signal);
    await persistTerminal(event);
    await send(event);
  }
  arm();
  const renewals = (async () => {
    const renewing = AbortSignal.any([signal, stopRenewal.signal]);
    let failures = 0;
    try {
      while (!renewing.aborted) {
        const half = Math.floor((expires - Date.now()) / 2);
        // After a transient failure retry soon. The expiry timer still ends the job when the lease truly runs out.
        const wait = failures ? Math.min(1_000 * 2 ** (failures - 1), 5_000, half) : Math.min(delivery.heartbeatSeconds * 1_000, half);
        await sleep(Math.max(0, wait), undefined, { signal: renewing });
        live();
        try {
          const next = await client.renewLease(binding, credential, leaseIdentity, renewing);
          failures = 0;
          expires = Math.min(Date.parse(job.deadlineAt), Date.parse(next.lease.expiresAt));
          arm();
        } catch (error) {
          // A network blip must not throw away a long local run that still holds a live lease.
          if (renewing.aborted || !(error instanceof RunnerRequestError) || !error.retryable) throw error;
          failures++;
        }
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
      const replayable = approvedSource && delivery.lastSequence >= 1 && await localPath(preparedFile, "file").then(() => true, () => false);
      if (!terminal && !replayable) {
        // The previous process stopped or crashed before it had any result to report, and the producer cannot be resumed.
        // Settle the job as failed instead of crashing on every restart until the lease expires.
        const event = { ...eventHeader(delivery.lastSequence + 1), type: "failed", reason: "execution-failed" } as const;
        await persistTerminal(event);
        await send(event);
        return { state: "attempt-abandoned" as const, jobId: delivery.jobId, attemptId: delivery.attemptId };
      }
      if (!terminal) {
        const prepared = await readLocalRunnerJson(preparedFile, preparedResultSchema, PREPARED_RESULT_MAX_BYTES)
          .catch(() => { throw new Error("A previous local attempt needs reconciliation."); });
        await deps.authorize(directory, binding, policy, delivery);
        await completeSharedResult(prepared);
        return { state: "result-replayed" as const, jobId: delivery.jobId, attemptId: delivery.attemptId, runId: job.scope.runId, candidateSha: prepared.evidence.candidate.sha };
      }
      const saved = JSON.parse(terminal!);
      if (saved.leaseId !== lease.id || saved.fence !== lease.fencingToken) throw new Error("The local receipt belongs to a different lease.");
      const event = runnerControlEvent.parse(saved.event);
      if (event.type !== "completed" && event.type !== "failed") throw new Error("The local receipt is not terminal.");
      if (event.runnerOutcome && !delivery.reportsOutcomes) throw new Error("Replaying this receipt requires a service that supports runner outcomes.");
      await send(event);
      return { state: "receipt-replayed" as const, jobId: delivery.jobId };
    }
    owned = true;
    if (delivery.lastSequence !== 0) { owned = false; throw new Error("A remote attempt already began before local reservation."); }

    // A lease outside the staged authorization is settled as a generic failure.
    // Do not transmit the selected paths, task, checks, or diagnostic text.
    let task;
    try { task = await deps.authorize(directory, binding, policy, delivery); }
    catch {
      const event = { ...eventHeader(1), type: "failed", reason: "execution-failed" } as const;
      await persistTerminal(event);
      await send(event);
      return { state: "policy-refused" as const, jobId: delivery.jobId };
    }
    const started = { ...eventHeader(1), type: "started" } as const;
    await persist(path.join(work, "started.json"), { leaseId: lease.id, fence: lease.fencingToken, event: started });
    startedSent = true;
    await send(started);
    live();
    let execution: Awaited<ReturnType<typeof deps.execute>> | undefined;
    let failureOutcome: RunnerFailureOutcome | undefined;
    try { execution = await deps.execute(task, delivery, work, signal); }
    catch (error) {
      live();
      if (error instanceof RunnerModelUnavailable) failureOutcome = "model-unavailable";
      await persist(path.join(work, "failure.json"), { message: redact(error instanceof Error ? error.message : "Local workflow failed.").slice(0, 4_096) });
    }
    live();
    const { prepared, ...result } = execution ?? {};
    if (execution) await persist(path.join(work, "result.json"), result);
    if (prepared) {
      owned = false;
      await persist(preparedFile, prepared);
      await completeSharedResult(prepared);
      return { state: "candidate-shared" as const, jobId: delivery.jobId, attemptId: delivery.attemptId, runId: job.scope.runId,
        evidenceDirectory: execution?.evidenceDirectory, candidateSha: prepared.evidence.candidate.sha };
    }
    const runnerOutcome = approvedSource ? undefined : execution?.runnerOutcome ?? failureOutcome;
    const event: RunnerControlEvent = !approvedSource && execution && execution.outcome !== "needs-attention"
      ? { ...eventHeader(2), type: "completed", ...(delivery.reportsOutcomes ? { runnerOutcome: execution.outcome === "candidate-ready" ? "awaiting-local-approval" : "no-change" } : {}) }
      : { ...eventHeader(2), type: "failed", reason: "execution-failed", ...(delivery.reportsOutcomes && runnerOutcome ? { runnerOutcome } : {}) };
    await persistTerminal(event);
    await send(event);
    return { state: execution?.outcome ?? "local-failure", jobId: delivery.jobId, attemptId: delivery.attemptId, runId: job.scope.runId,
      ...(runnerOutcome ? { runnerOutcome } : {}),
      ...(execution ? { evidenceDirectory: execution.evidenceDirectory, candidateSha: execution.candidateSha } : {}) };
  } catch (error) {
    if (stopped.aborted) {
      // A requested stop is not an error. Tell the service this attempt will not finish so the job does not wait for the lease to expire.
      if (owned) {
        const event: RunnerControlEvent = { ...eventHeader(startedSent ? 2 : 1), type: "failed", reason: "execution-failed" };
        const reported = await persistTerminal(event).then(() => client.reportLeaseEvent(binding, credential, leaseIdentity, event, AbortSignal.timeout(5_000)), () => undefined)
          .then(() => true, () => false);
        return { state: "interrupted" as const, jobId: delivery.jobId, attemptId: delivery.attemptId, reported };
      }
      return { state: "interrupted" as const, jobId: delivery.jobId, attemptId: delivery.attemptId };
    }
    // The service cancelled or expired this lease. The runner stays up for the next job.
    if (leaseLoss(error) || cancel.signal.aborted && leaseLoss(cancel.signal.reason)) return { state: "lease-lost" as const, jobId: delivery.jobId, attemptId: delivery.attemptId };
    throw error;
  } finally {
    stopRenewal.abort();
    clearTimeout(timer!);
    await renewals;
  }
}

export async function startRunnerExecution(client: RunnerClient, binding: RunnerBinding, credential: string, policy: RunnerPolicy,
  directory: string, signal: AbortSignal, once: boolean, onResult: (result: { state: string; jobId?: string }) => void, selection: true | "approved-source" = true,
  deps: RunnerExecutionDeps = realDeps) {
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
      if (delivery) {
        try { onResult(await runStagedLease(client, binding, credential, policy, directory, delivery, signal, deps)); }
        catch (error) {
          // The result is durable before it is sent. A dropped connection is retried, and the same lease replays the saved receipt.
          if (once || signal.aborted || !(error instanceof RunnerRequestError) || !error.retryable) throw error;
          onResult({ state: "disconnected" });
          await sleep(backoff, undefined, { signal }).catch(error => { if (!signal.aborted) throw error; });
          backoff = Math.min(backoff * 2, 30_000);
          continue;
        }
      }
      if (once) { if (!delivery) onResult({ state: "idle" }); return; }
      await sleep(1_000, undefined, { signal }).catch(error => { if (!signal.aborted) throw error; });
    }
  } finally { await unlock(); }
}
