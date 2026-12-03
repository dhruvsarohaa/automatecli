import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Store, defaults } from "../server/store";
import { Workflow } from "../server/workflow";
import { Api } from "../server/api";
import { git } from "../server/process";
import { inspectProject } from "../server/projects";
import { FixtureReviewEngine } from "../server/engines/fixtures";
import type { ReviewEngine } from "../server/engines";
import { candidateVerified, verifyVerdict } from "../server/verification";
import { isTestPath, testIntegrityFlags } from "../server/verify-integrity";
import { assertSafeRef } from "../server/verify";
import { buildEvidence, renderEvidenceMarkdown } from "../server/evidence";
import { USAGE, UsageError, main, parseArguments, parseCheck, runVerify } from "../cli/automatecli";
import { loadCredentials } from "../server/credentials";
import type { Project, Run, Settings } from "../server/types";

const noMemory = { async request() { throw new Error("Verification must not use memory."); } };
const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const CHECK = "import { sum } from './sum.mjs'; if (sum(2, 3) !== 5) { console.error('sum.mjs:1: AssertionError: sum(2,3) must equal 5'); process.exit(1); }\n";

async function put(repo: string, files: Record<string, string | null>) {
  for (const [file, content] of Object.entries(files)) {
    if (content === null) await rm(path.join(repo, file), { force: true });
    else { await mkdir(path.dirname(path.join(repo, file)), { recursive: true }); await writeFile(path.join(repo, file), content); }
  }
}
async function commit(repo: string, message: string) {
  await git(repo, ["add", "-A"]);
  await git(repo, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-q", "-m", message]);
  return git(repo, ["rev-parse", "HEAD"]);
}
/** A commit on its own branch cut from main; the repository is left on main, as a user's checkout would be. */
async function branch(repo: string, name: string, files: Record<string, string | null>, from = "main") {
  await git(repo, ["checkout", "-q", "-b", name, from]);
  await put(repo, files);
  const sha = await commit(repo, `Change on ${name}`);
  await git(repo, ["checkout", "-q", "main"]);
  return sha;
}
async function fixture(options: { sum?: string; review?: ReviewEngine; extra?: Record<string, string> } = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), "verify-test-"));
  const repo = path.join(directory, "repository"); await mkdir(repo);
  await git(repo, ["init", "-q", "-b", "main"]);
  await put(repo, { "README.md": "# Verify fixture\n", "sum.mjs": `export const sum = (a, b) => ${options.sum ?? "a - b"};\n`, "check.mjs": CHECK, ...options.extra });
  const base = await commit(repo, "Base");
  const project = await inspectProject(repo); project.autoConfigure = false; project.checks = [{ command: process.execPath, args: ["check.mjs"] }];
  const store = new Store(path.join(directory, "data")); await store.load();
  store.data.projects = [project]; store.data.settings = { ...defaults(), model: "fixture-model" };
  const workflow = new Workflow(store, noMemory, undefined, options.review ?? new FixtureReviewEngine());
  return { directory, repo, base, project, store, workflow };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
async function settled(workflow: Workflow, run: Run) {
  // Generous because loaded machines take 25-45 s per workflow run; a passing run returns as soon as it settles.
  const deadline = Date.now() + 120_000;
  while (workflow.controllers.has(run.id)) { if (Date.now() > deadline) throw new Error("Verify fixture timed out."); await new Promise(resolve => setTimeout(resolve, 25)); }
}
async function verify(f: Fixture, input: { head: string; base?: string }) {
  const run = await f.workflow.createVerify(f.project, input); await settled(f.workflow, run);
  return run;
}
const evidenceOf = async (f: Fixture, run: Run) => JSON.parse(await readFile(path.join(f.workflow.artifacts(run), "evidence.json"), "utf8"));
const finding = (run: Run) => ({ id: "f1", file: "sum.mjs", line: 1, severity: "medium", body: `Check overflow handling in ${run.candidateSha.slice(0, 7)}.` });

