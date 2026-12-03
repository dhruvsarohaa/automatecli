import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Store, defaults } from "../server/store";
import { Workflow } from "../server/workflow";
import { createLocalExecutionPorts } from "../server/adapters/local-execution";
import { git } from "../server/process";
import { inspectProject } from "../server/projects";
import { candidateVerified } from "../server/verification";
import { generateText } from "../server/text-model";

test("standalone Verify uses explicit ports and the admitted settings/check/setup/runtime after live settings change", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "workflow-ports-")), repository = path.join(directory, "repository");
  const store = new Store(path.join(directory, "state")); let workflow: Workflow | undefined;
  t.after(async () => { await workflow?.shutdown(); await store.close(); await rm(directory, { recursive: true, force: true }); });
  await mkdir(repository); await git(repository, ["init", "-q", "-b", "main"]);
  await writeFile(path.join(repository, "value.mjs"), "export const value = 1;\n");
  await writeFile(path.join(repository, "check.mjs"), "import assert from 'node:assert/strict'; import { value } from './value.mjs'; assert.equal(value, 2);\n");
  await git(repository, ["add", "-A"]); await git(repository, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "-qm", "Baseline"]);
  const base = await git(repository, ["rev-parse", "HEAD"]);
  await git(repository, ["checkout", "-qb", "candidate"]); await writeFile(path.join(repository, "value.mjs"), "export const value = 2;\n");
  await git(repository, ["add", "-A"]); await git(repository, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "-qm", "Candidate"]);
  const head = await git(repository, ["rev-parse", "HEAD"]); await git(repository, ["checkout", "-q", "main"]);
  await store.load(); const project = await inspectProject(repository);
  project.autoConfigure = false; project.setup = []; project.checks = [{ command: process.execPath, args: ["check.mjs"] }];
  project.contextPolicy = "local-only"; store.data.projects = [project];
  const admittedRuntime = structuredClone(project.runtime);
  store.data.settings = { ...defaults(), model: "ollama/fixture-admitted-model", codingConnection: { mode: "local", provider: "ollama", baseUrl: "http://127.0.0.1:11434" }, reviewMode: "selected-model" };
  const counts = { admission: 0, projectRead: 0, git: 0, checks: 0, artifacts: 0, events: 0, model: 0, flush: 0 };
  const local = createLocalExecutionPorts(store, { secretValues: {}, legacySecretFallback: false,
    textGenerator: async settings => { counts.model++; assert.equal(settings.model, "ollama/fixture-admitted-model"); return '{"findings":[]}'; } });
  workflow = new Workflow(store, { request: async () => { throw Error("Verify must not recall memory"); } }, undefined, undefined,
    async () => { throw Error("A direct global model call bypassed the injected model port"); }, {
      runs: { get: id => local.runs.get(id), list: id => local.runs.list(id), update: (...args) => local.runs.update(...args), create: async record => { counts.admission++; return local.runs.create(record); } },
      projects: { list: () => local.projects.list(), create: record => local.projects.create(record), update: (...args) => local.projects.update(...args), get: async id => { counts.projectRead++; return local.projects.get(id); } },
      git: { run: (...args) => { counts.git++; return local.git.run(...args); } },
      checks: { execute: async (...args) => { counts.checks++; const result = await local.checks.execute(...args);
        if (counts.checks === 1) {
          store.data.settings = { ...store.data.settings, model: "changed-live-model" };
          project.checks = [{ command: "missing-check-from-new-settings", args: [] }];
          project.setup = [{ command: "missing-setup-from-new-settings", args: [] }];
          project.runtime = { mode: "container", image: "unqualified-fixture:latest", toolchain: "node", requirements: [], notes: [] };
        }
        return result;
      } },
      artifacts: { root: id => local.artifacts.root(id), resolve: (...args) => local.artifacts.resolve(...args), read: (...args) => local.artifacts.read(...args), write: (...args) => { counts.artifacts++; return local.artifacts.write(...args); } },
      events: { append: (...args) => { counts.events++; return local.events.append(...args); } },
      model: local.model,
      persistence: { flush: run => { counts.flush++; return local.persistence.flush(run); }, schedule: delay => local.persistence.schedule(delay) },
    });
  const run = await workflow.createVerify(project, { head, base }); await workflow.activeTasks.get(run.id);
  assert.ok(candidateVerified(run), run.error); assert.equal(run.status, "completed"); assert.equal(run.settings.model, "ollama/fixture-admitted-model");
  assert.equal(run.baseline!.checks[0].code, 1); assert.equal(run.checks[0].code, 0); assert.equal(run.checks[0].commitSha, head);
  assert.equal(run.validationSetup!.length, 0); assert.deepEqual(run.validationRuntime, admittedRuntime);
  assert.throws(() => { run.settings.model = "cannot-rewrite-admission"; }, TypeError);
  assert.throws(() => { run.baseline!.plan[0].args.push("cannot-rewrite-plan"); }, TypeError);
  assert.equal(counts.admission, 1); assert.equal(counts.projectRead, 1); assert.equal(counts.checks, 2); assert.equal(counts.model, 1);
  for (const key of ["git", "artifacts", "events", "flush"] as const) assert.ok(counts[key] > 0, `${key} port was bypassed`);
  assert.equal(await git(repository, ["rev-parse", "HEAD"]), base); assert.equal(await git(repository, ["status", "--porcelain"]), "");
  const evidence = JSON.parse(await readFile(path.join(workflow.artifacts(run), "evidence.json"), "utf8"));
  assert.equal(evidence.candidateSha, head);
});

