import test from "node:test";
import assert from "node:assert/strict";
import { auditRepository } from "../server/repository-audit";
import { declaredCommands, localRepositorySummary, repositorySummarySchema, resolveRepositorySummary } from "../server/repository-summary";
import type { RepositorySnapshot } from "../server/repository-context";
import type { GithubIssues } from "../server/project-issues";
import type { Project } from "../server/types";
import { arithmeticSummary } from "./fixtures/repository-summary";

const project = { contextPolicy: "local-only" } as Project;
const readme = "# Calculator\n\n```sh\nnpm ci\nnpm test\n```\n\n```sh\ncd src\npytest\n```\n\n```python\nprint('not a shell command')\n```\n";
const snapshot: RepositorySnapshot = { sha: "a".repeat(40), files: ["package.json", "src/main.ts", "src/calculate.ts", "tests/calculate.test.ts", "README.md"], texts: { "package.json": '{"scripts":{"test":"node --test","dev":"node src/main.ts","build":"tsc"}}', "src/main.ts": "import {calculate} from './calculate'; export function main(){return calculate(2,3)}", "src/calculate.ts": "export function calculate(a,b){return a+b}", "tests/calculate.test.ts": "import {calculate} from '../src/calculate'; assert.equal(calculate(2,3),5)", "README.md": readme }, languages: [{ name: "TypeScript", files: 3 }], modules: [{ path: ".", name: "calculator", description: "", scripts: { test: "node --test", dev: "node src/main.ts", build: "tsc" }, dependencies: [] }], readmePath: "README.md", dirty: false, inspectedAt: new Date().toISOString(), truncated: false };
const audit = auditRepository(snapshot, project, { connections: [{ from: "src/main.ts", to: "src/calculate.ts", kind: "import", line: 1, reference: "./calculate" }] });
const commands = declaredCommands(audit, { path: "README.md", text: readme });
const issues: GithubIssues = { status: "available", checkedAt: new Date().toISOString(), issues: [{ id: "github-7", source: "github", title: "Validate negative values", body: "Reject invalid negative input", difficulty: "easy", reason: "Maintainer label", estimated: false, url: "https://github.com/example/calculator/issues/7", updatedAt: new Date().toISOString(), assigned: false, locked: false }] };

test("the contract requires seven sections and two or three individual sentences", () => {
  const valid = arithmeticSummary(); assert.ok(repositorySummarySchema.safeParse(valid).success);
  for (const whatItDoes of [["One long paragraph about the whole project."], ["First sentence. Second sentence.", "Another valid sentence."], ["A fragment without punctuation", "Another valid sentence."], ["First sentence.", "Second sentence.", "Third sentence.", "Fourth sentence."]]) assert.equal(repositorySummarySchema.safeParse({ ...valid, whatItDoes }).success, false);
  const { unknowns: _unknowns, ...missing } = valid; assert.equal(repositorySummarySchema.safeParse(missing).success, false);
  assert.equal(repositorySummarySchema.safeParse({ ...valid, purpose: "Legacy paragraph." }).success, false);
  assert.equal(repositorySummarySchema.safeParse({ ...valid, mainWorkflows: [{ ...valid.mainWorkflows[0], steps: ["One unstructured step without an outcome."] }] }).success, false);
});

test("commands come from manifest declarations and shell README blocks with source locations", () => {
  assert.ok(commands.some(command => command.id === "script:package.json:test" && command.command === "node --test" && command.purpose === "validation"));
  assert.ok(commands.some(command => command.command === "npm ci" && command.line === 4 && command.purpose === "setup"));
  assert.ok(commands.some(command => command.command === "pytest" && command.directory === "src"));
  assert.ok(commands.every(command => command.verification === "not_run"));
  assert.ok(!commands.some(command => command.command.includes("print(")));
  const long = structuredClone(audit); long.modules[0].scripts = { test: "x".repeat(400) };
  assert.deepEqual(declaredCommands(long), [], "truncated metadata is not offered as an exact command");
});

