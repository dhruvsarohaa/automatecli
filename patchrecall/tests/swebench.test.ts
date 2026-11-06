// The SWE-bench evaluation harness: leak controls, instance selection, test selection, Docker command, predictions, grading and guards.
// No model, no Docker, no Python and no network are used. The dataset in tests/swebench-data is synthetic.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defaults } from "../server/store";
import { execute, git } from "../server/process";
import { projectEnvironment } from "../server/env";
import { AGENT_FIELDS, agentTask, toAgentView, DatasetError, type AgentInstance } from "../eval/swebench/agent-view";
import { readAgentInstances, sha256File } from "../eval/swebench/dataset";
import { selectInstances, serializeSelection, allocate, mulberry32 } from "../eval/swebench/select";
import { LAYOUTS, instanceImage, layoutFor, selectTests, testCommand, UnsupportedRepository } from "../eval/swebench/repos";
import { containerScript, DockerCheckRunner, runCheck, StubCheckRunner, checkMain, DEFAULT_DOCKER, type ContainerExec, INFRA_EXIT_CODE } from "../eval/swebench/checks";
import { harnessArguments, parseHarnessReport, reportFileName, renderCommand, GradeError, type HarnessExec } from "../eval/swebench/grade";
import { goldPredictions } from "../eval/swebench/gold";
import { conditionModelName, rawDiff, writePredictions } from "../eval/swebench/predictions";
import { mcnemarExactP } from "../eval/swebench/summary";
import { costFromText, BudgetTracker } from "../eval/swebench/budget";
import { readSwebenchProtocol, assertRegistered, swebenchProtocolPath } from "../eval/swebench/protocol";
import { main as swebenchMain } from "../cli/swebench";
import { rate } from "../eval/summary";

const here = path.dirname(fileURLToPath(import.meta.url));
const DATASET = path.join(here, "swebench-data", "synthetic-dataset.jsonl");
const SAMPLE_REPORT = path.join(here, "swebench-data", "sample-harness-report.json");
const CANARIES = ["CANARY-GOLD-PATCH-7e1c", "CANARY-TEST-PATCH-4b2f", "CANARY-FAIL-TO-PASS-91ad", "CANARY-PASS-TO-PASS-c3d0", "CANARY-HINTS-5a8e", "CANARY-CREATED-AT-02ff", "CANARY-DIFFICULTY-8812"];
const sourceRoot = path.resolve(here, "..");

const roots: string[] = [];
async function scratch(name: string) { const directory = await mkdtemp(path.join(tmpdir(), `swebench-test-${name}-`)); roots.push(directory); return directory; }
after(async () => { for (const root of roots) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {}); });

const capture = () => { const out: string[] = [], err: string[] = []; return { out, err, deps: { stdout: (text: string) => { out.push(text); }, stderr: (text: string) => { err.push(text); } } }; };

// ---------------------------------------------------------------------------------------------------------------- agent view and leaks

test("the agent view has exactly six fields and structurally cannot carry the forbidden ones", async () => {
  const instances = await readAgentInstances(DATASET);
  assert.equal(instances.length, 12);
  for (const instance of instances) {
    assert.deepEqual(Object.keys(instance).sort(), ["baseCommit", "environmentSetupCommit", "instanceId", "problemStatement", "repo", "version"]);
    assert.ok(Object.isFrozen(instance));
    const everything = JSON.stringify(instance) + agentTask(instance);
    for (const canary of CANARIES) assert.ok(!everything.includes(canary), `${instance.instanceId} carries ${canary}`);
  }
  assert.equal(AGENT_FIELDS.length, 6);
  // A field added to the dataset later does not get through either: the view is built by picking.
  const view = toAgentView({ ...JSON.parse((await readFile(DATASET, "utf8")).split("\n")[0]), brand_new_field: "NEW-FIELD-CANARY" });
  assert.ok(!JSON.stringify(view).includes("NEW-FIELD-CANARY"));
  const x: AgentInstance = instances[0];
  // @ts-expect-error the view has no gold patch
  void x.patch;
  // @ts-expect-error the view has no test patch
  void x.test_patch;
  // @ts-expect-error the view has no failing-test list
  void x.FAIL_TO_PASS;
  // @ts-expect-error the view has no passing-test list
  void x.PASS_TO_PASS;
  // @ts-expect-error hints are excluded
  void x.hints_text;
  assert.throws(() => toAgentView({ instance_id: "bad id", repo: "a/b" }), DatasetError);
  const firstRow = JSON.parse((await readFile(DATASET, "utf8")).split("\n")[0]);
  assert.throws(() => toAgentView({ ...firstRow, base_commit: "main" }), /full commit hash/);
});

test("check commands are built from the agent view and git hashes only", async () => {
  const [instance] = await readAgentInstances(DATASET);
  const runner = new DockerCheckRunner();
  const command = runner.commandFor(instance, { baseSha: instance.baseCommit, selectHeadSha: "a".repeat(40) });
  const text = JSON.stringify(command);
  for (const canary of CANARIES) assert.ok(!text.includes(canary));
  assert.ok(!text.includes(instance.problemStatement), "not even the problem statement is in the check command");
  assert.ok(command.args.includes(instance.instanceId) && command.args.includes(instance.repo) && command.args.includes(instance.baseCommit));
});

