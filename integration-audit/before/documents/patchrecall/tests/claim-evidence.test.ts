import test from "node:test";
import assert from "node:assert/strict";
import { auditRepository } from "../server/repository-audit";
import { sourceImports } from "../server/repository-symbols";
import { attachRecordedChecks, attributeSummary, buildEvidenceCatalog, unchangedClaimAnnotations } from "../server/claim-evidence";
import { declaredCommands, repositorySummarySchema, resolveRepositorySummary } from "../server/repository-summary";
import type { RepositorySnapshot } from "../server/repository-context";
import type { TestRecord } from "../server/local-memory";
import type { Project } from "../server/types";
import { arithmeticSummary } from "./fixtures/repository-summary";

const sha = "a".repeat(40);
const texts = {
  "README.md": "\n\n# Calculator\n\nA tool for adding two numbers.\n\n## Usage\n\nCall the handler with two values.\n",
  "package.json": '{"scripts":{"test":"node --test"}}',
  "src/main.ts": "import { calculate } from './calculate'; export function main(){ return calculate(2,3); }",
  "src/calculate.ts": "\n\n// function imaginary(){}\nexport function calculate(a:number,b:number){ return a+b; }\n",
  "infra/stack.ts": "export class CalculatorStack { configure(){ return { region:'local' }; } }",
  "tests/calculate.test.ts": "import {calculate} from '../src/calculate'; export function testSum(){if(calculate(2,3)!==5)throw Error('sum')}",
};
const snapshot: RepositorySnapshot = { sha, texts, files: Object.keys(texts), modules: [{ path: ".", name: "calculator", description: "", dependencies: [], scripts: { test: "node --test" } }], languages: [{ name: "TypeScript", files: 4 }], dirty: false, inspectedAt: new Date().toISOString(), truncated: false, readmePath: "README.md" };
const audit = auditRepository(snapshot, { contextPolicy: "local-only" } as Project);
const catalog = buildEvidenceCatalog(audit, { path: "README.md", text: texts["README.md"] });
const summary = resolveRepositorySummary(repositorySummarySchema.parse(arithmeticSummary()), audit, declaredCommands(audit), { status: "not_connected", issues: [] });

test("references distinguish documentation, implementation, configuration and unexecuted test source", () => {
  assert.ok(catalog.some(reference => reference.file === "README.md" && reference.basis === "documented_intent"));
  assert.ok(catalog.some(reference => reference.file === "infra/stack.ts" && reference.basis === "configured_infrastructure" && /deployment/.test(reference.qualification)));
  const code = catalog.find(reference => reference.file === "src/calculate.ts" && reference.symbol?.name === "calculate");
  assert.equal(code?.symbol?.startLine, 4); assert.equal(code?.commitSha, sha);
  assert.ok(!catalog.some(reference => reference.symbol?.name === "imaginary"));
  assert.ok(catalog.filter(reference => reference.file === "tests/calculate.test.ts").every(reference => reference.basis === "code_visible" && /not a recorded/.test(reference.qualification)));
  assert.ok(!catalog.some(reference => reference.basis === "recorded_test"));
  assert.ok(catalog.some(reference => reference.symbol?.name === "CalculatorStack.configure"));
});

test("each important statement carries validated file/symbol citations or an explicit unverified status", () => {
  const source = catalog.find(reference => reference.symbol?.name === "calculate")!;
  const doc = catalog.find(reference => reference.file === "README.md")!;
  const attributed = attributeSummary(summary, audit, catalog, [{ path: "/whatItDoes/0", refs: [doc.id] }, { path: "/coreFeatures/0/description", refs: [source.id] }]);
  assert.deepEqual(attributed.claimEvidence.find(claim => claim.path === "/whatItDoes/0")?.basis, ["documented_intent"]);
  const feature = attributed.claimEvidence.find(claim => claim.path === "/coreFeatures/0/description")!;
  assert.equal(feature.references[0].symbol?.name, "calculate");
  assert.equal(feature.references[0].file, "src/calculate.ts");
  assert.equal(attributed.claimEvidence.find(claim => claim.path === "/whatItDoes/1")?.status, "unverified");
  assert.ok(attributed.summary.unknowns.some(unknown => unknown.area === "Claim evidence"));
  for (const path of ["/mainWorkflows/0/input", "/mainWorkflows/0/steps/0", "/mainWorkflows/0/result", "/architecture/0/responsibility", "/gettingStarted/commands/0", "/contributionStartingPoints/0/description"]) assert.ok(attributed.claimEvidence.some(claim => claim.path === path), path);
});

