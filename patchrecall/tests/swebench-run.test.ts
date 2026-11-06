// An end-to-end SWE-bench run on a tiny synthetic, Python-free instance: the app's real Workflow, a stand-in agent, a stub check runner
// (a plain command in place of Docker) and a stand-in for the official harness. No model, no Docker, no Python, no network.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { defaults } from "../server/store";
import { git } from "../server/process";
import { FixtureRepairEngine, FixtureReviewEngine } from "../server/engines/fixtures";
import type { RepairOptions, RepairResult } from "../server/engines";
import type { Run, Project } from "../server/types";
import { readAgentInstances, sha256File } from "../eval/swebench/dataset";
import { StubCheckRunner } from "../eval/swebench/checks";
import { GitCacheRepoProvider } from "../eval/swebench/workspace";
import { runEvaluation, buildPlan, type EvaluationOptions } from "../eval/swebench/evaluate";
import { gradeRun, type HarnessExec } from "../eval/swebench/grade";
import type { SwebenchRunRecord } from "../eval/swebench/runner";
import type { Prediction } from "../eval/swebench/predictions";
import type { Command } from "../server/types";

const roots: string[] = [];
async function scratch(name: string) { const directory = await mkdtemp(path.join(tmpdir(), `swebench-run-${name}-`)); roots.push(directory); return directory; }
after(async () => { for (const root of roots) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {}); });

const CANARIES = { "CANARY-GOLD-PATCH-7e1c": "patch", "CANARY-TEST-PATCH-4b2f": "test_patch", "CANARY-FAIL-TO-PASS-91ad": "FAIL_TO_PASS", "CANARY-PASS-TO-PASS-c3d0": "PASS_TO_PASS", "CANARY-HINTS-5a8e": "hints_text", "CANARY-CREATED-AT-02ff": "created_at", "CANARY-DIFFICULTY-8812": "difficulty", "CANARY-GOLD-IN-UPSTREAM": "the fix commit's files" };
const BUGGY = "export function add(a, b) {\n  return a - b;\n}\n", WRONG = "export function add(a, b) {\n  return a * b;\n}\n", FIXED = "export function add(a, b) {\n  return a + b;\n}\n";
const VISIBLE_TEST = 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "../src/index.mjs";\n\ntest("adds 2 and 3", () => {\n  assert.equal(add(2, 3), 5);\n});\n';
const INSTANCE_ID = "pallets__flask-9001";

/** A fake upstream repository: the base commit, then the commit that "fixes" the issue (with a canary in it). */
async function upstream() {
  const directory = await scratch("upstream");
  const put = async (file: string, text: string) => { const target = path.join(directory, ...file.split("/")); await mkdir(path.dirname(target), { recursive: true }); await writeFile(target, text); };
  const commit = async (message: string) => { await git(directory, ["add", "-A"]); await git(directory, ["-c", "user.name=U", "-c", "user.email=u@localhost", "-c", "commit.gpgsign=false", "commit", "-q", "-m", message]); return git(directory, ["rev-parse", "HEAD"]); };
  await git(directory, ["init", "-q", "-b", "main"]);
  await put("package.json", JSON.stringify({ name: "synthetic", type: "module" })); await put("src/index.mjs", BUGGY); await put("test/test.mjs", VISIBLE_TEST);
  const baseSha = await commit("base");
  await put("src/index.mjs", FIXED); await put("gold-fix.txt", "CANARY-GOLD-IN-UPSTREAM\n");
  const fixSha = await commit("fix the issue");
  return { directory, baseSha, fixSha };
}

async function datasetFile(baseSha: string) {
  const directory = await scratch("dataset"), file = path.join(directory, "dataset.jsonl");
  const row = {
    repo: "pallets/flask", instance_id: INSTANCE_ID, base_commit: baseSha, environment_setup_commit: baseSha, version: "2.0", problem_statement: "add() subtracts instead of adding. Make add(2, 3) return 5.",
    patch: "diff --git a/x b/x\n+CANARY-GOLD-PATCH-7e1c", test_patch: "CANARY-TEST-PATCH-4b2f", FAIL_TO_PASS: '["CANARY-FAIL-TO-PASS-91ad"]', PASS_TO_PASS: '["CANARY-PASS-TO-PASS-c3d0"]',
    hints_text: "CANARY-HINTS-5a8e", created_at: "CANARY-CREATED-AT-02ff", difficulty: "CANARY-DIFFICULTY-8812",
  };
  await writeFile(file, JSON.stringify(row) + "\n");
  return file;
}

