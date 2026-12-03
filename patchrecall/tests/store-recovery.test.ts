import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, mkdir, readdir, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { Store, StoreRecoveryError, CURRENT_SCHEMA_VERSION, defaults, migrateStoreData, validateStoreSchema } from "../server/store";
import type { Run } from "../server/types";
import { claimStoreOwner } from "../server/store-lock";

const fixture = () => ({ schemaVersion: CURRENT_SCHEMA_VERSION, settings: defaults(), projects: [], runs: [] as Run[] });
const run = (): Run => ({ id: "run", projectId: "project", projectName: "Fixture", task: "Repair", createdAt: "2026-11-16", updatedAt: "2026-11-16", status: "completed", phases: [], attempt: 1, branch: "candidate", worktree: "", baseSha: "", candidateSha: "", reviewedSha: "", settings: defaults(), facts: [], findings: [], checks: [], diff: "", changedFiles: [], events: [] });
async function folder() { return mkdtemp(path.join(tmpdir(), "store-recovery-")); }
async function child(directory: string) {
  const code = `import { Store } from ${JSON.stringify(new URL("../server/store.ts", import.meta.url).href)}; const store = new Store(${JSON.stringify(directory)}); try { await store.load(); console.log('OPENED'); await store.close(); } catch(error) { console.error(error.message); process.exitCode = 1; }`;
  const processChild = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code], { cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  let output = "";
  processChild.stdout.on("data", data => output += data); processChild.stderr.on("data", data => output += data);
  return new Promise<{ code: number | null; output: string }>((resolve, reject) => { processChild.once("error", reject); processChild.once("close", code => resolve({ code, output })); });
}

test("nested store validation rejects null records and malformed executable/evidence structures", () => {
  const state = fixture(); state.runs.push(run());
  assert.equal(validateStoreSchema(state), true);
  for (const malformed of [null, {}, { ...run(), phases: [null] }, { ...run(), events: [{ at: "now", phase: "edit", message: 7 }] }, { ...run(), checks: [{ command: { command: "node", args: [17] }, code: 0, output: "", at: "now" }] }, { ...run(), integrity: { baseSha: "base", candidateSha: "head", flags: [null] } }, { ...run(), settings: { ...defaults(), aider: { command: "", args: [] } } }]) {
    assert.equal(validateStoreSchema({ ...state, runs: [malformed] }), false);
    assert.throws(() => migrateStoreData({ ...state, runs: [malformed] } as any), /invalid/);
  }
  assert.equal(validateStoreSchema({ ...state, projects: [null] }), false);
  assert.equal(validateStoreSchema({ ...state, imports: [null] }), false);
  assert.equal(validateStoreSchema({ ...state, settings: { aider: { command: "node", args: "--version" } } }), false);
  assert.equal(validateStoreSchema({ ...state, runs: [run(), run()] }), false);
});

test("unrecoverable truncated or malformed primary state is preserved without empty history", async () => {
  for (const raw of ["{\"settings\":", JSON.stringify({ ...fixture(), runs: [null] }), JSON.stringify({ ...fixture(), settings: { ...defaults(), python: { command: "python", args: [null] } } })]) {
    const directory = await folder();
    try {
      const file = path.join(directory, "state.json"); await writeFile(file, raw);
      const store = new Store(directory);
      await assert.rejects(store.load(), (error: unknown) => error instanceof StoreRecoveryError && /preserved/.test(error.message));
      assert.equal(await readFile(file, "utf8"), raw);
      assert.equal(store.persistence.status, "error");
      assert.equal((await readdir(directory)).includes(".store.owner"), false);
    } finally { await rm(directory, { recursive: true, force: true }); }
  }
});

