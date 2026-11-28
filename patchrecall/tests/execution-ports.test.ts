import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { Store, defaults } from "../server/store";
import { createLocalExecutionPorts } from "../server/adapters/local-execution";
import { LocalSecretResolver } from "../server/adapters/local-secrets";
import { RepositoryConflictError, RepositoryInvariantError, RepositoryPersistenceError, type RunPatch } from "../server/ports";
import type { Project, Run } from "../server/types";
import type { TextGenerator } from "../server/text-model";
import { execute } from "../server/process";

const at = "2026-11-16T00:00:00Z";
function project(id = "project"): Project { return { id, name: id, namespace: id, path: `/fixture/${id}`, baseBranch: "main", language: "JavaScript", checks: [{ command: "node", args: ["--test"] }], setup: [], createdAt: at }; }
function run(id = "run", projectId = "project"): Run { return { id, projectId, projectName: projectId, kind: "change", task: "Repair one bounded regression", createdAt: at, updatedAt: at,
  status: "running", phases: [{ id: "validate", status: "pending", detail: "Waiting" }, { id: "review", status: "pending", detail: "Waiting" }], attempt: 0, branch: `fixture/${id}`, worktree: `/fixture/worktrees/${id}`,
  baseSha: "b".repeat(40), candidateSha: "", reviewedSha: "", settings: { ...defaults(), model: "fixture-model" }, facts: [], findings: [], checks: [], diff: "", changedFiles: [], events: [],
  baseline: { startedAt: at, plan: [{ command: "node", args: ["--test"] }], checks: [] }, validationSetup: [], validationRuntime: { mode: "host", toolchain: "node", requirements: [], notes: [] } }; }
async function fixture() {
  const directory = await mkdtemp(path.join(tmpdir(), "execution-ports-")), store = new Store(directory); await store.load();
  const ports = createLocalExecutionPorts(store); await ports.projects.create(project());
  return { directory, store, ports, cleanup: async () => { await store.close(); await rm(directory, { recursive: true, force: true }); } };
}
class FailingDrainStore extends Store {
  failNext?: "before" | "after";
  protected override async saveInternal() {
    const failure = this.failNext; this.failNext = undefined;
    if (failure === "before") throw Error("Fixture failure before replacing primary state");
    await super.saveInternal();
    if (failure === "after") throw Error("Fixture failure after replacing primary state");
  }
}

test("entity admission and reads detach records, while admitted execution configuration stays immutable", async () => {
  const f = await fixture();
  try {
    const input = run(); await f.ports.runs.create(input); input.settings.model = "Changed caller model"; input.baseline!.plan[0].args.push("caller-only");
    const first = (await f.ports.runs.get("run"))!;
    assert.equal(first.settings.model, "fixture-model"); assert.deepEqual(first.baseline!.plan[0].args, ["--test"]);
    assert.throws(() => { first.settings.model = "Cannot mutate snapshot"; }, TypeError);
    first.phases[0].detail = "Detached outcome mutation";
    assert.equal((await f.ports.runs.get("run"))!.phases[0].detail, "Waiting");
    const p = (await f.ports.projects.get("project"))!; p.checks[0].args.push("caller-only");
    assert.deepEqual((await f.ports.projects.list())[0].checks[0].args, ["--test"]);
    assert.equal((await f.ports.runs.list("other-project")).length, 0);
  } finally { await f.cleanup(); }
});

test("optimistic run updates reject stale whole-state writes without losing another entity's update", async () => {
  const f = await fixture();
  try {
    await f.ports.runs.create(run("one")); await f.ports.runs.create(run("two"));
    const outcomes = await Promise.allSettled([f.ports.runs.update("one", 0, { status: "completed" }), f.ports.runs.update("one", 0, { status: "failed", error: "Stale result" }), f.ports.runs.update("two", 0, { status: "blocked", error: "Independent change" })]);
    assert.equal(outcomes.filter(result => result.status === "fulfilled").length, 2);
    assert.ok(outcomes[1].status === "rejected" && outcomes[1].reason instanceof RepositoryConflictError);
    assert.equal((await f.ports.runs.get("one"))!.status, "completed"); assert.equal((await f.ports.runs.get("two"))!.error, "Independent change");
    await assert.rejects(f.ports.runs.update("one", 1, { runs: [] } as unknown as RunPatch), RepositoryInvariantError);
    await assert.rejects(f.ports.runs.create(run("one")), RepositoryConflictError);
    assert.equal(f.store.data.runs.length, 2);
    const persisted = JSON.parse(await readFile(f.store.stateFile, "utf8")); assert.equal(persisted.runs.length, 2);
  } finally { await f.cleanup(); }
});

