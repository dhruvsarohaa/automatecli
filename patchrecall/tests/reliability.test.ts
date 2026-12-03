import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Store } from "../server/store";
import { parseImplementationPhases } from "../server/implementation-plan";
import { readRunEvents } from "../server/run-evidence";
import { lightweightState } from "../server/api";
import { WorkspacePoller, currentRun } from "../src/lib/workspace-sync";
import type { Run } from "../server/types";
import { persistedRun } from "./fixtures/persisted-run";

const phasePlan = () => ({ phases: [{ id: "theme", title: "Theme", description: "Update the surface", dependencies: [], permittedFiles: ["src/a.ts"], acceptanceCriteria: ["Text remains readable"] }, { id: "polish", title: "Polish", description: "Refine controls", dependencies: ["theme"], permittedFiles: ["src/b.ts"], acceptanceCriteria: ["Keyboard interaction works"] }] });
test("phase ledgers validate dependencies and retain Markdown compatibility", () => {
  assert.deepEqual(parseImplementationPhases(JSON.stringify(phasePlan())).map(phase => phase.id), ["theme", "polish"]);
  const invalid = phasePlan(); invalid.phases[0].dependencies = ["polish"];
  assert.throws(() => parseImplementationPhases(JSON.stringify(invalid)), /dependencies/);
  invalid.phases[0].dependencies = []; invalid.phases[1].id = "theme";
  assert.throws(() => parseImplementationPhases(JSON.stringify(invalid)), /unique/);
  for (const text of ["## Phase 1: Theme\nChange `src/a.ts`\n## Phase 2: Polish\nRefine controls", "### Implementation Phases\n1. **Phase 1: Theme**\n- Change `src/a.ts`\n2. **Phase 2: Polish**\n- Refine controls"]) assert.equal(parseImplementationPhases(text).length, 2);
});

class SlowStore extends Store {
  writes = 0; active = 0; maxActive = 0; fail = false;
  entered?: () => void; release?: Promise<void>;
  protected async saveInternal() {
    this.writes++; this.maxActive = Math.max(this.maxActive, ++this.active); this.entered?.();
    try { await this.release; if (this.fail) throw Error("Injected disk unavailable"); await super.saveInternal(); } finally { this.active--; }
  }
}
test("slow persistence coalesces a burst, saves the final mutation and recovers from failure", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "coalesced-store-"));
  try {
    const store = new SlowStore(directory); await store.load(); const before = store.writes;
    let entered!: () => void, unblock!: () => void;
    const inWrite = new Promise<void>(resolve => { entered = resolve; }); store.entered = entered;
    store.release = new Promise<void>(resolve => { unblock = resolve; });
    const first = store.save(); await inWrite;
    const saves = Array.from({ length: 200 }, (_, i) => { store.data.settings.model = `version-${i}`; return store.save(); });
    assert.ok(saves.every(save => save === first)); unblock(); await Promise.all(saves);
    assert.equal(store.maxActive, 1); assert.ok(store.writes - before <= 2);
    assert.equal(JSON.parse(await readFile(store.stateFile, "utf8")).settings.model, "version-199");
    store.fail = true; await assert.rejects(store.save(), /disk unavailable/); assert.equal(store.persistence.status, "error");
    store.fail = false; await store.save(); assert.equal(store.persistence.status, "healthy");
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("stream evidence survives snapshot compaction and can be paged backwards", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "event-pages-"));
  try {
    const store = new Store(directory); await store.load();
    const run = persistedRun({ id: "evidence" }); store.data.runs.push(run);
    for (let i = 0; i < 500; i++) { const event = { at: "now", phase: "edit" as const, message: `${i} ${"source output ".repeat(60)}` }; run.events.push(event); store.queueEvent(run, event); }
    await store.save();
    assert.equal(JSON.parse(await readFile(store.stateFile, "utf8")).runs[0].events.length, 120);
    let before: number | undefined, total = 0;
    do { const page = await readRunEvents(directory, run.id, before); total += page.events.length; assert.ok(page.bytes <= 64000); before = page.nextBefore ?? undefined; } while (before !== undefined);
    assert.equal(total, 500);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("restart marks interrupted implementation operations failed and retains earlier outcomes", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "phase-restart-"));
  try {
    const store = new Store(directory); await store.load();
    const phases = parseImplementationPhases(JSON.stringify(phasePlan())); phases[0].status = "applied"; phases[1].status = "building";
    phases[1].attempts = [{ attempt: 1, operation: "direct", status: "building", startedAt: new Date().toISOString() }];
    store.data.runs.push(persistedRun({ id: "restart", status: "running", phases: [{ id: "edit", status: "running", detail: "Building" }], implementationPhases: phases }));
    await store.save(); const reloaded = new Store(directory); await reloaded.load();
    const run = reloaded.data.runs[0]; assert.equal(run.status, "blocked"); assert.equal(run.implementationPhases?.[0].status, "applied"); assert.equal(run.implementationPhases?.[1].status, "failed"); assert.ok(run.implementationPhases?.[1].attempts?.[0].finishedAt);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("polling is single-flight, reconnects, stops cleanly and rejects stale detail", async () => {
  let calls = 0, active = 0, max = 0, healthy = 0, failed = 0, release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const loop = new WorkspacePoller(async () => { max = Math.max(max, ++active); calls++; try { await gate; if (calls === 1) throw Error("offline"); } finally { active--; } }, () => healthy++, () => failed++, () => 60000);
  const first = loop.refresh(); assert.equal(loop.refresh(), first); release(); await first;
  assert.equal(failed, 1); await loop.refresh(); assert.equal(healthy, 1); assert.equal(max, 1); loop.stop(); await loop.refresh(); assert.equal(calls, 2);
  const summary = { id: "run", revision: 10, updatedAt: "2026-01-01", status: "blocked" } as Run;
  assert.equal(currentRun(summary, { ...summary, revision: 9, status: "running" })?.status, "blocked");
  assert.equal(currentRun({ ...summary, snapshotRevision: 20 }, { ...summary, snapshotRevision: 19, status: "running" })?.status, "blocked");
});

test("lightweight polling is bounded independently of history and excludes full source/log payloads", () => {
  const store = new Store();
  const run = { id: "0", status: "completed", facts: [], findings: [], checks: [], changedFiles: [], diff: "x".repeat(200000), implementationPlan: "x".repeat(10000), events: Array.from({ length: 600 }, () => ({ at: "now", phase: "edit", message: "x".repeat(16000) })) } as unknown as Run;
  store.data.runs = Array.from({ length: 1000 }, (_, i) => ({ ...run, id: `${i}` }));
  const state = lightweightState(store.data); assert.equal(state.runs.length, 50); assert.equal(state.runPage?.total, 1000); assert.ok(JSON.stringify(state).length < 250000);
  assert.equal(lightweightState(store.data, 50).runs[0].id, "50");
});
