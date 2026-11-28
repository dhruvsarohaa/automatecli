import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { FixtureRepairEngine, FixtureReviewEngine } from "../server/engines";
import { defaults } from "../server/store";
import { loadCredentials } from "../server/credentials";
import type { Run, Settings } from "../server/types";
import {
  PLACEHOLDER_SECTION, STATUS_END, STATUS_START, buildReport, judgeRun, main, parseArguments, readRecords, reliabilitySettings, reportBody, reportMarkdown, rewriteEngineStatus, runReliability, type ReliabilityRecord,
} from "../cli/reliability";

const FIXED = "export function sum(a, b) {\n  return a + b;\n}\n";
const WRONG = "export function sum(a, b) {\n  return a * b;\n}\n";
const settings = (extra: Partial<Settings> = {}): Settings => ({ ...defaults(), model: "fixture-model", maxAttempts: 1, memoryMode: "local", graphRecall: false, memoryPolicy: "local_only", engineRegistry: { repair: "fixture", review: "fixture", memory: "graphiti" }, ...extra });

type Scenario = { repair: "fix" | "crash" | "wrong" | "hang"; review: "clean" | "retry" | "retry-twice" | "rate-limit" | "findings" };
/** Stand-ins that follow a script, one scenario per run in the order the runs start. No model is called. */
function standIns(script: Scenario[], seen: { retryEvents: string[] } = { retryEvents: [] }) {
  const scenarios = new Map<string, Scenario>(); let next = 0;
  const scenarioOf = (run: Run) => { if (!scenarios.has(run.id)) scenarios.set(run.id, script[Math.min(next++, script.length - 1)]); return scenarios.get(run.id)!; };
  const repairEngine = new FixtureRepairEngine(async (run, _project, options) => {
    const scenario = scenarioOf(run);
    if (scenario.repair === "crash") throw new Error("Aider exited with code 1\nTraceback (most recent call last):\n  File \"aider\"");
    if (scenario.repair === "hang") await new Promise((_, reject) => options?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
    await writeFile(path.join(run.worktree, "sum.mjs"), scenario.repair === "wrong" ? WRONG : FIXED);
    return { code: 0, output: "edited", stdout: "edited" };
  });
  const reviewEngine = new FixtureReviewEngine(async (run, _project, options) => {
    const scenario = scenarioOf(run);
    if (scenario.review === "rate-limit") throw new Error("Selected model request failed (HTTP 429). Check access, availability and limits.");
    if (scenario.review === "retry" || scenario.review === "retry-twice") {
      await options?.onRetry?.({ attempt: 1, maxAttempts: 3, delayMs: 1000, cause: "rate_limit", status: 429, message: "HTTP 429" });
      seen.retryEvents.push(run.events.at(-1)?.message ?? "");
      if (scenario.review === "retry-twice") await options?.onRetry?.({ attempt: 2, maxAttempts: 3, delayMs: 2000, cause: "server_error", status: 503, message: "HTTP 503" });
    }
    const findings = scenario.review === "findings" ? [{ id: "f1", file: "sum.mjs", line: 1, severity: "low", body: "Add a test for negative numbers." }] : [];
    return { findings, raw: { findings }, reviewedSha: run.candidateSha, evidence: { engine: "fixture", commit: run.candidateSha, coverage: "complete" as const, files: run.changedFiles } };
  });
  return { repairEngine, reviewEngine };
}

const SCRIPT: Scenario[] = [
  { repair: "fix", review: "clean" },
  { repair: "fix", review: "retry" },
  { repair: "fix", review: "retry-twice" },
  { repair: "crash", review: "clean" },
  { repair: "fix", review: "rate-limit" },
  { repair: "fix", review: "findings" },
  { repair: "wrong", review: "clean" },
];

test("reliability trial stores use the selected app secret context and preserve explicit injected resolvers", async t => {
  const out = await mkdtemp(path.join(tmpdir(), "reliability-scoped-credentials-")), appData = path.join(out, "app-data"), cached = path.join(out, "cached");
  const original = process.env.OPENAI_API_KEY; delete process.env.OPENAI_API_KEY;
  t.after(async () => { if (original === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = original; await loadCredentials(path.join(out, "missing")); await rm(out, { recursive: true, force: true }); });
  await mkdir(appData); await mkdir(cached);
  const saved = JSON.stringify({ OPENAI_API_KEY: "selected-app-key" });
  await writeFile(path.join(appData, "credentials.json"), saved);
  await writeFile(path.join(cached, "credentials.json"), JSON.stringify({ OPENAI_API_KEY: "unrelated-cached-key" })); await loadCredentials(cached);
  const observed: (string | undefined)[] = [];
  const repairEngine = new FixtureRepairEngine(async (run, _project, options) => {
    assert.ok(options?.secrets); observed.push(await options.secrets.resolve("OPENAI_API_KEY"));
    await writeFile(path.join(run.worktree, "sum.mjs"), FIXED); return { code: 0, output: "Fixture edited" };
  });
  const reviewEngine = new FixtureReviewEngine(async (run, _project, options) => {
    assert.ok(options?.secrets); observed.push(await options.secrets.resolve("OPENAI_API_KEY"));
    return { findings: [], raw: {}, reviewedSha: run.candidateSha, evidence: { engine: "fixture", commit: run.candidateSha, coverage: "complete", files: run.changedFiles } };
  });
  const cases = [{ appDataDirectory: appData }, { appDataDirectory: appData, secrets: { resolve: async () => "explicit-context-key" } }, { appDataDirectory: path.join(out, "no-selected-key") }];
  for (const [index, context] of cases.entries()) {
    const result = await runReliability({ runs: 1, outDirectory: path.join(out, `result-${index}`), allowAccountCli: false, localMemory: true, runTimeoutMs: 120_000, stopAfter: 0 }, { settings: settings(), repairEngine, reviewEngine, temporaryRoot: out, ...context });
    assert.equal(result.records[0].finishedWithoutInfraError, true, result.records[0].failure?.message);
  }
  assert.deepEqual(observed, ["selected-app-key", "selected-app-key", "explicit-context-key", "explicit-context-key", undefined, undefined]);
  assert.equal(await readFile(path.join(appData, "credentials.json"), "utf8"), saved);
});

test("seven runs through the whole chain with transient failures recovered and crashes counted give the right report", async t => {
  const out = await mkdtemp(path.join(tmpdir(), "automatecli-reliability-test-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  const seen = { retryEvents: [] as string[] };
  const result = await runReliability({ runs: SCRIPT.length, outDirectory: out, allowAccountCli: false, localMemory: false, runTimeoutMs: 120_000, stopAfter: 0 }, { settings: settings(), ...standIns(SCRIPT, seen), temporaryRoot: out });
  const records = result.records;
  assert.equal(records.length, 7);
  assert.deepEqual(records.map(record => record.finishedWithoutInfraError), [true, true, true, false, false, true, true]);
  assert.deepEqual(records.map(record => record.outcome), ["verified", "verified", "verified", "infra_error", "infra_error", "review_findings", "validation_failed"]);
  assert.deepEqual(records.map(record => record.failure?.class ?? null), [null, null, null, "crash", "rate_limit", null, null]);
  assert.deepEqual(records.map(record => record.failure?.phase ?? null), [null, null, null, "edit", "review", null, null]);
  assert.deepEqual(records.map(record => record.retries.total), [0, 1, 2, 0, 0, 0, 0]);
  assert.match(seen.retryEvents[0], /Retrying in 1\.0 s \(attempt 2 of 3\)/, "each retry is an event on the run");

  // The records file has one JSON line per run, written as the runs went.
  const lines = (await readFile(path.join(out, "runs.jsonl"), "utf8")).trim().split("\n");
  assert.equal(lines.length, 7); assert.deepEqual(lines.map(line => JSON.parse(line).index), [1, 2, 3, 4, 5, 6, 7]);

  const report = buildReport(records);
  assert.equal(report.runs, 7); assert.equal(report.finished, 5);
  assert.ok(Math.abs(report.rate.rate! - 5 / 7) < 1e-9); assert.equal(report.meetsTarget, false); assert.equal(report.meetsTargetConfidently, false);
  assert.equal(report.failures.crash, 1); assert.equal(report.failures.rate_limit, 1);
  for (const name of ["timeout", "auth", "config", "network", "unknown"] as const) assert.equal(report.failures[name], 0);
  assert.deepEqual(report.failuresByPhase, { edit: 1, review: 1 });
  assert.deepEqual(report.outcomes, { verified: 3, review_findings: 1, validation_failed: 1 });
  assert.deepEqual(report.retries, { total: 3, runsWithRetries: 2, recoveredRuns: 2, byCause: { rate_limit: 2, server_error: 1 } });
  const body = reportBody(report);
  assert.match(body, /Target not met: 71\.4% finished against a target of 95%/);
  assert.match(body, /Finished without an infrastructure error \| 5 of 7 \(71\.4%\)/);
  assert.match(body, /\| crash \| 1 \| 50% \|/); assert.match(body, /\| rate_limit \| 1 \| 50% \|/);
  assert.match(body, /3 model request retries in 2 runs; 2 of those finished\. By cause: rate_limit 2, server_error 1/);
  assert.match(body, /verified 3, review findings 1, validation failed 1/);
  assert.doesNotMatch(body, /!|\p{Extended_Pictographic}/u);

  // The report can be rebuilt from the records file alone, and is the same.
  const rebuilt = await readRecords(path.join(out, "runs.jsonl"));
  assert.equal(rebuilt.skipped, 0);
  assert.equal(reportBody(buildReport(rebuilt.records)), body);
  const lines2: string[] = [];
  const code = await main(["--report-only", path.join(out, "runs.jsonl"), "--out", path.join(out, "again")], { stdout: text => lines2.push(text) });
  assert.equal(code, 1);
  assert.equal(await readFile(path.join(out, "again", "report.md"), "utf8"), reportMarkdown(buildReport(rebuilt.records, new Date(JSON.parse(await readFile(path.join(out, "again", "report.json"), "utf8")).generatedAt))));
  assert.equal(JSON.parse(await readFile(path.join(out, "again", "report.json"), "utf8")).finished, 5);
});

test("a run that settles with the target met is reported as met, and with a wide interval says so", () => {
  const record = (finished: boolean): ReliabilityRecord => ({ schema: 1, id: String(Math.random()), index: 1, planned: 30, startedAt: "2026-11-01T10:00:00.000Z", endedAt: "2026-11-01T10:01:00.000Z", durationMs: 60_000, finishedWithoutInfraError: finished, outcome: finished ? "verified" : "infra_error", runStatus: finished ? "completed" : "blocked", failure: finished ? null : { class: "network", phase: "edit", message: "fetch failed" }, retries: { total: 0, byCause: {} }, lastEvents: [], environment: { model: "m", repairEngine: "aider", reviewEngine: "local-model", reviewModel: "r", reviewHost: "127.0.0.1:11434", memoryMode: "local", memoryPolicy: "local_only", settingsHash: "h", node: "v24", platform: "win32" } });
  const thirty = (failures: number) => Array.from({ length: 30 }, (_, i) => record(i >= failures));
  const perfect = buildReport(thirty(0));
  assert.equal(perfect.meetsTarget, true); assert.equal(perfect.meetsTargetConfidently, false, "30 of 30 still has a Wilson lower bound below 95%");
  assert.match(reportBody(perfect), /Target met on the measured rate \(100\.0%\), but the 95% interval reaches down to 88\.6%/);
  const one = buildReport(thirty(1)); assert.equal(one.meetsTarget, true); assert.equal(one.failures.network, 1);
  const two = buildReport(thirty(2)); assert.equal(two.meetsTarget, false);
  assert.equal(buildReport([]).runs, 0); assert.equal(reportBody(buildReport([])), "No runs were recorded.\n");
});

test("judging a run: model results are not infrastructure errors, crashes and incomplete reviews are", () => {
  const base = { id: "r", phases: [{ id: "edit", status: "done", detail: "" }], checks: [], findings: [], events: [], diff: "diff", reviewedSha: "s", candidateSha: "s" } as unknown as Run;
  const withStatus = (extra: Partial<Run>) => ({ ...base, ...extra }) as Run;
  assert.equal(judgeRun(withStatus({ status: "blocked", error: "Validation still fails at the attempt limit. Inspect the checks.", checks: [{ command: { command: "node", args: [] }, code: 1, output: "", at: "" }] })).infra, false);
  assert.equal(judgeRun(withStatus({ status: "blocked", error: "Validation still fails at the attempt limit.", checks: [{ command: { command: "node", args: [] }, code: null, output: "", at: "", error: "spawn failed" }] })).infra, true);
  assert.equal(judgeRun(withStatus({ status: "blocked", error: "No code changes were produced." })).outcome, "no_change");
  const crash = judgeRun(withStatus({ status: "blocked", error: "Aider exited with code 2", phases: [{ id: "edit", status: "failed", detail: "" }] as Run["phases"] }));
  assert.deepEqual([crash.infra, crash.failure?.class, crash.failure?.phase], [true, "crash", "edit"]);
  const unreviewed = judgeRun(withStatus({ status: "awaiting_memory", reviewError: "Selected model request failed (HTTP 503)." }));
  assert.deepEqual([unreviewed.infra, unreviewed.failure?.class, unreviewed.failure?.phase], [true, "network", "review"]);
  assert.equal(judgeRun(withStatus({ status: "awaiting_fix", findings: [{ id: "1", file: "a", severity: "low", body: "b" }] })).outcome, "review_findings");
  assert.equal(judgeRun(withStatus({ status: "completed" }), { finishError: "Local memory journal failed: disk full" }).failure?.phase, "remember");
  assert.equal(judgeRun(withStatus({ status: "running" }), { timedOut: true }).failure?.class, "timeout");
  assert.equal(judgeRun(withStatus({ status: "cancelled", error: "Stopped by you." })).infra, true);
});

test("a run that never settles is cancelled at the time limit and counted as a timeout", async t => {
  const out = await mkdtemp(path.join(tmpdir(), "automatecli-reliability-test-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  const result = await runReliability({ runs: 1, outDirectory: out, allowAccountCli: false, localMemory: false, runTimeoutMs: 4_000, stopAfter: 0 }, { settings: settings(), ...standIns([{ repair: "hang", review: "clean" }]), temporaryRoot: out });
  assert.equal(result.records[0].finishedWithoutInfraError, false);
  assert.equal(result.records[0].failure?.class, "timeout");
  assert.equal(result.records[0].runStatus, "cancelled");
});

test("consecutive infrastructure errors stop the batch early and the report says so", async t => {
  const out = await mkdtemp(path.join(tmpdir(), "automatecli-reliability-test-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  const result = await runReliability({ runs: 6, outDirectory: out, allowAccountCli: false, localMemory: false, runTimeoutMs: 120_000, stopAfter: 2 }, { settings: settings(), ...standIns([{ repair: "crash", review: "clean" }]), temporaryRoot: out });
  assert.equal(result.records.length, 2); assert.equal(result.stoppedEarly, true);
  const report = buildReport(result.records);
  assert.equal(report.stoppedEarly, true); assert.equal(report.planned, 6);
  assert.match(reportBody(report), /2 of 6 planned \(stopped early\)/);
});

test("an account CLI as the coding agent is refused unless allowed, before any run starts", async t => {
  const out = await mkdtemp(path.join(tmpdir(), "automatecli-reliability-test-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  const account = settings({ model: "", codingConnection: { mode: "account", provider: "openai", tool: "codex" }, engineRegistry: { repair: "account-cli", review: "fixture" } });
  const errors: string[] = [];
  const code = await main(["--runs", "2", "--out", path.join(out, "r")], { settings: account, appDataDirectory: out, stderr: text => errors.push(text), stdout: () => {}, ...standIns(SCRIPT) });
  assert.equal(code, 2); assert.match(errors.join(""), /Refusing to run: .*account CLI.*--allow-account-cli/);
  assert.equal(existsSync(path.join(out, "r", "runs.jsonl")), false);
});

test("--dry-run prints the plan and writes nothing", async t => {
  const out = await mkdtemp(path.join(tmpdir(), "automatecli-reliability-test-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  const text: string[] = [];
  const target = path.join(out, "never-created");
  const code = await main(["--dry-run", "--runs", "12", "--out", target], { settings: settings({ model: "gemini/fixture", engineRegistry: { repair: "aider", review: "local-model" }, modelReview: { baseUrl: "http://127.0.0.1:11434/v1", model: "qwen-test" } }), appDataDirectory: out, stdout: chunk => text.push(chunk), ...standIns(SCRIPT) });
  assert.equal(code, 0);
  const plan = text.join("");
  assert.match(plan, /dry run: nothing was run, nothing was written/); assert.match(plan, /Runs: 12/);
  assert.match(plan, /coding model gemini\/fixture through aider/); assert.match(plan, /Review: local-model, model qwen-test, at 127\.0\.0\.1:11434/);
  assert.match(plan, /Memory: local, policy local_only/); assert.match(plan, /model requests retry up to 3 attempts, edit processes never retry/);
  assert.equal(existsSync(target), false);
  const warned: string[] = [];
  await main(["--dry-run", "--local-memory"], { settings: settings({ memoryMode: "hybrid", memoryPolicy: "optional", model: "" }), appDataDirectory: out, stdout: chunk => warned.push(chunk) });
  assert.match(warned.join(""), /local only \(forced by --local-memory\)/); assert.match(warned.join(""), /A real run would be refused: no coding model is configured/);
});

test("arguments are validated and --local-memory only changes the in-memory copy of the settings", () => {
  assert.equal(parseArguments(["--help"]), "help");
  const parsed = parseArguments(["--runs", "5", "--stop-after=0", "--update-status", "--local-memory"]);
  assert.ok(parsed !== "help" && parsed.runs === 5 && parsed.stopAfter === 0 && parsed.updateStatus === true && parsed.localMemory);
  const withFile = parseArguments(["--update-status", "STATUS.md", "--runs", "2"]);
  assert.ok(withFile !== "help" && withFile.updateStatus === "STATUS.md" && withFile.runs === 2);
  for (const bad of [["--runs", "0"], ["--runs", "201"], ["--runs"], ["--nope"], ["--runs", "3", "--runs", "4"], ["--report-only", "a.jsonl", "--runs", "3"], ["--run-timeout", "1"]]) assert.throws(() => parseArguments(bad), /./, bad.join(" "));
  const saved = settings({ memoryMode: "hybrid", graphRecall: true, memoryPolicy: "required" });
  const local = reliabilitySettings(saved, { localMemory: true });
  assert.deepEqual([local.memoryMode, local.graphRecall, local.memoryPolicy, local.learning?.enabled], ["local", false, "local_only", false]);
  assert.deepEqual([saved.memoryMode, saved.graphRecall, saved.memoryPolicy], ["hybrid", true, "required"], "the saved object is untouched");
  assert.equal(reliabilitySettings(saved, { localMemory: false }).memoryMode, "hybrid");
});

test("the Reliability section of ENGINE_STATUS.md starts as a placeholder and is rewritten from a report", async () => {
  const statusFile = path.join(import.meta.dirname, "..", "ENGINE_STATUS.md");
  const original = await readFile(statusFile, "utf8");
  assert.ok(original.split("\r\n").join("\n").includes(PLACEHOLDER_SECTION.trimEnd()), "the committed file carries the placeholder");
  assert.match(original, /has not been run through `npm run reliability` yet/);
  const record: ReliabilityRecord = { schema: 1, id: "1", index: 1, planned: 1, startedAt: "2026-11-01T10:00:00.000Z", endedAt: "2026-11-01T10:01:00.000Z", durationMs: 60_000, finishedWithoutInfraError: true, outcome: "verified", runStatus: "completed", failure: null, retries: { total: 1, byCause: { rate_limit: 1 } }, lastEvents: [], environment: { model: "gemini-test", repairEngine: "aider", reviewEngine: "local-model", reviewModel: "qwen", reviewHost: "127.0.0.1:11434", memoryMode: "local", memoryPolicy: "local_only", settingsHash: "h", node: "v24", platform: "win32" } };
  const report = buildReport([record]);
  const rewritten = rewriteEngineStatus(original, report);
  assert.ok(!rewritten.includes("has not been run through"));
  assert.match(rewritten, /## Reliability\r?\n\r?\n<!-- reliability:start -->\r?\nTarget met/);
  assert.ok(rewritten.includes(STATUS_END));
  assert.equal(rewritten.indexOf("# Engine connection verification"), 0, "the rest of the file is untouched");
  assert.ok(rewritten.startsWith(original.slice(0, original.indexOf("## Reliability"))));
  assert.equal(rewriteEngineStatus(rewritten, report), rewritten, "rewriting twice changes nothing");
  assert.equal(rewritten.split(STATUS_START).length, 2);
  // A file with text after the section keeps it; a file with no section gets one.
  const middle = original.split("\r\n").join("\n").replace(PLACEHOLDER_SECTION.trimEnd(), PLACEHOLDER_SECTION.trimEnd() + "\n\n## Later section\n\nKeep me.");
  const kept = rewriteEngineStatus(middle, report);
  assert.match(kept, /## Later section\r?\n\r?\nKeep me\./); assert.ok(!kept.includes("has not been run through"));
  const bare = rewriteEngineStatus("# Title\n\nBody.\n", report);
  assert.match(bare, /^# Title\n\nBody\.\n\n## Reliability\n/);
  // And through the CLI, to a file of the caller's choosing.
  const dir = await mkdtemp(path.join(tmpdir(), "automatecli-reliability-test-"));
  try {
    const file = path.join(dir, "STATUS.md"), records = path.join(dir, "runs.jsonl");
    await writeFile(file, original); await writeFile(records, JSON.stringify(record) + "\n");
    assert.equal(await main(["--report-only", records, "--update-status", file], { stdout: () => {} }), 0);
    assert.match(await readFile(file, "utf8"), /1 of 1 \(100\.0%\)/);
    assert.equal(await readFile(statusFile, "utf8"), original, "the repository's own file was not touched");
  } finally { await rm(dir, { recursive: true, force: true }); }
});