test("project updates are entity scoped and preserve run admissions under project configuration changes", async () => {
  const f = await fixture();
  try {
    await f.ports.runs.create(run());
    const updated = await f.ports.projects.update("project", 0, { checks: [{ command: "node", args: ["--test", "new.test.js"] }], name: "Renamed project" });
    assert.equal(updated.revision, 1); await assert.rejects(f.ports.projects.update("project", 0, { name: "Stale name" }), RepositoryConflictError);
    assert.deepEqual((await f.ports.runs.get("run"))!.baseline!.plan[0].args, ["--test"]);
    assert.equal((await f.ports.projects.get("project"))!.name, "Renamed project");
  } finally { await f.cleanup(); }
});

test("failed entity creates expose their applied revision and a persistence retry reconciles either commit point", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "ports-create-failure-")), store = new FailingDrainStore(directory); await store.load();
  const ports = createLocalExecutionPorts(store); await ports.projects.create(project());
  try {
    store.failNext = "before";
    await assert.rejects(ports.runs.create(run()), error => {
      assert.ok(error instanceof RepositoryPersistenceError); assert.equal(error.changeApplied, true);
      assert.deepEqual(error.receipt, { entity: "run", id: "run", operation: "create", revision: 0 }); return true;
    });
    assert.equal(JSON.parse(await readFile(store.stateFile, "utf8")).runs.length, 0);
    assert.equal((await ports.runs.get("run"))!.pendingPersistence?.operation, "create");
    await ports.persistence.flush(); assert.equal((await ports.runs.get("run"))!.pendingPersistence, undefined);
    assert.equal(JSON.parse(await readFile(store.stateFile, "utf8")).runs.length, 1);
    await assert.rejects(ports.runs.create(run()), RepositoryConflictError);

    store.failNext = "after";
    await assert.rejects(ports.projects.create(project("second")), RepositoryPersistenceError);
    assert.equal(JSON.parse(await readFile(store.stateFile, "utf8")).projects.length, 2, "a post-commit error must not roll back an already-written entity");
    const pending = (await ports.projects.list()).find(item => item.id === "second")!;
    assert.deepEqual(pending.pendingPersistence, { entity: "project", id: "second", operation: "create", revision: 0 });
    await ports.persistence.flush(); assert.equal((await ports.projects.get("second"))!.pendingPersistence, undefined);
    assert.equal(store.data.projects.length, 2); assert.equal(store.data.runs.length, 1);
  } finally { await store.close(); await rm(directory, { recursive: true, force: true }); }
});

test("failed updates retain explicit pending revisions and later drains preserve unrelated entity changes", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "ports-update-failure-")), store = new FailingDrainStore(directory); await store.load();
  const ports = createLocalExecutionPorts(store); await ports.projects.create(project()); await ports.runs.create(run("one")); await ports.runs.create(run("two"));
  try {
    const live = store.data.runs.find(item => item.id === "one")!;
    store.failNext = "before";
    await assert.rejects(ports.runs.update("one", 0, { status: "completed" }), error => {
      assert.ok(error instanceof RepositoryPersistenceError); assert.equal(error.receipt.revision, 1); return true;
    });
    assert.equal(store.data.runs.find(item => item.id === "one"), live, "the legacy live binding must survive");
    assert.equal((await ports.runs.get("one"))!.pendingPersistence?.revision, 1);
    await assert.rejects(ports.runs.update("one", 0, { status: "failed" }), RepositoryConflictError);
    await ports.runs.update("two", 0, { status: "blocked", error: "Independent update" });
    assert.equal((await ports.runs.get("one"))!.pendingPersistence, undefined, "the successful full drain reconciles earlier pending changes");
    const saved = JSON.parse(await readFile(store.stateFile, "utf8"));
    assert.equal(saved.runs.find((item: Run) => item.id === "one").status, "completed");
    assert.equal(saved.runs.find((item: Run) => item.id === "two").error, "Independent update");

    store.failNext = "after";
    await assert.rejects(ports.projects.update("project", 0, { name: "Applied project name" }), RepositoryPersistenceError);
    assert.equal((await ports.projects.get("project"))!.pendingPersistence?.revision, 1);
    assert.equal(JSON.parse(await readFile(store.stateFile, "utf8")).projects[0].name, "Applied project name");
    await ports.persistence.flush(); assert.equal((await ports.projects.get("project"))!.pendingPersistence, undefined);
    assert.equal((await ports.runs.get("two"))!.error, "Independent update");
  } finally { await store.close(); await rm(directory, { recursive: true, force: true }); }
});

