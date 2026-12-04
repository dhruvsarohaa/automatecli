import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { LocalMemory, recallTerms, type MemoryDocument } from "../server/local-memory";
import { defaults } from "../server/store";
import type { Fact, Project, Run } from "../server/types";
import { BENCH_CORPUS, BENCH_QUERIES, renderRecallBench, runRecallBench, workflowQuery } from "../eval/memory/recall-bench";

const at = "2026-10-28T10:00:00Z";
const sha = (n: number) => String(n).padStart(40, "0");
const project = (id = "project-one"): Project => ({ id, name: "Fixture", path: "unused", namespace: `fixture_${id}`, baseBranch: "main", language: "TypeScript", createdAt: at, setup: [], checks: [{ command: "npm", args: ["test"] }] });
const lesson = (id: string, extra: Partial<MemoryDocument> = {}): MemoryDocument => ({ id, projectId: "project-one", kind: "accepted", title: "Parser convention", body: "Use named exports and preserve Unicode parsing behavior.", source: "Accepted lesson", updatedAt: at, ...extra });
const verifiedRun = (directory: string, overrides: Partial<Run> = {}): Run => ({ id: "run-one", projectId: "project-one", projectName: "Fixture", task: "Repair Unicode parser", status: "completed", attempt: 1, createdAt: at, updatedAt: at, phases: [{ id: "review", status: "done", detail: "Review completed" }], events: [], settings: defaults(), branch: "fixture", worktree: directory, integrity: { baseSha: "base", candidateSha: "candidate", flags: [] }, baseSha: "base", candidateSha: "candidate", reviewedSha: "candidate", facts: [], findings: [], checks: [{ command: { command: "npm", args: ["test"] }, code: 0, output: "Parser passed", at, commitSha: "candidate" }], diff: "", changedFiles: ["parser.ts"], ...overrides });
async function withMemory(action: (memory: LocalMemory, directory: string) => Promise<void> | void) {
  const directory = await mkdtemp(path.join(tmpdir(), "memory-recall-"));
  try { await action(new LocalMemory(directory), directory); } finally { await rm(directory, { recursive: true, force: true }); }
}
const recall = (memory: LocalMemory, query: string, extra: Record<string, unknown> = {}, id = "project-one") => memory.request<Fact[]>("search", project(id), {}, { query, ...extra });

test("query terms drop everyday words, numbers and hashes, keep identifiers, and let the task keep its share beside a long failure log", () => {
  const { terms } = recallTerms(workflowQuery("Fix the failing test for formatDate in the report", `npm test\nAssertionError: expected 41 to equal 12\n    at formatDate (src/date/format.ts:41:11)\n${"noise ".repeat(500)}commit ${"a".repeat(40)} ${Array.from({ length: 80 }, (_, index) => `word${index}x`).join(" ")}`));
  const words = terms.map(term => term.words.join(" "));
  for (const everyday of ["the", "for", "fix", "failing", "test", "in", "expected", "assertionerror", "41", "12", "npm"]) assert.ok(!words.includes(everyday), `${everyday} must not be a query term`);
  assert.ok(!words.some(word => /^a{40}$/.test(word)), "a commit hash is not a query term");
  assert.ok(terms.some(term => term.specific && term.words[0] === "formatdate"), "an identifier stays as one exact term");
  assert.ok(terms.some(term => term.specific && term.words[0] === "format"), "the file name of a path in the failure stays as an exact term");
  assert.ok(words.includes("report"), "task words survive a failure log with dozens of distinct words");
  assert.ok(terms.length <= 32);
  // A query made only of everyday words falls back to those words instead of becoming empty, which would list every lesson.
  assert.ok(recallTerms("fix the failing test").terms.length > 0);
  assert.deepEqual(recallTerms("   "), { terms: [], tokenized: false });
});