type Handler = (run: Run, project: Project, options?: RepairOptions) => Promise<RepairResult>;
const done: RepairResult = { code: 0, output: "stand-in agent finished" };
const write = (source: string): Handler => async run => { await writeFile(path.join(run.worktree, "src", "index.mjs"), source); return done; };
const STUB_COMMAND: Command = { command: process.execPath, args: ["--test", "test/test.mjs"] };

async function setup(overrides: Partial<EvaluationOptions> = {}, handler?: Handler) {
  const up = await upstream(), dataset = await datasetFile(up.baseSha), work = await scratch("work"), [instance] = await readAgentInstances(dataset);
  await mkdir(path.join(work, "tmp"), { recursive: true });
  const options: EvaluationOptions = {
    instances: [instance], conditions: ["agent-alone", "loop"], maxAttempts: 3, maxConsecutiveInvalid: 5, outDirectory: path.join(work, "out"), pilot: true,
    appDataDirectory: path.join(work, "app"), provenance: { automatecliSha: "test-sha", automatecliDirty: false, protocolSha256: "0".repeat(64), protocolCommitted: false }, datasetSha256: await sha256File(dataset),
    checkRunner: new StubCheckRunner(STUB_COMMAND), repoProvider: new GitCacheRepoProvider(path.join(work, "cache"), () => up.directory),
    settings: { ...defaults(), model: "fixture-model" }, reviewEngine: new FixtureReviewEngine(), repairEngine: handler ? new FixtureRepairEngine(handler) : undefined, temporaryRoot: path.join(work, "tmp"), ...overrides,
  };
  return { up, dataset, work, options, instance };
}

