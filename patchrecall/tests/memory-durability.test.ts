import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { LearningInbox } from "../server/learning";
import { MemoryJournal } from "../server/memory-journal";
import { buildMemoryTimeline } from "../server/memory-timeline";
import { defaults, Store } from "../server/store";
import type { Project, Run } from "../server/types";
import type { MemoryEngine } from "../server/memory";

const at = "2026-10-28T10:00:00Z";
const project: Project = { id: "project-one", name: "Fixture", path: "unused", namespace: "fixture_project_one", baseBranch: "main", language: "TypeScript", createdAt: at, setup: [], checks: [{ command: "npm", args: ["test"] }] };
const run = (directory: string, overrides: Partial<Run> = {}): Run => ({ id: "run-one", projectId: "project-one", projectName: "Fixture", task: "Repair Unicode parser", status: "completed", attempt: 1, createdAt: at, updatedAt: at, phases: [{ id: "review", status: "done", detail: "Review completed" }], events: [], settings: defaults(), branch: "fixture", worktree: directory, integrity: { baseSha: "base", candidateSha: "candidate", flags: [] }, baseSha: "base", candidateSha: "candidate", reviewedSha: "candidate", facts: [], findings: [], checks: [{ command: { command: "npm", args: ["test"] }, code: 0, output: "Parser passed", at, commitSha: "candidate" }], diff: "", changedFiles: ["parser.ts"], ...overrides });
const unusedEngine = { request: async () => { throw new Error("The graph must not be contacted."); } } as unknown as MemoryEngine;
async function withDirectory(action: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(path.join(tmpdir(), "memory-durability-"));
  try { await action(directory); } finally { await rm(directory, { recursive: true, force: true }); }
}

test("a journal record that can no longer be read is quarantined and rewritten instead of failing the remember phase", async () => withDirectory(async directory => {
  const store = new Store(directory); await store.load();
  const candidate = run(directory);
  store.data.projects = [project]; store.data.runs = [candidate];
  const journal = new MemoryJournal(store, () => unusedEngine);
  const receipt = await journal.capture(candidate, "outcome");
  const file = path.join(journal.directory, `${receipt.id}.json`);
  for (const damaged of ["{ \"receipt\": ", JSON.stringify({ receipt: { id: receipt.id }, runId: "run-one" })]) {
    await writeFile(file, damaged);
    const again = await journal.capture(candidate, "outcome");
    assert.equal(again.id, receipt.id, "the record keeps its identity");
    const restored = JSON.parse(await readFile(file, "utf8"));
    assert.equal(restored.runId, "run-one");
    assert.equal(restored.payload.episode.commit, "candidate", "the rewritten record carries the run's evidence");
  }
  assert.ok((await readdir(journal.quarantineDirectory)).some(name => name.endsWith(".recovery.json")), "the damaged record is kept for inspection");
  assert.equal((await journal.summary()).saved, 1);
}));

test("an unreadable learning record does not hide the rest of the inbox, and a capture leaves no partial record", async () => withDirectory(async directory => {
  const store = new Store(directory); await store.load();
  const inbox = new LearningInbox(store);
  await inbox.capture(run(directory, { id: "run-a", candidateSha: "", reviewedSha: "" }), "fixer");
  await inbox.capture(run(directory, { id: "run-b", candidateSha: "", reviewedSha: "" }), "fixer");
  const names = (await readdir(inbox.directory)).filter(name => name.endsWith(".json"));
  assert.equal(names.length, 2);
  assert.ok(!(await readdir(inbox.directory)).some(name => name.endsWith(".tmp")), "no temporary file is left behind");
  await writeFile(path.join(inbox.directory, "a".repeat(40) + ".json"), "{ half a record");
  const listed = await inbox.list();
  assert.equal(listed.length, 2);
  // A corrupt record under a capture's name is reported as already captured, never overwritten.
  const before = await readFile(path.join(inbox.directory, names[0]), "utf8");
  await inbox.capture(run(directory, { id: "run-a", candidateSha: "", reviewedSha: "" }), "fixer");
  assert.equal(await readFile(path.join(inbox.directory, names[0]), "utf8"), before);
}));

test("a baseline check that could not run is not recorded as a baseline failure in training evidence", async () => withDirectory(async directory => {
  const store = new Store(directory); await store.load();
  const inbox = new LearningInbox(store);
  const check = { command: { command: "npm", args: ["test"] }, output: "", at };
  await inbox.capture(run(directory, { id: "run-c", candidateSha: "", reviewedSha: "", baseline: { startedAt: at, plan: [check.command], checks: [{ ...check, code: null, error: "npm was not found" }] } }), "fixer");
  await inbox.capture(run(directory, { id: "run-d", candidateSha: "", reviewedSha: "", baseline: { startedAt: at, plan: [check.command], checks: [{ ...check, code: 1, output: "assertion failed" }] } }), "fixer");
  const byRun = new Map((await inbox.list()).map(record => [record.runId, record.evidence.baselineFailed]));
  assert.equal(byRun.get("run-c"), false);
  assert.equal(byRun.get("run-d"), true);
}));

test("the timeline does not count a later run as using a lesson because of an empty or one-word fact", () => {
  const first = run("unused", { id: "run-first", memoryNote: "Quote CSV fields" });
  const later = run("unused", { id: "run-later", createdAt: "2026-10-29T10:00:00Z", candidateSha: "other", reviewedSha: "other", facts: [{ uuid: "f1", fact: "", source: ["unrelated"] }, { uuid: "f2", fact: "CSV", source: ["unrelated"] }] });
  const item = buildMemoryTimeline(project, [first, later]).timeline.find(entry => entry.kind === "accepted")!;
  assert.equal(item.usedInLaterRunsCount, 0);
  later.facts = [{ uuid: "f3", fact: "Accepted convention: Repair Unicode parser\nQuote CSV fields", source: ["unrelated"] }];
  assert.equal(buildMemoryTimeline(project, [first, later]).timeline.find(entry => entry.kind === "accepted")!.usedInLaterRunsCount, 1);
});