test("source scan: only gold.ts and the command line that calls it name the gold fields, and nothing else imports gold.ts", async () => {
  const files = [...(await readdir(path.join(sourceRoot, "eval", "swebench"))).filter(name => name.endsWith(".ts")).map(name => path.join(sourceRoot, "eval", "swebench", name)), path.join(sourceRoot, "cli", "swebench.ts")];
  assert.ok(files.length >= 12);
  const forbidden = /\b(?:test_patch|FAIL_TO_PASS|PASS_TO_PASS|hints_text)\b|["'`]patch["'`]/;
  for (const file of files) {
    const text = await readFile(file, "utf8"), name = path.basename(file);
    if (name === "gold.ts") continue;
    assert.doesNotMatch(text, forbidden, `${name} names a gold field`);
    if (name !== "swebench.ts") assert.doesNotMatch(text, /from ["']\.\/gold["']/, `${name} imports gold.ts`);
  }
  const gold = await readFile(path.join(sourceRoot, "eval", "swebench", "gold.ts"), "utf8");
  const imports = [...gold.matchAll(/^import .* from ["']([^"']+)["']/gm)].map(match => match[1]);
  assert.deepEqual(imports.sort(), ["./predictions", "node:fs/promises"], "gold.ts imports nothing from the agent side");
  assert.match(gold, /"patch"/);
  assert.doesNotMatch(gold, /hints_text|test_patch|FAIL_TO_PASS|PASS_TO_PASS/);
});

test("gold-check is the only reader of the gold patch", async () => {
  const [prediction] = await goldPredictions(DATASET, ["django__django-1001"]);
  assert.equal(prediction.model_name_or_path, "automatecli-gold-check");
  assert.match(prediction.model_patch, /CANARY-GOLD-PATCH-7e1c/);
  await assert.rejects(goldPredictions(DATASET, ["nope__nope-1"]), /not in/);
  // The agent-side loader of the same file never returns it.
  assert.ok(!JSON.stringify(await readAgentInstances(DATASET)).includes("CANARY-GOLD-PATCH"));
});

// ---------------------------------------------------------------------------------------------------------------- selection

test("select is deterministic, independent of row order, stratified by repository, and the pilot is a subset", async () => {
  const instances = await readAgentInstances(DATASET);
  const a = selectInstances(instances, { count: 6, pilotCount: 3 }), b = selectInstances([...instances].reverse(), { count: 6, pilotCount: 3 });
  assert.deepEqual(a, b);
  assert.equal(serializeSelection(a), serializeSelection(b));
  assert.equal(a.instances.length, 6); assert.equal(a.pilot.length, 3);
  assert.ok(a.pilot.every(id => a.instances.includes(id)));
  assert.deepEqual(Object.fromEntries(Object.entries(a.perRepo).map(([repo, item]) => [repo, item.selected])), { "django/django": 3, "pallets/flask": 1, "psf/requests": 1, "sympy/sympy": 1 });
  assert.notDeepEqual(selectInstances(instances, { count: 6, pilotCount: 3, seed: 1 }).instances, a.instances);
  assert.equal(a.seed, 20261106);
  // Largest remainder: quotas of 46.2 / 15 / 8.8 / 6.8 / ... style shares sum exactly to the count.
  const quotas = allocate({ "django/django": 231, "sympy/sympy": 75, "sphinx-doc/sphinx": 44, "matplotlib/matplotlib": 34, "scikit-learn/scikit-learn": 32, "pydata/xarray": 22, "astropy/astropy": 22, "pytest-dev/pytest": 19, "pylint-dev/pylint": 10, "psf/requests": 8, "mwaskom/seaborn": 2, "pallets/flask": 1 }, 100);
  assert.equal(Object.values(quotas).reduce((x, y) => x + y, 0), 100);
  assert.equal(quotas["django/django"], 46); assert.equal(quotas["sympy/sympy"], 15); assert.equal(quotas["pallets/flask"], 0);
  const random = mulberry32(42), again = mulberry32(42);
  assert.deepEqual([random(), random()], [again(), again()]);
  assert.throws(() => selectInstances(instances, { count: 99 }), /Cannot select/);
});

test("the select command prints and writes the selection, and --verify notices a different one", async () => {
  const directory = await scratch("select"), file = path.join(directory, "instances.json");
  const first = capture();
  assert.equal(await swebenchMain(["select", "--dataset", DATASET, "--count", "6", "--pilot-count", "3", "--out", file], first.deps), 0);
  const text = first.out.join("");
  assert.match(text, /Seed 20261106: 6 of 12 instances, pilot 3/);
  assert.match(text, /django\/django +6 available +3 selected/);
  const written = JSON.parse(await readFile(file, "utf8"));
  assert.equal(written.datasetSha256, await sha256File(DATASET));
  const same = capture();
  assert.equal(await swebenchMain(["select", "--dataset", DATASET, "--count", "6", "--pilot-count", "3", "--verify", file], same.deps), 0);
  const different = capture();
  assert.equal(await swebenchMain(["select", "--dataset", DATASET, "--count", "6", "--pilot-count", "3", "--seed", "7", "--verify", file], different.deps), 1);
  assert.match(different.out.join(""), /differs/);
});

// ---------------------------------------------------------------------------------------------------------------- which tests the check runs

const names = (selection: ReturnType<typeof selectTests>) => selection.targets.map(target => target.arg);
const change = (...paths: string[]) => paths.map(path => ({ status: "M", path }));

test("test selection for Django maps source modules to test apps by shared words, and test files to dotted labels", () => {
  const files = ["tests/runtests.py", "tests/queries/tests.py", "tests/queries/models.py", "tests/queries/test_qs_combinators.py", "tests/basic/tests.py", "tests/model_fields/tests.py", "tests/related/tests.py", "tests/admin_views/tests.py", "tests/utils_tests/test_text.py", "django/db/models/query.py"];
  assert.deepEqual(names(selectTests("django/django", change("django/db/models/query.py"), files)), ["queries"]);
  assert.deepEqual(names(selectTests("django/django", change("django/db/models/fields/related.py"), files)), ["model_fields", "related"]);
  assert.deepEqual(names(selectTests("django/django", change("django/contrib/admin/views/main.py"), files)), ["admin_views"]);
  assert.deepEqual(names(selectTests("django/django", change("django/utils/text.py"), files)), ["utils_tests"]);
  assert.deepEqual(names(selectTests("django/django", change("tests/queries/test_qs_combinators.py"), files)), ["queries.test_qs_combinators"]);
  assert.deepEqual(names(selectTests("django/django", change("tests/queries/models.py"), files)), ["queries"], "a support file in a test app selects the app");
  assert.deepEqual(testCommand("django/django", selectTests("django/django", change("django/db/models/query.py"), files).targets), ["python", "tests/runtests.py", "--verbosity", "1", "--parallel", "1", "--noinput", "queries"]);
  const nothing = selectTests("django/django", change("django/db/models/sql/compiler.py", "docs/index.txt"), files);
  assert.deepEqual(nothing.targets, []); assert.match(nothing.notes.join("\n"), /no test app shares a word/);
});

test("test selection for the pytest-style repositories follows each repository's own layout", () => {
  const sel = (repo: string, changed: string[], files: string[]) => names(selectTests(repo, change(...changed), files));
  assert.deepEqual(sel("sympy/sympy", ["sympy/core/mul.py"], ["sympy/core/tests/test_mul.py", "sympy/core/mul.py"]), ["sympy/core/tests/test_mul.py"]);
  assert.deepEqual(testCommand("sympy/sympy", selectTests("sympy/sympy", change("sympy/core/mul.py"), ["sympy/core/tests/test_mul.py"]).targets), ["python", "bin/test", "-C", "--verbose", "sympy/core/tests/test_mul.py"]);
  assert.deepEqual(sel("matplotlib/matplotlib", ["lib/matplotlib/axes/_axes.py"], ["lib/matplotlib/tests/test_axes.py"]), ["lib/matplotlib/tests/test_axes.py"]);
  assert.deepEqual(sel("scikit-learn/scikit-learn", ["sklearn/linear_model/_ridge.py"], ["sklearn/linear_model/tests/test_ridge.py"]), ["sklearn/linear_model/tests/test_ridge.py"]);
  assert.deepEqual(sel("pydata/xarray", ["xarray/core/dataset.py"], ["xarray/tests/test_dataset.py", "xarray/tests/test_variable.py"]), ["xarray/tests/test_dataset.py"]);
  assert.deepEqual(sel("pytest-dev/pytest", ["src/_pytest/config/__init__.py"], ["testing/test_config.py"]), ["testing/test_config.py"]);
  assert.deepEqual(sel("astropy/astropy", ["astropy/units/quantity.py"], ["astropy/units/tests/test_quantity.py"]), ["astropy/units/tests/test_quantity.py"]);
  assert.deepEqual(sel("pylint-dev/pylint", ["pylint/checkers/variables.py"], ["tests/checkers/unittest_variables.py"]), ["tests/checkers/unittest_variables.py"]);
  assert.deepEqual(sel("psf/requests", ["requests/utils.py"], ["tests/test_utils.py", "tests/test_requests.py"]), ["tests/test_utils.py"]);
  assert.deepEqual(sel("psf/requests", ["requests/sessions.py"], ["tests/test_requests.py"]), ["tests/test_requests.py"], "the repository's main test file is the fallback");
  assert.deepEqual(sel("mwaskom/seaborn", ["seaborn/_core/plot.py"], ["tests/_core/test_plot.py"]), ["tests/_core/test_plot.py"]);
  assert.deepEqual(sel("pallets/flask", ["src/flask/app.py"], ["tests/test_basic.py"]), [], "flask names are loose, so nothing relates");
  assert.deepEqual(sel("sphinx-doc/sphinx", ["sphinx/ext/autodoc/typehints.py"], ["tests/test_ext_autodoc_typehints.py", "tests/test_ext_autodoc.py"]), ["tests/test_ext_autodoc_typehints.py"]);
  assert.deepEqual(sel("sphinx-doc/sphinx", ["sphinx/builders/html/__init__.py"], ["tests/test_build_html.py", "tests/test_build.py"]), ["tests/test_build_html.py"]);
  // A changed test file runs itself. Deleted files, non-Python files and files whose name would not be a safe argument are ignored.
  assert.deepEqual(sel("psf/requests", ["tests/test_utils.py"], ["tests/test_utils.py"]), ["tests/test_utils.py"]);
  assert.deepEqual(names(selectTests("psf/requests", [{ status: "D", path: "requests/utils.py" }, { status: "M", path: "README.md" }, { status: "M", path: "tests/test utils.py" }], ["tests/test_utils.py", "tests/test utils.py"])), []);
});

test("test selection is deterministic: input order does not change the result, and the number of targets is capped", () => {
  const files = Array.from({ length: 10 }, (_, i) => `pkg${i}/tests/test_m${i}.py`);
  const changes = Array.from({ length: 10 }, (_, i) => ({ status: "M", path: `pkg${i}/m${i}.py` }));
  const a = selectTests("astropy/astropy", changes, files), b = selectTests("astropy/astropy", [...changes].reverse(), [...files].reverse());
  assert.deepEqual(a, b);
  assert.equal(a.targets.length, 6); assert.match(a.notes.join("\n"), /4 further target\(s\) not run/);
  assert.throws(() => selectTests("octocat/hello-world", [], []), UnsupportedRepository);
  assert.throws(() => layoutFor("nobody/nothing"));
});

test("every one of the 12 Verified repositories has a layout, and the unverified ones say why", () => {
  const expected = ["astropy/astropy", "django/django", "matplotlib/matplotlib", "mwaskom/seaborn", "pallets/flask", "psf/requests", "pydata/xarray", "pylint-dev/pylint", "pytest-dev/pytest", "scikit-learn/scikit-learn", "sphinx-doc/sphinx", "sympy/sympy"];
  assert.deepEqual(LAYOUTS.map(layout => layout.repo).sort(), expected);
  assert.deepEqual(LAYOUTS.filter(layout => layout.status === "unverified").map(layout => layout.repo).sort(), ["astropy/astropy", "matplotlib/matplotlib", "pylint-dev/pylint", "sphinx-doc/sphinx", "sympy/sympy"]);
  for (const layout of LAYOUTS) assert.ok(layout.unverified.length > 5, layout.repo);
  assert.equal(instanceImage("django__django-11099"), "swebench/sweb.eval.x86_64.django_1776_django-11099:latest");
  assert.equal(instanceImage("Sympy__Sympy-1", { namespace: "me", tag: "v1" }), "me/sweb.eval.x86_64.sympy_1776_sympy-1:v1");
});

// ---------------------------------------------------------------------------------------------------------------- Docker check

async function makeRepository(files: Record<string, string>) {
  const directory = await scratch("repo");
  const commit = async (message: string) => { await git(directory, ["add", "-A"]); await git(directory, ["-c", "user.name=T", "-c", "user.email=t@localhost", "-c", "commit.gpgsign=false", "commit", "-q", "-m", message]); return git(directory, ["rev-parse", "HEAD"]); };
  const write = async (changes: Record<string, string>) => { for (const [file, text] of Object.entries(changes)) { const target = path.join(directory, ...file.split("/")); await mkdir(path.dirname(target), { recursive: true }); await writeFile(target, text); } };
  await git(directory, ["init", "-q", "-b", "main"]);
  await write(files);
  return { directory, write, commit };
}
const REQUESTS = { instanceId: "psf__requests-9001", repo: "psf/requests" };

test("the Docker check pipes the candidate diff into a fresh container, offline, and runs only the related tests", async () => {
  const repo = await makeRepository({ "requests/utils.py": "def f():\n    return 1\n", "tests/test_utils.py": "def test_f():\n    pass\n", "tests/test_requests.py": "" });
  const base = await repo.commit("base");
  await repo.write({ "requests/utils.py": "def f():\n    return 2\n" });
  const head = await repo.commit("change");
  const calls: { spec: Parameters<ContainerExec>[0]; input: string }[] = [];
  const exec = (code: number | null, extra: { timedOut?: boolean } = {}): ContainerExec => async (spec, options) => { calls.push({ spec, input: options.input }); return { code, output: `container output ${code}`, timedOut: extra.timedOut ?? false }; };

  const pass = await runCheck({ instance: REQUESTS, repository: repo.directory, baseSha: base, headSha: head, docker: DEFAULT_DOCKER, exec: exec(0) });
  assert.equal(pass.passed, true); assert.deepEqual(pass.selected, ["tests/test_utils.py"]); assert.equal(pass.noTestsSelected, false);
  const { spec, input } = calls[0];
  assert.equal(spec.command, "docker");
  for (const expected of ["run", "--rm", "-i", "--pull=never", "--network", "none", "--security-opt", "no-new-privileges", "swebench/sweb.eval.x86_64.psf_1776_requests-9001:latest", "bash", "-c"]) assert.ok(spec.args.includes(expected), expected);
  assert.equal(spec.args[spec.args.indexOf("--network") + 1], "none");
  const script = spec.args[spec.args.length - 1];
  assert.match(script, /conda activate testbed && cd \/testbed/); assert.match(script, /git apply --whitespace=nowarn \/tmp\/candidate\.patch/); assert.match(script, /timeout 600 'python' '-m' 'pytest'.*'tests\/test_utils\.py'/);
  assert.doesNotMatch(script, /test_requests\.py/);
  assert.match(input, /^diff --git a\/requests\/utils\.py b\/requests\/utils\.py/); assert.match(input, /\+    return 2\n$/, "the patch is sent whole, with its final newline");

  assert.equal((await runCheck({ instance: REQUESTS, repository: repo.directory, baseSha: base, headSha: head, docker: DEFAULT_DOCKER, exec: exec(1) })).passed, false);
  const infra = await runCheck({ instance: REQUESTS, repository: repo.directory, baseSha: base, headSha: head, docker: DEFAULT_DOCKER, exec: exec(INFRA_EXIT_CODE) });
  assert.equal(infra.passed, false); assert.match(infra.infraError!, /container output 125/);
  const missingDocker = await runCheck({ instance: REQUESTS, repository: repo.directory, baseSha: base, headSha: head, docker: DEFAULT_DOCKER, exec: exec(null) });
  assert.match(missingDocker.infraError!, /Docker could not run the check/);
  const timeout = await runCheck({ instance: REQUESTS, repository: repo.directory, baseSha: base, headSha: head, docker: DEFAULT_DOCKER, exec: exec(null, { timedOut: true }) });
  assert.equal(timeout.timedOut, true); assert.equal(timeout.passed, false); assert.equal(timeout.infraError, undefined, "a timeout is a failing check, not a setup failure");

  // Nothing related changed: the check passes without starting a container, and says so.
  await repo.write({ "README.md": "hello\n" });
  const readme = await repo.commit("docs");
  const before = calls.length;
  const none = await runCheck({ instance: REQUESTS, repository: repo.directory, baseSha: head, headSha: readme, docker: DEFAULT_DOCKER, exec: exec(0) });
  assert.equal(none.passed, true); assert.equal(none.noTestsSelected, true); assert.equal(calls.length, before);

  // Verify's baseline phase tests the base commit with the tests the candidate selected.
  const baselineCalls = calls.length;
  await runCheck({ instance: REQUESTS, repository: repo.directory, baseSha: base, headSha: base, selectHeadSha: head, docker: DEFAULT_DOCKER, exec: exec(0) });
  assert.equal(calls.length, baselineCalls + 1); assert.equal(calls[calls.length - 1].input, "", "the base commit carries no candidate diff");
});

test("the container script reports setup failures as 125 and treats an empty pytest collection as a pass of nothing", () => {
  const script = containerScript(["python", "-m", "pytest", "a b.py"], 120, "pytest");
  assert.match(script, /exit 125/); assert.match(script, /\[ \$rc -eq 5 \] && rc=0/); assert.match(script, /'a b\.py'/); assert.match(script, /timeout 120 /);
  assert.doesNotMatch(containerScript(["python", "tests/runtests.py", "x"], 60, "django"), /rc -eq 5/);
  assert.match(containerScript(["x"], 60, "django"), /\[ \$rc -eq 125 \] && rc=1/, "a test run can never exit with the setup-failure code");
  assert.match(containerScript(["it's"], 1, "pytest"), /'it'\\''s'/);
});

test("the check subcommand runs from a worktree through the command the Workflow is given", async () => {
  const repo = await makeRepository({ "requests/utils.py": "x = 1\n", "tests/test_utils.py": "" });
  const base = await repo.commit("base");
  await repo.write({ "requests/utils.py": "x = 2\n" });
  await repo.commit("change");
  const command = new DockerCheckRunner().commandFor({ ...REQUESTS, baseCommit: base, environmentSetupCommit: base, problemStatement: "p", version: "1" }, { baseSha: base });
  assert.equal(command.command, process.execPath);
  const result = await execute({ command: command.command, args: [...command.args, "--print-plan"] }, { cwd: repo.directory, timeoutMs: 60_000, inheritEnv: false, env: projectEnvironment() });
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /selected: tests\/test_utils\.py/);
  const plan = JSON.parse(result.output.split("\n").find(line => line.startsWith("{"))!);
  assert.equal(plan.image, "swebench/sweb.eval.x86_64.psf_1776_requests-9001:latest"); assert.ok(plan.spec.args.includes("--network"));
  // A malformed argument is a setup failure, not a test failure.
  const bad = await execute({ command: command.command, args: [...command.args.slice(0, command.args.indexOf("--base") + 1), "not-a-sha", ...command.args.slice(command.args.indexOf("--base") + 2)] }, { cwd: repo.directory, timeoutMs: 60_000, inheritEnv: false, env: projectEnvironment() }).catch(error => (error as { result: { code: number } }).result);
  assert.equal(bad.code, 125);
  const direct: string[] = [];
  assert.equal(await checkMain(["--instance-id", "bad"], { stdout: text => direct.push(text) }), 125);
});

test("preflight lists the instance images that are not present", async () => {
  const instances = (await readAgentInstances(DATASET)).slice(0, 2);
  const seen: string[] = [];
  const runner = new DockerCheckRunner({}, async spec => { seen.push(spec.args.join(" ")); return { code: spec.args.includes(instanceImage(instances[0].instanceId)) ? 0 : 1, output: "", timedOut: false }; });
  assert.deepEqual(await runner.missing(instances), [instanceImage(instances[1].instanceId)]);
  assert.ok(seen.every(line => line.startsWith("image inspect ")));
});

// ---------------------------------------------------------------------------------------------------------------- predictions and grading

test("predictions are written in the official format and the diff is byte for byte", async () => {
  const repo = await makeRepository({ "a.txt": "one\n" });
  const base = await repo.commit("base");
  await repo.write({ "a.txt": "one\ntwo\n", "b.txt": "new\n" });
  const head = await repo.commit("change");
  const patch = await rawDiff(repo.directory, base, head);
  assert.ok(patch.endsWith("\n"), "git's own trailing newline is kept");
  const file = path.join(await scratch("predictions"), "out", "loop.jsonl");
  await writePredictions(file, [{ instance_id: "pallets__flask-1", model_name_or_path: conditionModelName("loop"), model_patch: patch }, { instance_id: "pallets__flask-2", model_name_or_path: conditionModelName("loop"), model_patch: "" }]);
  const lines = (await readFile(file, "utf8")).trimEnd().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(Object.keys(lines[0]), ["instance_id", "model_name_or_path", "model_patch"]);
  assert.equal(lines[0].model_name_or_path, "automatecli-loop"); assert.equal(lines[0].model_patch, patch); assert.equal(lines[1].model_patch, "");
  assert.equal(conditionModelName("agent-alone"), "automatecli-agent-alone");
  // The patch applies to the base commit with git apply, as the harness will do.
  await git(repo.directory, ["checkout", "-q", "--detach", base]);
  const patchFile = path.join(await scratch("patchfile"), "p.diff"); await writeFile(patchFile, patch);
  await git(repo.directory, ["apply", "--check", patchFile]);
});

test("a harness report (synthetic sample) parses into outcome sets, and malformed ones are refused", async () => {
  const report = parseHarnessReport(JSON.parse(await readFile(SAMPLE_REPORT, "utf8")));
  assert.deepEqual([...report.resolved].sort(), ["django__django-1001", "sympy__sympy-1007"]);
  assert.deepEqual([...report.unresolved].sort(), ["django__django-1002", "sympy__sympy-1008"]);
  assert.deepEqual([...report.emptyPatch], ["psf__requests-1012"]); assert.deepEqual([...report.error], ["pallets__flask-1009"]);
  assert.equal(report.schemaVersion, 2);
  assert.throws(() => parseHarnessReport({ resolved_ids: [] }), GradeError);
  assert.throws(() => parseHarnessReport({ resolved_ids: ["a__b-1"], unresolved_ids: ["a__b-1"], empty_patch_ids: [], error_ids: [] }), /both resolved and unresolved/);
  assert.throws(() => parseHarnessReport([]), /not a JSON object/);
  assert.equal(reportFileName("automatecli-loop", "run-1"), "automatecli-loop.run-1.json");
});

test("the harness command line is the official module, with relative paths, and runs in WSL when asked", () => {
  const args = harnessArguments({ datasetPath: "../dataset.jsonl", predictionsPath: "predictions.jsonl", runId: "r1-loop", maxWorkers: 4, instanceIds: ["a__b-1", "c__d-2"], namespace: "swebench", timeout: 1800 });
  assert.deepEqual(args, ["-m", "swebench.harness.run_evaluation", "--dataset_name", "../dataset.jsonl", "--split", "test", "--predictions_path", "predictions.jsonl", "--max_workers", "4", "--run_id", "r1-loop", "--instance_ids", "a__b-1", "c__d-2", "--timeout", "1800", "--namespace", "swebench"]);
  assert.equal(renderCommand({ command: "wsl", args: ["-d", "Ubuntu", "--", "/home/me/venv/bin/python", ...args.slice(0, 3)] }), "wsl -d Ubuntu -- /home/me/venv/bin/python -m swebench.harness.run_evaluation --dataset_name");
});

test("gold-check writes the pilot's gold predictions and prints the harness command; --run reads the report", async () => {
  const directory = await scratch("gold"), protocolFile = path.join(directory, "PROTOCOL.md");
  await writeFile(protocolFile, protocolText({ Instances: "6", "Pilot instances": "3" }));
  const printed = capture();
  assert.equal(await swebenchMain(["gold-check", "--dataset", DATASET, "--out", path.join(directory, "gold"), "--python", "wsl -d Ubuntu -- /home/me/venv/bin/python"], { ...printed.deps, protocolFile, committed: true }), 0);
  const lines = (await readFile(path.join(directory, "gold", "predictions.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
  assert.equal(lines.length, 3);
  assert.ok(lines.every(line => line.model_name_or_path === "automatecli-gold-check" && line.model_patch.includes("CANARY-GOLD-PATCH-7e1c")));
  assert.match(printed.out.join(""), /wsl -d Ubuntu -- \/home\/me\/venv\/bin\/python -m swebench\.harness\.run_evaluation --dataset_name dataset\.jsonl --split test --predictions_path predictions\.jsonl --max_workers 4 --run_id gold-check --instance_ids/);

  const report = (resolved: string[]): HarnessExec => async (_spec, options) => {
    const ids = lines.map(line => line.instance_id as string);
    await writeFile(path.join(options.cwd, "automatecli-gold-check.gold-check.json"), JSON.stringify({ resolved_ids: resolved, unresolved_ids: ids.filter(id => !resolved.includes(id)), empty_patch_ids: [], error_ids: [], schema_version: 2 }));
    return 0;
  };
  const ids = lines.map(line => line.instance_id as string);
  const ok = capture();
  assert.equal(await swebenchMain(["gold-check", "--dataset", DATASET, "--out", path.join(directory, "gold"), "--run"], { ...ok.deps, protocolFile, committed: true, harnessExec: report(ids) }), 0);
  assert.match(ok.out.join(""), /3 of 3 gold patches resolved\. The harness setup works/);
  const bad = capture();
  assert.equal(await swebenchMain(["gold-check", "--dataset", DATASET, "--out", path.join(directory, "gold"), "--run"], { ...bad.deps, protocolFile, committed: true, harnessExec: report(ids.slice(1)) }), 1);
  assert.match(bad.out.join(""), /Not resolved: /);
});

// ---------------------------------------------------------------------------------------------------------------- statistics, budget

test("McNemar exact p-values match known values", () => {
  assert.equal(mcnemarExactP(0, 5), 0.0625);
  assert.equal(mcnemarExactP(3, 3), 1);
  assert.equal(mcnemarExactP(0, 0), null);
  assert.ok(Math.abs(mcnemarExactP(2, 10)! - 158 / 4096) < 1e-12);
  assert.ok(Math.abs(mcnemarExactP(1, 9)! - 22 / 1024) < 1e-12);
  assert.ok(Math.abs(mcnemarExactP(0, 10)! - 2 / 1024) < 1e-12);
  assert.ok(Math.abs(mcnemarExactP(0, 6)! - 0.03125) < 1e-12, "six one-sided discordant pairs give p of about 0.03");
  assert.equal(mcnemarExactP(5, 5), 1);
  assert.equal(mcnemarExactP(4, 0), mcnemarExactP(0, 4), "two-sided");
  const wilson = rate(2, 10); assert.ok(wilson.low! > 0.056 && wilson.low! < 0.057 && wilson.high! > 0.50 && wilson.high! < 0.51);
});

test("the budget tracker stops on the call cap, and on the estimated spend only when a cost is known", () => {
  assert.ok(Math.abs(costFromText("> Tokens: 1.2k sent, 340 received. Cost: $0.0123 message, $0.05 session.\n> Cost: $0.02 message, $0.07 session")! - 0.0323) < 1e-9);
  assert.equal(costFromText("no cost lines"), null);
  const tracker = new BudgetTracker({ calls: 5, usd: 1 });
  tracker.add({ agentCalls: 2, modelCalls: 0, reviewCalls: 1, estimatedUsd: null });
  assert.equal(tracker.reached(), undefined);
  tracker.add({ agentCalls: 2, modelCalls: 0, reviewCalls: 0, estimatedUsd: null });
  assert.match(tracker.reached()!, /call cap of 5/);
  const spend = new BudgetTracker({ usd: 1 });
  spend.add({ agentCalls: 99, modelCalls: 0, reviewCalls: 0, estimatedUsd: null });
  assert.equal(spend.reached(), undefined, "no known cost, so only a call cap could stop it");
  spend.add({ agentCalls: 1, modelCalls: 0, reviewCalls: 0, estimatedUsd: 1.5 });
  assert.match(spend.reached()!, /spend cap of \$1/);
  assert.equal(spend.snapshot().runsWithKnownCost, 1);
});

// ---------------------------------------------------------------------------------------------------------------- guards

const REGISTRATION = ["Model", "Dataset revision", "Dataset file SHA-256", "Instance list SHA-256", "swebench package version", "Verify reviewer", "Budget cap (estimated USD)", "Budget cap (agent calls)", "Selection seed", "Instances", "Pilot instances", "Loop max attempts"];
const DEFAULTS: Record<string, string> = { "Selection seed": "20261106", Instances: "100", "Pilot instances": "10", "Loop max attempts": "3" };
const protocolText = (values: Record<string, string> = {}) => ["# Protocol", "", ...REGISTRATION.map(label => `- ${label}: ${values[label] ?? DEFAULTS[label] ?? "TBD — set and committed before first run"}`), ""].join("\n");

async function guardFiles(overrides: Record<string, string> = {}, options: { instances?: "match" | "wrong" | "missing" } = {}) {
  const directory = await scratch("guard"), protocolFile = path.join(directory, "PROTOCOL.md"), instancesFile = path.join(directory, "instances.json");
  const instances = await readAgentInstances(DATASET), selection = selectInstances(instances, { count: 6, pilotCount: 3, datasetSha256: await sha256File(DATASET) });
  if (options.instances !== "missing") await writeFile(instancesFile, options.instances === "wrong" ? serializeSelection({ ...selection, instances: [...selection.instances].reverse() }) : serializeSelection(selection));
  const filled = { Model: "fixture-model", "Dataset revision": "rev0", "Dataset file SHA-256": await sha256File(DATASET), "Instance list SHA-256": options.instances === "missing" ? "0".repeat(64) : await sha256File(instancesFile), "swebench package version": "4.0.3", "Verify reviewer": "hosted", "Budget cap (estimated USD)": "50", "Budget cap (agent calls)": "400", Instances: "6", "Pilot instances": "3", ...overrides };
  await writeFile(protocolFile, protocolText(filled));
  return { directory, protocolFile, instancesFile };
}
const settings = { ...defaults(), model: "fixture-model" };
class ImagesMissing extends StubCheckRunner { async missing() { return ["swebench/sweb.eval.x86_64.example:latest"]; } }
const stub = () => new ImagesMissing({ command: process.execPath, args: ["-e", "process.exit(0)"] });

test("a registered run is refused while the protocol has placeholders or is uncommitted; a pilot dry run is allowed", async () => {
  const { directory, protocolFile } = await guardFiles({ Model: "TBD — set and committed before first run" });
  const out = path.join(directory, "should-not-exist");
  const refused = capture();
  assert.equal(await swebenchMain(["run", "--dataset", DATASET, "--out", out], { ...refused.deps, protocolFile, committed: true, settings, checkRunner: stub() }), 2);
  assert.match(refused.err.join(""), /Refusing to run: .*TBD placeholders/s);
  assert.equal(await stat(out).then(() => true, () => false), false);
  const alternative = capture();
  assert.equal(await swebenchMain(["run", "--dataset", DATASET, "--protocol", protocolFile, "--out", out], { ...alternative.deps, settings, checkRunner: stub() }), 2);
  assert.match(alternative.err.join(""), /--protocol is pilot-only/);
  const real = capture();
  assert.equal(await swebenchMain(["run", "--dataset", DATASET, "--out", out], { ...real.deps, settings, checkRunner: stub() }), 2, "the real protocol still has placeholders");
  const filled = await guardFiles();
  const uncommitted = capture();
  assert.equal(await swebenchMain(["run", "--dataset", DATASET, "--out", out], { ...uncommitted.deps, protocolFile: filled.protocolFile, instancesFile: filled.instancesFile, settings, checkRunner: stub() }), 2);
  assert.match(uncommitted.err.join(""), /not committed/);
  const dry = capture();
  assert.equal(await swebenchMain(["run", "--pilot", "--dry-run", "--dataset", DATASET, "--out", out], { ...dry.deps, protocolFile, committed: false, settings, checkRunner: stub() }), 0);
  const text = dry.out.join("");
  assert.match(text, /dry run: nothing was run/); assert.match(text, /PILOT/); assert.match(text, /TBD placeholder\(s\) remain/); assert.match(text, /planned runs: 6/);
  assert.match(text, /django__django-\d+ +(?:agent-alone|loop) +swebench\/sweb\.eval\.x86_64\.django_1776_django-\d+:latest/);
  assert.equal(await stat(out).then(() => true, () => false), false, "a dry run writes nothing");
  const protocol = await readSwebenchProtocol(swebenchProtocolPath);
  assert.ok(protocol.placeholders.length >= 8 && protocol.seed === 20261106 && protocol.instances === 100 && protocol.pilotInstances === 10 && protocol.loopMaxAttempts === 3);
  assert.throws(() => assertRegistered(protocol, { committed: true }), /TBD placeholders/);
});

test("a registered run checks the model, dataset hash, instance list, reviewer, loop attempts and pilot-only options", async () => {
  const run = async (files: Awaited<ReturnType<typeof guardFiles>>, extra: string[], overrides: { settings?: typeof settings } = {}) => {
    const io = capture();
    const code = await swebenchMain(["run", "--dataset", DATASET, "--out", path.join(files.directory, "out"), ...extra], { ...io.deps, protocolFile: files.protocolFile, instancesFile: files.instancesFile, committed: true, settings: overrides.settings ?? settings, checkRunner: stub(), skipCredentials: true });
    return { code, text: io.err.join("") };
  };
  const good = await guardFiles();
  // With everything in order the run gets as far as the image check, which this stand-in fails.
  const reached = await run(good, ["--reviewer", "hosted"]);
  assert.equal(reached.code, 2); assert.match(reached.text, /instance image\(s\) are not present locally/);
  assert.match((await run(good, ["--reviewer", "hosted"], { settings: { ...settings, model: "another-model" } })).text, /registers the model "fixture-model" but the saved settings use "another-model"/);
  assert.match((await run(good, [])).text, /registers the verify reviewer "hosted"/);
  assert.match((await run(good, ["--reviewer", "hosted", "--instances", "django__django-1001"])).text, /--instances is pilot-only/);
  assert.match((await run(good, ["--reviewer", "hosted", "--budget-calls", "5"])).text, /--budget-calls is pilot-only/);
  assert.match((await run(good, ["--reviewer", "hosted", "--max-attempts", "4"])).text, /registers 3 loop attempts/);
  assert.match((await run(await guardFiles({ "Dataset file SHA-256": "0".repeat(64) }), ["--reviewer", "hosted"])).text, /dataset file's SHA-256/);
  assert.match((await run(await guardFiles({}, { instances: "missing" }), ["--reviewer", "hosted"])).text, /does not exist/);
  assert.match((await run(await guardFiles({}, { instances: "wrong" }), ["--reviewer", "hosted"])).text, /does not reproduce/);
  assert.match((await run(await guardFiles({ "Instance list SHA-256": "1".repeat(64) }), ["--reviewer", "hosted"])).text, /does not match the "Instance list SHA-256"/);
  assert.match((await run(await guardFiles({ "Verify reviewer": "local:qwen2.5-coder:7b" }), ["--reviewer", "local", "--review-model", "other"])).text, /registers the verify reviewer "local:qwen2\.5-coder:7b"/);
});

test("an account CLI coding agent is refused unless explicitly allowed, and saved settings are only read", async () => {
  const appData = await scratch("account-cli"), files = await guardFiles();
  const account = { ...defaults(), model: "", codingConnection: { mode: "account", provider: "openai" } };
  await writeFile(path.join(appData, "state.json"), JSON.stringify({ schemaVersion: 2, settings: account, projects: [], runs: [] }));
  const before = await readFile(path.join(appData, "state.json"), "utf8"), out = path.join(appData, "should-not-exist");
  const refused = capture();
  assert.equal(await swebenchMain(["run", "--pilot", "--dataset", DATASET, "--settings", appData, "--out", out], { ...refused.deps, protocolFile: files.protocolFile, committed: true, checkRunner: stub(), skipCredentials: true }), 2);
  assert.match(refused.err.join(""), /account CLI/); assert.match(refused.err.join(""), /--allow-account-cli/);
  assert.equal(await stat(out).then(() => true, () => false), false);
  const dry = capture();
  assert.equal(await swebenchMain(["run", "--pilot", "--dry-run", "--dataset", DATASET, "--settings", appData], { ...dry.deps, protocolFile: files.protocolFile, committed: true, checkRunner: stub() }), 0);
  assert.match(dry.out.join(""), /account CLI\. A real run is refused unless --allow-account-cli/);
  assert.equal(await readFile(path.join(appData, "state.json"), "utf8"), before);
  // Allowed explicitly, a pilot goes on to the image check.
  const allowed = capture();
  assert.equal(await swebenchMain(["run", "--pilot", "--allow-account-cli", "--dataset", DATASET, "--settings", appData, "--out", out], { ...allowed.deps, protocolFile: files.protocolFile, committed: true, checkRunner: stub(), skipCredentials: true }), 2);
  assert.match(allowed.err.join(""), /instance image/);
});

test("grade --print-only prepares the folders and the commands, and fails clearly when there is nothing to grade", async () => {
  const directory = await scratch("grade-print");
  const io = capture();
  assert.equal(await swebenchMain(["grade", "--run", directory, "--dataset", DATASET, "--print-only"], io.deps), 2);
  assert.match(io.err.join(""), /runs\.jsonl does not exist/);
  assert.match((await (async () => { const e = capture(); await swebenchMain(["grade", "--dataset", DATASET], e.deps); return e.err.join(""); })()), /--run is required/);
  assert.match((await (async () => { const e = capture(); await swebenchMain(["frobnicate"], e.deps); return e.err.join(""); })()), /Unknown command/);
});
