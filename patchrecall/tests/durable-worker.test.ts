import test from "node:test";
import assert from "node:assert/strict";
import { DurableWorker, type RegisteredExecutor } from "../server/dispatch/worker";
import type { DispatchClaim, PostgresDispatcher } from "../server/dispatch/dispatcher";
import { createExecutionState, grantExecutionLease, protocolDigest, type RunEvent } from "../server/protocol";
import { buildJobTemplate } from "./fixtures/hosted-jobs";

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
function fixture() {
  const { job, authority } = buildJobTemplate({ tenantId: "tenant", workspaceId: "workspace", projectId: "project" });
  const initial = createExecutionState(job, authority), now = new Date().toISOString();
  const lease = { id: "lease", runnerId: job.assignment.runnerId, fencingToken: 1, issuedAt: now, expiresAt: new Date(Date.now() + 90_000).toISOString() };
  const state = grantExecutionLease(initial, lease, { jobAuthority: authority, stateRevision: initial.revision, stateDigest: protocolDigest(initial), currentLease: null, now, artifacts: [] });
  const claim: DispatchClaim = { jobId: "job", attemptId: job.scope.attemptId, job, state, lease, heartbeatSeconds: 15 };
  const calls: string[] = [], events: RunEvent[] = [];
  let delivered = false;
  const methods = {
    async assertWorkerRole() {},
    async sweepExpired() { return 0; },
    async claim() { if (delivered) return null; delivered = true; return claim; },
    async appendEvent(current: DispatchClaim, event: RunEvent) {
      events.push(event);
      return { state: { ...current.state, lifecycle: event.type === "started" ? "running" as const : current.state.lifecycle, lastSequence: event.sequence }, duplicate: false, eventCursor: event.sequence };
    },
    async heartbeat(current: DispatchClaim) { return current; },
    async requireReconciliation() { calls.push("reconciliation"); },
    async acknowledgeStopped() { calls.push("acknowledged"); },
  };
  return { claim, calls, events, methods, dispatcher: methods as unknown as PostgresDispatcher };
}

test("SDK close during claim stops the late assignment without starting execution", { timeout: 2000 }, async () => {
  const f = fixture(), entered = deferred(), release = deferred<DispatchClaim>();
  f.methods.claim = async () => { entered.resolve(); return release.promise; };
  let executed = 0, stopped = 0;
  const worker = new DurableWorker(f.dispatcher, f.claim.lease.runnerId, {
    supports: () => true,
    async execute() { executed++; return { outcome: "completed", stopped: true }; },
    async stop() { stopped++; return { stopped: true }; },
  });
  const run = worker.run(); await entered.promise;
  const closing = worker.close(); release.resolve(f.claim); await closing; await run;
  assert.equal(executed, 0); assert.equal(stopped, 1); assert.equal(f.events.length, 0);
  assert.deepEqual(f.calls, ["reconciliation", "acknowledged"]);
});

test("SDK close while start acknowledgement awaits never invokes the executor", { timeout: 2000 }, async () => {
  const f = fixture(), entered = deferred(), release = deferred();
  const append = f.methods.appendEvent;
  f.methods.appendEvent = async (current, event) => { entered.resolve(); await release.promise; return append(current, event); };
  let executed = 0, stopped = 0;
  const worker = new DurableWorker(f.dispatcher, f.claim.lease.runnerId, {
    supports: () => true,
    async execute() { executed++; return { outcome: "completed", stopped: true }; },
    async stop() { stopped++; return { stopped: true }; },
  });
  const run = worker.run(); await entered.promise;
  const closing = worker.close(); release.resolve(); await closing; await run;
  assert.equal(executed, 0); assert.equal(stopped, 1);
  assert.deepEqual(f.events.map(event => event.type), ["started"]);
  assert.deepEqual(f.calls, ["reconciliation", "acknowledged"]);
});

