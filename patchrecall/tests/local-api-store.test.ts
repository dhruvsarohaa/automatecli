import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Store, retainedBackups } from "../server/store";
import { renameWithRetry } from "../server/store-lock";
import { credentialPresence, loadCredentials, saveCredential } from "../server/credentials";

const folder = () => mkdtemp(path.join(tmpdir(), "local-api-store-"));
const backupName = (ageMs: number, now: number) => `state-${now - ageMs}-${randomUUID()}.json`;

test("backup retention keeps recent copies and one older than ten minutes and one older than an hour", () => {
  const now = Date.now();
  // One backup per saved second for two hours: the newest five alone would all be from the last five seconds.
  const files = Array.from({ length: 7200 }, (_, index) => backupName(index * 1000, now));
  const keep = retainedBackups(files, now);
  assert.equal(keep.size, 5);
  const ages = [...keep].map(file => now - Number(/^state-(\d+)/.exec(file)![1])).sort((a, b) => a - b);
  assert.deepEqual(ages.slice(0, 3), [0, 1000, 2000]);
  assert.ok(ages[3] >= 10 * 60_000 && ages[3] < 10 * 60_000 + 2000, `ten-minute copy is ${ages[3]}ms old`);
  assert.ok(ages[4] >= 60 * 60_000 && ages[4] < 60 * 60_000 + 2000, `one-hour copy is ${ages[4]}ms old`);
  assert.deepEqual([...retainedBackups(files.slice(0, 3), now)].length, 3);
  assert.equal(retainedBackups([], now).size, 0);
});

test("saving prunes backups without discarding the hour-old copy", async () => {
  const directory = await folder();
  try {
    const store = new Store(directory); await store.load();
    const now = Date.now(), old = backupName(2 * 3600_000, now), recent = Array.from({ length: 8 }, (_, index) => backupName((index + 1) * 1000, now));
    for (const name of [old, ...recent]) await writeFile(path.join(store.backupsDir, name), "{}");
    store.data.settings.model = "after-pruning"; await store.save();
    const left = (await readdir(store.backupsDir)).filter(file => file.endsWith(".json"));
    assert.ok(left.length <= 5, `${left.length} backups remain`);
    assert.ok(left.includes(old), "the hour-old backup was pruned along with the recent ones");
    await store.close();
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("loading removes snapshot temporaries left by an unclean exit and keeps fresh ones", async () => {
  const directory = await folder();
  try {
    const first = new Store(directory); await first.load(); await first.close();
    await mkdir(path.join(directory, "backups"), { recursive: true });
    const staleState = path.join(directory, `state-4242-${Date.now()}-${randomUUID()}.tmp`), freshState = path.join(directory, `state-4243-${Date.now()}-${randomUUID()}.tmp`);
    const staleBackup = path.join(directory, "backups", `state-${Date.now()}-${randomUUID()}.json.tmp`), unrelated = path.join(directory, "notes.tmp");
    for (const file of [staleState, freshState, staleBackup, unrelated]) await writeFile(file, "partial");
    const old = new Date(Date.now() - 60 * 60_000);
    for (const file of [staleState, staleBackup, unrelated]) await utimes(file, old, old);
    const second = new Store(directory); await second.load();
    const exists = (file: string) => stat(file).then(() => true, () => false);
    assert.equal(await exists(staleState), false); assert.equal(await exists(staleBackup), false);
    assert.equal(await exists(freshState), true, "a temporary file that may belong to a save in progress was removed");
    assert.equal(await exists(unrelated), true, "a file this store did not create was removed");
    await second.close();
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("closing retries a save that fails while it is still in flight", async () => {
  const directory = await folder();
  class Flaky extends Store {
    failures = 0;
    protected async saveInternal() {
      if (this.failures-- > 0) { await new Promise(resolve => setTimeout(resolve, 30)); throw Object.assign(Error("transient disk error"), { code: "EBUSY" }); }
      return super.saveInternal();
    }
  }
  try {
    const store = new Flaky(directory); await store.load(); store.failures = 1;
    store.data.settings.model = "kept-through-shutdown";
    const failing = store.save(); failing.catch(() => {});
    await store.close();
    assert.equal(JSON.parse(await readFile(store.stateFile, "utf8")).settings.model, "kept-through-shutdown");
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("a state replace is retried when another process briefly holds the file, but not for other failures", async () => {
  let calls = 0;
  const busy = async () => { if (++calls < 3) throw Object.assign(Error("held open"), { code: "EPERM" }); };
  await renameWithRetry("from", "to", busy as never, 8, 1); assert.equal(calls, 3);
  calls = 0; const missing = async () => { calls++; throw Object.assign(Error("gone"), { code: "ENOENT" }); };
  await assert.rejects(renameWithRetry("from", "to", missing as never, 8, 1), /gone/); assert.equal(calls, 1);
  calls = 0; const stuck = async () => { calls++; throw Object.assign(Error("still held"), { code: "EBUSY" }); };
  await assert.rejects(renameWithRetry("from", "to", stuck as never, 3, 1), /still held/); assert.equal(calls, 3);
});

test("credentials refuse control characters and keep the file private, with no temporary file left behind", async () => {
  const directory = await folder();
  try {
    await assert.rejects(saveCredential(directory, "OPENAI_API_KEY", "sk-abc\u0000def"), /control characters/);
    await assert.rejects(saveCredential(directory, "OPENAI_API_KEY", "sk-abc\tdef"), /control characters/);
    assert.equal(credentialPresence().find(item => item.name === "OPENAI_API_KEY")?.source === "local", false);
    await Promise.all([saveCredential(directory, "OPENAI_API_KEY", "sk-first-value-1234"), saveCredential(directory, "GITHUB_TOKEN", "ghp_second_value_5678")]);
    const saved = JSON.parse(await readFile(path.join(directory, "credentials.json"), "utf8"));
    assert.deepEqual(saved, { OPENAI_API_KEY: "sk-first-value-1234", GITHUB_TOKEN: "ghp_second_value_5678" });
    assert.deepEqual((await readdir(directory)).filter(file => file.endsWith(".tmp")), []);
    if (process.platform !== "win32") assert.equal((await stat(path.join(directory, "credentials.json"))).mode & 0o077, 0);
    await saveCredential(directory, "OPENAI_API_KEY", "");
    assert.deepEqual(JSON.parse(await readFile(path.join(directory, "credentials.json"), "utf8")), { GITHUB_TOKEN: "ghp_second_value_5678" });
  } finally { await rm(directory, { recursive: true, force: true }); await loadCredentials(directory); }
});

test("a credential file readable by other users is made private on load", { skip: process.platform === "win32" }, async () => {
  const directory = await folder();
  try {
    const file = path.join(directory, "credentials.json"); await writeFile(file, JSON.stringify({ OPENAI_API_KEY: "sk-loaded-value-1234" }), { mode: 0o644 });
    await loadCredentials(directory);
    assert.equal((await stat(file)).mode & 0o077, 0);
  } finally { await rm(directory, { recursive: true, force: true }); await loadCredentials(directory); }
});
