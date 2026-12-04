import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { runStagedLease, startRunnerExecution, type RunnerExecutionDeps } from "../cli/runner-execute";
import { RunnerRequestError, type RunnerClient } from "../cli/runner-client";
import { runnerAttemptDirectory } from "../cli/runner-policy";

const binding = { workspaceId: randomUUID(), deviceId: randomUUID() };
const credential = "a".repeat(64);

async function fixture(t: any, overrides: { lastSequence?: number; heartbeatSeconds?: number } = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), "runner-lease-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const jobId = randomUUID(), attemptId = randomUUID();
  const scope = { tenantId: randomUUID(), workspaceId: binding.workspaceId, projectId: randomUUID(), runId: randomUUID(), attemptId };
  const soon = new Date(Date.now() + 60_000).toISOString();
  const delivery = { jobId, attemptId, lastSequence: overrides.lastSequence ?? 0, eventCursor: 0, heartbeatSeconds: overrides.heartbeatSeconds ?? 0.03,
    lease: { id: randomUUID(), fencingToken: 1, runnerId: binding.deviceId, expiresAt: soon },
    job: { scope, deadlineAt: soon, policy: { sourceSharing: "metadata-only" } } } as any;
  const events: any[] = [];
  const renewals: number[] = [];
  const client = {
    renewLease: async (): Promise<any> => { renewals.push(Date.now()); return { lease: { expiresAt: soon } }; },
    reportLeaseEvent: async (_b: unknown, _c: unknown, _l: unknown, event: any) => { events.push(event); return { duplicate: false, lastSequence: event.sequence, eventCursor: event.sequence }; },
    reportLeaseResult: async () => { throw new Error("unexpected result event"); },
  };
  const work = runnerAttemptDirectory(directory, jobId, attemptId);
  return { directory, delivery, events, renewals, client, work, soon };
}
const authorize = (async () => ({ entry: {}, record: {} })) as unknown as RunnerExecutionDeps["authorize"];
const finished = { runId: randomUUID(), evidenceDirectory: "evidence", outcome: "no-change" as const };
const executeWith = (run: (signal: AbortSignal) => Promise<unknown>) => (async (_task: unknown, _delivery: unknown, _work: string, signal: AbortSignal) => run(signal)) as unknown as RunnerExecutionDeps["execute"];
const waitFor = async (condition: () => boolean) => {
  for (let index = 0; index < 400 && !condition(); index++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(condition(), "condition was not reached");
};
const untilAborted = (signal: AbortSignal) => new Promise<never>((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
const lease = (f: Awaited<ReturnType<typeof fixture>>, stopped = new AbortController().signal, deps?: RunnerExecutionDeps) =>
  runStagedLease(f.client as unknown as RunnerClient, binding, credential, {} as any, f.directory, f.delivery, stopped, deps);

test("a transient lease-renewal failure does not abort a running job", async t => {
  const f = await fixture(t);
  let attempts = 0, aborted: boolean | undefined;
  f.client.renewLease = async () => {
    attempts++;
    if (attempts === 1) throw new RunnerRequestError(0);
    f.renewals.push(attempts);
    return { lease: { expiresAt: f.soon } };
  };
  const execute = executeWith(async signal => {
    await waitFor(() => f.renewals.length >= 1);
    aborted = signal.aborted;
    return finished;
  });
  const result = await lease(f, undefined, { authorize, execute });
  assert.equal(aborted, false);
  assert.equal(result.state, "no-change");
  assert.ok(attempts >= 2);
  assert.deepEqual(f.events.map(event => event.type), ["started", "completed"]);
});

test("a lease the service cancelled ends the job without crashing the runner", async t => {
  const f = await fixture(t);
  f.client.renewLease = async () => { await waitFor(() => f.events.length >= 1); throw new RunnerRequestError(409, "cancel_requested"); };
  const result = await lease(f, undefined, { authorize, execute: executeWith(untilAborted) });
  assert.equal(result.state, "lease-lost");
  assert.deepEqual(f.events.map(event => event.type), ["started"]);
});

test("a revoked credential during renewal still stops the runner with an error", async t => {
  const f = await fixture(t);
  f.client.renewLease = async () => { throw new RunnerRequestError(401); };
  await assert.rejects(lease(f, undefined, { authorize, execute: executeWith(untilAborted) }),
    (error: unknown) => error instanceof RunnerRequestError && error.status === 401);
});

test("a requested stop reports the attempt as failed and returns normally", async t => {
  const f = await fixture(t, { heartbeatSeconds: 30 });
  const stop = new AbortController();
  const execute = executeWith(signal => { queueMicrotask(() => stop.abort()); return untilAborted(signal); });
  const result = await lease(f, stop.signal, { authorize, execute });
  assert.equal(result.state, "interrupted");
  assert.deepEqual(f.events.map(event => [event.type, event.sequence]), [["started", 1], ["failed", 2]]);
  const saved = JSON.parse(await readFile(path.join(f.work, "terminal.json"), "utf8"));
  assert.equal(saved.event.type, "failed");
});

test("a restart after a crash settles the interrupted attempt instead of crashing again", async t => {
  const f = await fixture(t, { lastSequence: 1 });
  await mkdir(f.work, { recursive: true });
  let executed = 0;
  const execute = executeWith(async () => { executed++; return finished; });
  const first = await lease(f, undefined, { authorize, execute });
  assert.equal(first.state, "attempt-abandoned");
  assert.deepEqual(f.events.map(event => [event.type, event.sequence]), [["failed", 2]]);
  // A second delivery of the same lease replays the saved receipt and never executes.
  const second = await lease(f, undefined, { authorize, execute });
  assert.equal(second.state, "receipt-replayed");
  assert.equal(f.events.length, 2);
  assert.equal(f.events[1].dedupId, f.events[0].dedupId);
  assert.equal(executed, 0);
});

test("a dropped connection while reporting is retried and the saved receipt is replayed", async t => {
  const f = await fixture(t);
  const stop = new AbortController();
  let pulls = 0, executed = 0, failures = 0;
  const original = f.client.reportLeaseEvent;
  f.client.reportLeaseEvent = async (...args: Parameters<typeof original>) => {
    // The in-attempt retries absorb two failures; the third reaches the runner loop.
    if (args[3].type === "completed" && failures < 3) { failures++; throw new RunnerRequestError(0); }
    return original(...args);
  };
  const client = { ...f.client, pullLease: async () => {
    pulls++;
    if (pulls === 1) return f.delivery;
    if (pulls === 2) return { ...f.delivery, lastSequence: 1 };
    stop.abort();
    return null;
  } };
  const execute = executeWith(async () => { executed++; return finished; });
  const seen: string[] = [];
  await startRunnerExecution(client as unknown as RunnerClient, binding, credential, {} as any, f.directory, stop.signal, false, result => seen.push(result.state), true, { authorize, execute });
  assert.equal(executed, 1);
  assert.deepEqual(seen, ["disconnected", "receipt-replayed"]);
  assert.deepEqual(f.events.map(event => event.type), ["started", "completed"]);
});
