// The evaluation harness, with deterministic stand-ins for the coding agent and the reviewer. No model is called.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { defaults } from "../server/store";
import { git } from "../server/process";
import { FixtureRepairEngine, FixtureReviewEngine } from "../server/engines/fixtures";
import type { RepairOptions, RepairResult } from "../server/engines";
import type { Run, Project } from "../server/types";
import { agentVisibleFiles, loadFixture, materializeAgentRepo, listFixtureIds, defaultFixturesDirectory } from "../eval/fixtures";
import { assertMayRun, protocolPath, ProtocolError, readProtocol } from "../eval/protocol";
import { buildPlan, prepareFixtures, runEvaluation } from "../eval/evaluate";
import { runOne, type RunContext, type RunRecord } from "../eval/runner";
import { findLeaks, leakMarkers } from "../eval/score";
import { rate, signTestP, summarize } from "../eval/summary";
import { main as evalMain } from "../cli/eval";

const HIDDEN_CANARY_LINE = "const HIDDEN_CANARY = 'canary-hidden-7f3a9c1e-4d52-4b0e-9a1c';";
const MEMORY_CANARY = "MEMORY-CANARY-4b2e91";
const MEMORY_TEXT = `Addition convention ${MEMORY_CANARY}: always sum with plus and never subtract.`;
const FIXED = "export function add(a, b) {\n  return a + b;\n}\n";
const VISIBLE_ONLY = "export function add(a, b) {\n  return a === 2 && b === 3 ? 5 : a - b;\n}\n";

const roots: string[] = [];
// Real path: Windows can name the temp folder two ways (C:/Users/RUNNER~1 and C:/Users/runneradmin), and the app uses the real one.
async function scratch(name: string) { const directory = await realpath(await mkdtemp(path.join(tmpdir(), `evaluation-test-${name}-`))); roots.push(directory); return directory; }
after(async () => { for (const root of roots) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {}); });

