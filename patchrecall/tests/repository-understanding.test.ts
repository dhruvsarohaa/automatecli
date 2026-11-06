import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { git } from "../server/process";
import { Store, defaults } from "../server/store";
import { repositorySnapshot } from "../server/repository-context";
import { auditRepository } from "../server/repository-audit";
import { buildProjectOverview } from "../server/project-overview";
import { ProjectIntelligence } from "../server/project-intelligence";
import { LocalMemory } from "../server/local-memory";
import type { Project, Run } from "../server/types";
import { arithmeticSummary } from "./fixtures/repository-summary";

const publicFetch = (async () => Response.json({ private: false })) as typeof fetch;
const modelSummary = arithmeticSummary();

async function fixture(extra: Record<string, string> = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), "readme-free-understanding-"));
  const repo = path.join(directory, "repo");
  await mkdir(repo);
  await git(repo, ["init", "-b", "main"]);
  const files = {
    "src/main.ts": "import { calculate } from './calculate'; export function main(){ return calculate(2, 3); }",
    "src/calculate.ts": "export function calculate(a: number, b: number) { return a + b; } // SOURCE_BODY_EVIDENCE",
    "tests/calculate.test.ts": "import { calculate } from '../src/calculate'; if (calculate(2,3) !== 5) throw new Error('sum'); // TEST_BODY_EVIDENCE",
    "tsconfig.json": '{"compilerOptions":{"strict":true}}',
    ".env": "PRIVATE_MARKER=must-never-be-shared",
    "credentials.json": '{"password":"must-never-be-shared"}',
    "secrets.yaml": "password: must-never-be-shared",
    "service-account.json": '{"private_key":"must-never-be-shared"}',
    ...extra,
  };
  for (const [file, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(repo, file)), { recursive: true });
    await writeFile(path.join(repo, file), content);
  }
  await git(repo, ["add", "."]);
  await git(repo, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", "Undocumented source"]);
  const store = new Store(path.join(directory, "data"));
  await store.load();
  store.data.settings = { ...defaults(), model: "fixture-model" };
  const project: Project = { id: "no-readme", name: "Undocumented repo", path: repo, namespace: "no_readme", language: "TypeScript", baseBranch: "main", sourceUrl: "https://github.com/example/undocumented", contextPolicy: "public", visibility: "public", createdAt: new Date().toISOString(), setup: [], checks: [] };
  store.data.projects = [project];
  return { directory, repo, store, project };
}