test("model ports keep secret contexts separate and a missing scoped secret never falls through to a global key", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "model-secret-ports-"));
  const previousFetch = globalThis.fetch, previousKey = process.env.OPENAI_API_KEY;
  t.after(async () => { globalThis.fetch = previousFetch; if (previousKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = previousKey; await rm(directory, { recursive: true, force: true }); });
  process.env.OPENAI_API_KEY = "fixture-global-key-must-not-be-used";
  const authorizations: string[] = [];
  globalThis.fetch = async (_input, options) => {
    authorizations.push(new Headers(options?.headers).get("Authorization") || "");
    return new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "fixture answer" } }] }), { status: 200 });
  };
  const settings = { ...defaults(), model: "openai/fixture-model" };
  await assert.rejects(generateText(settings, "fixture prompt", undefined, { resolveSecret: async () => undefined }), /key is required/i);
  assert.equal(authorizations.length, 0);
  const first = createLocalExecutionPorts(new Store(path.join(directory, "first")), { secretValues: { OPENAI_API_KEY: "fixture-context-first" } });
  const second = createLocalExecutionPorts(new Store(path.join(directory, "second")), { secretValues: { OPENAI_API_KEY: "fixture-context-second" } });
  await Promise.all([first.model.generate(settings, "fixture prompt", undefined, { resolveSecret: async () => "fixture-injected-wrong-key" }), second.model.generate(settings, "fixture prompt")]);
  assert.deepEqual(authorizations.sort(), ["Bearer fixture-context-first", "Bearer fixture-context-second"]);
});

test("stored project revisions remain versioned after restart and malformed revisions recover without losing the latest record", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "project-revision-recovery-"));
  const store = new Store(directory), recovered = new Store(directory);
  t.after(async () => { await store.close(); await recovered.close(); await rm(directory, { recursive: true, force: true }); });
  await store.load(); const ports = createLocalExecutionPorts(store, { secretValues: {} });
  const created = await ports.projects.create({ id: "project", name: "Initial", path: directory, namespace: "fixture", baseBranch: "main", language: "TypeScript", checks: [], setup: [], createdAt: "2026-11-16T00:00:00Z" });
  const latest = await ports.projects.update(created.id, created.revision, { name: "Latest" });
  assert.equal(latest.revision, 1); await store.close();
  const malformed = JSON.parse(await readFile(store.stateFile, "utf8")); malformed.projects[0].revision = "invalid-revision";
  const corruptBytes = JSON.stringify(malformed); await writeFile(store.stateFile, corruptBytes);
  await recovered.load(); assert.equal(recovered.data.projects[0].name, "Latest"); assert.equal(recovered.data.projects[0].revision, 1);
  assert.equal(await readFile(recovered.recovery!.preservedState!, "utf8"), corruptBytes);
  const restored = await createLocalExecutionPorts(recovered, { secretValues: {} }).projects.get(created.id);
  assert.equal(restored!.revision, 1);
});