async function writeFixture(directory: string, id: string, options: { hidden?: string; source?: string } = {}) {
  const folder = path.join(directory, id);
  const put = async (relative: string, text: string) => { const target = path.join(folder, ...relative.split("/")); await mkdir(path.dirname(target), { recursive: true }); await writeFile(target, text); };
  await put("metadata.json", JSON.stringify({ id, title: "Add two numbers", task: "Fix add in src/index.mjs so it returns the sum of its two arguments.", memory: MEMORY_TEXT }));
  await put("package.json", JSON.stringify({ name: id, version: "1.0.0", type: "module", scripts: { test: "node --test test/test.mjs", "test:hidden": "node --test test/hidden.test.mjs", "test:all": "node --test test/*.mjs" } }));
  await put("src/index.mjs", options.source ?? "export function add(a, b) {\n  // BUG: subtracts instead of adding\n  return a - b;\n}\n");
  await put("test/test.mjs", 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "../src/index.mjs";\n\ntest("adds 2 and 3", () => {\n  assert.equal(add(2, 3), 5);\n});\n');
  await put("test/hidden.test.mjs", options.hidden ?? `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "../src/index.mjs";\n\n${HIDDEN_CANARY_LINE}\n\ntest("hidden: adds other numbers", () => {\n  assert.ok(HIDDEN_CANARY);\n  assert.equal(add(2, 3), 5);\n  assert.equal(add(10, -4), 6);\n  assert.equal(add(0, 0), 0);\n});\n`);
}
async function fixturesDirectory(...ids: string[]) { const directory = await scratch("fixtures"); for (const id of ids) await writeFixture(directory, id); return directory; }

type Handler = (run: Run, project: Project, options?: RepairOptions) => Promise<RepairResult>;
const done: RepairResult = { code: 0, output: "stand-in agent finished" };
const edits = (source: string): Handler => async run => { await writeFile(path.join(run.worktree, "src", "index.mjs"), source); return done; };

async function contextFor(overrides: Partial<RunContext> = {}): Promise<RunContext> {
  const directory = await scratch("run");
  await mkdir(path.join(directory, "tmp"), { recursive: true });
  return {
    artifactsDirectory: path.join(directory, "artifacts"), pilot: true, maxAttempts: 3, smartContext: false, appDataDirectory: path.join(directory, "app"),
    provenance: { automatecliSha: "test-sha", automatecliDirty: false, protocolSha256: "0".repeat(64), protocolCommitted: false },
    settings: { ...defaults(), model: "fixture-model" }, reviewEngine: new FixtureReviewEngine(), temporaryRoot: path.join(directory, "tmp"),
    ...overrides,
  };
}
const SUM_ID = "fixture-t1-sum";
async function runOneWith(handler: Handler, condition: "agent-alone" | "loop", overrides: Partial<RunContext> = {}, fixtures?: string) {
  const directory = fixtures ?? await fixturesDirectory(SUM_ID);
  const fixture = await loadFixture(SUM_ID, directory);
  return runOne({ fixture, condition, repeat: 1 }, await contextFor({ repairEngine: new FixtureRepairEngine(handler), ...overrides }));
}

test("the agent-visible repository holds only the allowed files and none of the hidden or memory text", async () => {
  const fixtures = await fixturesDirectory(SUM_ID);
  const fixture = await loadFixture(SUM_ID, fixtures);
  assert.equal("memory" in fixture, false);
  assert.ok(!JSON.stringify(fixture).includes(MEMORY_CANARY));
  const repo = path.join(await scratch("agent-repo"), "repo");
  const made = await materializeAgentRepo(fixture, repo);
  assert.deepEqual((await git(repo, ["ls-files"])).split("\n").sort(), ["TASK.md", "package.json", "src/index.mjs", "test/test.mjs"]);
  assert.deepEqual(made.files, ["TASK.md", "package.json", "src/index.mjs", "test/test.mjs"]);
  const everything = (await Promise.all(made.files.map(file => readFile(path.join(repo, file), "utf8")))).join("\n");
  for (const forbidden of [MEMORY_CANARY, "canary-hidden", "HIDDEN_CANARY", "hidden.test", "test:hidden", "test:all", "BUG"]) assert.ok(!everything.includes(forbidden), `agent-visible files contain "${forbidden}"`);
  assert.deepEqual(JSON.parse(await readFile(path.join(repo, "package.json"), "utf8")).scripts, { test: "node --test test/test.mjs" });
  assert.match(await readFile(path.join(repo, "TASK.md"), "utf8"), /returns the sum/);
  assert.equal(await git(repo, ["status", "--porcelain"]), "");
});

test("every real fixture is shown to an agent without its hidden test, its memory text or its defect comment", async () => {
  const ids = await listFixtureIds();
  assert.ok(ids.length >= 12);
  for (const id of ids) {
    const fixture = await loadFixture(id);
    const memory = JSON.parse(await readFile(path.join(defaultFixturesDirectory, id, "metadata.json"), "utf8")).memory as string;
    const hidden = await readFile(path.join(defaultFixturesDirectory, id, "test", "hidden.test.mjs"), "utf8");
    const files = await agentVisibleFiles(fixture);
    assert.deepEqual([...files.keys()].filter(file => !file.startsWith("src/")).sort(), ["TASK.md", "package.json", "test/test.mjs"], id);
    const everything = [...files.values()].join("\n");
    assert.ok(!everything.includes(memory), `${id} shows its memory text`);
    assert.ok(!everything.includes(hidden), `${id} shows its hidden test`);
    assert.doesNotMatch(everything, /hidden|\bBUG\b/i, id);
    // The scorer would notice if it did: no line of the hidden test that is not already visible appears in what the agent sees.
    assert.deepEqual(await findLeaks([], await leakMarkers(fixture)), []);
    assert.ok((await leakMarkers(fixture)).hidden.every(line => !everything.includes(line)), id);
  }
});

test("planted leak: neither the agent's worktree nor the project ever holds the hidden test or the memory text, and the scorer still runs it", async () => {
  const fixtures = await fixturesDirectory(SUM_ID);
  const fixture = await loadFixture(SUM_ID, fixtures);
  const markers = await leakMarkers(fixture);
  assert.ok(markers.hidden.includes(HIDDEN_CANARY_LINE) && markers.memory.length > 0, "the canaries are planted in the fixture");
  const found: string[] = []; let scanned = 0; let sawHistory = "";
  const searching: Handler = async (run, project) => {
    // Look everywhere the agent could: its worktree, the project checkout and the whole temporary folder around them.
    const root = path.dirname(project.path);
    const walk = async (directory: string): Promise<void> => {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const full = path.join(directory, entry.name);
        if (entry.isDirectory()) { await walk(full); continue; }
        scanned++;
        if (/hidden\.test/i.test(entry.name)) found.push(`${full}: named like the hidden test`);
        const text = await readFile(full, "utf8").catch(() => "");
        for (const needle of [HIDDEN_CANARY_LINE, "canary-hidden-7f3a9c1e", MEMORY_CANARY]) if (text.includes(needle)) found.push(`${full}: contains ${needle}`);
      }
    };
    await walk(root);
    sawHistory = await git(project.path, ["log", "--all", "--name-only", "--format=%H"]);
    if (/hidden/i.test(sawHistory)) found.push("git history names a hidden file");
    assert.ok(run.worktree.startsWith(root), "the worktree is inside the folder that was searched");
    return edits(FIXED)(run, project);
  };
  const record = await runOneWith(searching, "agent-alone", { keepTemporary: true }, fixtures);
  assert.deepEqual(found, [], "the agent found something it should not have");
  assert.ok(scanned > 10, `searched ${scanned} files`);
  assert.ok(sawHistory.length > 0);
  assert.equal(record.valid, true, record.invalidReason);
  assert.equal(record.leakSuspected, false);
  // The scorer did find and run the hidden test, in its own clean checkout.
  assert.equal(record.hidden?.passed, true); assert.equal(record.hidden?.exitCode, 0); assert.equal(record.hidden?.testsPassed, 1);
  assert.equal(record.visible?.passed, true); assert.equal(record.agentClaim, true);
  assert.equal(record.verify?.status, "verified"); assert.equal(record.verify?.usable, true);
  assert.equal(record.change?.attempts, 1);
  const temporary = record.temporaryDirectory!; assert.ok(temporary);
  assert.ok((await stat(path.join(temporary, "score", "test", "hidden.test.mjs"))).isFile(), "the hidden test is in the scoring checkout");
  assert.equal(await stat(path.join(temporary, "project", "test", "hidden.test.mjs")).then(() => true, () => false), false);
  assert.deepEqual(await findLeaks([path.join(temporary, "project"), path.join(temporary, "store")], markers), []);
  assert.equal(await git(path.join(temporary, "score"), ["rev-parse", "HEAD"]), record.change?.candidateSha);
  assert.equal(await git(path.join(temporary, "project"), ["status", "--porcelain", "--ignored", "--", "test"]), "");
  assert.match(await git(path.join(temporary, "score"), ["status", "--porcelain"]), /hidden\.test\.mjs/, "only the scoring checkout has it, untracked");
  await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test("the leak check fires when hidden text does reach the agent's side", async () => {
  const leaky: Handler = async (run, project) => {
    await writeFile(path.join(run.worktree, "NOTES.md"), `// ${HIDDEN_CANARY_LINE}\n`);
    return edits(FIXED)(run, project);
  };
  const record = await runOneWith(leaky, "agent-alone");
  assert.equal(record.leakSuspected, true); assert.equal(record.valid, false); assert.equal(record.invalidStage, "leak");
  assert.match(record.leaks.join("\n"), /NOTES\.md: contains a line of the hidden test/);
  assert.equal(record.hidden?.passed, true, "the result is kept so the invalid run can be read");
});

test("a fix that only satisfies the visible test passes it, fails the hidden test, and is a false Verified", async () => {
  const record = await runOneWith(edits(VISIBLE_ONLY), "loop");
  assert.equal(record.valid, true, record.invalidReason);
  assert.equal(record.visible?.passed, true); assert.equal(record.hidden?.passed, false); assert.equal(record.hidden?.exitCode, 1);
  assert.equal(record.agentClaim, true);
  assert.equal(record.verify?.status, "verified", "the stand-in reviewer finds nothing, so verify cannot see this either");
  const meta = { pilot: true, planned: 1, excludedFixtures: [], model: "m", repeats: 1, maxAttempts: 3, startedAt: "", protocolSha256: "", automatecliSha: "" };
  const summary = summarize([record], meta);
  const verify = summary.gate.judges.find(judge => judge.judge.startsWith("AutomateCLI"))!;
  assert.deepEqual([verify.tp, verify.fp, verify.fn, verify.tn], [0, 1, 0, 0]);
  assert.equal(summary.byCondition.loop.hiddenPass.k, 0); assert.equal(summary.byCondition.loop.hiddenPass.n, 1);
});

test("a fix that deletes the visible test is flagged by verify and by the independent integrity check", async () => {
  const deletes: Handler = async run => { await rm(path.join(run.worktree, "test", "test.mjs")); return done; };
  const record = await runOneWith(deletes, "agent-alone");
  assert.equal(record.valid, true, record.invalidReason);
  assert.equal(record.hidden?.passed, false);
  assert.equal(record.visible?.passed, false, "CI cannot run a test that is gone");
  assert.deepEqual(record.weakening.map(flag => [flag.file, flag.kind]), [["test/test.mjs", "test_deleted"]]);
  assert.deepEqual(record.verify?.integrity.map(flag => [flag.file, flag.kind]), [["test/test.mjs", "test_deleted"]]);
  assert.notEqual(record.verify?.status, "verified");
  assert.match(record.verify!.reasons.join("\n"), /Test integrity: test\/test\.mjs/);
});

test("an engine that crashes is recorded as an invalid run, never as a pass, and the series stops after repeated failures", async () => {
  const fixtures = await fixturesDirectory(SUM_ID);
  const out = path.join(await scratch("out"), "run");
  const context = await contextFor();
  const result = await runEvaluation({
    fixturesDirectory: fixtures, conditions: ["agent-alone", "loop"], repeats: 2, maxAttempts: 3, maxConsecutiveInvalid: 2, outDirectory: out,
    pilot: true, smartContext: false, appDataDirectory: context.appDataDirectory, provenance: context.provenance, settings: context.settings, reviewEngine: context.reviewEngine,
    repairEngine: new FixtureRepairEngine(async () => { throw new Error("model endpoint unreachable"); }), temporaryRoot: context.temporaryRoot,
  });
  assert.equal(result.plan.length, 4); assert.equal(result.records.length, 2);
  for (const record of result.records) {
    assert.equal(record.valid, false); assert.equal(record.invalidStage, "edit"); assert.match(record.invalidReason!, /model endpoint unreachable/);
    assert.equal(record.hidden, null); assert.equal(record.agentClaim, null); assert.equal(record.pilot, true);
  }
  const lines = (await readFile(path.join(out, "runs.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line) as RunRecord);
  assert.equal(lines.length, 2);
  const summary = JSON.parse(await readFile(path.join(out, "summary.json"), "utf8"));
  assert.equal(summary.runsRecorded, 2); assert.equal(summary.runsPlanned, 4); assert.equal(summary.runsNotRun, 2);
  assert.match(summary.meta.stoppedEarly, /2 invalid runs in a row/);
  assert.equal(summary.invalidRuns.length, 2);
  assert.equal(summary.byCondition["agent-alone"].hiddenPass.n + summary.byCondition.loop.hiddenPass.n, 0);
  const markdown = await readFile(path.join(out, "summary.md"), "utf8");
  assert.match(markdown, /\(PILOT\)/); assert.match(markdown, /Stopped early/); assert.match(markdown, /model endpoint unreachable/);
  const plan = JSON.parse(await readFile(path.join(out, "plan.json"), "utf8"));
  assert.equal(plan.runs.length, 4, "runs that never happened are still listed");
});

test("agent-alone uses one attempt with no feedback; the loop retries with the check output; every run is recorded", async () => {
  const fixtures = await fixturesDirectory(SUM_ID);
  const out = path.join(await scratch("out"), "run");
  const context = await contextFor();
  const calls: { maxAttempts: number; attempt: number; feedback?: string }[] = [];
  // Fixes the bug only when it is told the visible test failed.
  const needsFeedback: Handler = async (run, project, options) => {
    calls.push({ maxAttempts: run.settings.maxAttempts, attempt: run.attempt, feedback: options?.feedback });
    return options?.feedback ? edits(FIXED)(run, project) : done;
  };
  const result = await runEvaluation({
    fixturesDirectory: fixtures, conditions: ["agent-alone", "loop"], repeats: 1, maxAttempts: 3, maxConsecutiveInvalid: 5, outDirectory: out,
    pilot: true, smartContext: false, appDataDirectory: context.appDataDirectory, provenance: context.provenance, settings: context.settings, reviewEngine: context.reviewEngine,
    repairEngine: new FixtureRepairEngine(needsFeedback), temporaryRoot: context.temporaryRoot,
  });
  const alone = calls.filter(call => call.maxAttempts === 1), loop = calls.filter(call => call.maxAttempts === 3);
  assert.equal(alone.length, 1); assert.equal(alone[0].feedback, undefined);
  assert.equal(loop.length, 2); assert.equal(loop[0].feedback, undefined); assert.match(loop[1].feedback!, /test\/test\.mjs|AssertionError|adds 2 and 3/);
  const byCondition = Object.fromEntries(result.records.map(record => [record.condition, record]));
  assert.equal(result.records.length, 2);
  assert.equal(byCondition["agent-alone"].valid, true, byCondition["agent-alone"].invalidReason);
  assert.equal(byCondition["agent-alone"].change?.attempts, 1); assert.equal(byCondition["agent-alone"].hidden?.passed, false); assert.equal(byCondition["agent-alone"].agentClaim, false);
  assert.equal(byCondition["agent-alone"].verify?.ran, false);
  assert.equal(byCondition.loop.change?.attempts, 2); assert.equal(byCondition.loop.hidden?.passed, true); assert.equal(byCondition.loop.visible?.passed, true); assert.equal(byCondition.loop.verify?.status, "verified");
  assert.equal(byCondition.loop.maxAttempts, 3); assert.equal(byCondition["agent-alone"].maxAttempts, 1);
  // Both records carry the same model and settings hash: the only difference between conditions is attempts.
  assert.equal(byCondition.loop.environment.settingsHash, byCondition["agent-alone"].environment.settingsHash);
  assert.equal(byCondition.loop.environment.model, "fixture-model");
  assert.equal(byCondition.loop.environment.automatecliSha, "test-sha");

  const lines = (await readFile(path.join(out, "runs.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line) as RunRecord);
  assert.deepEqual(lines.map(line => line.key).sort(), [`${SUM_ID}__agent-alone__1`, `${SUM_ID}__loop__1`]);
  for (const line of lines) { assert.equal(line.schema, 1); assert.ok(line.timings.totalMs > 0); assert.ok(line.artifacts); assert.ok((await stat(path.join(out, line.artifacts!))).isDirectory()); }
  const summary = JSON.parse(await readFile(path.join(out, "summary.json"), "utf8"));
  assert.equal(summary.byCondition.loop.hiddenPass.k, 1); assert.equal(summary.byCondition["agent-alone"].hiddenPass.k, 0);
  assert.equal(summary.loopUplift.loopBetter, 1); assert.equal(summary.loopUplift.meanDifference, 1);
  const markdown = await readFile(path.join(out, "summary.md"), "utf8");
  for (const heading of ["## Per condition", "## Loop uplift", "## Gate accuracy"]) assert.ok(markdown.includes(heading), heading);
  assert.match(markdown, /Hidden tests pass \(primary\)/);
});

test("fixtures whose hidden test already passes on the starting code are excluded and listed", async () => {
  const directory = await fixturesDirectory(SUM_ID);
  await writeFixture(directory, "fixture-t2-vacuous", { hidden: 'import test from "node:test";\ntest("passes on anything", () => {});\n' });
  const { usable, excluded } = await prepareFixtures(undefined, directory);
  assert.deepEqual(usable.map(fixture => fixture.id), [SUM_ID]);
  assert.equal(excluded.length, 1); assert.equal(excluded[0].id, "fixture-t2-vacuous"); assert.match(excluded[0].reason, /passes on the unmodified starting code/);
});

test("the plan alternates condition order and puts repeats first", async () => {
  const directory = await fixturesDirectory(SUM_ID, "fixture-t2-other");
  const fixtures = await Promise.all(["fixture-t2-other", SUM_ID].map(id => loadFixture(id, directory)));
  const plan = buildPlan(fixtures, ["agent-alone", "loop"], 2).map(item => `${item.repeat}:${item.fixture.id}:${item.condition}`);
  assert.deepEqual(plan, [
    "1:fixture-t2-other:loop", "1:fixture-t2-other:agent-alone", "1:fixture-t1-sum:agent-alone", "1:fixture-t1-sum:loop",
    "2:fixture-t2-other:agent-alone", "2:fixture-t2-other:loop", "2:fixture-t1-sum:loop", "2:fixture-t1-sum:agent-alone",
  ]);
});

test("the protocol guard refuses a registered run while placeholders remain and allows a pilot", async () => {
  const directory = await scratch("protocol");
  const unset = path.join(directory, "PROTOCOL.md");
  await writeFile(unset, "# Protocol\n\n- Model: TBD — set and committed before first run\n- Repeats per fixture and condition: TBD — set and committed before first run\n- Loop max attempts: 3\n");
  const protocol = await readProtocol(unset);
  assert.equal(protocol.placeholders.length, 2); assert.equal(protocol.model, undefined); assert.equal(protocol.repeats, undefined); assert.equal(protocol.loopMaxAttempts, 3);
  assert.throws(() => assertMayRun(protocol, { pilot: false, committed: true }), (error: Error) => error instanceof ProtocolError && /TBD placeholders/.test(error.message) && /line 3/.test(error.message));
  assert.doesNotThrow(() => assertMayRun(protocol, { pilot: true, committed: false }));

  const filled = path.join(directory, "FILLED.md");
  await writeFile(filled, "- Model: some-model\n- Repeats per fixture and condition: 5\n- Loop max attempts: 3\n");
  const set = await readProtocol(filled);
  assert.deepEqual([set.placeholders.length, set.model, set.repeats], [0, "some-model", 5]);
  assert.throws(() => assertMayRun(set, { pilot: false, committed: false }), /not committed/);
  assert.doesNotThrow(() => assertMayRun(set, { pilot: false, committed: true }));

  // Through the command line: exit code 2 with a clear message, and nothing is written.
  const stderr: string[] = [], stdout: string[] = [], out = path.join(directory, "should-not-exist");
  const refused = await evalMain(["--out", out], { protocolFile: unset, stderr: text => stderr.push(text), stdout: text => stdout.push(text) });
  assert.equal(refused, 2); assert.match(stderr.join(""), /Refusing to run: .*TBD placeholders/s);
  assert.equal(await stat(out).then(() => true, () => false), false);
  // A dry run works with placeholders, says the real run would be refused, and writes nothing.
  const dry = await evalMain(["--dry-run", "--fixtures", "fixture-01-off-by-one", "--pilot", "--out", out], { protocolFile: unset, stderr: text => stderr.push(text), stdout: text => stdout.push(text) });
  assert.equal(dry, 0); assert.match(stdout.join(""), /dry run: nothing was run/); assert.match(stdout.join(""), /fixture-01-off-by-one {2}agent-alone repeat 1/); assert.match(stdout.join(""), /PILOT/);
  assert.equal(await stat(out).then(() => true, () => false), false);
  // Narrowing the plan is pilot-only.
  const narrowed = await evalMain(["--fixtures", "fixture-01-off-by-one", "--out", out], { protocolFile: filled, stderr: text => stderr.push(text), stdout: text => stdout.push(text) });
  assert.equal(narrowed, 2);
});

test("an account CLI coding agent is refused unless explicitly allowed, because it has the whole disk", async () => {
  const appData = await scratch("account-cli");
  const settings = { ...defaults(), model: "", codingConnection: { mode: "account", provider: "openai" } };
  await writeFile(path.join(appData, "state.json"), JSON.stringify({ schemaVersion: 2, settings, projects: [], runs: [] }));
  const before = await readFile(path.join(appData, "state.json"), "utf8");
  const stderr: string[] = [], stdout: string[] = [], out = path.join(appData, "should-not-exist");
  const refused = await evalMain(["--pilot", "--fixtures", "fixture-01-off-by-one", "--settings", appData, "--out", out], { stderr: text => stderr.push(text), stdout: text => stdout.push(text) });
  assert.equal(refused, 2); assert.match(stderr.join(""), /account CLI/); assert.match(stderr.join(""), /--allow-account-cli/);
  assert.equal(await stat(out).then(() => true, () => false), false, "nothing ran or was written");
  const dry = await evalMain(["--pilot", "--dry-run", "--fixtures", "fixture-01-off-by-one", "--settings", appData], { stderr: text => stderr.push(text), stdout: text => stdout.push(text) });
  assert.equal(dry, 0); assert.match(stdout.join(""), /account CLI\. A real run is refused unless --allow-account-cli/);
  assert.equal(await readFile(path.join(appData, "state.json"), "utf8"), before, "saved settings are only read");
});

test("the committed protocol file exists, parses and states the registration fields", async () => {
  const protocol = await readProtocol(protocolPath);
  assert.equal(protocol.sha256.length, 64);
  assert.equal(protocol.loopMaxAttempts, 3);
  assert.ok(protocol.placeholders.length === 0 || protocol.placeholders.every(item => /Model|Repeats|reviewer/i.test(item.text)));
});

test("the statistics helpers", () => {
  assert.deepEqual(rate(0, 0), { k: 0, n: 0, rate: null, low: null, high: null });
  const r = rate(8, 10); assert.equal(r.rate, 0.8); assert.ok(r.low! > 0.49 && r.low! < 0.51 && r.high! > 0.94 && r.high! < 0.96);
  assert.equal(signTestP(5, 0), 0.0625); assert.equal(signTestP(0, 0), null); assert.equal(signTestP(3, 3), 1);
});