test("commands and issues are resolved from evidence instead of model-authored text or URLs", () => {
  const draft = arithmeticSummary();
  draft.gettingStarted.commands = [{ id: "script:package.json:test", reason: "Run the declared regression checks for arithmetic behavior." }];
  draft.contributionStartingPoints[0].issues = ["github-7"];
  draft.contributionStartingPoints[0].checks = ["script:package.json:test"];
  const summary = resolveRepositorySummary(repositorySummarySchema.parse(draft), audit, commands, issues, "README.md");
  assert.equal(summary.gettingStarted.commands[0].command, "node --test");
  assert.ok(summary.gettingStarted.commands.some(command => command.purpose === "setup"));
  assert.equal(summary.contributionStartingPoints[0].issues[0].url, issues.issues[0].url);
  assert.equal(summary.contributionStartingPoints[0].checks[0].verification, "not_run");
  for (const section of ["coreFeatures", "mainWorkflows", "contributionStartingPoints", "unknowns"] as const) {
    const broken = structuredClone(draft); broken[section][0].files = ["uninspected.ts"];
    assert.throws(() => resolveRepositorySummary(repositorySummarySchema.parse(broken), audit, commands, issues), /outside inspected evidence/);
  }
  const fakeCommand = structuredClone(draft); fakeCommand.gettingStarted.commands[0].id = "npm install invented";
  assert.throws(() => resolveRepositorySummary(repositorySummarySchema.parse(fakeCommand), audit, commands, issues), /undeclared command/);
  const fakeIssue = structuredClone(draft); fakeIssue.contributionStartingPoints[0].issues = ["github-999"];
  assert.throws(() => resolveRepositorySummary(repositorySummarySchema.parse(fakeIssue), audit, commands, issues), /issue outside/);
  const invalidCheck = structuredClone(draft); invalidCheck.contributionStartingPoints[0].checks = ["script:package.json:dev"];
  assert.throws(() => resolveRepositorySummary(repositorySummarySchema.parse(invalidCheck), audit, commands, issues), /validation check/);
});

test("architecture connections require a real static reference between cited components", () => {
  const draft = arithmeticSummary();
  draft.architecture = [
    { name: "Handler", responsibility: "Receive input and delegate calculation behavior.", files: ["src/main.ts"], connections: [{ target: "Calculator", description: "Imports the calculation module through a relative reference." }] },
    { name: "Calculator", responsibility: "Calculate the result from two input numbers.", files: ["src/calculate.ts"], connections: [] },
  ];
  assert.doesNotThrow(() => resolveRepositorySummary(repositorySummarySchema.parse(draft), audit, commands, issues));
  draft.architecture[0].connections[0].target = "Invented component";
  const resolved = resolveRepositorySummary(repositorySummarySchema.parse(draft), audit, commands, issues);
  assert.ok(!resolved.architecture[0].connections.some(connection => connection.target === "Invented component"));
  assert.ok(resolved.unknowns.some(unknown => unknown.area === "Architecture connection" && /Invented component/.test(unknown.detail)));
  assert.ok(resolved.architecture[0].connections.some(connection => connection.target === "Calculator"), "actual static references remain available");
});

test("local fallbacks retain seven sections, honest empty states and specific evidence gaps", () => {
  const unavailable: GithubIssues = { status: "unavailable", issues: issues.issues, stale: true };
  const summary = localRepositorySummary(audit, commands, unavailable);
  assert.deepEqual(Object.keys(summary).sort(), ["whatItDoes", "coreFeatures", "mainWorkflows", "architecture", "gettingStarted", "contributionStartingPoints", "unknowns"].sort());
  assert.equal(summary.whatItDoes.length, 2); assert.deepEqual(summary.coreFeatures, []);
  assert.ok(summary.unknowns.some(unknown => /cached issues may have changed/i.test(unknown.detail)));
  assert.ok(summary.contributionStartingPoints.some(point => point.title === "Cached GitHub issues"));
  const empty = resolveRepositorySummary(repositorySummarySchema.parse(arithmeticSummary()), audit, [], { status: "not_connected", issues: [] });
  for (const area of ["Setup", "Validation", "Existing issues"]) assert.ok(empty.unknowns.some(unknown => unknown.area === area));
});

test("local overview uses documented purpose without inventing execution results", () => {
  const text = "# TruthLens\n\nTruthLens helps users investigate textual claims using retrieved evidence.\n\nIt presents explanations alongside a verdict.\n\n## Features\n\n- Other details.";
  const result = localRepositorySummary(audit, commands, issues, { path: "README.md", text });
  assert.deepEqual(result.whatItDoes, ["README describes: TruthLens helps users investigate textual claims using retrieved evidence.", "README describes: It presents explanations alongside a verdict."]);
  const uncited = localRepositorySummary(audit, commands, issues, { path: "not-inspected.md", text });
  assert.ok(!uncited.whatItDoes.some(sentence => sentence.includes("TruthLens")));
  assert.ok(!uncited.whatItDoes.join(" ").includes("passed"));
});

test("README commands with unknown working directories and multi-line fragments are not offered", () => {
  const text = "```sh\ncd ../../outside\nnpm ci\n```\n```sh\nnpm install \\\n  some-package\n```\n```sh\npytest\n```";
  const values = declaredCommands({ ...audit, modules: [] }, { path: "README.md", text });
  assert.deepEqual(values.map(command => command.command), ["pytest"]);
});