test("legacy live project mutation is preserved as a compatibility boundary outside repository CAS", async () => {
  const f = await fixture();
  try {
    f.store.data.projects[0].name = "Legacy project write";
    assert.equal((await f.ports.projects.get("project"))!.revision, 0, "legacy mutations do not claim a repository revision");
    const updated = await f.ports.projects.update("project", 0, { checks: [{ command: "node", args: ["--test", "next.test.js"] }] });
    assert.equal(updated.name, "Legacy project write"); assert.equal(updated.revision, 1);
  } finally { await f.cleanup(); }
});

test("repository patches cannot change settings, source identity or the admitted check plan", async () => {
  const f = await fixture();
  try {
    const admitted = await f.ports.runs.create(run());
    for (const patch of [{ settings: { ...admitted.settings, model: "other" } }, { task: "A different admission" }, { baseSha: "a".repeat(40) }, { revision: 100 }, { baseline: { ...admitted.baseline!, plan: [{ command: "node", args: ["--test", "changed"] }] } }]) {
      await assert.rejects(f.ports.runs.update("run", 0, patch as RunPatch), RepositoryInvariantError);
    }
    assert.equal((await f.ports.runs.get("run"))!.revision, 0);
    const baseline = { ...admitted.baseline!, checks: [{ command: { command: "node", args: ["--test"] }, code: 0, output: "Passed", at, commitSha: admitted.baseSha }] };
    const updated = await f.ports.runs.update("run", 0, { baseline, candidateSha: "c".repeat(40), reviewedSha: "c".repeat(40) });
    assert.equal(updated.revision, 1, "observed baseline and candidate/review outcomes remain mutable");
    assert.equal(updated.candidateSha, "c".repeat(40)); assert.equal(updated.reviewedSha, updated.candidateSha);
  } finally { await f.cleanup(); }
});

test("configuration references reject replacement before legacy saves while mutable outcomes and identity guards still work", async () => {
  const f = await fixture();
  try {
    await f.ports.runs.create(run()); const live = f.store.data.runs[0], original = live.settings;
    assert.throws(() => { live.settings = { ...original, model: "Out-of-band replacement" }; }, TypeError);
    assert.throws(() => { live.validationRuntime = { mode: "host", toolchain: "other", requirements: [], notes: [] }; }, TypeError);
    assert.throws(() => { live.validationSetup = [{ command: "node", args: ["changed"] }]; }, TypeError);
    assert.throws(() => { live.baseline!.plan = [{ command: "node", args: ["changed"] }]; }, TypeError);
    assert.throws(() => { live.baseline = { ...live.baseline!, plan: [{ command: "node", args: ["changed"] }] }; }, TypeError);
    assert.throws(() => { Object.defineProperty(live, "settings", { value: { ...original, model: "Replacement descriptor" } }); }, TypeError);
    live.candidateSha = "c".repeat(40); live.reviewedSha = live.candidateSha; live.baseline!.completedAt = at;
    await f.store.save(live);
    const id = live.id; live.id = "changed-identity";
    await assert.rejects(f.ports.persistence.flush(live), RepositoryInvariantError); live.id = id;
    await f.ports.persistence.flush(live);
    const saved = JSON.parse(await readFile(f.store.stateFile, "utf8")).runs[0];
    assert.equal(saved.settings.model, "fixture-model"); assert.equal(saved.validationRuntime.toolchain, "node"); assert.deepEqual(saved.validationSetup, []);
    assert.deepEqual(saved.baseline.plan, [{ command: "node", args: ["--test"] }]); assert.equal(saved.baseline.completedAt, at); assert.equal(saved.candidateSha, "c".repeat(40));
  } finally { await f.cleanup(); }
});

test("read-only, closed and unloaded stores reject repository writes before memory mutation", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "ports-lifecycle-"));
  const owner = new Store(directory); await owner.load(); const reader = new Store(directory, { readOnly: true }); await reader.load();
  try {
    await assert.rejects(createLocalExecutionPorts(reader).projects.create(project()), /read-only|cannot|ownership/i); assert.equal(reader.data.projects.length, 0);
    await owner.close(); await assert.rejects(createLocalExecutionPorts(owner).projects.create(project()), /closed|cannot/i); assert.equal(owner.data.projects.length, 0);
    const unloaded = new Store(path.join(directory, "unloaded")); await assert.rejects(createLocalExecutionPorts(unloaded).projects.create(project()), /Load|ownership/i); assert.equal(unloaded.data.projects.length, 0); await unloaded.close();
  } finally { await reader.close(); await owner.close(); await rm(directory, { recursive: true, force: true }); }
});

