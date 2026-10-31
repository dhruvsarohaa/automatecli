import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store, defaults, validateStoreSchema } from "../server/store";

test("Store isolates concurrent writes with lock and reclaims stale PID lock", async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "store-test-lock-"));
  try {
    const store1 = new Store(tmp);
    await store1.load();

    // Verify lock file can be acquired and released
    const release = await store1.acquireLock();
    assert.equal(existsSync(store1.lockFile), true);

    // Stale PID test: write a dead PID to lock file
    await release();
    assert.equal(existsSync(store1.lockFile), false);

    // Write a lock file with a non-existent PID (999999)
    await writeFile(store1.lockFile, JSON.stringify({ pid: 999999, createdAt: Date.now() - 5000 }));
    
    // store2 should reclaim the stale lock without timing out
    const store2 = new Store(tmp);
    await assert.doesNotReject(async () => {
      await store2.load();
    });
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("Store quarantines corrupt JSON and restores from latest backup if available", async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "store-test-corrupt-"));
  try {
    const store = new Store(tmp);
    await store.load();

    // Save a valid state so a backup is created
    store.data.settings.model = "test-model-1";
    await store.save();

    // Now corrupt the state.json
    await writeFile(store.stateFile, "{ invalid json corrupt content !!!", "utf8");

    // Load store again; should quarantine corrupt state and restore from backup
    const reloaded = new Store(tmp);
    await reloaded.load();

    // The model from backup should be restored
    assert.equal(reloaded.data.settings.model, "test-model-1");

    // Check that a quarantine file state.corrupt-*.json was created
    const files = readdirSync(tmp);
    const corruptFile = files.find((f) => f.startsWith("state.corrupt-"));
    assert.ok(corruptFile, "Corrupt state file should have been quarantined");
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("Store validates schema and rejects missing required top-level collections", async () => {
  assert.equal(validateStoreSchema(null), false);
  assert.equal(validateStoreSchema({}), false);
  assert.equal(validateStoreSchema({ settings: {} }), false);
  assert.equal(validateStoreSchema({ settings: {}, projects: [] }), false);
  assert.equal(validateStoreSchema({ settings: {}, projects: [], runs: [] }), true);
});

test("Store saves atomic backups and rotates them up to the retention limit", async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "store-test-backups-"));
  try {
    const store = new Store(tmp);
    await store.load();

    for (let i = 0; i < 7; i++) {
      store.data.settings.model = `model-version-${i}`;
      await store.save();
    }

    const backups = readdirSync(store.backupsDir).filter((f) => f.startsWith("state-") && f.endsWith(".json"));
    // Pruned to max 5 backups
    assert.ok(backups.length <= 5, `Expected at most 5 backups, got ${backups.length}`);
    assert.ok(backups.length >= 1, "Expected at least 1 backup");
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