test("source-only repositories get a factual overview without README or a manifest", async () => {
  const f = await fixture();
  try {
    const overview = await buildProjectOverview(f.project);
    assert.equal(overview.readme.present, false);
    assert.match(overview.summary.whatItDoes.join(" "), /Static inspection.*TypeScript/);
    assert.doesNotMatch(overview.summary.whatItDoes.join(" "), /No project description/);
    assert.equal(overview.validation.checks, 0);
    const audit = auditRepository(await repositorySnapshot(f.project), f.project);
    assert.ok(audit.files.some(file => file.path === "tsconfig.json" && file.kind === "configuration"));
    assert.ok(audit.files.some(file => file.kind === "test"));
    assert.doesNotMatch(JSON.stringify(audit), /must-never-be-shared|credentials.json|\.env/);
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});

test("missing README synthesis receives actual source, test and config bodies and persists searchable understanding", async () => {
  const f = await fixture(); const prompts: string[] = [];
  try {
    const service = new ProjectIntelligence(f.store, async (_settings, prompt, _signal, options) => { prompts.push(prompt); assert.equal(options?.timeoutMs, 180000); return JSON.stringify(modelSummary); }, publicFetch);
    await service.ensure(f.project);
    const result = await service.wait(f.project.id);
    assert.equal(result?.status, "ready", result?.detail);
    assert.equal(result?.readmeChunks, 0);
    assert.equal(prompts.length, 1, "no README digest calls are needed");
    for (const marker of ["SOURCE_BODY_EVIDENCE", "TEST_BODY_EVIDENCE", 'strict', "no readable README; use source audit"]) assert.ok(prompts[0].includes(marker), marker);
    for (const marker of ['"sections"', '"startLine"', '"connections"', '"workflows"', '"missingRoles"']) assert.ok(prompts[0].includes(marker), marker);
    assert.doesNotMatch(prompts[0], /must-never-be-shared/);
    assert.match(result?.summary?.whatItDoes.join(" ") || "", /request handler/);
    const saved = new LocalMemory(f.store.directory).document(f.project.id, `overview-${f.project.id}`);
    assert.equal(saved?.commitSha, result?.sha);
    assert.match(saved?.body || "", /request handler/);
    await service.ensure(f.project); await service.wait(f.project.id);
    assert.equal(prompts.length, 1, "unchanged source reuses the enriched summary");
    await writeFile(path.join(f.repo, "src/calculate.ts"), "export function calculate(a:number,b:number){return a+b+0} // NEW_SOURCE_EVIDENCE");
    await git(f.repo, ["add", "."]); await git(f.repo, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", "Changed source"]);
    await service.ensure(f.project); const updated = await service.wait(f.project.id);
    assert.notEqual(updated?.sha, result?.sha);
    assert.ok(prompts[1].includes("NEW_SOURCE_EVIDENCE"));
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});

test("local-only undocumented repositories keep a useful summary without external model calls", async () => {
  const f = await fixture(); let calls = 0;
  try {
    f.project.contextPolicy = "local-only";
    const service = new ProjectIntelligence(f.store, async () => { calls++; throw new Error("Must not call remote model"); }, publicFetch);
    await service.ensure(f.project);
    const result = await service.wait(f.project.id);
    assert.equal(result?.status, "local"); assert.equal(calls, 0);
    assert.match(result?.summary?.whatItDoes.join(" ") || "", /TypeScript/);
    assert.ok(result?.summary?.architecture.some(component => component.files.includes("src/main.ts")));
    assert.ok(result?.summary?.unknowns.some(unknown => /No readable README/.test(unknown.detail)));
    const saved = new LocalMemory(f.store.directory).document(f.project.id, `overview-${f.project.id}`);
    assert.match(saved?.source || "", /Local static inventory/);
    assert.doesNotMatch(saved?.source || "", /model interpretation/);
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});

test("a provider failure or fabricated citation retains local inspection and an honest error", async () => {
  for (const fabricated of [false, true]) {
    const f = await fixture();
    try {
      const service = new ProjectIntelligence(f.store, async () => {
        if (!fabricated) throw new Error("Provider unavailable");
        return JSON.stringify({ ...modelSummary, architecture: [{ name: "Invented", responsibility: "Unseen source behavior.", files: ["missing.ts"], connections: [] }] });
      }, publicFetch);
      await service.ensure(f.project); const result = await service.wait(f.project.id);
      assert.equal(result?.status, "error");
      assert.match(result?.detail || "", fabricated ? /outside inspected evidence/ : /Provider unavailable/);
      assert.match(result?.detail || "", /inspection remains available/);
      assert.match(result?.summary?.whatItDoes.join(" ") || "", /Static inspection/);
      assert.equal(result?.model, undefined);
      assert.ok(result?.summary?.architecture.every(component => !component.files.includes("missing.ts")));
    } finally { await rm(f.directory, { recursive: true, force: true }); }
  }
});

test("an unpublished local-only project can synthesize source understanding through its loopback model", async () => {
  const f = await fixture(); let modelCalls = 0; let networkCalls = 0;
  try {
    f.project.contextPolicy = "local-only"; f.project.sourceUrl = undefined;
    f.store.data.settings.codingConnection = { mode: "local", provider: "compatible", baseUrl: "http://127.0.0.1:11434/v1" };
    const service = new ProjectIntelligence(f.store, async (_settings, prompt) => {
      modelCalls++; assert.match(prompt, /SOURCE_BODY_EVIDENCE/); return JSON.stringify(modelSummary);
    }, (async () => { networkCalls++; throw Error("No external calls allowed"); }) as typeof fetch);
    await service.ensure(f.project); const result = await service.wait(f.project.id);
    assert.equal(result?.status, "ready", result?.detail);
    assert.equal(modelCalls, 1); assert.equal(networkCalls, 0);
    assert.equal(result?.readmeChunks, 0);
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});

test("Python manifests and tests provide evidence even with an empty README and malformed package manifest", async () => {
  const f = await fixture({ "README.md": "  \n", "package.json": "{invalid", "pyproject.toml": '[project]\nname = "sum-service"\ndependencies = ["fastapi"]\n[tool.pytest.ini_options]\ntestpaths = ["tests"]', "main.py": "def add(a, b):\n    return a + b\n", "tests/test_add.py": "from main import add\ndef test_add():\n    assert add(2, 3) == 5\n" });
  try {
    const audit = auditRepository(await repositorySnapshot(f.project), f.project);
    assert.ok(audit.files.some(file => file.path === "pyproject.toml" && file.excerpt.includes("fastapi")));
    assert.ok(audit.files.some(file => file.path === "tests/test_add.py" && file.kind === "test"));
    assert.match((await buildProjectOverview(f.project)).summary.whatItDoes.join(" "), /Static inspection/);
    assert.ok(audit.limitations.some(line => /No readable README/.test(line)));
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});

test("audit respects approved paths, evidence budgets, and committed rather than dirty source", async () => {
  const extra: Record<string, string> = {};
  for (let index = 0; index < 35; index++) extra[`src/module${index}.ts`] = `export const value${index} = 1;\n` + "// long source\n".repeat(300);
  const f = await fixture(extra);
  try {
    await writeFile(path.join(f.repo, "src/main.ts"), "// UNCOMMITTED_PRIVATE_MARKER");
    const snapshot = await repositorySnapshot(f.project);
    const audit = auditRepository(snapshot, f.project);
    assert.ok(audit.limited); assert.ok(audit.files.length <= 24);
    assert.ok(audit.files.every(file => file.excerpt.length <= 2400));
    assert.ok(audit.files.reduce((sum, file) => sum + file.excerpt.length, 0) <= 32000);
    assert.doesNotMatch(JSON.stringify(audit), /UNCOMMITTED_PRIVATE_MARKER/);
    assert.equal(snapshot.dirty, true);
    const scoped = auditRepository(snapshot, { ...f.project, contextPolicy: "scoped", contextPaths: ["src/main.ts"] });
    assert.deepEqual(scoped.files.map(file => file.path), ["src/main.ts"]);
    assert.deepEqual(scoped.structure, ["src/"]);
    assert.deepEqual(scoped.modules, []);
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});

test("README documentation remains usable while source inspection supports heading-only documentation", async () => {
  for (const readme of ["# Only a title\n", "# Documented\n\nAn arithmetic service with a documented contract.\n"]) {
    const f = await fixture({ "README.md": readme });
    try {
      const overview = await buildProjectOverview(f.project);
      assert.equal(overview.readme.present, true);
      assert.match(overview.summary.whatItDoes.join(" "), /Static inspection/);
      if (readme.includes("contract")) assert.match(overview.readme.excerpt, /documented contract/);
      let sourceSeen = false;
      const service = new ProjectIntelligence(f.store, async (_settings, prompt) => {
        if (!prompt.includes("Return JSON only with keys")) return "README reference facts.";
        sourceSeen = prompt.includes("SOURCE_BODY_EVIDENCE"); return JSON.stringify(modelSummary);
      }, publicFetch);
      await service.ensure(f.project); assert.equal((await service.wait(f.project.id))?.status, "ready");
      assert.ok(sourceSeen, "source evidence supplements documentation rather than replacing it");
    } finally { await rm(f.directory, { recursive: true, force: true }); }
  }
});

test("previous README-only summary caches are invalidated without losing saved run history", async () => {
  const f = await fixture(); let calls = 0;
  try {
    const sha = await git(f.repo, ["rev-parse", "HEAD"]);
    const settings = f.store.data.settings;
    const fingerprint = createHash("sha256").update(JSON.stringify([sha, settings.model, settings.codingConnection, f.project.contextPolicy])).digest("hex");
    const directory = path.join(f.store.directory, "intelligence"); await mkdir(directory);
    const file = path.join(directory, createHash("sha256").update(f.project.id).digest("hex") + ".json");
    await writeFile(file, JSON.stringify({ contractVersion: 2, status: "ready", sha, fingerprint, summary: { purpose: "Old README-only cached summary" } }));
    const before = await readFile(f.store.stateFile, "utf8");
    const service = new ProjectIntelligence(f.store, async () => { calls++; return JSON.stringify(modelSummary); }, publicFetch);
    await service.ensure(f.project); const result = await service.wait(f.project.id);
    assert.equal(calls, 1); assert.notEqual(result?.fingerprint, fingerprint);
    assert.match(result?.summary?.whatItDoes.join(" ") || "", /request handler/);
    assert.deepEqual(JSON.parse(await readFile(f.store.stateFile, "utf8")).runs, JSON.parse(before).runs);
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});

test("paragraph responses are rejected with a useful structured fallback", async () => {
  const f = await fixture();
  try {
    const service = new ProjectIntelligence(f.store, async () => JSON.stringify({ purpose: "A long unstructured paragraph that omits the requested sections." }), publicFetch);
    await service.ensure(f.project); const result = await service.wait(f.project.id);
    assert.equal(result?.status, "error"); assert.equal(result?.contractVersion, 3);
    assert.match(result?.detail || "", /seven-section format/);
    assert.equal(result?.summary?.whatItDoes.length, 2);
    assert.ok(result?.summary?.unknowns.some(unknown => unknown.area === "Core features"));
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});

test("a source guide survives malformed citation metadata but its claims stay unverified", async () => {
  const f = await fixture();
  try {
    const service = new ProjectIntelligence(f.store, async () => JSON.stringify({ ...modelSummary, claimEvidence: "invalid" }), publicFetch);
    await service.ensure(f.project); const result = await service.wait(f.project.id);
    assert.equal(result?.status, "ready");
    assert.match(result?.detail || "", /citations were invalid/);
    assert.deepEqual(result?.summary?.whatItDoes, modelSummary.whatItDoes);
    assert.ok(result?.claimEvidence?.length);
    assert.ok(result?.claimEvidence?.filter(claim => claim.path.startsWith("/whatItDoes/") || claim.path.startsWith("/coreFeatures/")).every(claim => claim.status === "unverified"));
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});

test("a valid structured draft survives loss of the final guide cache without another model request", async () => {
  const f = await fixture(); let calls = 0;
  try {
    const service = new ProjectIntelligence(f.store, async () => { calls++; return JSON.stringify(modelSummary); }, publicFetch);
    await service.ensure(f.project); assert.equal((await service.wait(f.project.id))?.status, "ready");
    const finalFile = path.join(f.store.directory, "intelligence", createHash("sha256").update(f.project.id).digest("hex") + ".json");
    await rm(finalFile);
    await service.ensure(f.project); assert.equal((await service.wait(f.project.id))?.status, "ready");
    assert.equal(calls, 1, "reuse the evidence/model/policy-bound structured draft");
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});

test("a failed refresh retains the previous guide for identical source, model and policy", async () => {
  const f = await fixture(); let calls = 0;
  try {
    const service = new ProjectIntelligence(f.store, async () => { if (++calls > 1) throw new Error("Provider temporarily unavailable"); return JSON.stringify(modelSummary); }, publicFetch);
    await service.ensure(f.project); const first = await service.wait(f.project.id);
    await service.ensure(f.project, true); const refreshed = await service.wait(f.project.id);
    assert.equal(refreshed?.status, "error");
    assert.deepEqual(refreshed?.summary, first?.summary);
    assert.equal(refreshed?.generatedAt, first?.generatedAt);
    assert.match(refreshed?.detail || "", /previous guide.*remains available/);
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});

test("claim evidence persists with symbols and recorded outcomes refresh locally without leaking into model prompts", async () => {
  const f = await fixture(); let calls = 0;
  try {
    const sha = await git(f.repo, ["rev-parse", "HEAD"]), memory = new LocalMemory(f.store.directory);
    const run = { id: "claim-evidence-run", projectId: f.project.id, attempt: 1, candidateSha: sha, baseSha: sha, task: "private local validation" } as Run;
    const passed = { command: { command: "PRIVATE_CHECK_COMMAND", args: [] }, code: 0, output: "PRIVATE_TEST_OUTPUT", commitSha: sha, at: new Date().toISOString() };
    memory.recordChecks(run, "candidate", [passed]);
    const service = new ProjectIntelligence(f.store, async (_settings, prompt) => {
      calls++; assert.doesNotMatch(prompt, /PRIVATE_CHECK_COMMAND|PRIVATE_TEST_OUTPUT/);
      const catalog = JSON.parse(prompt.slice(prompt.lastIndexOf("\n") + 1)) as { id: string; file?: string; symbol?: { name: string } }[];
      const source = catalog.find(reference => reference.file === "src/calculate.ts" && reference.symbol?.name === "calculate");
      assert.ok(source, "the model sees inspected symbols with stable evidence IDs");
      return JSON.stringify({ ...modelSummary, claimEvidence: [{ path: "/coreFeatures/0/description", refs: [source.id] }, { path: "/whatItDoes/0", refs: [source.id] }] });
    }, publicFetch);
    await service.ensure(f.project); const first = await service.wait(f.project.id);
    assert.equal(first?.status, "ready", first?.detail); assert.equal(first?.claimVersion, 1);
    assert.equal(first?.claimEvidence?.find(claim => claim.path === "/coreFeatures/0/description")?.references[0].symbol?.name, "calculate");
    assert.ok(!Object.hasOwn(first!.summary!, "claimEvidence"), "the seven overview sections stay intact");
    assert.equal(first?.summary?.gettingStarted.recordedChecks?.length, 1);
    assert.doesNotMatch(memory.document(f.project.id, `overview-${f.project.id}`)?.body || "", /PRIVATE_CHECK_COMMAND|PRIVATE_TEST_OUTPUT/);
    assert.ok(memory.search(f.project.id, "calculate", "overview", 100).documents.some(document => document.source === "Repository claim evidence" && document.body.includes('"symbol"')));
    memory.recordChecks(run, "candidate", [passed, { ...passed, code: 1, at: new Date(Date.now() + 1000).toISOString() }]);
    const refreshed = await service.ensure(f.project);
    assert.equal(refreshed?.summary?.gettingStarted.recordedChecks?.length, 2); assert.equal(calls, 1);
    assert.ok(refreshed?.claimEvidence?.some(claim => claim.references.some(reference => reference.test?.outcome === "failed")));
    assert.equal(memory.recordedEvidence("another-project", sha).length, 0);
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});

test("legacy cached summaries gain explicit attribution without another provider call", async () => {
  const f = await fixture(); let calls = 0;
  try {
    const service = new ProjectIntelligence(f.store, async () => { calls++; return JSON.stringify(modelSummary); }, publicFetch);
    await service.ensure(f.project); const first = await service.wait(f.project.id);
    const cache = path.join(f.store.directory, "intelligence", createHash("sha256").update(f.project.id).digest("hex") + ".json");
    const legacy = { ...first }; delete legacy.claimVersion; delete legacy.claimEvidence;
    await writeFile(cache, JSON.stringify(legacy));
    await service.ensure(f.project); const upgraded = await service.wait(f.project.id);
    assert.equal(upgraded?.status, "ready", upgraded?.detail); assert.equal(upgraded?.claimVersion, 1);
    assert.ok(upgraded?.claimEvidence?.length); assert.equal(calls, 1);
    assert.equal(upgraded?.claimEvidence?.find(claim => claim.path === "/whatItDoes/0")?.status, "unverified", "legacy text does not acquire fabricated precise citations");
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});

test("a refreshing guide keeps the citations paired with the retained claims", async () => {
  const f = await fixture(); let calls = 0;
  let release = () => {}, started = () => {};
  const waiting = new Promise<void>(resolve => { started = resolve; });
  const continuation = new Promise<void>(resolve => { release = resolve; });
  try {
    const service = new ProjectIntelligence(f.store, async (_settings, prompt) => {
      if (++calls > 1) { started(); await continuation; }
      const catalog = JSON.parse(prompt.slice(prompt.lastIndexOf("\n") + 1)) as { id: string; file?: string }[];
      return JSON.stringify({ ...modelSummary, claimEvidence: [{ path: "/whatItDoes/0", refs: [catalog.find(reference => reference.file === "src/main.ts")!.id] }] });
    }, publicFetch);
    await service.ensure(f.project); const first = await service.wait(f.project.id);
    await service.ensure(f.project, true); await waiting;
    const refreshing = await service.get(f.project.id);
    assert.equal(refreshing?.status, "running");
    assert.deepEqual(refreshing?.summary, first?.summary);
    assert.deepEqual(refreshing?.claimEvidence, first?.claimEvidence);
    release(); await service.wait(f.project.id);
  } finally { release(); await rm(f.directory, { recursive: true, force: true }); }
});

test("generation receives fetched issues and exact commands and resolves them into contribution pointers", async () => {
  const f = await fixture({ "package.json": '{"scripts":{"test":"node --test"}}' });
  try {
    const fetcher = (async (url: string) => url.includes("/issues?") ? Response.json([{ number: 7, state: "open", title: "Handle negative numbers", body: "Add an input regression test.", labels: [], html_url: "https://github.com/example/undocumented/issues/7" }]) : Response.json({ private: false })) as typeof fetch;
    let prompt = "";
    const service = new ProjectIntelligence(f.store, async (_settings, text) => {
      prompt = text; const draft = arithmeticSummary();
      draft.contributionStartingPoints[0].issues = ["github-7"];
      draft.contributionStartingPoints[0].checks = ["script:package.json:test"];
      return JSON.stringify(draft);
    }, fetcher);
    await service.ensure(f.project); const result = await service.wait(f.project.id);
    assert.equal(result?.status, "ready", result?.detail);
    assert.match(prompt, /github-7/); assert.match(prompt, /script:package.json:test/);
    assert.equal(result?.summary?.contributionStartingPoints[0].issues[0].url, "https://github.com/example/undocumented/issues/7");
    assert.equal(result?.summary?.contributionStartingPoints[0].checks[0].command, "node --test");
    assert.equal(result?.issueEvidence?.count, 1);
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});