test("fabricated, stale, out-of-scope or recorded-test IDs cannot become source support", () => {
  const source = catalog.find(reference => reference.symbol?.name === "calculate")!;
  for (const reference of [undefined, { ...source, id: "stale", commitSha: "b".repeat(40) }, { ...source, id: "denied", file: "secrets/private.ts" }, { ...source, id: "test-result", basis: "recorded_test" as const }]) {
    const augmented = reference ? [...catalog, reference] : catalog;
    const attributed = attributeSummary(summary, audit, augmented, [{ path: "/coreFeatures/0/description", refs: [reference?.id || "invented-id"] }]);
    const claim = attributed.claimEvidence.find(claim => claim.path === "/coreFeatures/0/description")!;
    assert.equal(claim.status, "unverified"); assert.deepEqual(claim.references, []);
  }
});

test("actual recorded outcomes remain local, commit-scoped and separate from feature coverage", () => {
  const base = { projectId: "p", runId: "run", attempt: 1, stage: "candidate" as const, command: "node --test", output: "PRIVATE_OUTPUT", at: new Date().toISOString(), commitSha: sha };
  const records: TestRecord[] = [{ ...base, id: "pass", code: 0 }, { ...base, id: "fail", code: 1 }, { ...base, id: "error", code: null, error: "missing dependency" }, { ...base, id: "old", code: 0, commitSha: "b".repeat(40) }];
  const attributed = attributeSummary(summary, audit, catalog);
  const result = attachRecordedChecks(attributed.summary, attributed.claimEvidence, records, sha);
  const checked = result.claimEvidence.filter(claim => claim.basis.includes("recorded_test"));
  assert.deepEqual(checked.map(claim => claim.references[0].test?.outcome), ["passed", "failed", "incomplete"]);
  assert.equal(result.summary.gettingStarted.recordedChecks?.length, 3);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_OUTPUT/);
  assert.ok(checked.every(claim => /does not establish a feature/.test(claim.references[0].qualification)));
  assert.ok(result.claimEvidence.filter(claim => claim.path.startsWith("/coreFeatures")).every(claim => !claim.basis.includes("recorded_test")));
});

test("normalization cannot move a citation onto a different claim", () => {
  const input = { architecture: [{ connections: [{ description: "Rejected relationship" }, { description: "Established relationship" }] }] };
  const output = { architecture: [{ connections: [{ description: "Established relationship" }] }] };
  assert.deepEqual(unchangedClaimAnnotations(input, output, [{ path: "/architecture/0/connections/0/description", refs: ["ref"] }, { path: "/__proto__/polluted", refs: ["ref"] }]), []);
});

test("unsupported symbol languages retain file evidence without invented declarations", () => {
  assert.deepEqual(sourceImports("main.py", '"""\ndef imaginary(): pass\n"""\ndef real(): pass\n').declarations, []);
  const local = attributeSummary(summary, audit, catalog, [], true);
  assert.deepEqual(local.claimEvidence.find(claim => claim.path === "/whatItDoes/0")?.basis, ["inspection"]);
});

test("empty documentation cannot be offered as support for product claims", () => {
  const empty = { ...audit, files: audit.files.map(file => file.path === "README.md" ? { ...file, excerpt: "\n\n", sections: [{ startLine: 1, endLine: 2, startColumn: 1, endColumn: 1, text: "\n\n" }] } : file) };
  assert.ok(!buildEvidenceCatalog(empty, { path: "README.md", text: "\n\n" }).some(reference => reference.file === "README.md"));
});