test("backup recovery skips malformed backups, retains corrupt bytes and records its source", async () => {
  const directory = await folder();
  try {
    const backups = path.join(directory, "backups"); await mkdir(backups);
    const state = fixture(); state.settings.model = "recover-this-model"; state.runs.push(run());
    await writeFile(path.join(backups, "state-100.json"), JSON.stringify(state));
    await writeFile(path.join(backups, "state-200.json"), JSON.stringify({ ...state, runs: [null] }));
    await writeFile(path.join(directory, "state.json"), "truncated-json");
    const store = new Store(directory); await store.load();
    assert.equal(store.data.settings.model, "recover-this-model");
    assert.equal(store.data.runs.length, 1);
    assert.ok(store.recovery?.restoredFrom.endsWith("state-100.json"));
    assert.equal(await readFile(store.recovery!.preservedState!, "utf8"), "truncated-json");
    assert.equal(JSON.parse(await readFile(store.stateFile, "utf8")).runs[0].id, "run");
    await store.close();
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("newer schema and nested evidence versions preserve primary and backups", async () => {
  const directory = await folder();
  try {
    const future = { schemaVersion: CURRENT_SCHEMA_VERSION + 1, futureFormat: { useful: true } };
    const raw = JSON.stringify(future), file = path.join(directory, "state.json");
    await mkdir(path.join(directory, "backups")); await writeFile(path.join(directory, "backups", "state-100.json"), JSON.stringify(fixture()));
    await writeFile(file, raw);
    await assert.rejects(new Store(directory).load(), /newer AutomateCLI/);
    assert.equal(await readFile(file, "utf8"), raw);
    const state = fixture(); state.runs.push({ ...run(), metrics: { version: 2 } } as unknown as Run); const nested = JSON.stringify(state); await writeFile(file, nested);
    await assert.rejects(new Store(directory).load(), /newer AutomateCLI metrics/);
    assert.equal(await readFile(file, "utf8"), nested);
    const unknown = JSON.stringify({ ...fixture(), schemaVersion: "unknown-version" }); await writeFile(file, unknown);
    await assert.rejects(new Store(directory).load(), /unknown AutomateCLI schema/); assert.equal(await readFile(file, "utf8"), unknown);
    const capability = fixture(); capability.runs.push(run()); (capability.runs[0].checks as any).push({ command: { command: "node", args: [], runnerCapability: { id: "npm-advisory-check", version: 2 } }, code: 0, output: "", at: "now" });
    const unsupported = JSON.stringify(capability); await writeFile(file, unsupported);
    await assert.rejects(new Store(directory).load(), /unknown AutomateCLI runner/); assert.equal(await readFile(file, "utf8"), unsupported);
    assert.deepEqual(await readdir(path.join(directory, "backups")), ["state-100.json"]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("interrupted migration preserves exact source and retry completes from it", async () => {
  const directory = await folder();
  class InterruptedMigration extends Store { protected async saveInternal() { throw Error("Injected migration interruption"); } }
  try {
    const legacy = fixture(); delete (legacy as any).schemaVersion; (legacy as any).retainedExtension = { future: "preserve" };
    const raw = JSON.stringify(legacy); await writeFile(path.join(directory, "state.json"), raw);
    await assert.rejects(new InterruptedMigration(directory).load(), /migration interruption/);
    assert.equal(await readFile(path.join(directory, "state.json"), "utf8"), raw);
    const copies = await readdir(path.join(directory, "migrations")); assert.equal(copies.length, 1);
    assert.equal(await readFile(path.join(directory, "migrations", copies[0]), "utf8"), raw);
    const retry = new Store(directory); await retry.load();
    assert.equal(retry.data.schemaVersion, CURRENT_SCHEMA_VERSION); assert.deepEqual((retry.data as any).retainedExtension, (legacy as any).retainedExtension);
    await retry.close();
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("backup failure prevents primary replacement and exposes persistence failure", async () => {
  const directory = await folder();
  class FailedBackup extends Store { fail = false; protected async writeBackup(snapshot: string) { if (this.fail) throw Error("Injected backup storage failure"); await super.writeBackup(snapshot); } }
  try {
    const store = new FailedBackup(directory); await store.load();
    const original = await readFile(store.stateFile, "utf8"); store.data.settings.model = "unsaved-model"; store.fail = true;
    await assert.rejects(store.save(), /backup storage failure/);
    assert.equal(store.persistence.status, "error"); assert.match(store.persistence.error!, /backup storage failure/);
    assert.equal(await readFile(store.stateFile, "utf8"), original);
    store.fail = false; await store.save(); assert.equal(store.persistence.status, "healthy");
    await store.close();
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("live writer lifetime ownership refuses another process even with an old timestamp", async () => {
  const directory = await folder();
  try {
    const store = new Store(directory); await store.load();
    const file = path.join(directory, ".store.owner"), owner = JSON.parse(await readFile(file, "utf8"));
    owner.createdAt = Date.now() - 3600_000; await writeFile(file, JSON.stringify(owner));
    const original = await readFile(store.stateFile, "utf8"), rejected = await child(directory);
    assert.equal(rejected.code, 1); assert.match(rejected.output, /live AutomateCLI writer/);
    assert.equal(await readFile(store.stateFile, "utf8"), original);
    await store.close();
    const opened = await child(directory); assert.equal(opened.code, 0, opened.output); assert.match(opened.output, /OPENED/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("dead writer ownership is reclaimed, malformed ownership is preserved", async () => {
  const directory = await folder();
  try {
    const ownerFile = path.join(directory, ".store.owner"); await writeFile(ownerFile, JSON.stringify({ pid: 999999, token: "dead-owner", createdAt: Date.now() }));
    const store = new Store(directory); await store.load(); assert.equal(JSON.parse(await readFile(ownerFile, "utf8")).pid, process.pid); await store.close();
    await writeFile(ownerFile, "{"); await assert.rejects(new Store(directory).load(), /unreadable owner/);
    assert.equal(await readFile(ownerFile, "utf8"), "{");
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("interrupted lock recovery preserves its records and reports a recoverable error", async () => {
  const directory = await folder();
  try {
    const ownerFile = path.join(directory, ".store.owner"), raw = JSON.stringify({ pid: 999999, token: "dead-owner", createdAt: Date.now() });
    await writeFile(ownerFile, raw); await writeFile(`${ownerFile}.reclaim`, JSON.stringify({ pid: 999998, token: "interrupted-recovery", createdAt: Date.now() }));
    await assert.rejects(new Store(directory).load(), /recovery.*active/);
    assert.equal(await readFile(ownerFile, "utf8"), raw);
    assert.match(await readFile(`${ownerFile}.reclaim`, "utf8"), /interrupted-recovery/);
    await rm(`${ownerFile}.reclaim`);
    const retry = new Store(directory); await retry.load(); await retry.close();
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("same-process stale snapshots cannot overwrite new history and read-only access cannot save", async () => {
  const directory = await folder();
  try {
    const first = new Store(directory); await first.load(); const second = new Store(directory); await second.load();
    second.data.settings.model = "latest"; await second.save(); first.data.settings.model = "stale";
    await assert.rejects(first.save(), /stale writer/); assert.equal(JSON.parse(await readFile(first.stateFile, "utf8")).settings.model, "latest");
    const readOnly = new Store(directory, { readOnly: true }); const original = await readFile(first.stateFile, "utf8"); await readOnly.load();
    assert.equal(await readFile(first.stateFile, "utf8"), original); await assert.rejects(readOnly.save(), /read-only/); await readOnly.close();
    await assert.rejects(first.close(), /stale writer/); await second.close();
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("missing primary recovers from synced backup and ignores interrupted temporary files", async () => {
  const directory = await folder();
  try {
    await mkdir(path.join(directory, "backups")); const state = fixture(); state.settings.model = "interrupted-commit";
    await writeFile(path.join(directory, "backups", "state-100.json"), JSON.stringify(state)); await writeFile(path.join(directory, "state-100.tmp"), "partial");
    const store = new Store(directory); await store.load(); assert.equal(store.data.settings.model, "interrupted-commit"); assert.match(store.recovery!.reason, /missing/); await store.close();
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("read-only snapshots preserve active runs and imports while a live writer owns the store", async () => {
  const directory = await folder();
  try {
    const writer = new Store(directory); await writer.load(); writer.data.runs.push({ ...run(), status: "running" });
    writer.data.imports = [{ id: "import", source: { path: "fixture" }, status: "running", startedAt: "now", updatedAt: "now" }]; await writer.save();
    const original = await readFile(writer.stateFile, "utf8"), reader = new Store(directory, { readOnly: true }); await reader.load();
    assert.equal(reader.data.runs[0].status, "running"); assert.equal(reader.data.imports![0].status, "running");
    assert.equal(await readFile(writer.stateFile, "utf8"), original); await reader.close(); await writer.close();
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("a Store opening during the last owner's release waits for a new token and keeps external writers excluded", { timeout: 15_000 }, async () => {
  const directory = await folder();
  let allowRelease!: () => void, enteredRelease!: () => void, enteredWait!: () => void;
  const releaseGate = new Promise<void>(resolve => { allowRelease = resolve; });
  const releasing = new Promise<void>(resolve => { enteredRelease = resolve; });
  const waiting = new Promise<void>(resolve => { enteredWait = resolve; });
  let store: Store | undefined;
  try {
    const release = await claimStoreOwner(directory, {}, { beforeRelease: async () => { enteredRelease(); await releaseGate; }, onWaitingForRelease: enteredWait });
    const ownerFile = path.join(directory, ".store.owner"), originalToken = JSON.parse(await readFile(ownerFile, "utf8")).token;
    const closing = release(); await releasing;
    store = new Store(directory); let opened = false;
    const loading = store.load().then(() => { opened = true; });
    await waiting; assert.equal(opened, false); assert.equal(JSON.parse(await readFile(ownerFile, "utf8")).token, originalToken);
    const duringRelease = await child(directory); assert.equal(duringRelease.code, 1); assert.match(duringRelease.output, /live AutomateCLI writer/);
    allowRelease(); await closing; await loading;
    assert.equal(opened, true); assert.notEqual(JSON.parse(await readFile(ownerFile, "utf8")).token, originalToken);
    const afterReacquisition = await child(directory); assert.equal(afterReacquisition.code, 1); assert.match(afterReacquisition.output, /live AutomateCLI writer/);
    await store.close();
    const afterClose = await child(directory); assert.equal(afterClose.code, 0, afterClose.output);
  } finally { allowRelease(); await store?.close(); await rm(directory, { recursive: true, force: true }); }
});
