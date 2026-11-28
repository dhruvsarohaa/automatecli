import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { JobEnvelope, RunEvent } from "../protocol";
import { PostgresDispatcher, type DispatchClaim } from "./dispatcher";

type EventPayload<Event = RunEvent> = Event extends RunEvent ? Omit<Event, "protocolVersion" | "scope" | "runnerId" | "leaseId" | "fencingToken" | "sequence" | "dedupId" | "occurredAt"> : never;
export type WorkerProgressEvent = Exclude<EventPayload, { type: "started" | "completed" | "failed" | "cancelled" }>;
export type WorkerControl = { signal: AbortSignal; emit(payload: WorkerProgressEvent): Promise<void> };
export interface RegisteredExecutor {
  /** Pure capability check; an unsupported job is never claimed. */
  supports(job: JobEnvelope): boolean;
  /** Resolve only after owned repository/tool processes have stopped. */
  execute(claim: DispatchClaim, control: WorkerControl): Promise<{ outcome: "completed" | "failed"; stopped: true }>;
  /** Stop/cleanup must verify owned-process exit; a refused or failed stop retains capacity. */
  stop(claim: DispatchClaim): Promise<{ stopped: true }>;
}

/** Outbound executor/control library. There is deliberately no default repair
 * handler, model startup, database credential handoff or public worker route. */
export class DurableWorker {
  private stopping = false;
  private active?: AbortController;
  private loop?: Promise<void>;
  constructor(private readonly dispatcher: PostgresDispatcher, private readonly workerId: string, private readonly executor: RegisteredExecutor,
    private readonly options: { pollMilliseconds?: number; onError?: (error: unknown) => void } = {}) {
    if (!executor || typeof executor.supports !== "function" || typeof executor.execute !== "function" || typeof executor.stop !== "function") throw Error("A registered executor and verified stop adapter are required before claiming work.");
    const poll = options.pollMilliseconds ?? 1000;
    if (!Number.isInteger(poll) || poll < 50 || poll > 30000) throw Error("Worker polling must be bounded between 50 and 30000 milliseconds.");
  }
  stopAdmitting() { this.stopping = true; this.active?.abort(new Error("Worker supervisor is stopping.")); }
  run(signal?: AbortSignal): Promise<void> {
    if (this.loop) return this.loop;
    const abort = () => this.stopAdmitting(); signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) this.stopAdmitting();
    return this.loop = (async () => {
      try {
        await this.dispatcher.assertWorkerRole();
        while (!this.stopping) {
          try {
            await this.dispatcher.sweepExpired();
            const claim = await this.dispatcher.claim(this.workerId, job => this.executor.supports(job));
            if (claim) await this.executeClaim(claim);
            else await delay(this.options.pollMilliseconds ?? 1000);
          } catch (error) { this.options.onError?.(error); if (!this.stopping) await delay(this.options.pollMilliseconds ?? 1000); }
        }
      } finally { signal?.removeEventListener("abort", abort); }
    })();
  }
  async close() { this.stopAdmitting(); await this.loop; }
  private async executeClaim(initial: DispatchClaim) {
    let current = initial, mutations: Promise<unknown> = Promise.resolve();
    const controller = new AbortController(); this.active = controller;
    let stopping: Promise<{ stopped: true }> | undefined;
    const stop = () => stopping ??= Promise.resolve().then(async () => {
      const result = await this.executor.stop(current);
      if (result?.stopped !== true) throw Error("Owned-process stop was not confirmed.");
      return result;
    });
    let aborted: () => void = () => {};
    const interruption = new Promise<never>((_, reject) => {
      aborted = () => { void stop().then(() => reject(controller.signal.reason), reject); };
      controller.signal.addEventListener("abort", aborted, { once: true });
    });
    void interruption.catch(() => {});
    const serialized = <T>(operation: () => Promise<T>): Promise<T> => { const pending = mutations.then(operation); mutations = pending.catch(() => {}); return pending; };
    const emit = (payload: EventPayload): Promise<void> => serialized(async () => {
      controller.signal.throwIfAborted();
      const event = { ...payload, protocolVersion: 1, scope: current.job.scope, runnerId: current.lease.runnerId, leaseId: current.lease.id, fencingToken: current.lease.fencingToken,
        sequence: current.state.lastSequence + 1, dedupId: randomUUID(), occurredAt: new Date().toISOString() } as RunEvent;
      const result = await this.dispatcher.appendEvent(current, event); current = { ...current, state: result.state };
    });
    const heartbeat = setInterval(() => {
      if (!controller.signal.aborted) void serialized(async () => { controller.signal.throwIfAborted(); current = await this.dispatcher.heartbeat(current); }).catch(error => { controller.abort(error); });
    }, current.heartbeatSeconds * 1000);
    const deadline = setTimeout(() => controller.abort(new Error("Immutable execution deadline reached.")), Math.max(0, Date.parse(current.job.deadlineAt) - Date.now()));
    try {
      if (this.stopping) controller.abort(new Error("Worker supervisor is stopping."));
      controller.signal.throwIfAborted();
      await emit({ type: "started" });
      controller.signal.throwIfAborted();
      const result = await Promise.race([this.executor.execute(current, { signal: controller.signal, emit: async payload => { controller.signal.throwIfAborted(); await emit(payload); } }), interruption]);
      if (result?.stopped !== true) throw Error("Executor did not prove that its owned work stopped.");
      if (result.outcome !== "completed" && result.outcome !== "failed") throw Error("Executor returned an unsupported terminal outcome.");
      if (controller.signal.aborted) throw controller.signal.reason;
      await emit(result.outcome === "completed" ? { type: "completed" } : { type: "failed", reason: "execution-failed" });
    } catch (error) {
      controller.abort(error);
      let confirmedStopped = false;
      try {
        await stop();
        confirmedStopped = true;
      } catch (stopError) { this.options.onError?.(stopError); }
      try {
        await mutations;
        await this.dispatcher.requireReconciliation(current, "Worker stopped or lost authority; external effects require independent reconciliation.");
      } catch (reconciliationError) { this.options.onError?.(reconciliationError); }
      try {
        if (!confirmedStopped) throw Error("Owned-process stop was not confirmed; its capacity must remain held.");
        await this.dispatcher.acknowledgeStopped(current, { reason: "Registered stop adapter confirmed owned-process exit; effect review is still required before retry." });
      } catch (stopError) { this.options.onError?.(stopError); }
      this.options.onError?.(error);
    } finally { clearInterval(heartbeat); clearTimeout(deadline); controller.signal.removeEventListener("abort", aborted); await mutations; this.active = undefined; }
  }
}
