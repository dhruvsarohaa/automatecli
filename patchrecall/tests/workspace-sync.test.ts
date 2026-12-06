import test from "node:test";
import assert from "node:assert/strict";
import { WorkspacePoller, selectedRunId } from "../src/lib/workspace-sync";
import { api, ApiError } from "../src/lib/api";

test("a fresh refresh during a flight runs one trailing read; a plain refresh still joins the flight", async () => {
  let calls = 0, active = 0, max = 0;
  let release!: () => void;
  let gate = new Promise<void>(resolve => { release = resolve; });
  const loop = new WorkspacePoller(async () => { calls++; max = Math.max(max, ++active); try { await gate; } finally { active--; } }, () => {}, () => {}, () => 60000);
  const first = loop.refresh();
  assert.equal(loop.refresh(), first, "a plain refresh joins the flight");
  const fresh = loop.refresh({ fresh: true });
  assert.notEqual(fresh, first);
  assert.equal(loop.refresh({ fresh: true }), fresh, "fresh requests share one trailing flight");
  release(); await first;
  assert.equal(calls, 1, "the trailing read starts after the first ends");
  await fresh;
  assert.equal(calls, 2);
  assert.equal(max, 1, "reads never overlap");
  loop.stop();
});

test("a stopped poller starts no trailing read", async () => {
  let calls = 0, release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const loop = new WorkspacePoller(async () => { calls++; await gate; }, () => {}, () => {}, () => 60000);
  const first = loop.refresh(); const fresh = loop.refresh({ fresh: true });
  loop.stop(); release(); await first; await fresh;
  assert.equal(calls, 1);
});

test("the selected run is the chosen run, else the newest run of the chosen or first project", () => {
  const state = { projects: [{ id: "a" }, { id: "b" }], runs: [{ id: "r1", projectId: "b" }, { id: "r2", projectId: "a" }] };
  assert.equal(selectedRunId({ projectId: "", runId: "" }, state), "r2", "no selection yet falls back to the first project, not the first run");
  assert.equal(selectedRunId({ projectId: "b", runId: "" }, state), "r1");
  assert.equal(selectedRunId({ projectId: "b", runId: "old" }, state), "old");
  assert.equal(selectedRunId({ projectId: "c", runId: "" }, state), undefined);
});

const withFetch = async (impl: typeof fetch, run: () => Promise<void>) => { const original = globalThis.fetch; globalThis.fetch = impl; try { await run(); } finally { globalThis.fetch = original; } };
const reply = (body: string, status = 200, statusText = "") => async () => new Response(body, { status, statusText });

test("api turns every failure into a sentence the interface can show", async () => {
  await withFetch(reply('{"ok":true}'), async () => assert.deepEqual(await api("state"), { ok: true }));
  await withFetch(reply(""), async () => assert.deepEqual(await api("runs/x/action", {}), {}));
  await withFetch(reply('{"error":"Run not found."}', 404), async () => await assert.rejects(api("runs/x"), (error: ApiError) => error.message === "Run not found." && error.status === 404));
  await withFetch(reply("<html>Bad gateway</html>", 502, "Bad Gateway"), async () => await assert.rejects(api("state"), /answered 502 Bad Gateway/));
  await withFetch(reply("<html>proxy</html>", 200), async () => await assert.rejects(api("state"), /could not read/));
  await withFetch(async () => { throw new TypeError("Failed to fetch"); }, async () => await assert.rejects(api("state"), /Could not reach the local server/));
});

test("an aborted request rethrows its abort reason instead of reporting a lost server", async () => {
  const controller = new AbortController(); const reason = new Error("Workspace refresh timed out."); controller.abort(reason);
  await withFetch(async () => { throw new DOMException("aborted", "AbortError"); }, async () => await assert.rejects(api("state", undefined, controller.signal), error => error === reason));
});