test("synchronous stop failure is captured and cannot release unconfirmed capacity", { timeout: 2000 }, async () => {
  const f = fixture(), entered = deferred(), errors: unknown[] = [];
  let stopped = 0;
  const worker = new DurableWorker(f.dispatcher, f.claim.lease.runnerId, {
    supports: () => true,
    async execute() { entered.resolve(); return new Promise(() => {}); },
    stop() { stopped++; throw Error("Synthetic synchronous stop failure."); },
  }, { onError: error => { errors.push(error); } });
  const run = worker.run(); await entered.promise; await worker.close(); await run;
  assert.equal(stopped, 1); assert.deepEqual(f.calls, ["reconciliation"]);
  assert.ok(errors.some(error => error instanceof Error && /synchronous stop failure/.test(error.message)));
});

test("progress queued before shutdown cannot append after the worker loses local authority", { timeout: 2000 }, async () => {
  const f = fixture(), entered = deferred(), release = deferred();
  const append = f.methods.appendEvent;
  f.methods.appendEvent = async (current, event) => {
    if (event.type === "progress") { entered.resolve(); await release.promise; }
    return append(current, event);
  };
  const worker = new DurableWorker(f.dispatcher, f.claim.lease.runnerId, {
    supports: () => true,
    async execute(_claim, control) {
      await Promise.all([
        control.emit({ type: "progress", phase: "edit", message: "First in-flight progress." }),
        control.emit({ type: "progress", phase: "validate", message: "Queued progress after shutdown." }),
      ]);
      return { outcome: "completed", stopped: true };
    },
    async stop() { return { stopped: true }; },
  });
  const run = worker.run(); await entered.promise;
  const closing = worker.close(); release.resolve(); await closing; await run;
  assert.deepEqual(f.events.map(event => event.type), ["started", "progress"]);
  const last = f.events.at(-1);
  assert.equal(last?.type === "progress" && last.phase, "edit");
  assert.deepEqual(f.calls, ["reconciliation", "acknowledged"]);
});

test("shutdown waits for verified stop and attempts its receipt after an uncertain reconciliation response", { timeout: 2000 }, async () => {
  const f = fixture(), entered = deferred(), stopping = deferred(), release = deferred(), errors: unknown[] = [];
  f.methods.requireReconciliation = async () => { f.calls.push("reconciliation"); throw Error("Synthetic reconciliation acknowledgement loss."); };
  const worker = new DurableWorker(f.dispatcher, f.claim.lease.runnerId, {
    supports: () => true,
    async execute() { entered.resolve(); return new Promise(() => {}); },
    async stop() { stopping.resolve(); await release.promise; f.calls.push("stopped"); return { stopped: true }; },
  }, { onError: error => { errors.push(error); } });
  const run = worker.run(); await entered.promise;
  let closed = false;
  const closing = worker.close().then(() => { closed = true; }); await stopping.promise;
  assert.equal(closed, false); assert.deepEqual(f.calls, []);
  release.resolve(); await closing; await run;
  assert.deepEqual(f.calls, ["stopped", "reconciliation", "acknowledged"]);
  assert.ok(errors.some(error => error instanceof Error && /acknowledgement loss/.test(error.message)));
});

test("an unsupported executor outcome enters reconciliation instead of inventing a failure result", { timeout: 2000 }, async () => {
  const f = fixture(), failed = deferred(), errors: unknown[] = [];
  const executor: RegisteredExecutor = {
    supports: () => true,
    async execute() { return { outcome: "unknown", stopped: true } as never; },
    async stop() { return { stopped: true }; },
  };
  const worker = new DurableWorker(f.dispatcher, f.claim.lease.runnerId, executor, {
    pollMilliseconds: 50,
    onError(error) { errors.push(error); failed.resolve(); },
  });
  const run = worker.run(); await failed.promise; await worker.close(); await run;
  assert.deepEqual(f.events.map(event => event.type), ["started"]);
  assert.deepEqual(f.calls, ["reconciliation", "acknowledged"]);
  assert.ok(errors.some(error => error instanceof Error && /unsupported terminal outcome/.test(error.message)));
});