test("the recall benchmark measures precision, duplicates, noise and forbidden recalls on a fixed corpus", async () => {
  const report = await runRecallBench();
  assert.equal(report.queries, BENCH_QUERIES.length);
  assert.equal(report.corpusDocuments, BENCH_CORPUS.length);
  assert.equal(report.forbiddenRecalled, 0, "diagnostics, other projects and deleted lessons are never recalled");
  assert.equal(report.recall, 1, `every lesson that applies is recalled: ${JSON.stringify(report.perQuery.filter(item => item.relevantMissed.length))}`);
  assert.ok(report.precision >= 0.8, `precision ${report.precision}`);
  assert.ok(report.noisePerQuery <= 0.5, `noise ${report.noisePerQuery}`);
  assert.equal(report.falseRecallRate, 0, "a task with no related lesson gets no lesson");
  assert.equal(report.duplicateShare, 0, "retries of one task are one lesson");
  assert.ok(report.mrr >= 0.95);
  assert.deepEqual(await runRecallBench(), report, "the benchmark is deterministic");
  assert.match(renderRecallBench(report), /Duplicate share of returned lessons: 0\.0%/);
});

test("eval:memory --recall-bench prints the benchmark without a model and writes its numbers", async () => {
  const { main, parseArguments } = await import("../cli/eval-memory");
  assert.equal((parseArguments(["--recall-bench"]) as { recallBench: boolean }).recallBench, true);
  const directory = await mkdtemp(path.join(tmpdir(), "recall-bench-cli-"));
  try {
    let printed = "";
    assert.equal(await main(["--recall-bench", "--out", directory], { stdout: text => { printed += text; }, stderr: () => {} }), 0);
    assert.match(printed, /# Recall benchmark/);
    const saved = JSON.parse(await (await import("node:fs/promises")).readFile(path.join(directory, "recall-bench.json"), "utf8"));
    assert.equal(saved.forbiddenRecalled, 0);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("hostile FTS syntax in a task or failure log is searched as text and never as query syntax", async () => withMemory(async memory => {
  memory.upsert([lesson("a"), lesson("b", { title: "Quotes", body: "Escape a double quote \" before building the query. NEAR AND OR NOT are plain words." })]);
  for (const query of ['NEAR(a b, 1)', '"unbalanced', 'a AND (b OR', 'title:parser*', '^parser', '* OR *', 'parser\u0000exports', "'; DROP TABLE documents; --", '{"x": [1,2]}', `${"(".repeat(200)}parser`]) {
    assert.doesNotThrow(() => memory.search("project-one", query), query);
    await assert.doesNotReject(() => recall(memory, `${query}\nObserved baseline failures:\n${query}`), query);
  }
  assert.equal(memory.search("project-one", "documents").total, 0, "the table is intact and the injection text matched nothing");
  const facts = await recall(memory, "named exports Unicode parsing");
  assert.equal(facts[0].uuid, "a");
  assert.ok(facts.slice(1).every(fact => /not matched to this task/.test(fact.fact)), "anything else is labelled as unmatched");
}));

test("a tombstoned lesson is excluded from recall even if the index still holds it", async () => withMemory(async memory => {
  memory.upsert([lesson("keep", { title: "Keep", body: "Quote CSV fields containing newlines" }), lesson("drop", { title: "Drop", body: "Quote CSV fields containing newlines too" })]);
  assert.deepEqual((await recall(memory, "csv fields newlines")).map(fact => fact.uuid).sort(), ["drop", "keep"]);
  assert.deepEqual((await recall(memory, "csv fields newlines", { tombstones: ["drop"] })).map(fact => fact.uuid), ["keep"]);
}));

test("a task retried several times is recalled once, and the earlier runs stay in its provenance", async () => withMemory(async memory => {
  const outcome = (n: number) => lesson(`outcome-${n}`, { kind: "outcome", title: "Scheduler hangs after retries", body: "Files: scheduler/retry.ts\nCap the backoff exponent.", source: `Checked candidate · run-${n}`, runId: `run-${n}`, commitSha: sha(n), files: ["scheduler/retry.ts"], updatedAt: `2026-10-0${n}T10:00:00Z` });
  memory.upsert([outcome(1), outcome(2), outcome(3)]);
  const facts = await recall(memory, "Scheduler hangs after retries backoff");
  assert.equal(facts.length, 1);
  assert.deepEqual(facts[0].source.filter(item => item.startsWith("run-")).sort(), ["run-1", "run-2", "run-3"]);
  assert.equal(facts[0].kind, "checked");
  assert.match(facts[0].source[0], /Checked candidate/);
  assert.ok(facts[0].commitSha, "every recalled lesson names the commit it was checked at");
  assert.ok(facts[0].validAt);
}));

test("a project convention reaches a task that shares no words with it, labelled as unmatched, behind the lessons that match", async () => withMemory(async memory => {
  memory.upsert([
    lesson("conv-money", { title: "Add formatMoney helper", body: "Money is shown through the shared formatMoney helper, never toFixed.", updatedAt: "2026-10-01T10:00:00Z" }),
    lesson("outcome-old", { kind: "outcome", title: "Receipt rounding", body: "Files: src/receipt.js\nPASS npm test", files: ["src/receipt.js"], updatedAt: "2026-10-02T10:00:00Z" }),
    lesson("diagnostic-x", { kind: "diagnostic", title: "Shipping guess", body: "Unverified guess about shipping notes." }),
    lesson("conv-shipping", { title: "Shipping rules", body: "Free shipping starts at fifty dollars in the shipping note.", updatedAt: "2026-10-03T10:00:00Z" }),
  ]);
  const facts = await recall(memory, "Add shippingNote to say whether shipping is free");
  assert.equal(facts[0].uuid, "conv-shipping", "the lesson that matches comes first");
  const unmatched = facts.slice(1);
  assert.ok(unmatched.length >= 1 && unmatched.every(fact => /recent project lesson, not matched to this task/.test(fact.fact)));
  assert.equal(unmatched[0].uuid, "conv-money", "conventions come before outcomes");
  assert.ok(!facts.some(fact => fact.uuid === "diagnostic-x"), "a diagnostic is never standing knowledge");
  assert.ok(facts.length <= 3);
  for (const fact of facts) assert.ok(fact.source.length >= 1 && fact.validAt, `${fact.uuid} keeps its provenance`);
}));

test("two conventions with different notes are both kept even when their tasks match", async () => withMemory(async memory => {
  memory.upsert([lesson("conv-a", { body: "Always use named exports in parser modules." }), lesson("conv-b", { body: "Parser modules must export a frozen options object." })]);
  assert.equal((await recall(memory, "parser modules exports")).length, 2);
}));

test("a document id written by another project never overwrites or appears in this project's memory", async () => withMemory(async memory => {
  memory.upsert([lesson("shared-id", { body: "Project one lesson about the invoice rounding rule." })]);
  memory.upsert([lesson("shared-id", { projectId: "project-two", body: "Project two secret about the payroll export." })]);
  assert.equal(memory.search("project-one", "payroll").total, 0);
  assert.equal(memory.search("project-two", "payroll").total, 0, "the colliding write is refused, not merged");
  assert.match(memory.document("project-one", "shared-id")!.body, /invoice rounding/);
  assert.equal(memory.document("project-two", "shared-id"), undefined);
}));

test("a pin survives a claim refresh that keeps the claim", async () => withMemory(memory => {
  const claim = (id: string) => ({ id, projectId: "p", kind: "overview" as const, title: `Claim ${id}`, body: id, source: "Repository claim evidence", commitSha: "s", updatedAt: at });
  memory.replaceOverviewClaims("p", [claim("kept")]);
  memory.pin("p", "kept", true);
  memory.replaceOverviewClaims("p", [claim("kept")]);
  assert.equal(memory.search("p", "", "overview").documents[0].pinned, 1);
}));

test("an accepted convention is never created for a candidate that is not verified, and never moves to another commit", async () => withMemory(async (memory, directory) => {
  const p = project();
  // No verified candidate: the note is not indexed.
  memory.indexRun(verifiedRun(directory, { id: "run-a", reviewedSha: "another-commit", memoryNote: "Quote every CSV field." }), p);
  assert.equal(memory.search("project-one", "", "accepted").total, 0);
  // Accepted at a verified commit.
  memory.indexRun(verifiedRun(directory, { id: "run-b", memoryNote: "Always quote CSV fields." }), p);
  const accepted = () => memory.search("project-one", "", "accepted").documents;
  assert.equal(accepted().length, 1);
  assert.equal(accepted()[0].commitSha, "candidate");
  assert.deepEqual(accepted()[0].files, ["parser.ts"]);
  // A retry produces a different, unreviewed candidate. The convention keeps the commit it was accepted at and its recorded files.
  const retry = verifiedRun(directory, { id: "run-b", attempt: 2, candidateSha: "candidate-2", reviewedSha: "candidate", changedFiles: ["other.ts"], memoryNote: "Always quote CSV fields and double quotes.", updatedAt: "2026-10-29T10:00:00Z" });
  memory.indexRun(retry, p);
  assert.equal(accepted().length, 1);
  assert.equal(accepted()[0].commitSha, "candidate");
  assert.deepEqual(accepted()[0].files, ["parser.ts"]);
  assert.match(accepted()[0].body, /double quotes/, "an edit to an existing convention is kept");
}));

test("an outcome stops being a checked solution when its own candidate is no longer verified, but an earlier candidate's outcome stays bound to its commit", async () => withMemory(async (memory, directory) => {
  const p = project();
  const good = verifiedRun(directory);
  memory.indexRun(good, p);
  assert.equal(memory.search("project-one", "", "outcome").total, 1);
  assert.equal(memory.search("project-one", "", "diagnostic").total, 0);
  // Test integrity now flags the same candidate: the stored outcome must not keep presenting it as checked.
  memory.indexRun({ ...good, integrity: { baseSha: "base", candidateSha: "candidate", flags: [{ file: "parser.test.ts", kind: "tests_skipped", reason: "Tests were skipped." }] }, updatedAt: "2026-10-28T11:00:00Z" }, p);
  assert.equal(memory.search("project-one", "", "outcome").total, 0);
  assert.ok(memory.search("project-one", "", "diagnostic").documents.some(document => document.id === "outcome-run-one" && /no longer holds/.test(document.source)));
  assert.equal(memory.search("project-one", "", "knowledge").total, 0, "diagnostics are not knowledge");
  // A different run: attempt 1 verified, attempt 2 produces another candidate with a finding. Attempt 1's outcome keeps its commit.
  memory.indexRun(verifiedRun(directory, { id: "run-two" }), p);
  memory.indexRun(verifiedRun(directory, { id: "run-two", attempt: 2, candidateSha: "candidate-2", reviewedSha: "candidate-2", findings: [{ id: "f", file: "parser.ts", severity: "high", body: "Broken" }], updatedAt: "2026-10-29T10:00:00Z" }), p);
  const outcome = memory.search("project-one", "", "outcome").documents.find(document => document.id === "outcome-run-two")!;
  assert.equal(outcome.commitSha, "candidate");
}));

test("a candidate check with no recorded commit is not attributed to the candidate", async () => withMemory(async (memory, directory) => {
  const run = verifiedRun(directory);
  memory.recordChecks(run, "baseline", [{ ...run.checks[0], code: 1, commitSha: undefined, output: "failed" }]);
  memory.recordChecks(run, "candidate", [{ ...run.checks[0], commitSha: undefined }]);
  assert.equal(memory.recordedEvidence("project-one", "candidate").length, 0, "no commit was recorded, so none is claimed");
  assert.equal(memory.recordedEvidence("project-one", "base").length, 1, "a baseline check ran at the base commit");
}));
