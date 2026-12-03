import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { createBackup, createManagedBackup, expireManagedBackups, verifyBackup } from "../server/hosted/backup";

const delay = 35 * 24 * 60 * 60 * 1000;
async function setup(t: TestContext) {
  const temp = await realpath(tmpdir());
  const root = await mkdtemp(path.join(temp, "automatecli-backup-retention-"));
  t.after(async () => {
    const resolved = await realpath(root);
    assert.equal(path.dirname(resolved), temp);
    assert.ok(path.basename(resolved).startsWith("automatecli-backup-retention-"));
    await rm(resolved, { recursive: true, force: true });
  });
  const cluster = path.join(root, "source-pg"), artifacts = path.join(root, "source-objects"), backups = path.join(root, "backups");
  await mkdir(path.join(cluster, "global"), { recursive: true });
  await mkdir(artifacts);
  await mkdir(backups);
  await writeFile(path.join(cluster, "PG_VERSION"), "18\n");
  await writeFile(path.join(cluster, "global", "pg_control"), "synthetic backup control record");
  await writeFile(path.join(artifacts, "evidence"), "fixture evidence");
  async function managed() {
    const { id } = await createManagedBackup(cluster, artifacts, backups);
    const receipt = path.join(backups, `managed-${id}.json`);
    const timestamp = Date.parse(JSON.parse(await readFile(receipt, "utf8")).createdAt);
    return { receipt, directory: path.join(backups, `backup-${id}`), retiring: path.join(backups, `.expired-${id}`), expiresAt: timestamp + delay };
  }
  return { backups, artifacts, cluster, managed };
}

test("the 35-day cutoff removes only registered backups and leaves independent files intact", async t => {
  const { backups, artifacts, cluster, managed } = await setup(t);
  const first = await managed();
  const manual = path.join(backups, "operator-copy");
  await createBackup(cluster, artifacts, manual);
  await writeFile(path.join(backups, "independent-journal"), "do not expire");
  assert.deepEqual(await expireManagedBackups(backups, first.expiresAt - 1), { expired: 0, failed: 0 });
  await verifyBackup(first.directory);
  assert.deepEqual(await expireManagedBackups(backups, first.expiresAt), { expired: 1, failed: 0 });
  await assert.rejects(stat(first.directory), { code: "ENOENT" });
  await assert.rejects(stat(first.receipt), { code: "ENOENT" });
  await verifyBackup(manual);
  assert.equal(await readFile(path.join(backups, "independent-journal"), "utf8"), "do not expire");
  assert.deepEqual(await expireManagedBackups(backups, first.expiresAt), { expired: 0, failed: 0 });
});

test("a retiring backup resumes after partial removal and keeps unexpected data for inspection", async t => {
  const { backups, managed } = await setup(t);
  const first = await managed();
  await rename(first.directory, first.retiring);
  await unlink(path.join(first.retiring, "artifacts", "evidence"));
  const unexpected = path.join(first.retiring, "artifacts", "unexpected");
  await writeFile(unexpected, "unregistered file");
  assert.deepEqual(await expireManagedBackups(backups, first.expiresAt), { expired: 0, failed: 1 });
  assert.equal(await readFile(unexpected, "utf8"), "unregistered file");
  assert.equal(await readFile(path.join(first.retiring, "cluster", "PG_VERSION"), "utf8"), "18\n");
  await unlink(unexpected);
  assert.deepEqual(await expireManagedBackups(backups, first.expiresAt), { expired: 1, failed: 0 });
  await assert.rejects(stat(first.retiring), { code: "ENOENT" });
});

test("a changed payload or registration cannot authorize expiration", async t => {
  const { backups, managed } = await setup(t);
  const first = await managed();
  const receipt = JSON.parse(await readFile(first.receipt, "utf8"));
  await writeFile(first.receipt, JSON.stringify({ ...receipt, createdAt: new Date(0).toISOString() }));
  assert.deepEqual(await expireManagedBackups(backups, Date.now()), { expired: 0, failed: 1 });
  await writeFile(first.receipt, JSON.stringify(receipt));
  const file = path.join(first.directory, "artifacts", "evidence");
  await writeFile(file, "changed evidence");
  assert.deepEqual(await expireManagedBackups(backups, first.expiresAt), { expired: 0, failed: 1 });
  assert.equal(await readFile(file, "utf8"), "changed evidence");
  await rename(first.directory, path.join(backups, "operator-inspection"));
  await mkdir(first.directory);
  const replacement = path.join(first.directory, "unrelated");
  await writeFile(replacement, "new unregistered directory contents");
  assert.deepEqual(await expireManagedBackups(backups, first.expiresAt), { expired: 0, failed: 1 });
  assert.equal(await readFile(replacement, "utf8"), "new unregistered directory contents");
});