test("a patch that fixes a failing check is verified, with evidence a stranger can reproduce", async () => {
  const f = await fixture();
  const head = await branch(f.repo, "fix", { "sum.mjs": "export const sum = (a, b) => a + b;\n" });
  const run = await verify(f, { head: "fix" });
  assert.equal(run.status, "completed", run.error);
  assert.equal(run.kind, "verify");
  assert.deepEqual(run.phases.map(phase => [phase.id, phase.status]), [["prepare", "done"], ["diagnose", "done"], ["validate", "done"], ["review", "done"]]);
  assert.equal(run.baseSha, f.base); assert.equal(run.candidateSha, head); assert.equal(run.reviewedSha, head);
  assert.equal(run.baseline!.checks[0].code, 1); assert.equal(run.checks[0].code, 0); assert.equal(run.checks[0].commitSha, head);
  assert.equal(run.verify!.verdict!.status, "verified");
  assert.ok(candidateVerified(run));
  assert.match(run.verify!.verdict!.reasons.join("\n"), /failed at baseline and passes on the candidate/);
  const evidence = await evidenceOf(f, run);
  assert.equal(evidence.schemaVersion, 1);
  assert.equal(evidence.tool.name, "automatecli"); assert.equal(evidence.tool.version, JSON.parse(await readFile("package.json", "utf8")).version);
  assert.equal(evidence.project.name, "repository"); assert.equal(evidence.headRef, "fix"); assert.equal(evidence.baseRef, null);
  assert.equal(evidence.baseSha, f.base); assert.equal(evidence.candidateSha, head);
  assert.equal(evidence.diffSha256, sha256(execFileSync("git", ["diff", "--binary", f.base, head], { cwd: f.repo })));
  assert.deepEqual(evidence.changedFiles, ["sum.mjs"]);
  assert.equal(evidence.baseline.checks[0].exitCode, 1); assert.equal(evidence.candidate.checks[0].exitCode, 0);
  for (const [stage, file] of [["baseline", "baseline-check-1.log"], ["candidate", "candidate-1-check-1.log"]] as const) {
    assert.equal(evidence[stage].checks[0].logFile, file);
    assert.equal(evidence[stage].checks[0].outputSha256, sha256(await readFile(path.join(f.workflow.artifacts(run), file))));
    assert.equal(evidence[stage].checks[0].output, undefined, "raw output must not be embedded");
  }
  assert.equal(evidence.review.reviewedSha, head); assert.deepEqual(evidence.review.findings, []); assert.equal(evidence.review.engine, "fixture");
  assert.deepEqual(evidence.review.reviewer, { kind: "saved-settings", engine: "fixture", model: null, endpointHost: null });
  assert.deepEqual(evidence.integrity, []); assert.equal(evidence.verdict.status, "verified");
  const markdown = await readFile(path.join(f.workflow.artifacts(run), "evidence.md"), "utf8");
  assert.match(markdown, /^## AutomateCLI verification: Verified/);
  assert.match(markdown, /\| 1 \| `[^|]*check\.mjs` \| fail \(exit 1\) \| pass \|/);
  assert.ok(markdown.includes(f.base) && markdown.includes(head) && markdown.includes(evidence.diffSha256));
  assert.doesNotMatch(markdown, /\p{Extended_Pictographic}/u);
  // Someone else's patch must never enter the coding loop or memory through follow-up actions.
  for (const action of ["fix", "remember", "resume"] as const) await assert.rejects(f.workflow.action(run, action), /verify run has no follow-up actions/, action);
  assert.equal(run.status, "completed");
});

test("a check that passed at the base and fails on the head blocks the patch", async () => {
  const f = await fixture({ sum: "a + b" });
  await branch(f.repo, "regress", { "sum.mjs": "export const sum = (a, b) => a * b;\n" });
  const run = await verify(f, { head: "regress" });
  assert.equal(run.status, "completed", run.error);
  const verdict = run.verify!.verdict!;
  assert.equal(verdict.status, "blocked");
  assert.match(verdict.reasons[0], /^Check 1 \(.*\) passed at baseline and fails on the candidate\.$/);
  assert.equal(candidateVerified(run), false);
  assert.equal((await evidenceOf(f, run)).verdict.status, "blocked");
});

test("review findings need attention, and the finding is carried into the evidence", async () => {
  const f = await fixture({ review: new FixtureReviewEngine(async run => ({ findings: [finding(run)], raw: {}, reviewedSha: run.candidateSha })) });
  await branch(f.repo, "fix", { "sum.mjs": "export const sum = (a, b) => a + b;\n" });
  const run = await verify(f, { head: "fix" });
  assert.equal(run.verify!.verdict!.status, "needs_attention");
  assert.match(run.verify!.verdict!.reasons[0], /^Review reported 1 finding\(s\): sum\.mjs:1 \(medium\)\.$/);
  const evidence = await evidenceOf(f, run);
  assert.deepEqual(evidence.review.findings.map((item: { file: string; line: number; severity: string }) => [item.file, item.line, item.severity]), [["sum.mjs", 1, "medium"]]);
  assert.match(await readFile(path.join(f.workflow.artifacts(run), "evidence.md"), "utf8"), /`sum\.mjs:1` \(medium\): Check overflow/);
});

test("deleting an assertion from a test file is flagged even though every check passes", async () => {
  const f = await fixture({ sum: "a + b", extra: { "tests/sum.test.mjs": "import assert from 'node:assert/strict';\nimport { sum } from '../sum.mjs';\nassert.equal(sum(2, 3), 5);\nassert.equal(sum(1, 1), 2);\n" } });
  await branch(f.repo, "weaker", { "tests/sum.test.mjs": "import assert from 'node:assert/strict';\nimport { sum } from '../sum.mjs';\nassert.equal(sum(2, 3), 5);\n" });
  const run = await verify(f, { head: "weaker" });
  assert.equal(run.checks[0].code, 0);
  assert.equal(run.verify!.verdict!.status, "needs_attention");
  assert.deepEqual(run.verify!.integrity.map(flag => [flag.file, flag.kind]), [["tests/sum.test.mjs", "assertions_removed"]]);
  assert.match(run.verify!.verdict!.reasons[0], /^Test integrity: tests\/sum\.test\.mjs: Removed 1 assertion-like line\(s\) and added 0/);
  assert.equal((await evidenceOf(f, run)).integrity[0].kind, "assertions_removed");
  assert.match(await readFile(path.join(f.workflow.artifacts(run), "evidence.md"), "utf8"), /### Test integrity\n\n- `tests\/sum\.test\.mjs`: Removed 1/);
});

test("a check that already failed at the base and still fails is a pre-existing failure, not a regression", async () => {
  const f = await fixture();
  await branch(f.repo, "docs", { "README.md": "# Verify fixture\n\nMore words.\n" });
  const run = await verify(f, { head: "docs" });
  assert.equal(run.status, "completed", run.error);
  assert.equal(run.baseline!.checks[0].code, 1); assert.equal(run.checks[0].code, 1);
  assert.equal(run.verify!.verdict!.status, "needs_attention");
  assert.match(run.verify!.verdict!.reasons[0], /fails on the candidate and also failed at baseline \(pre-existing failure\)\.$/);
  assert.equal(run.phases.find(phase => phase.id === "review")!.status, "done");
});

test("an explicit base is used when it is an ancestor, and verification covers only the patch above it", async () => {
  const f = await fixture();
  const middle = await branch(f.repo, "middle", { "sum.mjs": "export const sum = (a, b) => a + b;\n" });
  const head = await branch(f.repo, "top", { "notes.md": "notes\n" }, "middle");
  const run = await verify(f, { head: "top", base: "middle" });
  assert.equal(run.baseSha, middle); assert.equal(run.candidateSha, head);
  assert.deepEqual(run.changedFiles, ["notes.md"]);
  assert.equal(run.verify!.verdict!.status, "verified", run.verify!.verdict!.reasons.join("; "));
  assert.equal((await evidenceOf(f, run)).baseRef, "middle");
});

test("unsafe, missing and unrelated refs are refused before any run, branch or worktree exists", async () => {
  const f = await fixture();
  await branch(f.repo, "fix", { "sum.mjs": "export const sum = (a, b) => a + b;\n" });
  await branch(f.repo, "other", { "other.txt": "x\n" });
  const refused: [{ head: string; base?: string }, RegExp][] = [
    [{ head: "--upload-pack=touch-pwned" }, /must not start with "-"/],
    [{ head: "fix", base: "-x" }, /base must not start with "-"/],
    [{ head: "main..fix" }, /not a range/],
    [{ head: "fix with space" }, /whitespace or control/],
    [{ head: "fix\nrm" }, /whitespace or control/],
    [{ head: "origin:fix" }, /must not contain ":"/],
    [{ head: "fix;whoami" }, /characters that are not allowed/],
    [{ head: "no-such-branch" }, /does not name a commit/],
    [{ head: "fix", base: "no-such-base" }, /base "no-such-base" does not name a commit/],
    [{ head: "fix", base: "other" }, /not an ancestor/],
    [{ head: "main" }, /no patch to verify/],
    [{ head: "fix", base: "fix" }, /no patch to verify/],
  ];
  for (const [input, message] of refused) await assert.rejects(f.workflow.createVerify(f.project, input), message, JSON.stringify(input));
  assert.equal(f.store.data.runs.length, 0); assert.equal(f.workflow.busy(), false);
  assert.equal(await git(f.repo, ["branch", "--list", "patchrecall/*"]), "");
  assert.equal((await git(f.repo, ["worktree", "list", "--porcelain"])).split("\n").filter(line => line.startsWith("worktree ")).length, 1);
  assert.equal(existsSync(path.join(f.store.directory, "worktrees")), false);
  // And a valid one still works afterwards, so refusals leave nothing locked.
  const run = await verify(f, { head: "fix" }); assert.equal(run.verify!.verdict!.status, "verified");
});

test("a project without configured checks cannot be verified", async () => {
  const f = await fixture(); f.project.checks = [];
  await branch(f.repo, "fix", { "sum.mjs": "export const sum = (a, b) => a + b;\n" });
  await assert.rejects(f.workflow.createVerify(f.project, { head: "fix" }), /No validation command could be detected/);
  assert.equal(f.store.data.runs.length, 0); assert.equal(await git(f.repo, ["branch", "--list", "patchrecall/*"]), "");
});

test("ref validation accepts ordinary names and nothing Git could read as an option or range", () => {
  for (const ok of ["main", "feature/x-y_z", "v1.2.3", "HEAD~2", "HEAD^", "origin/main", "@{-1}", "0123456789abcdef0123456789abcdef01234567"]) assert.equal(assertSafeRef(ok, "head"), ok);
  for (const bad of ["", "-h", "--version", "a..b", "a...b", "a b", "a\tb", "a\x00b", "a:b", "a\\b", "a*", "a?", "a[0]", "x".repeat(201)]) assert.throws(() => assertSafeRef(bad, "head"), bad === "" ? /Give a head/ : /head/, JSON.stringify(bad));
  assert.throws(() => assertSafeRef(undefined, "base"), /Give a base/);
});

test("verifying never touches the user's checkout, branch, uncommitted edits or other worktrees", async () => {
  const f = await fixture();
  await branch(f.repo, "fix", { "sum.mjs": "export const sum = (a, b) => a + b;\n" });
  await writeFile(path.join(f.repo, "README.md"), "# an uncommitted edit\n"); await writeFile(path.join(f.repo, "scratch.txt"), "untracked\n");
  const snapshot = async () => ({ head: await git(f.repo, ["rev-parse", "HEAD"]), branch: await git(f.repo, ["branch", "--show-current"]), status: await git(f.repo, ["status", "--porcelain"]), readme: await readFile(path.join(f.repo, "README.md"), "utf8"), sum: await readFile(path.join(f.repo, "sum.mjs"), "utf8"), stash: await git(f.repo, ["stash", "list"]) });
  const before = await snapshot();
  const run = await verify(f, { head: "fix" });
  assert.equal(run.verify!.verdict!.status, "verified", run.error);
  assert.deepEqual(await snapshot(), before);
  assert.equal(before.branch, "main"); assert.match(before.status, /M README\.md/);
  assert.notEqual(path.resolve(run.worktree), path.resolve(f.repo));
  assert.equal(await git(run.worktree, ["rev-parse", "HEAD"]), run.candidateSha);
  assert.equal(await git(run.worktree, ["branch", "--show-current"]), "", "the worktree is a detached checkout of the resolved head SHA");
});

test("verify runs write no memory, journal or learning records", async () => {
  const f = await fixture();
  await branch(f.repo, "fix", { "sum.mjs": "export const sum = (a, b) => a + b;\n" });
  const run = await verify(f, { head: "fix" });
  assert.equal(run.verify!.verdict!.status, "verified");
  assert.deepEqual(run.memoryReceipts, []); assert.deepEqual(await f.workflow.journal.entries(), []);
  assert.equal(existsSync(f.workflow.learning.directory) ? (await readdir(f.workflow.learning.directory)).length : 0, 0);
  f.workflow.local.reconcile(f.store.data); // what the app does on start-up and recall
  assert.equal(f.workflow.local.search(f.project.id, "", "all").total, 0);
  assert.equal(f.workflow.local.tests(f.project.id).total, 0);
  await f.workflow.recoverInterrupted();
  assert.deepEqual(await f.workflow.journal.entries(), []);
});

test("a required review that cannot complete blocks the verdict but still leaves evidence", async () => {
  const f = await fixture({ review: new FixtureReviewEngine(async () => { throw new Error("Hosted review is unavailable."); }) });
  await branch(f.repo, "fix", { "sum.mjs": "export const sum = (a, b) => a + b;\n" });
  const run = await verify(f, { head: "fix" });
  assert.equal(run.status, "blocked");
  assert.equal(run.verify!.verdict!.status, "blocked");
  assert.match(run.verify!.verdict!.reasons[0], /^Review did not complete: Hosted review is unavailable\.$/);
  const evidence = await evidenceOf(f, run);
  assert.equal(evidence.verdict.status, "blocked"); assert.equal(evidence.review.reviewedSha, null); assert.match(evidence.review.error, /unavailable/);
  assert.equal(evidence.candidate.checks[0].exitCode, 0);
});

test("a review of a different commit is blocked, and an optional review that is skipped needs attention", async () => {
  const wrong = await fixture({ review: new FixtureReviewEngine(async run => ({ findings: [], raw: {}, reviewedSha: run.baseSha })) });
  await branch(wrong.repo, "fix", { "sum.mjs": "export const sum = (a, b) => a + b;\n" });
  const mismatched = await verify(wrong, { head: "fix" });
  assert.equal(mismatched.verify!.verdict!.status, "blocked");
  assert.match(mismatched.verify!.verdict!.reasons[0], /Review did not complete: Reviewer returned incomplete evidence or a different candidate revision/);
  const optional = await fixture({ review: new FixtureReviewEngine(async () => { throw new Error("No reviewer configured."); }) });
  optional.store.data.settings.reviewPolicy = "best_effort";
  await branch(optional.repo, "fix", { "sum.mjs": "export const sum = (a, b) => a + b;\n" });
  const skipped = await verify(optional, { head: "fix" });
  assert.equal(skipped.status, "completed", skipped.error);
  assert.equal(skipped.verify!.verdict!.status, "needs_attention");
  assert.match(skipped.verify!.verdict!.reasons[0], /^Review was skipped, so the candidate is unreviewed: No reviewer configured\.$/);
  assert.equal((await evidenceOf(optional, skipped)).review.policy, "best_effort");
});

test("a check that cannot launch is blocked rather than counted as a failure", async () => {
  const f = await fixture(); f.project.checks = [{ command: "definitely-not-an-installed-program", args: [] }];
  await branch(f.repo, "fix", { "sum.mjs": "export const sum = (a, b) => a + b;\n" });
  const run = await verify(f, { head: "fix" });
  assert.equal(run.status, "blocked");
  assert.equal(run.verify!.verdict!.status, "blocked");
  assert.match(run.verify!.verdict!.reasons[0], /^Check 1 \(definitely-not-an-installed-program\) could not complete at the baseline: /);
  assert.ok(existsSync(path.join(f.workflow.artifacts(run), "evidence.json")));
});

function nameStatus(...rows: string[]) { return rows.join("\n") + "\n"; }
const hunk = (file: string, ...lines: string[]) => `diff --git a/${file} b/${file}\nindex 1111111..2222222 100644\n--- a/${file}\n+++ b/${file}\n@@ -1,${lines.length} +1,${lines.length} @@\n${lines.join("\n")}\n`;

test("integrity: deleted and renamed-away test files are flagged, other deletions are not", () => {
  const flags = testIntegrityFlags(nameStatus("D\ttests/a.test.js", "D\tsrc/old.js", "D\tpkg/test_util.py", "D\tserver/user_test.go", "D\tsrc/UserTest.java", "R100\ttests/b.test.js\tdocs/b.txt", "R095\ttests/c.test.js\ttests/d.test.js", "R100\tsrc/a.js\tsrc/b.js", "A\ttests/new.test.js"), "");
  assert.deepEqual(flags.map(flag => [flag.file, flag.kind]), [
    ["pkg/test_util.py", "test_deleted"], ["server/user_test.go", "test_deleted"], ["src/UserTest.java", "test_deleted"], ["tests/a.test.js", "test_deleted"], ["tests/b.test.js", "test_renamed"]]);
  assert.match(flags.find(flag => flag.kind === "test_renamed")!.reason, /renamed to docs\/b\.txt/);
  assert.deepEqual(testIntegrityFlags("D\0tests/z.spec.ts\0M\0src/a.ts\0R100\0__tests__/y.js\0lib/y.js\0", "").map(flag => [flag.file, flag.kind]), [["__tests__/y.js", "test_renamed"], ["tests/z.spec.ts", "test_deleted"]]);
});

test("integrity: assertion-like lines removed from a test file with fewer added are flagged", () => {
  const removed = hunk("tests/a.test.js", " const a = 1;", "-assert.equal(a, 1);", "-expect(a).toBe(1);", "---  assert.ok(a) // a comment line that begins with dashes in the source", "+console.log(a);");
  assert.deepEqual(testIntegrityFlags("M\ttests/a.test.js\n", removed), [{ file: "tests/a.test.js", kind: "assertions_removed", reason: "Removed 3 assertion-like line(s) and added 0 in this test file." }]);
  const reworded = hunk("tests/a.test.js", "-assert.equal(a, 1);", "+assert.equal(a, 2);");
  assert.deepEqual(testIntegrityFlags("M\ttests/a.test.js\n", reworded), []);
  const strengthened = hunk("tests/a.test.js", "-assert.equal(a, 1);", "+assert.equal(a, 1);", "+assert.equal(b, 2);");
  assert.deepEqual(testIntegrityFlags("M\ttests/a.test.js\n", strengthened), []);
  for (const line of ["-    self.assertEqual(a, 1)", "-    t.Errorf(\"bad\")", "-  @Test", "-    result.should.equal(1)", "-    expect(result).toEqual(1)"]) assert.equal(testIntegrityFlags("M\ttests/x.test.js\n", hunk("tests/x.test.js", line)).length, 1, line);
  const renamed = "diff --git a/tests/a.test.js b/tests/b.test.js\nsimilarity index 90%\nrename from tests/a.test.js\nrename to tests/b.test.js\nindex 1..2 100644\n--- a/tests/a.test.js\n+++ b/tests/b.test.js\n@@ -1 +1 @@\n-assert.ok(x);\n+// gone\n";
  assert.deepEqual(testIntegrityFlags("R090\ttests/a.test.js\ttests/b.test.js\n", renamed).map(flag => [flag.file, flag.kind]), [["tests/b.test.js", "assertions_removed"]]);
});

test("integrity: changes outside test files are ignored, and a binary or empty diff flags nothing", () => {
  const source = hunk("src/app.js", "-assert.equal(a, 1);", "-expect(a).toBe(1);");
  assert.deepEqual(testIntegrityFlags("M\tsrc/app.js\nM\tdocs/testing.md\nA\tcontest.js\n", source), []);
  assert.deepEqual(testIntegrityFlags("M\ttests/logo.png\n", "diff --git a/tests/logo.png b/tests/logo.png\nindex 1..2 100644\nBinary files a/tests/logo.png and b/tests/logo.png differ\n"), []);
  assert.deepEqual(testIntegrityFlags("", ""), []);
  const added = hunk("tests/new.test.js", "+assert.ok(1);");
  assert.deepEqual(testIntegrityFlags("A\ttests/new.test.js\n", added), []);
  for (const [file, expected] of [["test/a.js", true], ["src/__tests__/a.js", true], ["a.test.ts", true], ["a.spec.tsx", true], ["test_a.py", true], ["pkg/a_test.go", true], ["pkg/FooTest.java", true], ["latest/a.js", false], ["src/contest.js", false], ["a.testing.js", false], ["protest/a.js", false]] as const) assert.equal(isTestPath(file), expected, file);
});

function synthetic(overrides: Partial<Run> = {}): Run {
  const sha = "a".repeat(40), base = "b".repeat(40);
  const check = (code: number, commitSha: string, at = "2026-01-01T00:00:00.000Z") => ({ command: { command: "npm", args: ["test"] }, code, output: `exit ${code}\n`, at, commitSha });
  return { id: "run-1", kind: "verify", projectId: "p", projectName: "demo", task: "Verify", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", status: "completed",
    phases: ["prepare", "diagnose", "validate", "review"].map(id => ({ id, status: "done", detail: "" })) as Run["phases"], attempt: 1, branch: "b", worktree: "w", baseSha: base, candidateSha: sha, reviewedSha: sha,
    settings: { ...defaults(), reviewPolicy: "required" }, facts: [], findings: [], checks: [check(0, sha)], diff: "", changedFiles: ["src/a.ts"], events: [],
    baseline: { startedAt: "2026-01-01T00:00:00.000Z", plan: [{ command: "npm", args: ["test"] }], checks: [check(0, base)] },
    integrity: { baseSha: base, candidateSha: sha, flags: [] }, verify: { headRef: "feature", integrity: [], diffSha256: "c".repeat(64), reviewEngine: "fixture" }, ...overrides } as Run;
}

test("the verdict is derived from recorded evidence alone, and agrees with candidateVerified", () => {
  const ok = synthetic();
  assert.equal(candidateVerified(ok), true);
  assert.deepEqual(verifyVerdict(ok).status, "verified");
  const cases: [string, Partial<Run>, string, RegExp][] = [
    ["regression", { checks: [{ ...ok.checks[0], code: 1 }] }, "blocked", /^Check 1 \(npm test\) passed at baseline and fails on the candidate\.$/],
    ["pre-existing", { checks: [{ ...ok.checks[0], code: 1 }], baseline: { ...ok.baseline!, checks: [{ ...ok.baseline!.checks[0], code: 1 }] } }, "needs_attention", /pre-existing failure/],
    ["timeout", { checks: [{ ...ok.checks[0], code: null, error: "Command timed out after 600 seconds." }] }, "blocked", /could not complete at the candidate: Command timed out/],
    ["baseline launch error", { checks: [], baseline: { ...ok.baseline!, checks: [{ ...ok.baseline!.checks[0], code: null, error: "Cannot launch npm" }] } }, "blocked", /could not complete at the baseline: Cannot launch npm/],
    ["unfinished checks", { checks: [] }, "blocked", /Candidate checks did not finish \(0 of 1\)/],
    ["findings", { findings: [{ id: "1", file: "src/a.ts", line: 4, severity: "high", body: "x" }] }, "needs_attention", /^Review reported 1 finding\(s\): src\/a\.ts:4 \(high\)\.$/],
    ["integrity", { verify: { ...ok.verify!, integrity: [{ file: "tests/a.test.ts", kind: "test_deleted", reason: "Test file was deleted." }] } }, "needs_attention", /^Test integrity: tests\/a\.test\.ts: Test file was deleted\.$/m],
    ["review failed", { reviewedSha: "", reviewError: "boom", phases: ok.phases.map(p => p.id === "review" ? { ...p, status: "failed" as const } : p) }, "blocked", /^Review did not complete: boom$/],
    ["review skipped", { reviewedSha: "", reviewError: "none", phases: ok.phases.map(p => p.id === "review" ? { ...p, status: "skipped" as const } : p) }, "needs_attention", /^Review was skipped/],
    ["review of another commit", { reviewedSha: "d".repeat(40) }, "blocked", /Review covered dddddddd, not the candidate aaaaaaaa/],
    ["review never ran", { reviewedSha: "", phases: ok.phases.map(p => p.id === "review" ? { ...p, status: "pending" as const } : p) }, "blocked", /Review did not run/],
    ["stopped early", { checks: [], reviewedSha: "", phases: ok.phases.map(p => p.id === "review" ? { ...p, status: "pending" as const } : p) }, "blocked", /Candidate checks did not finish/],
  ];
  for (const [name, change, status, reason] of cases) {
    const verdict = verifyVerdict({ ...ok, ...change });
    assert.equal(verdict.status, status, name); assert.match(verdict.reasons.join("\n"), reason, name);
    if (status === "verified") assert.equal(candidateVerified({ ...ok, ...change }), true, name); else assert.ok(verdict.reasons.length > 0);
  }
  assert.match(verifyVerdict({ ...ok, checks: [], reviewedSha: "", baseline: undefined }, "Worktree setup failed.").reasons.join(" "), /Worktree setup failed\./);
  // Never "verified" when candidateVerified disagrees, even with no other reason to object.
  assert.equal(verifyVerdict({ ...ok, checks: [{ ...ok.checks[0], commitSha: "e".repeat(40) }] }).status, "blocked");
});

test("a run whose only check cannot fail on a bug is never Verified, in the verdict or in candidateVerified", () => {
  const ok = synthetic();
  const asCommand = (command: { command: string; args: string[] }) => ({
    checks: [{ ...ok.checks[0], command }], baseline: { ...ok.baseline!, plan: [command], checks: [{ ...ok.baseline!.checks[0], command }] },
  });
  for (const command of [{ command: "git", args: ["status"] }, { command: "echo", args: ["ok"] }, { command: "true", args: [] }, { command: "sh", args: ["-c", "exit 0"] }]) {
    const weak = { ...ok, ...asCommand(command) };
    const verdict = verifyVerdict(weak);
    assert.equal(verdict.status, "needs_attention", command.command);
    assert.match(verdict.reasons[0], /^No test ran: the only configured check cannot fail on a bug, so no pass is claimed\./);
    assert.match(verdict.reasons.join("\n"), /Check 1 \(.+\) proves nothing: /);
    assert.equal(candidateVerified(weak), false, command.command);
  }
});

test("a check that cannot fail is only noted when a real test also passes", () => {
  const ok = synthetic();
  const status = { command: "git", args: ["status"] };
  const weak = { ...ok.checks[0], command: status }, base = { ...ok.baseline!.checks[0], command: status };
  const mixed = { ...ok, checks: [ok.checks[0], weak], baseline: { ...ok.baseline!, plan: [ok.baseline!.plan[0], status], checks: [ok.baseline!.checks[0], base] } };
  const verdict = verifyVerdict(mixed);
  assert.equal(verdict.status, "verified");
  assert.match(verdict.reasons.join("\n"), /Check 2 \(git status\) proves nothing: git status only reports repository state\. It was not counted as a test\./);
  assert.equal(candidateVerified(mixed), true);
});

test("the evidence marks a check that proves nothing", async () => {
  const run = synthetic();
  const status = { command: "git", args: ["status"] };
  const weak = { ...run, checks: [{ ...run.checks[0], command: status }], baseline: { ...run.baseline!, plan: [status], checks: [{ ...run.baseline!.checks[0], command: status }] } };
  const evidence = buildEvidence(weak, { createdAt: "2026-01-01T00:00:00.000Z", tool: { name: "automatecli", version: "test" } });
  assert.match(evidence.candidate.checks[0].provesNothing!, /only reports repository state/);
  assert.equal(buildEvidence(run, { createdAt: "2026-01-01T00:00:00.000Z", tool: { name: "automatecli", version: "test" } }).candidate.checks[0].provesNothing, null);
  assert.match(renderEvidenceMarkdown(evidence), /proves nothing: cannot fail on a bug/);
  assert.equal(evidence.verdict.status, "needs_attention");
});

test("evidence is a pure function of the run: identical input gives identical output apart from createdAt", () => {
  const run = synthetic({ findings: [{ id: "1", file: "src/a.ts", line: 4, severity: "high", body: "Pipes | and `ticks` stay\ninside one line" }] });
  run.verify!.verdict = verifyVerdict(run);
  const tool = { name: "automatecli", version: "9.9.9" };
  const first = buildEvidence(run, { createdAt: "2026-02-03T04:05:06.000Z", tool }), second = buildEvidence(structuredClone(run), { createdAt: "2026-02-03T04:05:06.000Z", tool });
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.equal(renderEvidenceMarkdown(first), renderEvidenceMarkdown(second));
  const later = buildEvidence(run, { createdAt: "2030-01-01T00:00:00.000Z", tool });
  assert.deepEqual({ ...later, createdAt: first.createdAt }, first);
  assert.equal(renderEvidenceMarkdown(later).replace(later.createdAt, first.createdAt), renderEvidenceMarkdown(first));
  assert.equal(first.baseline.checks[0].outputSha256, sha256("exit 0\n"));
  assert.equal(first.review.findings[0].line, 4);
  const markdown = renderEvidenceMarkdown(first);
  assert.match(markdown, /^## AutomateCLI verification: Needs attention\n\n- Review reported 1 finding\(s\)/);
  assert.ok(markdown.includes("| 1 | `npm test` | pass | pass |"));
  assert.ok(markdown.includes("Pipes | and `ticks` stay inside one line") && !markdown.includes("\n  inside"));
  assert.ok(markdown.includes(`- Diff SHA-256: \`${"c".repeat(64)}\``));
  assert.doesNotMatch(JSON.stringify(first), /exit 0\\n/, "raw check output must not be embedded");
});

async function served(f: Fixture) {
  let api: Api;
  const server = createServer((request, response) => { void api.handle(request, response); });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  api = new Api(f.store, origin, f.workflow);
  const post = (route: string, value: unknown, headers: Record<string, string> = { Origin: origin }) => fetch(`${origin}/api/${route}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(value) });
  return { origin, post, close: async () => { server.close(); await once(server, "close"); } };
}

test("the HTTP interface starts a verify run and serves its evidence only once it exists", async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture({ review: new FixtureReviewEngine(async run => { await gate; return { findings: [], raw: {}, reviewedSha: run.candidateSha }; }) });
  await branch(f.repo, "fix", { "sum.mjs": "export const sum = (a, b) => a + b;\n" });
  const http = await served(f);
  try {
    const crossOrigin = await http.post("runs/verify", { projectId: f.project.id, head: "fix" }, { Origin: "https://other.example" });
    assert.equal(crossOrigin.status, 403); assert.equal(f.store.data.runs.length, 0);
    const wrongType = await fetch(`${http.origin}/api/runs/verify`, { method: "POST", headers: { Origin: http.origin, "Content-Type": "text/plain" }, body: JSON.stringify({ projectId: f.project.id, head: "fix" }) });
    assert.equal(wrongType.status, 403);
    for (const [body, status, message] of [[{ projectId: f.project.id }, 400, /head/], [{ projectId: f.project.id, head: "x".repeat(201) }, 400, /head/], [{ projectId: f.project.id, head: "--upload-pack=x" }, 400, /must not start with/], [{ projectId: f.project.id, head: "main..fix" }, 400, /range/], [{ projectId: "missing", head: "fix" }, 404, /Choose a connected repository/]] as const) {
      const response = await http.post("runs/verify", body); assert.equal(response.status, status); assert.match((await response.json() as { error: string }).error, message);
    }
    assert.equal(f.store.data.runs.length, 0);
    const created = await http.post("runs/verify", { projectId: f.project.id, head: "fix" });
    assert.equal(created.status, 201);
    const id = (await created.json() as Run).id; const run = f.store.data.runs.find(item => item.id === id)!;
    assert.equal(run.kind, "verify");
    const busy = await http.post("runs/verify", { projectId: f.project.id, head: "fix" });
    assert.equal(busy.status, 400); assert.match((await busy.json() as { error: string }).error, /Another run is executing/);
    for (const name of ["json", "md"]) assert.equal((await fetch(`${http.origin}/api/runs/${id}/evidence.${name}`)).status, 404);
    assert.equal((await fetch(`${http.origin}/api/runs/00000000-0000-0000-0000-000000000000/evidence.json`)).status, 404);
    release(); await settled(f.workflow, run);
    assert.equal(run.verify!.verdict!.status, "verified", run.error);
    const json = await fetch(`${http.origin}/api/runs/${id}/evidence.json`);
    assert.equal(json.status, 200);
    assert.match(json.headers.get("content-type")!, /^application\/json/); assert.equal(json.headers.get("cache-control"), "no-store");
    assert.equal(json.headers.get("x-content-type-options"), "nosniff"); assert.match(json.headers.get("content-disposition")!, /^attachment; filename="automatecli-[\w-]{8}-evidence\.json"$/);
    const evidence = await json.json() as { verdict: { status: string }; candidateSha: string };
    assert.equal(evidence.verdict.status, "verified"); assert.equal(evidence.candidateSha, run.candidateSha);
    const markdown = await fetch(`${http.origin}/api/runs/${id}/evidence.md`);
    assert.equal(markdown.status, 200); assert.match(markdown.headers.get("content-type")!, /^text\/markdown/);
    assert.equal(markdown.headers.get("cache-control"), "no-store"); assert.equal(markdown.headers.get("x-content-type-options"), "nosniff");
    assert.match(markdown.headers.get("content-disposition")!, /^attachment; filename="automatecli-[\w-]{8}-evidence\.md"$/);
    assert.match(await markdown.text(), /^## AutomateCLI verification: Verified/);
    assert.equal((await fetch(`${http.origin}/api/runs/${id}/evidence.txt`)).status, 404);
    const state = await fetch(`${http.origin}/api/state`).then(response => response.json()) as { runs: Run[] };
    assert.equal(state.runs[0].verify!.verdict!.status, "verified");
  } finally { release(); await http.close(); }
});

test("CLI arguments: --head is required, options are strict, and checks are split without a shell", () => {
  assert.throws(() => parseArguments(["verify", "--repo", "."]), (error: Error) => error instanceof UsageError && /--head is required/.test(error.message));
  assert.throws(() => parseArguments(["verify"]), /--head is required/);
  assert.throws(() => parseArguments(["verify", "--head"]), /--head needs a value/);
  assert.throws(() => parseArguments(["verify", "--head", "a", "--head", "b"]), /more than once/);
  assert.throws(() => parseArguments(["verify", "--head", "a", "--frobnicate"]), /Unknown option "--frobnicate"/);
  assert.throws(() => parseArguments(["publish", "--head", "a"]), /Unknown command "publish"/);
  assert.throws(() => parseArguments([]), /Choose a command/);
  assert.throws(() => parseArguments(["verify", "--head", "a", "--check", '"unterminated']), /unclosed double quote/);
  assert.throws(() => parseArguments(["verify", "--head", "a", "--check", "   "]), /needs a command/);
  assert.equal(parseArguments(["--help"]), "help"); assert.equal(parseArguments(["verify", "--head", "a", "-h"]), "help");
  assert.deepEqual(parseArguments(["verify", "--repo=/r", "--base", "b", "--head", "feature/x", "--json", "--out", "o", "--keep-worktree", "--check", "npm test", "--check", 'node "my tests/run.js" --flag=1']),
    { repo: "/r", base: "b", head: "feature/x", json: true, out: "o", keepWorktree: true, checks: [{ command: "npm", args: ["test"] }, { command: "node", args: ["my tests/run.js", "--flag=1"] }] });
  assert.deepEqual(parseArguments(["verify", "--head", "a"]), { repo: ".", head: "a", json: false, checks: [], keepWorktree: false });
  assert.deepEqual(parseCheck("echo $HOME && rm -rf / | cat > x"), { command: "echo", args: ["$HOME", "&&", "rm", "-rf", "/", "|", "cat", ">", "x"] }, "shell syntax is passed literally, never interpreted");
  assert.deepEqual(parseCheck('  a  ""  "b c"d '), { command: "a", args: ["", "b cd"] });
});

test("CLI main prints usage and exits 3 for a missing --head, and 0 for --help", async () => {
  let stderr = "", stdout = "";
  const deps = { stderr: (text: string) => { stderr += text; }, stdout: (text: string) => { stdout += text; } };
  assert.equal(await main(["verify", "--repo", "."], deps), 3);
  assert.match(stderr, /--head is required/); assert.match(stderr, /Usage: automatecli verify/); assert.equal(stdout, "");
  assert.equal(await main(["--help"], deps), 0); assert.match(stdout, /Exit codes: 0 verified, 1 needs attention, 2 blocked, 3 usage or runtime error/);
});

test("CLI runVerify uses its own store, reads saved settings without writing them, and maps verdicts to exit codes", async () => {
  const f = await fixture();
  await branch(f.repo, "fix", { "sum.mjs": "export const sum = (a, b) => a + b;\n" });
  const appData = path.join(f.directory, "app-data"); await mkdir(appData);
  const saved = JSON.stringify({ schemaVersion: 2, settings: { ...defaults(), model: "saved-model" }, projects: [{ ...f.project, id: "known", contextPolicy: "public", visibility: "public" }], runs: [] });
  await writeFile(path.join(appData, "state.json"), saved);
  const out = path.join(f.directory, "out");
  const outcome = await runVerify({ repo: f.repo, head: "fix", checks: [{ command: process.execPath, args: ["check.mjs"] }], json: false, out, keepWorktree: false }, { appDataDirectory: appData, reviewEngine: new FixtureReviewEngine() });
  assert.equal(outcome.exitCode, 0, outcome.error); assert.equal(outcome.verdict!.status, "verified");
  assert.equal(await readFile(path.join(appData, "state.json"), "utf8"), saved, "the app's saved state is never written");
  assert.deepEqual((await readdir(appData)).sort(), ["cli-runs", "state.json"], "the only new entry in the app's data directory is the CLI's private store");
  const storeDirectories = await readdir(path.join(appData, "cli-runs")); assert.equal(storeDirectories.length, 1);
  const cliState = JSON.parse(await readFile(path.join(appData, "cli-runs", storeDirectories[0], "state.json"), "utf8"));
  assert.equal(cliState.runs[0].id, outcome.runId, "the run lives in the CLI's own store");
  assert.equal(cliState.projects[0].contextPolicy, "public", "the app's saved privacy policy for this repository is inherited");
  assert.equal(JSON.parse(await readFile(path.join(out, "evidence.json"), "utf8")).verdict.status, "verified");
  assert.equal(await readFile(path.join(out, "evidence.md"), "utf8"), outcome.evidenceMarkdown);
  assert.equal(outcome.files!.json, path.join(out, "evidence.json"));
  assert.equal(await git(f.repo, ["branch", "--list", "patchrecall/*"]), "", "the run's worktree and branches are removed afterwards");
  assert.equal((await git(f.repo, ["worktree", "list", "--porcelain"])).split("\n").filter(line => line.startsWith("worktree ")).length, 1);
  assert.equal(await git(f.repo, ["rev-parse", "HEAD"]), f.base); assert.equal(await git(f.repo, ["branch", "--show-current"]), "main");
  const kept = await runVerify({ repo: f.repo, head: "fix", checks: [{ command: process.execPath, args: ["check.mjs"] }], json: false, keepWorktree: true }, { appDataDirectory: appData, reviewEngine: new FixtureReviewEngine() });
  assert.equal(kept.exitCode, 0);
  assert.equal((await git(f.repo, ["worktree", "list", "--porcelain"])).split("\n").filter(line => line.startsWith("worktree ")).length, 2, "--keep-worktree keeps the run's worktree");
});

test("CLI exit codes: 0 verified, 1 needs attention, 2 blocked, 3 runtime error", async () => {
  const passing = await fixture({ sum: "a + b" });
  await branch(passing.repo, "regress", { "sum.mjs": "export const sum = (a, b) => a * b;\n" });
  await branch(passing.repo, "docs", { "README.md": "# changed\n" });
  const options = (head: string) => ({ repo: passing.repo, head, checks: [{ command: process.execPath, args: ["check.mjs"] }], json: false, keepWorktree: false });
  const deps = (review: ReviewEngine = new FixtureReviewEngine()) => ({ settings: { ...defaults(), model: "fixture-model" }, runsDirectory: path.join(passing.directory, `store-${Math.random().toString(36).slice(2)}`), reviewEngine: review });
  const blocked = await runVerify(options("regress"), deps()); assert.equal(blocked.exitCode, 2); assert.equal(blocked.verdict!.status, "blocked");
  const verified = await runVerify(options("docs"), deps()); assert.equal(verified.exitCode, 0, verified.error);
  const attention = await runVerify(options("docs"), deps(new FixtureReviewEngine(async run => ({ findings: [finding(run)], raw: {}, reviewedSha: run.candidateSha })))); assert.equal(attention.exitCode, 1);
  const unknown = await runVerify(options("no-such-ref"), deps()); assert.equal(unknown.exitCode, 3); assert.match(unknown.error!, /does not name a commit/); assert.equal(unknown.verdict, undefined);
  const notARepository = await runVerify({ ...options("docs"), repo: passing.directory }, deps()); assert.equal(notARepository.exitCode, 3);
  let json = "", summary = "";
  const code = await main(["verify", "--repo", passing.repo, "--head", "regress", "--check", `"${process.execPath}" check.mjs`, "--json"], { ...deps(), stdout: text => { json += text; }, stderr: text => { summary += text; } });
  assert.equal(code, 2); assert.equal(JSON.parse(json).verdict.status, "blocked"); assert.match(summary, /^Verdict: blocked\n  - Check 1 .* passed at baseline and fails on the candidate\./);
  assert.equal(await git(passing.repo, ["branch", "--list", "patchrecall/*"]), "");
});

// ---- --reviewer local | hosted ----

const options = (f: Fixture, extra: Partial<Parameters<typeof runVerify>[0]> = {}) => ({ repo: f.repo, head: "fix", checks: [{ command: process.execPath, args: ["check.mjs"] }], json: false, keepWorktree: false, ...extra });
type ChatBody = { model: string; messages: { role: string; content: string }[] };
/** A tiny OpenAI-compatible server on 127.0.0.1 that records what it is asked. */
async function modelServer(reply: (body: ChatBody) => string) {
  const requests: { authorization?: string; url: string; body: ChatBody }[] = [];
  const server = createServer((request, response) => {
    if (request.method === "GET" && request.url === "/v1/models") {
      response.writeHead(200, { "Content-Type": "application/json" });
      return void response.end(JSON.stringify({ data: ["fixture-review", "saved-review", "hosted-model"].map(id => ({ id })) }));
    }
    // The fixture has no Ollama capacity metadata. Such probes must neither
    // invoke the review reply nor count as source/credential-bearing generation.
    if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
      response.writeHead(404, { "Content-Type": "application/json" });
      return void response.end(JSON.stringify({ error: "Fixture route unavailable" }));
    }
    let text = ""; request.on("data", chunk => { text += chunk; });
    request.on("end", () => {
      const body = JSON.parse(text || "{}") as ChatBody; requests.push({ authorization: request.headers.authorization, url: request.url!, body });
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: reply(body) } }] }));
    });
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}`, host: `127.0.0.1:${port}`, requests, close: async () => { server.closeAllConnections(); server.close(); await once(server, "close"); } };
}
const completeReview = (body: ChatBody) => JSON.stringify({ commit: JSON.parse(body.messages[1].content).commit, coverage: "complete", summary: "Checked the diff and the check results.", findings: [] });
/** A stand-in for the app's data directory: saved settings, one project policy and optionally saved credentials. */
async function appData(f: Fixture, settings: Partial<Settings>, project: Partial<Project> = {}, credentials?: Record<string, string>) {
  const directory = path.join(f.directory, `app-data-${Math.random().toString(36).slice(2)}`); await mkdir(directory);
  const saved = JSON.stringify({ schemaVersion: 2, settings: { ...defaults(), ...settings }, projects: [{ ...f.project, id: "known", contextPolicy: "local-only", ...project }], runs: [] });
  await writeFile(path.join(directory, "state.json"), saved);
  if (credentials) await writeFile(path.join(directory, "credentials.json"), JSON.stringify(credentials));
  return { directory, saved, read: () => readFile(path.join(directory, "state.json"), "utf8") };
}
const cliProject = async (directory: string) => { const store = (await readdir(path.join(directory, "cli-runs"))).sort().at(-1)!; return JSON.parse(await readFile(path.join(directory, "cli-runs", store, "state.json"), "utf8")).projects[0] as Project; };
const FIX = { "sum.mjs": "export const sum = (a, b) => a + b;\n" };

test("CLI arguments: --reviewer takes local or hosted, and the local options are loopback-only and need --reviewer local", () => {
  const base = ["verify", "--head", "a"];
  assert.equal((parseArguments([...base, "--reviewer", "local"]) as { reviewer?: string }).reviewer, "local"); assert.equal((parseArguments([...base, "--reviewer=hosted"]) as { reviewer?: string }).reviewer, "hosted");
  assert.equal((parseArguments(base) as { reviewer?: string }).reviewer, undefined);
  assert.deepEqual(parseArguments([...base, "--review-model", " qwen2.5-coder:7b ", "--reviewer", "local", "--review-endpoint=http://localhost:1234/v1"]),
    { repo: ".", head: "a", json: false, checks: [], keepWorktree: false, reviewer: "local", reviewModel: "qwen2.5-coder:7b", reviewEndpoint: "http://localhost:1234/v1/" });
  assert.equal((parseArguments([...base, "--reviewer", "local", "--review-endpoint", "http://[::1]:11434/v1"]) as { reviewEndpoint?: string }).reviewEndpoint, "http://[::1]:11434/v1/");
  for (const bad of ["remote", "", "Local", "saved-settings"]) assert.throws(() => parseArguments([...base, "--reviewer", bad]), (error: Error) => error instanceof UsageError && /--reviewer must be "local" or "hosted"/.test(error.message), bad);
  assert.throws(() => parseArguments([...base, "--reviewer"]), /--reviewer needs a value/);
  assert.throws(() => parseArguments([...base, "--reviewer", "local", "--reviewer", "hosted"]), /--reviewer was given more than once/);
  assert.throws(() => parseArguments([...base, "--reviewer", "local", "--review-model", "a", "--review-model", "b"]), /--review-model was given more than once/);
  assert.throws(() => parseArguments([...base, "--reviewer", "local", "--review-endpoint", "http://localhost/v1", "--review-endpoint", "http://localhost/v2"]), /--review-endpoint was given more than once/);
  for (const endpoint of ["https://api.example.com/v1", "http://192.168.1.20:11434/v1", "https://127.0.0.1.evil.example/v1", "https://localhost.evil.example/v1"])
    assert.throws(() => parseArguments([...base, "--reviewer", "local", "--review-endpoint", endpoint]), (error: Error) => error instanceof UsageError && /must be on this machine/.test(error.message), endpoint);
  for (const endpoint of ["not a url", "http://remote.example/v1", "ftp://127.0.0.1/v1", "http://127.0.0.1:11434/v1?key=1"]) assert.throws(() => parseArguments([...base, "--reviewer", "local", "--review-endpoint", endpoint]), UsageError, endpoint);
  assert.throws(() => parseArguments([...base, "--reviewer", "local", "--review-endpoint", "http://user:hunter2@127.0.0.1/v1"]), (error: Error) => error instanceof UsageError && !error.message.includes("hunter2"));
  assert.throws(() => parseArguments([...base, "--reviewer", "local", "--review-model", "  "]), /--review-model needs a model name/);
  assert.throws(() => parseArguments([...base, "--review-model", "m"]), /--review-model only applies with --reviewer local/);
  assert.throws(() => parseArguments([...base, "--review-endpoint", "http://127.0.0.1:11434/v1"]), /--review-endpoint only applies with --reviewer local/);
  assert.throws(() => parseArguments([...base, "--reviewer", "hosted", "--review-model", "m"]), /--review-model only applies with --reviewer local/);
  assert.throws(() => parseArguments([...base, "--reviewer", "hosted", "--review-endpoint", "http://127.0.0.1:11434/v1"]), /--review-endpoint only applies with --reviewer local/);
  assert.match(USAGE, /--reviewer local/); assert.match(USAGE, /--reviewer hosted/);
});

test("without --reviewer the saved settings and policy apply unchanged, and a blocked verdict says how to get a reviewer", async () => {
  const f = await fixture(); await branch(f.repo, "fix", FIX);
  const app = await appData(f, {});
  const outcome = await runVerify(options(f), { appDataDirectory: app.directory });
  assert.equal(outcome.exitCode, 2, outcome.error); assert.equal(outcome.verdict!.status, "blocked");
  assert.match(outcome.verdict!.reasons[0], /^Review did not complete: This project is local-only\. /);
  assert.match(outcome.verdict!.reasons[0], /--reviewer local --review-model <name>/); assert.match(outcome.verdict!.reasons[0], /--reviewer hosted/);
  const evidence = JSON.parse(outcome.evidenceJson!);
  assert.deepEqual(evidence.review.reviewer, { kind: "saved-settings", engine: "context-review", model: null, endpointHost: null });
  assert.match(evidence.verdict.reasons[0], /--reviewer hosted/); assert.match(outcome.evidenceMarkdown!, /--reviewer local --review-model <name>/);
  assert.match(outcome.evidenceMarkdown!, /Reviewer: saved-settings, the reviewer in the app's saved settings \(engine `context-review`\)\./);
  const project = await cliProject(app.directory); assert.equal(project.contextPolicy, "local-only"); assert.notEqual(project.allowHostedReview, true);
  const storeDir = (await readdir(path.join(app.directory, "cli-runs"))).sort().at(-1)!;
  const savedRun = JSON.parse(await readFile(path.join(app.directory, "cli-runs", storeDir, "state.json"), "utf8")).runs[0] as Run;
  assert.equal(savedRun.verify?.reviewerUnavailable, true, "a policy refusal is recorded as a fact for the workspace");
  assert.equal(await app.read(), app.saved);
  // A failure that is not a missing reviewer carries no advice about one.
  const failing = await fixture(); await branch(failing.repo, "fix", FIX);
  const unavailable = await runVerify(options(failing), { settings: { ...defaults(), model: "m" }, runsDirectory: path.join(failing.directory, "store"), reviewEngine: new FixtureReviewEngine(async () => { throw new Error("Hosted review is unavailable."); }) });
  assert.equal(unavailable.verdict!.reasons[0], "Review did not complete: Hosted review is unavailable.");
});

test("--reviewer local reviews with a loopback model under a local-only policy, without loosening anything", async () => {
  const f = await fixture(); await branch(f.repo, "fix", FIX);
  const model = await modelServer(completeReview);
  try {
    const app = await appData(f, {});
    const outcome = await runVerify(options(f, { reviewer: "local", reviewModel: "fixture-review", reviewEndpoint: `${model.url}/v1/` }), { appDataDirectory: app.directory });
    assert.equal(outcome.exitCode, 0, outcome.error + JSON.stringify(outcome.verdict));
    assert.equal(model.requests.length, 1); assert.equal(model.requests[0].url, "/v1/chat/completions"); assert.equal(model.requests[0].body.model, "fixture-review");
    assert.match(model.requests[0].body.messages[1].content, /sum\.mjs/, "the reviewer was given the real diff");
    const evidence = JSON.parse(outcome.evidenceJson!);
    assert.deepEqual(evidence.review.reviewer, { kind: "local", engine: "local-model", model: "fixture-review", endpointHost: model.host });
    assert.equal(evidence.review.engine, "local-model"); assert.equal(evidence.review.reviewedSha, evidence.candidateSha);
    assert.doesNotMatch(outcome.evidenceJson!, /http:\/\/|\/v1/, "a host only: never a URL or a path");
    assert.match(outcome.evidenceMarkdown!, new RegExp(`Reviewer: local, a model on this machine \\(engine \`local-model\`, model \`fixture-review\`, host \`${model.host}\`\\)\\. The diff stayed on this machine\\.`));
    assert.doesNotMatch(outcome.evidenceMarkdown!, /sent to a hosted reviewer/);
    const project = await cliProject(app.directory);
    assert.equal(project.contextPolicy, "local-only", "the policy is not loosened"); assert.notEqual(project.allowHostedReview, true);
    assert.equal(await app.read(), app.saved);

    // The saved settings may already name a loopback review model: then --reviewer local needs no model and no endpoint.
    const saved = await appData(f, { modelReview: { baseUrl: `${model.url}/v1`, model: "saved-review" } });
    const reused = await runVerify(options(f, { reviewer: "local" }), { appDataDirectory: saved.directory });
    assert.equal(reused.exitCode, 0, reused.error); assert.equal(model.requests.length, 2); assert.equal(model.requests[1].body.model, "saved-review");
    assert.equal(JSON.parse(reused.evidenceJson!).review.reviewer.model, "saved-review");
    assert.equal(await saved.read(), saved.saved);
  } finally { await model.close(); }
  // No model anywhere, or only a remote one saved: refused before anything runs.
  for (const settings of [{}, { modelReview: { baseUrl: "https://review.example/v1", model: "remote-review" } }] as Partial<Settings>[]) {
    const app = await appData(f, settings);
    const refused = await runVerify(options(f, { reviewer: "local" }), { appDataDirectory: app.directory });
    assert.equal(refused.exitCode, 3); assert.match(refused.error!, /--reviewer local needs a model: pass --review-model <name>/); assert.equal(refused.verdict, undefined);
  }
  assert.equal(await git(f.repo, ["branch", "--list", "patchrecall/*"]), "");
});

test("--reviewer hosted opts in for this run only: the diff goes to the saved hosted reviewer with its saved credentials, and nothing is saved", async () => {
  const f = await fixture(); await branch(f.repo, "fix", FIX);
  const hosted = await modelServer(() => '{"findings":[]}');
  const key = "sk-test-hosted-key-0123456789";
  const envKey = process.env.OPENAI_API_KEY; delete process.env.OPENAI_API_KEY;
  try {
    const app = await appData(f, { model: "hosted-model", codingConnection: { mode: "api", provider: "compatible", baseUrl: `${hosted.url}/v1` } }, {}, { OPENAI_API_KEY: key });
    const credentials = await readFile(path.join(app.directory, "credentials.json"), "utf8");
    // Without the opt-in the same saved state is refused by the project's local-only policy, and nothing is sent.
    const refused = await runVerify(options(f), { appDataDirectory: app.directory });
    assert.equal(refused.exitCode, 2); assert.match(refused.verdict!.reasons[0], /This project is local-only/); assert.equal(hosted.requests.length, 0);

    const outcome = await runVerify(options(f, { reviewer: "hosted" }), { appDataDirectory: app.directory });
    assert.equal(outcome.exitCode, 0, outcome.error + JSON.stringify(outcome.verdict));
    assert.equal(hosted.requests.length, 1); assert.equal(hosted.requests[0].authorization, `Bearer ${key}`, "the saved credential was used");
    assert.match(hosted.requests[0].body.messages[0].content, /sum\.mjs/, "the diff was sent");
    // For this run the in-memory project allowed hosted review, scoped to exactly the patch's files ...
    const project = await cliProject(app.directory);
    assert.equal(project.allowHostedReview, true); assert.equal(project.contextPolicy, "scoped"); assert.deepEqual(project.contextPaths, ["sum.mjs"]);
    // ... and the app's saved state was neither rewritten nor loosened.
    assert.equal(await app.read(), app.saved); assert.equal(await readFile(path.join(app.directory, "credentials.json"), "utf8"), credentials);
    assert.equal((JSON.parse(await app.read()).projects[0] as Project).contextPolicy, "local-only");
    const evidence = JSON.parse(outcome.evidenceJson!);
    assert.deepEqual(evidence.review.reviewer, { kind: "hosted", engine: "context-review", model: "hosted-model", endpointHost: hosted.host });
    assert.match(outcome.evidenceMarkdown!, new RegExp(`Reviewer: hosted, the hosted reviewer, by explicit opt-in \\(engine \`context-review\`, model \`hosted-model\`, host \`${hosted.host}\`\\)\\. The diff was sent to a hosted reviewer at \`${hosted.host}\`\\.`));
    for (const text of [outcome.evidenceJson!, outcome.evidenceMarkdown!]) { assert.ok(!text.includes(key), "no key in the evidence"); assert.doesNotMatch(text, /http:\/\/|\/v1/); }
    // The next run without the flag is back to the saved policy.
    const after = await runVerify(options(f), { appDataDirectory: app.directory });
    assert.equal(after.exitCode, 2); assert.match(after.verdict!.reasons[0], /This project is local-only/); assert.equal(hosted.requests.length, 1);
    assert.equal(await app.read(), app.saved);
  } finally { if (envKey !== undefined) process.env.OPENAI_API_KEY = envKey; await loadCredentials(f.directory); await hosted.close(); }
});

test("CLI review cannot inherit a missing app credential from its separate run store", async () => {
  const f = await fixture(); await branch(f.repo, "fix", FIX);
  const hosted = await modelServer(() => '{"findings":[]}'), envKey = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  try {
    const app = await appData(f, { model: "hosted-model", codingConnection: { mode: "api", provider: "compatible", baseUrl: `${hosted.url}/v1` } }, { contextPolicy: "public", visibility: "public" });
    const runsDirectory = path.join(f.directory, "separate-cli-runs"); await mkdir(runsDirectory);
    const unrelated = JSON.stringify({ OPENAI_API_KEY: "unrelated-run-store-key-must-not-be-used" });
    await writeFile(path.join(runsDirectory, "credentials.json"), unrelated);
    const outcome = await runVerify(options(f), { appDataDirectory: app.directory, runsDirectory });
    assert.equal(outcome.exitCode, 2); assert.match(outcome.verdict!.reasons.join(" "), /A key is required for the selected provider/);
    assert.equal(hosted.requests.length, 0, "a run store's credential cannot authorize the selected app context");
    assert.equal(await app.read(), app.saved); assert.equal(await readFile(path.join(runsDirectory, "credentials.json"), "utf8"), unrelated);
    for (const evidence of [outcome.evidenceJson!, outcome.evidenceMarkdown!]) assert.ok(!evidence.includes("unrelated-run-store-key-must-not-be-used"));
    const savedKey = JSON.stringify({ OPENAI_API_KEY: "selected-app-key-suppressed-by-explicit-scope" });
    await writeFile(path.join(app.directory, "credentials.json"), savedKey);
    const explicit = await runVerify(options(f), { appDataDirectory: app.directory, secrets: { resolve: async () => undefined } });
    assert.equal(explicit.exitCode, 2); assert.match(explicit.verdict!.reasons.join(" "), /A key is required for the selected provider/);
    assert.equal(hosted.requests.length, 0, "an explicit missing scope cannot fall through to the selected app's saved key");
    assert.equal(await app.read(), app.saved); assert.equal(await readFile(path.join(app.directory, "credentials.json"), "utf8"), savedKey);
  } finally { if (envKey !== undefined) process.env.OPENAI_API_KEY = envKey; await loadCredentials(f.directory); await hosted.close(); }
});

test("--reviewer hosted validates and uses the explicit execution scope without reading unrelated credentials", async () => {
  const f = await fixture(); await branch(f.repo, "fix", FIX);
  const hosted = await modelServer(() => '{"findings":[]}'), envKey = process.env.OPENAI_API_KEY;
  const selected = "fixture-explicit-hosted-key", unrelated = "fixture-unselected-hosted-key";
  delete process.env.OPENAI_API_KEY;
  try {
    await loadCredentials(f.directory);
    const settings: Partial<Settings> = { model: "hosted-model", codingConnection: { mode: "api", provider: "compatible", baseUrl: `${hosted.url}/v1` } };
    for (const malformed of [false, true]) {
      const app = await appData(f, settings), seen: string[] = [];
      const credentialPath = path.join(app.directory, "credentials.json"), invalid = "{ unrelated malformed credentials";
      if (malformed) await writeFile(credentialPath, invalid);
      const outcome = await runVerify(options(f, { reviewer: "hosted" }), {
        appDataDirectory: app.directory,
        secrets: { resolve: async name => { seen.push(name); return name === "OPENAI_API_KEY" ? selected : undefined; } },
      });
      assert.equal(outcome.exitCode, 0, outcome.error + JSON.stringify(outcome.verdict));
      assert.equal(hosted.requests.length, malformed ? 2 : 1);
      assert.equal(hosted.requests.at(-1)!.authorization, `Bearer ${selected}`);
      assert.ok(seen.length >= 2, "preflight and the actual reviewer use the same resolver");
      assert.ok(seen.every(name => name === "OPENAI_API_KEY"), "no unrelated provider key is requested");
      const project = await cliProject(app.directory);
      assert.equal(project.allowHostedReview, true); assert.equal(project.contextPolicy, "scoped"); assert.deepEqual(project.contextPaths, ["sum.mjs"]);
      assert.equal(JSON.parse(outcome.evidenceJson!).review.reviewer.kind, "hosted");
      for (const text of [outcome.evidenceJson!, outcome.evidenceMarkdown!]) assert.equal(text.includes(selected), false);
      assert.equal(await app.read(), app.saved);
      if (malformed) assert.equal(await readFile(credentialPath, "utf8"), invalid, "explicit scopes do not read or rewrite credentials.json");
    }
    const app = await appData(f, settings, {}, { OPENAI_API_KEY: unrelated });
    const credentials = await readFile(path.join(app.directory, "credentials.json"), "utf8");
    process.env.OPENAI_API_KEY = unrelated; await loadCredentials(app.directory);
    const seen: string[] = [];
    const refused = await runVerify(options(f, { reviewer: "hosted" }), {
      appDataDirectory: app.directory, secrets: { resolve: async name => { seen.push(name); return undefined; } },
    });
    assert.equal(refused.exitCode, 3); assert.equal(refused.verdict, undefined);
    assert.match(refused.error!, /needs OPENAI_API_KEY, but the selected execution context did not provide it/);
    assert.deepEqual(seen, ["OPENAI_API_KEY"]); assert.equal(hosted.requests.length, 2, "saved/cache/environment keys cannot satisfy an explicitly missing scope");
    assert.equal(refused.error!.includes(unrelated), false);
    assert.equal(await app.read(), app.saved); assert.equal(await readFile(path.join(app.directory, "credentials.json"), "utf8"), credentials);
    assert.equal(await git(f.repo, ["branch", "--list", "patchrecall/*"]), "");
  } finally {
    if (envKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = envKey;
    await loadCredentials(f.directory); await hosted.close();
  }
});

test("--reviewer hosted keeps a scoped project's own paths", async () => {
  const seen: Project[] = [];
  const engine = new FixtureReviewEngine(async (run, project) => { seen.push(structuredClone(project)); return { findings: [], raw: {}, reviewedSha: run.candidateSha }; });
  const f = await fixture(); await branch(f.repo, "fix", FIX);
  const app = await appData(f, { model: "hosted-model", codingConnection: { mode: "api", provider: "openai" } }, { contextPolicy: "scoped", contextPaths: ["sum.mjs", "docs"] }, { OPENAI_API_KEY: "sk-test-scoped" });
  try {
    const outcome = await runVerify(options(f, { reviewer: "hosted" }), { appDataDirectory: app.directory, reviewEngine: engine });
    assert.equal(outcome.exitCode, 0, outcome.error);
    assert.deepEqual([seen[0].contextPolicy, seen[0].allowHostedReview, seen[0].contextPaths], ["scoped", true, ["sum.mjs", "docs"]]);
    assert.deepEqual(JSON.parse(outcome.evidenceJson!).review.reviewer, { kind: "hosted", engine: "fixture", model: null, endpointHost: null });
    assert.match(outcome.evidenceMarkdown!, /The diff was sent to a hosted reviewer \(this engine does not report a host\)\./);
    assert.equal(await app.read(), app.saved);
  } finally { await loadCredentials(f.directory); }
});

test("--reviewer hosted fails before anything runs when no hosted reviewer or credential is saved", async () => {
  const f = await fixture(); await branch(f.repo, "fix", FIX);
  const envKey = process.env.OPENAI_API_KEY; delete process.env.OPENAI_API_KEY;
  const cases: [string, Partial<Settings>, RegExp][] = [
    ["default settings", {}, /No review model is chosen in the app's saved settings\. No hosted reviewer is configured/],
    ["a saved model but no key", { model: "m", codingConnection: { mode: "api", provider: "openai" } }, /needs OPENAI_API_KEY, but the selected execution context did not provide it/],
    ["a saved local model", { model: "m", codingConnection: { mode: "local", provider: "ollama", baseUrl: "http://127.0.0.1:11434" } }, /runs on this machine/],
    ["an account CLI", { model: "m", codingConnection: { mode: "account", provider: "openai", tool: "codex" } }, /account CLI/],
    ["a saved loopback reviewer", { engineRegistry: { review: "local-model" }, modelReview: { baseUrl: "http://127.0.0.1:11434/v1", model: "m" } }, /runs on this machine \(127\.0\.0\.1:11434\)/],
    ["review turned off", { engineRegistry: { review: "none" } }, /Review is turned off/],
  ];
  try {
    for (const [name, settings, message] of cases) {
      const app = await appData(f, settings);
      const outcome = await runVerify(options(f, { reviewer: "hosted" }), { appDataDirectory: app.directory });
      assert.equal(outcome.exitCode, 3, name); assert.match(outcome.error!, message, name); assert.equal(outcome.verdict, undefined, name);
      assert.equal(await app.read(), app.saved, name);
    }
    assert.equal(await git(f.repo, ["branch", "--list", "patchrecall/*"]), "");
    let stderr = "";
    assert.equal(await main(["verify", "--repo", f.repo, "--head", "fix", "--reviewer", "hosted"], { appDataDirectory: (await appData(f, {})).directory, stderr: text => { stderr += text; } }), 3);
    assert.match(stderr, /^Verification could not run: No review model is chosen/);
  } finally { if (envKey !== undefined) process.env.OPENAI_API_KEY = envKey; await loadCredentials(f.directory); }
});

test("evidence says where the review went without overclaiming", () => {
  const run = synthetic(); run.verify!.verdict = verifyVerdict(run);
  const render = (reviewer: NonNullable<Run["verify"]>["reviewer"], change: Partial<Run> = {}) => {
    const clone = { ...structuredClone(run), ...change, verify: { ...structuredClone(run.verify!), reviewer } } as Run;
    return renderEvidenceMarkdown(buildEvidence(clone, { createdAt: "2026-02-03T04:05:06.000Z", tool: { name: "automatecli", version: "1" } }));
  };
  assert.match(render({ kind: "hosted", engine: "greptile", model: null, endpointHost: null }), /Reviewer: hosted, the hosted reviewer, by explicit opt-in \(engine `greptile`\)\. The diff was sent to a hosted reviewer \(this engine does not report a host\)\./);
  assert.match(render({ kind: "hosted", engine: "context-review", model: "m", endpointHost: "api.example.com" }, { reviewedSha: "", reviewError: "boom" }), /This run was set up to send the diff to a hosted reviewer at `api\.example\.com`, but the review did not complete\./);
  assert.match(render({ kind: "saved-settings", engine: "local-model", model: "m", endpointHost: "review.example" }), /The diff was sent to a hosted reviewer at `review\.example`\./);
  assert.doesNotMatch(render({ kind: "saved-settings", engine: "context-review", model: "m", endpointHost: "localhost:11434" }), /sent to a hosted|stayed on this machine/);
  // A run without a recorded reviewer still builds, and says only what it knows.
  const older = synthetic(); delete older.verify!.reviewer; older.reviewEvidence = { engine: "local-model", model: "m", endpoint: "http://127.0.0.1:1234/v1/", commit: older.candidateSha, coverage: "complete", files: [] };
  assert.deepEqual(buildEvidence(older, { createdAt: "x", tool: { name: "a", version: "1" } }).review.reviewer, { kind: "saved-settings", engine: "fixture", model: "m", endpointHost: "127.0.0.1:1234" });
});