test("event sink preserves scheduled logs and avoids duplicating already-recorded detached compatibility events", async () => {
  const f = await fixture();
  try {
    await f.ports.runs.create(run()); const event = { at, phase: "validate" as const, message: "First observed result" };
    await f.ports.events.append("run", event, { expectedRevision: 0 }); event.message = "Caller mutation";
    const live = f.store.data.runs[0], second = { at: "2026-11-16T00:00:01Z", phase: "review" as const, message: "Legacy already recorded" };
    live.events.push(second); live.revision = (live.revision ?? 0) + 1;
    await f.ports.events.append(live.id, structuredClone(second), { alreadyRecorded: true });
    await f.ports.events.append(live.id, structuredClone(second), { alreadyRecorded: true });
    assert.equal(live.events.length, 2); assert.equal(live.revision, 2);
    await f.ports.persistence.flush(live);
    const events = (await readFile(path.join(f.directory, "runs", "run", "events.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
    assert.deepEqual(events.map(event => event.message), ["First observed result", "Legacy already recorded"]);
    await assert.rejects(f.ports.events.append("run", { ...second, message: "Missing compatibility entry" }, { alreadyRecorded: true }), /must already exist/);
    await assert.rejects(f.ports.events.append("run", second, { expectedRevision: 0 }), RepositoryConflictError);
  } finally { await f.cleanup(); }
});

test("streaming compatibility bursts retain every exact event after tail eviction and preserve legitimate repeats", async () => {
  const f = await fixture();
  try {
    await f.ports.runs.create(run()); const live = f.store.data.runs[0], pending: Promise<unknown>[] = [];
    const expected: Run["events"] = [];
    // Match Workflow.event: mutate the live record, then submit without waiting.
    // Identical timestamps/messages remain distinct by their original references.
    for (let index = 0; index < 300; index++) {
      const event = { at, phase: "edit" as const, message: `Repeated output group ${Math.floor(index / 3)}` };
      expected.push(event); live.events.push(event); live.updatedAt = at; live.revision = (live.revision ?? 0) + 1;
      pending.push(f.ports.events.append(live.id, event, { alreadyRecorded: true }));
    }
    // Replaying an already submitted exact reference must not add another line.
    pending.push(f.ports.events.append(live.id, expected[0], { alreadyRecorded: true }));
    await Promise.all(pending);
    assert.equal(live.events.length, 120); assert.deepEqual(live.events, expected.slice(-120)); assert.equal(live.revision, 300);
    await f.ports.persistence.flush(live);
    const logged = (await readFile(path.join(f.directory, "runs", live.id, "events.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
    assert.equal(logged.length, 300); assert.deepEqual(logged, expected);
    const state = JSON.parse(await readFile(f.store.stateFile, "utf8")); assert.deepEqual(state.runs[0].events, expected.slice(-120));

    const repeated = { at, phase: "edit" as const, message: "Legitimate new-port repeated message" };
    await Promise.all([f.ports.events.append(live.id, repeated), f.ports.events.append(live.id, repeated)]);
    await f.ports.persistence.flush(live);
    const all = (await readFile(path.join(f.directory, "runs", live.id, "events.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
    assert.equal(all.length, 302); assert.deepEqual(all.slice(-2), [repeated, repeated]); assert.equal(live.revision, 302);
  } finally { await f.cleanup(); }
});

test("artifacts reject traversal, absolute paths and symlink escapes while retaining exact nested file bytes", async () => {
  const f = await fixture();
  try {
    const store = f.ports.artifacts;
    for (const relative of ["../state.json", "one/../../state.json", "C:\\state.json", "/state.json", "file:stream", "NUL", "a/./b"]) assert.throws(() => store.resolve("run", relative), /Artifact|artifact/);
    assert.throws(() => store.root("../run"), /Invalid artifact/);
    assert.throws(() => store.root("NUL"), /Invalid artifact/);
    await store.write("run", "checks/results.txt", " Exact bytes\n\n"); assert.equal(new TextDecoder().decode(await store.read("run", "checks/results.txt")), " Exact bytes\n\n");
    await assert.rejects(store.write("run", "checks/failed.txt", null as unknown as string), TypeError);
    assert.deepEqual(await readdir(path.join(store.root("run"), "checks")), ["results.txt"], "a failed artifact write removes its temporary file");
    const outside = path.join(f.directory, "outside"); await mkdir(outside); await writeFile(path.join(outside, "secret.txt"), "outside sentinel");
    await symlink(outside, path.join(store.root("run"), "escape"), process.platform === "win32" ? "junction" : "dir");
    await assert.rejects(store.read("run", "escape/secret.txt"), /symlink|escape/);
    await assert.rejects(store.write("run", "escape/secret.txt", "changed"), /symlink|escape/);
    assert.equal(await readFile(path.join(outside, "secret.txt"), "utf8"), "outside sentinel");
  } finally { await f.cleanup(); }
});

test("local secret contexts read their own changing directory and explicit contexts never inherit another value", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "ports-secrets-"));
  try {
    const alpha = path.join(directory, "alpha"), beta = path.join(directory, "beta"); await mkdir(alpha); await mkdir(beta);
    await writeFile(path.join(alpha, "credentials.json"), JSON.stringify({ OPENAI_API_KEY: "alpha-sentinel" })); await writeFile(path.join(beta, "credentials.json"), JSON.stringify({ OPENAI_API_KEY: "beta-sentinel" }));
    const a = new LocalSecretResolver(alpha, undefined, false), b = new LocalSecretResolver(beta, undefined, false);
    assert.equal(await a.resolve("OPENAI_API_KEY"), "alpha-sentinel"); assert.equal(await b.resolve("OPENAI_API_KEY"), "beta-sentinel");
    await writeFile(path.join(alpha, "credentials.json"), JSON.stringify({ OPENAI_API_KEY: "alpha-rotated" })); assert.equal(await a.resolve("OPENAI_API_KEY"), "alpha-rotated"); assert.equal(await b.resolve("OPENAI_API_KEY"), "beta-sentinel");
    const explicit = new LocalSecretResolver(alpha, {}); assert.equal(await explicit.resolve("OPENAI_API_KEY"), undefined);
    const values = { OPENAI_API_KEY: "explicit-sentinel" }, isolated = new LocalSecretResolver(alpha, values); values.OPENAI_API_KEY = "caller mutation"; assert.equal(await isolated.resolve("OPENAI_API_KEY"), "explicit-sentinel");
    await writeFile(path.join(alpha, "credentials.json"), "null"); await assert.rejects(a.resolve("OPENAI_API_KEY"), /could not be read/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("model adapter supplies its own resolver and preserves the TextGenerator callback contract", async () => {
  const f = await fixture();
  try {
    const seen: (string | undefined)[] = [], controller = new AbortController(); let retries = 0;
    const generator: TextGenerator = async (config, prompt, signal, options) => { assert.equal(signal, controller.signal); assert.equal(prompt, "Bounded reference input"); assert.equal(options?.maxTokens, 8); config.model = "Detached generator mutation"; seen.push(await options?.resolveSecret?.("OPENAI_API_KEY")); await options?.onRetry?.({ attempt: 1, maxAttempts: 3, delayMs: 0, cause: "network", message: "Fixture retry" }); return "Fixture result"; };
    const a = createLocalExecutionPorts(f.store, { secretValues: { OPENAI_API_KEY: "alpha-model" }, textGenerator: generator });
    const b = createLocalExecutionPorts(f.store, { secretValues: {}, textGenerator: generator });
    await a.model.generate(f.store.data.settings, "Bounded reference input", controller.signal, { maxTokens: 8, onRetry: () => { retries++; } });
    await b.model.generate(f.store.data.settings, "Bounded reference input", controller.signal, { maxTokens: 8, onRetry: () => { retries++; } });
    assert.deepEqual(seen, ["alpha-model", undefined]); assert.equal(retries, 2); assert.notEqual(f.store.data.settings.model, "Detached generator mutation");
  } finally { await f.cleanup(); }
});

test("local Git and check adapters execute the existing standalone command behavior on disposable source", async () => {
  const f = await fixture();
  try {
    const repo = path.join(f.directory, "source"); await mkdir(repo);
    assert.equal((await execute({ command: "git", args: ["init", "-q"] }, { cwd: repo })).code, 0);
    assert.equal(await f.ports.git.run(repo, ["rev-parse", "--is-inside-work-tree"]), "true");
    const result = await f.ports.checks.execute({ command: process.execPath, args: ["-e", "process.stdout.write(process.env.CI + ':' + process.cwd())"] }, project(), repo);
    assert.equal(result.code, 0); assert.equal(result.stdout, `true:${repo}`);
  } finally { await f.cleanup(); }
});
