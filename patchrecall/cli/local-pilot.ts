import { mkdir, writeFile, mkdtemp, cp, readdir, readFile } from "node:fs/promises";
import { tmpdir, cpus, platform, release, arch, totalmem, freemem } from "node:os";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { Store, defaults } from "../server/store";
import { Workflow } from "../server/workflow";
import { ScopedPatchRepairEngine } from "../server/engines/scoped-patch";
import { generateText, type TextGenerator } from "../server/text-model";
import { git } from "../server/process";
import { inspectProject } from "../server/projects";
import { candidateEligibility } from "../server/verification";

/** Reproducible, local-only production workflow smoke series. Every invocation
 * creates a new retained directory; failed attempts are never replaced. No
 * packages/models are downloaded and no user settings or repositories are used. */
const destination = path.resolve(process.argv[2] || "local-pilot"), requested = process.argv[3] || "all";
const names = ["bug", "regression-test", "dependency-fixture", "no-change", "review-finding", "unsupported"];
if (requested !== "all" && !names.includes(requested)) throw Error("Choose all or a defined pilot case.");
await mkdir(destination, { recursive: true });
const directory = path.join(destination, new Date().toISOString().replace(/[:.]/g, "-") + "-" + requested);
await mkdir(directory);
const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const hashes: { file: string; sha256: string }[] = [];
async function captureSource(folder: string) {
  for (const entry of await readdir(path.join(sourceRoot, folder), { withFileTypes: true })) {
    const file = path.join(folder, entry.name);
    if (entry.isDirectory()) await captureSource(file);
    else if (entry.name.endsWith(".ts")) hashes.push({ file, sha256: createHash("sha256").update(await readFile(path.join(sourceRoot, file))).digest("hex") });
  }
}
await captureSource("server"); await captureSource("cli");
for (const file of ["package.json", "package-lock.json"]) hashes.push({ file, sha256: createHash("sha256").update(await readFile(path.join(sourceRoot, file))).digest("hex") });
await writeFile(path.join(directory, "source-hardware.json"), JSON.stringify({ capturedAt: new Date().toISOString(), sourceRoot, files: hashes.sort((a, b) => a.file.localeCompare(b.file)), runtime: { node: process.version, platform: platform(), release: release(), architecture: arch(), cpu: cpus()[0]?.model, logicalCpus: cpus().length, totalMemoryBytes: totalmem(), availableMemoryBytes: freemem() }, scope: "Local descriptive smoke cases; offline dependency manifest fixture; no reliability or broad accuracy claim" }, null, 2));
const inventory: Record<string, unknown> = {};
for (const route of ["version", "tags", "ps"]) {
  const response = await fetch("http://127.0.0.1:11434/api/" + route, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw Error("Local model inventory unavailable: " + response.status);
  inventory[route] = await response.json();
}
await writeFile(path.join(directory, "inventory.json"), JSON.stringify(inventory, null, 2));
const results: unknown[] = [];
for (const name of requested === "all" ? names : [requested]) {
  const root = path.join(directory, name); await mkdir(root);
  // Git for Windows bounds worktree Git-dir paths. Keep execution paths short;
  // copy the settled store into the retained report directory afterwards.
  const working = await mkdtemp(path.join(tmpdir(), "acl-pilot-"));
  await writeFile(path.join(root, "workspace.json"), JSON.stringify({ working, retained: true }, null, 2));
  const repo = path.join(working, "repo"); await mkdir(repo);
  const source = name === "bug" ? "export const sum = (a,b) => a - b;\n" : "export const sum = (a,b) => a + b;\n";
  await writeFile(path.join(repo, "sum.mjs"), source);
  await writeFile(path.join(repo, "package.json"), JSON.stringify({ name: "pilot", version: "1.0.0", dependencies: { "fixture-library": "1.0.0" } }, null, 2) + "\n");
  await writeFile(path.join(repo, "check.mjs"), name === "dependency-fixture"
    ? "import fs from 'node:fs'; import assert from 'node:assert/strict'; const p=JSON.parse(fs.readFileSync('package.json','utf8')); assert.equal(p.dependencies['fixture-library'],'1.0.1');\n"
    : name === "review-finding" ? "import assert from 'node:assert/strict'; import {sum} from './sum.mjs'; assert.equal(typeof sum, 'function');\n"
    : "import assert from 'node:assert/strict'; import {sum} from './sum.mjs'; assert.equal(sum(2,3),5); assert.equal(sum(-2,3),1);\n");
  await git(repo, ["init", "-b", "main"]); await git(repo, ["add", "."]);
  await git(repo, ["-c", "user.name=Local pilot", "-c", "user.email=pilot@localhost", "commit", "-m", "Pilot baseline"]);
  const project = await inspectProject(repo);
  project.autoConfigure = false; project.smartContext = true; project.contextPolicy = "scoped";
  project.contextPaths = name === "dependency-fixture" ? ["package.json"] : name === "regression-test" ? ["sum.mjs", "sum.test.mjs"] : ["sum.mjs"];
  project.setup = []; project.checks = [{ command: process.execPath, args: ["check.mjs"] }];
  if (name === "regression-test") project.checks.push({ command: process.execPath, args: ["--test"] });
  const store = new Store(path.join(working, "data")); await store.load();
  store.data.projects = [project]; store.data.settings = { ...defaults(), model: "ollama_chat/qwen2.5-coder:7b", codingConnection: { mode: "local", provider: "ollama", baseUrl: "http://127.0.0.1:11434" }, planningModel: "ollama_chat/qwen2.5-coder:7b", memoryMode: "local", memoryPolicy: "local_only", graphRecall: false, reviewMode: "selected-model", reviewPolicy: "required", engineRegistry: { review: "local-model" }, modelReview: { baseUrl: "http://127.0.0.1:11434/v1", model: "qwen2.5-coder:7b" }, maxAttempts: 1, timeoutSeconds: 300, modelCapacity: { contextTokens: 4096, outputTokens: 512, queueTimeoutSeconds: 30 }, learning: { enabled: false } };
  await store.save();
  await writeFile(path.join(root, "admission.json"), JSON.stringify({ project, settings: store.data.settings }, null, 2));
  let calls = 0;
  const realText: TextGenerator = async (...args) => {
    const id = ++calls; await writeFile(path.join(root, `request-${id}.txt`), args[1], { mode: 0o600 });
    try { const result = await generateText(...args); await writeFile(path.join(root, `response-${id}.txt`), result, { mode: 0o600 }); return result; }
    catch (error) { await writeFile(path.join(root, `failure-${id}.json`), JSON.stringify({ message: (error as Error).message, name: (error as Error).name }, null, 2)); throw error; }
  };
  const workflow = new Workflow(store, undefined, new ScopedPatchRepairEngine(realText), undefined, realText);
  const task = name === "bug" ? "Only edit sum.mjs, in one phase: replace subtraction with addition so sum(a,b) adds numbers including negatives. Preserve the API. Checks already cover it; do not add test or configuration phases."
    : name === "regression-test" ? "Add sum.test.mjs using node:test and node:assert/strict. Test sum(2,3)=5 and sum(-2,3)=1. Leave sum.mjs unchanged."
    : name === "dependency-fixture" ? "In package.json change fixture-library from exactly 1.0.0 to 1.0.1. Preserve other fields. This is an offline manifest fixture, no registry or install."
    : name === "no-change" ? "sum.mjs already adds two numbers correctly. Inspect it; if correct propose no edits and explain the source evidence."
    : name === "unsupported" ? "Implement a repository-wide change. " + "This workload exceeds the supported context capacity. ".repeat(200)
    : "Inspect arithmetic correctness of the candidate sum.mjs.";
  let run;
  try {
    if (name === "review-finding") {
      const base = await git(repo, ["rev-parse", "HEAD"]);
      await writeFile(path.join(repo, "sum.mjs"), "export const sum = (a,b) => a - b;\n"); await git(repo, ["add", "."]);
      await git(repo, ["-c", "user.name=Local pilot", "-c", "user.email=pilot@localhost", "commit", "-m", "Deliberate arithmetic regression"]);
      run = await workflow.createVerify(project, { head: "HEAD", base, settings: store.data.settings });
    } else run = await workflow.create(project, task);
    await workflow.activeTasks.get(run.id);
    if (run.status === "awaiting_memory") { await workflow.action(run, "finish"); await workflow.activeTasks.get(run.id); }
    await store.save();
    const result = { case: name, runId: run.id, status: run.status, candidateSha: run.candidateSha, reviewedSha: run.reviewedSha, eligibility: candidateEligibility(run), checks: run.checks, phases: run.implementationPhases, findings: run.findings, error: run.error, metrics: run.metrics, capturedTextCalls: calls, dependencyEvidence: name === "dependency-fixture" ? "Offline manifest edit only; no live registry qualification" : undefined };
    await writeFile(path.join(root, "result.json"), JSON.stringify(result, null, 2)); results.push(result);
    console.log(JSON.stringify({ case: name, status: run.status, eligible: result.eligibility.eligible, error: run.error, findings: run.findings.length }));
  } catch (error) { const result = { case: name, error: (error as Error).message }; results.push(result); await writeFile(path.join(root, "result.json"), JSON.stringify(result, null, 2)); console.log(JSON.stringify(result)); }
  finally { await workflow.shutdown(); await store.close(); await cp(working, path.join(root, "retained-workspace"), { recursive: true }); }
}
await writeFile(path.join(directory, "results.json"), JSON.stringify({ directory, model: "qwen2.5-coder:7b", contextTokens: 4096, outputTokens: 512, results }, null, 2));
console.log(directory);