test("end to end: nothing forbidden reaches the agent; the loop beats agent-alone; predictions are official; grading fills `resolved`", async () => {
  const seen = { tasks: [] as string[], checks: [] as string[], feedback: [] as (string | undefined)[], leaks: [] as string[], scanned: 0, fixPresent: null as boolean | null, refs: "", commits: "" };
  let fixSha = "";
  const handler: Handler = async (run, project, options) => {
    seen.tasks.push(run.task); seen.checks.push(JSON.stringify(project.checks)); seen.feedback.push(options?.feedback);
    const root = path.dirname(project.path);
    const walk = async (directory: string): Promise<void> => {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        if (entry.name === ".git") continue; // object files are compressed; history is checked with git below
        const full = path.join(directory, entry.name);
        if (entry.isDirectory()) { await walk(full); continue; }
        seen.scanned++;
        if (/gold-fix/.test(entry.name)) seen.leaks.push(`${full}: a file of the fix commit`);
        const text = await readFile(full, "utf8").catch(() => "");
        for (const needle of Object.keys(CANARIES)) if (text.includes(needle)) seen.leaks.push(`${full}: ${needle}`);
      }
    };
    await walk(root);
    seen.fixPresent = Boolean(seen.fixPresent) || await git(project.path, ["cat-file", "-e", `${fixSha}^{commit}`]).then(() => true, () => false);
    // The app adds its own patchrecall/* branches for the worktree and the comparison; the agent's repository itself has main only.
    if (!seen.refs) seen.refs = (await git(project.path, ["for-each-ref", "--format=%(refname)"])).split("\n").filter(ref => !ref.startsWith("refs/heads/patchrecall/")).join("\n");
    if (!seen.commits) seen.commits = await git(project.path, ["rev-list", "--all", "--count"]);
    // First attempt: a plausible but wrong change. With check output as feedback: the fix.
    return write(options?.feedback ? FIXED : WRONG)(run, project, options);
  };
  const { up, dataset, work, options, instance } = await setup({}, handler);
  fixSha = up.fixSha;
  const result = await runEvaluation(options);

  // Leak controls.
  assert.deepEqual(seen.leaks, [], "something forbidden was visible to the agent");
  assert.ok(seen.scanned >= 10, `scanned ${seen.scanned} files`);
  assert.equal(seen.fixPresent, false, "the fix commit is not in the agent's repository");
  assert.equal(seen.refs, "refs/heads/main"); assert.equal(seen.commits, "1", "a depth-1 repository: the base commit only");
  const everything = seen.tasks.join("\n") + seen.checks.join("\n");
  for (const needle of Object.keys(CANARIES)) assert.ok(!everything.includes(needle), needle);
  assert.ok(seen.tasks.every(task => task.includes("add() subtracts instead of adding") && task.includes("pallets/flask")));
  assert.equal(new Set(seen.tasks).size, 1, "both conditions get the identical task text");
  assert.ok(!seen.checks.join("").includes(instance.problemStatement));
  assert.ok(!JSON.stringify(result.records).split(INSTANCE_ID).join("").includes("CANARY"), "no record carries a canary");

  // Runs and records.
  assert.equal(result.records.length, 2); assert.deepEqual(result.plan.map(item => item.condition), ["agent-alone", "loop"]);
  const byCondition = Object.fromEntries(result.records.map(record => [record.condition, record])) as Record<string, SwebenchRunRecord>;
  const alone = byCondition["agent-alone"], loop = byCondition.loop;
  assert.equal(alone.valid, true, alone.invalidReason); assert.equal(loop.valid, true, loop.invalidReason);
  assert.equal(alone.change?.attempts, 1); assert.equal(loop.change?.attempts, 2); assert.equal(alone.maxAttempts, 1); assert.equal(loop.maxAttempts, 3);
  assert.equal(seen.feedback.filter(Boolean).length, 1, "feedback only in the loop's second attempt"); assert.match(seen.feedback.find(Boolean)!, /adds 2 and 3|AssertionError|test\/test\.mjs/);
  assert.equal(alone.environment.settingsHash, loop.environment.settingsHash);
  assert.equal(alone.agentClaim, true);
  assert.equal(alone.ci?.passed, false); assert.equal(alone.ci?.anyTestSelected, true); assert.equal(loop.ci?.passed, true);
  assert.notEqual(alone.verify?.status, "verified"); assert.equal(alone.verify?.usable, true);
  assert.equal(loop.verify?.status, "verified"); assert.equal(loop.verify?.usable, true);
  assert.equal(loop.prediction?.empty, false); assert.ok(loop.usage.agentCalls >= 2); assert.equal(alone.usage.agentCalls, 1);
  assert.equal(loop.environment.datasetSha256, await sha256File(dataset)); assert.equal(loop.environment.checkRunner.id, "stub");
  assert.equal(alone.pilot, true);

  // Predictions in the official format, one file per condition.
  const predictions = async (condition: string) => (await readFile(path.join(result.directory, "predictions", `${condition}.jsonl`), "utf8")).trim().split("\n").map(line => JSON.parse(line) as Prediction);
  const [aloneP] = await predictions("agent-alone"), [loopP] = await predictions("loop");
  assert.deepEqual(Object.keys(loopP), ["instance_id", "model_name_or_path", "model_patch"]);
  assert.equal(loopP.model_name_or_path, "automatecli-loop"); assert.equal(aloneP.model_name_or_path, "automatecli-agent-alone"); assert.equal(loopP.instance_id, INSTANCE_ID);
  assert.match(loopP.model_patch, /^diff --git a\/src\/index\.mjs b\/src\/index\.mjs/); assert.match(loopP.model_patch, /\+  return a \+ b;/); assert.match(aloneP.model_patch, /\+  return a \* b;/);
  assert.ok(!loopP.model_patch.includes("CANARY"));
  const plan = JSON.parse(await readFile(path.join(result.directory, "plan.json"), "utf8"));
  assert.equal(plan.plannedRuns, 2); assert.equal(plan.datasetSha256, loop.environment.datasetSha256);
  const ungraded = await readFile(path.join(result.directory, "summary.md"), "utf8");
  assert.match(ungraded, /\(PILOT\)/); assert.match(ungraded, /not graded/); assert.doesNotMatch(ungraded, /## A\. Gate accuracy/);

  // Grading with a stand-in for the official harness: it reads predictions.jsonl and writes <model>.<run_id>.json.
  const commands: { command: string; args: string[]; cwd: string }[] = [];
  const resolvedIds = new Set([INSTANCE_ID]);
  const harness = (outcome: (condition: string) => "resolved" | "unresolved" | "error"): HarnessExec => async (spec, options) => {
    commands.push({ command: spec.command, args: spec.args, cwd: options.cwd });
    if (spec.args.includes("-c")) { await writeFile(options.logFile, "swebench-version=4.0.3\n"); return 0; }
    const runId = spec.args[spec.args.indexOf("--run_id") + 1];
    const lines = (await readFile(path.join(options.cwd, "predictions.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line) as Prediction);
    const model = lines[0].model_name_or_path, status = outcome(model.replace("automatecli-", ""));
    const body = { resolved_ids: status === "resolved" ? [...resolvedIds] : [], unresolved_ids: status === "unresolved" ? [INSTANCE_ID] : [], error_ids: status === "error" ? [INSTANCE_ID] : [], empty_patch_ids: [], submitted_ids: [INSTANCE_ID], schema_version: 2 };
    await writeFile(path.join(options.cwd, `${model}.${runId}.json`), JSON.stringify(body));
    return 0;
  };
  const python: Command = { command: "wsl", args: ["-d", "Ubuntu", "--", "/home/me/venv/bin/python"] };
  const graded = await gradeRun({ runDirectory: result.directory, datasetFile: dataset, python, maxWorkers: 4, expectedSwebenchVersion: "4.0.3", exec: harness(condition => condition === "loop" ? "resolved" : "unresolved") });
  const harnessCalls = commands.filter(call => !call.args.includes("-c"));
  assert.equal(harnessCalls.length, 2);
  for (const call of harnessCalls) {
    assert.equal(call.command, "wsl"); assert.deepEqual(call.args.slice(0, 4), ["-d", "Ubuntu", "--", "/home/me/venv/bin/python"]);
    assert.deepEqual(call.args.slice(4, 6), ["-m", "swebench.harness.run_evaluation"]);
    assert.equal(call.args[call.args.indexOf("--predictions_path") + 1], "predictions.jsonl"); assert.equal(call.args[call.args.indexOf("--dataset_name") + 1], "../dataset.jsonl");
    assert.equal(call.args[call.args.indexOf("--instance_ids") + 1], INSTANCE_ID);
  }
  const gradedRecords = (await readFile(path.join(result.directory, "graded.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
  assert.equal(gradedRecords.length, 2);
  assert.equal(gradedRecords.find(record => record.condition === "loop").grade.resolved, true); assert.equal(gradedRecords.find(record => record.condition === "agent-alone").grade.status, "unresolved");
  assert.equal((await readFile(path.join(result.directory, "runs.jsonl"), "utf8")).includes('"grade"'), false, "runs.jsonl is never edited");
  const summary = graded.summary!;
  assert.equal(summary.loopUplift.pairs, 1); assert.equal(summary.loopUplift.onlyLoop, 1); assert.equal(summary.loopUplift.onlyAgentAlone, 0); assert.equal(summary.loopUplift.mcnemarExactP, 1);
  assert.equal(summary.byCondition.loop.resolved.k, 1); assert.equal(summary.byCondition["agent-alone"].resolved.k, 0);
  const judge = (name: string) => summary.gate.judges.find(item => item.judge.startsWith(name))!;
  assert.equal(summary.gate.runs, 2);
  assert.deepEqual([judge("Agent's").tp, judge("Agent's").fp], [1, 1], "the agent claimed success on both patches; one was wrong");
  assert.deepEqual([judge("AutomateCLI").tp, judge("AutomateCLI").fp, judge("AutomateCLI").tn], [1, 0, 1]);
  assert.deepEqual([judge("CI-style existing tests (any").tp, judge("CI-style existing tests (any").fp, judge("CI-style existing tests (any").tn], [1, 0, 1]);
  const markdown = await readFile(path.join(result.directory, "summary.md"), "utf8");
  for (const heading of ["## Per condition", "## B. Loop uplift", "## A. Gate accuracy", "## By repository"]) assert.ok(markdown.includes(heading), heading);
  assert.match(markdown, /Exact McNemar p: 1\.0000/); assert.match(markdown, /swebench version: 4\.0\.3/);
  const gradeJson = JSON.parse(await readFile(path.join(result.directory, "grade.json"), "utf8"));
  assert.equal(gradeJson.swebenchVersion, "4.0.3"); assert.match(gradeJson.commands[0].command, /^wsl -d Ubuntu -- \/home\/me\/venv\/bin\/python -m swebench\.harness\.run_evaluation /);

  // A different swebench version than the protocol's is refused before the harness runs.
  await assert.rejects(gradeRun({ runDirectory: result.directory, datasetFile: dataset, python, maxWorkers: 4, expectedSwebenchVersion: "9.9.9", exec: harness(() => "resolved") }), /registers swebench 9\.9\.9/);
  // The harness reporting an error for an instance makes that run invalid at the grading stage; it leaves the paired analysis.
  const errored = await gradeRun({ runDirectory: result.directory, datasetFile: dataset, python, maxWorkers: 4, exec: harness(condition => condition === "agent-alone" ? "error" : "resolved") });
  const erroredAlone = errored.graded!.find(record => record.condition === "agent-alone")!;
  assert.equal(erroredAlone.valid, false); assert.equal(erroredAlone.invalidStage, "grading"); assert.equal(erroredAlone.grade?.resolved, null);
  assert.equal(errored.summary!.loopUplift.pairs, 0); assert.equal(errored.summary!.byCondition["agent-alone"].invalidByStage.grading, 1);
  // Another dataset file than the run used is refused.
  const other = path.join(work, "other.jsonl"); await writeFile(other, (await readFile(dataset, "utf8")).replace("add() subtracts", "add() adds"));
  await assert.rejects(gradeRun({ runDirectory: result.directory, datasetFile: other, python, maxWorkers: 4, ingestOnly: true }), /not the one this run used/);
});

test("the budget cap stops the series before the next run and the summary says so", async () => {
  const { options } = await setup({ budget: { calls: 1 } }, write(FIXED));
  const result = await runEvaluation(options);
  assert.equal(result.records.length, 1); assert.match(result.stoppedEarly!, /Budget: the call cap of 1 was reached/);
  const run = JSON.parse(await readFile(path.join(result.directory, "run.json"), "utf8"));
  assert.match(run.stoppedEarly, /call cap/); assert.ok(run.budget.calls >= 1);
  assert.match(await readFile(path.join(result.directory, "summary.md"), "utf8"), /Stopped early: Budget/);
  assert.equal(JSON.parse(await readFile(path.join(result.directory, "plan.json"), "utf8")).runs.length, 2, "the run that never happened is still listed");
});

test("infrastructure failures are invalid runs, never passes or failures: an engine crash, a check that cannot run, an unreachable CI environment", async () => {
  const crash = await setup({ conditions: ["agent-alone"] }, async () => { throw new Error("model endpoint unreachable"); });
  const crashed = await runEvaluation(crash.options);
  assert.equal(crashed.records[0].valid, false); assert.equal(crashed.records[0].invalidStage, "edit"); assert.match(crashed.records[0].invalidReason!, /model endpoint unreachable/);
  assert.deepEqual(crashed.predictions["agent-alone"], [], "an invalid run is not submitted for grading");

  const cannot = await setup({ conditions: ["agent-alone"], checkRunner: new StubCheckRunner({ command: process.execPath, args: ["-e", "console.log('[swebench-check] could not run: docker is not running'); process.exit(125)"] }) }, write(FIXED));
  const broken = await runEvaluation(cannot.options);
  assert.equal(broken.records[0].valid, false); assert.equal(broken.records[0].invalidStage, "check"); assert.match(broken.records[0].invalidReason!, /could not run/);
  assert.deepEqual(broken.predictions["agent-alone"], []);

  const ci = await setup({ conditions: ["agent-alone"], checkRunner: new StubCheckRunner(STUB_COMMAND, { infraFailure: "image not found" }) }, write(FIXED));
  const noCi = await runEvaluation(ci.options);
  assert.equal(noCi.records[0].valid, false); assert.equal(noCi.records[0].invalidStage, "check"); assert.match(noCi.records[0].invalidReason!, /CI-style check could not run: image not found/);
  const lines = (await readFile(path.join(noCi.directory, "runs.jsonl"), "utf8")).trim().split("\n");
  assert.equal(lines.length, 1, "kept in runs.jsonl");
});

test("an agent that changes nothing is a valid run with an empty prediction, and the plan alternates condition order", async () => {
  const { options, instance } = await setup({ conditions: ["agent-alone"] }, async () => done);
  const result = await runEvaluation(options);
  const [record] = result.records;
  assert.equal(record.valid, true, record.invalidReason); assert.equal(record.change?.hasPatch, false); assert.equal(record.agentClaim, false); assert.equal(record.ci, null);
  assert.equal(record.verify?.ran, false); assert.equal(record.prediction?.empty, true);
  assert.equal(result.predictions["agent-alone"][0].model_patch, "", "submitted as an empty patch; the harness counts it as unresolved");
  const two = [instance, { ...instance, instanceId: "pallets__flask-9002" }];
  assert.deepEqual(buildPlan(two, ["agent-alone", "loop"]).map(item => `${item.instance.instanceId}:${item.condition}`), ["pallets__flask-9001:agent-alone", "pallets__flask-9001:loop", "pallets__flask-9002:loop", "pallets__flask-9002:agent-alone"]);
});
