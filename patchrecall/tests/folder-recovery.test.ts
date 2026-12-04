import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile, rm, readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { fork } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import { FolderApplyJournal, type FolderApplyBoundary, type FolderRecoverySummary } from "../server/folder-apply-journal";
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
async function fixture(t: any) {
  const directory = await mkdtemp(path.join(tmpdir(), "folder-recovery-")), root = path.join(directory, "source"); await mkdir(root);
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(path.join(root, "a.txt"), "original");
  // The created mode depends on the umask (0o644 on most Linux runners); Windows reports 0o666. Use what the file really has.
  const mode = (await stat(path.join(root, "a.txt"))).mode & 0o777;
  return { directory, root, binding: { runId: "run", projectId: "project", snapshotId: "snapshot", baseSha: "a".repeat(40), candidateSha: "b".repeat(40), manifestDigest: sha("manifest"), root, rootIdentity: root }, changes: [{ path: "a.txt", action: "write" as const, original: { sha256: sha("original"), mode }, bytes: Buffer.from("candidate"), mode }] };
}
function request(summary: FolderRecoverySummary) { return { operationId: summary.operationId, expectedRevision: summary.revision, expectedDigest: summary.digest, candidateSha: summary.candidateSha, snapshotId: summary.snapshotId }; }
async function terminate(config: any) {
  const file = path.join(config.directory, "child.json");
  await writeFile(file, JSON.stringify(config));
  const child = fork(path.resolve("tests/fixtures/folder-termination.ts"), [file], { execArgv: ["--import", "tsx"], windowsHide: true, silent: true });
  let stderr = ""; child.stderr?.on("data", chunk => stderr += chunk);
  const stopped = once(child, "exit");
  const timer = setTimeout(() => child.kill(), 15000);
  try { await Promise.race([once(child, "message"), stopped.then(() => { throw Error("Child exited before boundary: " + stderr); })]); child.kill("SIGKILL"); await stopped; }
  finally { clearTimeout(timer); if (child.exitCode === null && child.signalCode === null) child.kill(); }
}
for (const point of ["prepared", "claim-intent", "original-claimed", "install-intent", "candidate-installed", "path-applied", "apply-complete"] as FolderApplyBoundary[]) {
  test(`terminated folder apply at ${point} reports effects and preserves safe recovery`, async t => {
    const f = await fixture(t); await terminate({ ...f, changes: f.changes.map(item => ({ ...item, bytes: item.bytes.toString() })), point });
    const journal = new FolderApplyJournal(f.directory); const [observed] = await journal.discover(f.binding);
    assert.notEqual(observed.status, "invalid", JSON.stringify(observed)); assert.equal(observed.paths.length, 1);
    const restored = await journal.recover(f.binding, request(observed));
    if (point === "install-intent") {
      // No receipt can distinguish an unfinished install from a later user deletion.
      // Retain the verified backup instead of recreating an ambiguously missing path.
      assert.equal(restored.status, "conflict", JSON.stringify(restored));
      assert.equal(restored.paths[0].backupVerified, true);
      await assert.rejects(readFile(path.join(f.root, "a.txt")), { code: "ENOENT" });
      assert.equal(await readFile(path.join(restored.backupDirectory, "a.txt"), "utf8"), "original");
      const again = await journal.recover(f.binding, request(restored)); assert.equal(again.status, "conflict");
      await assert.rejects(readFile(path.join(f.root, "a.txt")), { code: "ENOENT" });
      return;
    }
    assert.equal(restored.status, "restored", JSON.stringify(restored)); assert.equal(await readFile(path.join(f.root, "a.txt"), "utf8"), "original");
    const again = await journal.recover(f.binding, request(restored)); assert.equal(again.status, "restored");
    assert.equal(await readFile(path.join(f.root, "a.txt"), "utf8"), "original");
  });
}
for (const point of ["restore-intent", "candidate-claimed", "original-restored", "path-restored", "restore-complete"] as FolderApplyBoundary[]) {
  test(`terminated backup recovery at ${point} remains idempotent`, async t => {
    const f = await fixture(t), journal = new FolderApplyJournal(f.directory); const applied = await journal.apply(f.binding, f.changes);
    await terminate({ ...f, point, request: request(applied) });
    const [observed] = await journal.discover(f.binding);
    const restored = await journal.recover(f.binding, request(observed)); assert.equal(restored.status, "restored", JSON.stringify(restored));
    assert.equal(await readFile(path.join(f.root, "a.txt"), "utf8"), "original");
  });
}
test("backup recovery preserves intervening changes and rejects stale approval and corrupt journals", async t => {
  const f = await fixture(t), journal = new FolderApplyJournal(f.directory); const applied = await journal.apply(f.binding, f.changes);
  await assert.rejects(journal.recover(f.binding, { ...request(applied), expectedDigest: sha("stale") }), /stale/);
  await writeFile(path.join(f.root, "a.txt"), "user changes");
  const recovered = await journal.recover(f.binding, request(applied)); assert.equal(recovered.status, "conflict");
  assert.equal(await readFile(path.join(f.root, "a.txt"), "utf8"), "user changes");
  const folder = path.join(f.directory, "folder-apply", "run", applied.operationId), receipt = (await readdir(folder)).find(name => /^\d/.test(name))!;
  await writeFile(path.join(folder, receipt), "corrupt");
  assert.equal((await journal.discover(f.binding))[0].status, "invalid");
  assert.equal(await readFile(path.join(f.root, "a.txt"), "utf8"), "user changes");
});

test("recovery preserves a deletion after installation stops before its result receipt", async t => {
  const f = await fixture(t);
  await terminate({ ...f, changes: f.changes.map(item => ({ ...item, bytes: item.bytes.toString() })), point: "candidate-installed" });
  await rm(path.join(f.root, "a.txt"));
  const journal = new FolderApplyJournal(f.directory), [observed] = await journal.discover(f.binding);
  assert.equal(observed.status, "conflict"); assert.equal(observed.paths[0].backupVerified, true);
  const recovered = await journal.recover(f.binding, request(observed)); assert.equal(recovered.status, "conflict");
  await assert.rejects(readFile(path.join(f.root, "a.txt")), { code: "ENOENT" });
  assert.equal(await readFile(path.join(recovered.backupDirectory, "a.txt"), "utf8"), "original");
});

test("recovery preserves a deletion occurring after its preview", async t => {
  const f = await fixture(t), journal = new FolderApplyJournal(f.directory);
  const applied = await journal.apply(f.binding, f.changes);
  const recovering = new FolderApplyJournal(f.directory, { boundary: async point => {
    if (point === "restore-intent") await rm(path.join(f.root, "a.txt"));
  } });
  const recovered = await recovering.recover(f.binding, request(applied)); assert.equal(recovered.status, "conflict");
  await assert.rejects(readFile(path.join(f.root, "a.txt")), { code: "ENOENT" });
});

test("recovery preserves a concurrent edit claimed during apply", async t => {
  const f = await fixture(t), applying = new FolderApplyJournal(f.directory, { boundary: async point => {
    if (point === "claim-intent") await writeFile(path.join(f.root, "a.txt"), "concurrent user changes");
  } });
  const result = await applying.apply(f.binding, f.changes);
  assert.equal(result.status, "conflict"); assert.equal(result.paths[0].canRestore, false);
  const journal = new FolderApplyJournal(f.directory), [observed] = await journal.discover(f.binding);
  assert.equal(observed.status, "conflict");
  const recovered = await journal.recover(f.binding, request(observed)); assert.equal(recovered.status, "conflict");
  await assert.rejects(readFile(path.join(f.root, "a.txt")), { code: "ENOENT" });
  assert.equal(await readFile(path.join(recovered.backupDirectory, ".claims/0"), "utf8"), "concurrent user changes");
});

test("a refused apply leaves no backup folder or blocking journal entry behind", async t => {
  const f = await fixture(t), journal = new FolderApplyJournal(f.directory);
  const stale = f.changes.map(item => ({ ...item, original: { ...item.original, sha256: sha("an older version") } }));
  await assert.rejects(journal.apply(f.binding, stale), /Original changed since import/);
  assert.deepEqual(await readdir(f.root), ["a.txt"]);
  assert.equal(await readFile(path.join(f.root, "a.txt"), "utf8"), "original");
  assert.deepEqual(await journal.discover(f.binding), []);
  const applied = await journal.apply(f.binding, f.changes);
  assert.equal(applied.status, "applied");
});

test("a preparation that stopped before its intent is not reported as an operation to recover", async t => {
  const f = await fixture(t), journal = new FolderApplyJournal(f.directory);
  await mkdir(path.join(f.directory, "folder-apply", f.binding.runId, "6b0c8d62-3d4a-4a53-9a7e-3f5d3a8f9b11"), { recursive: true });
  assert.deepEqual(await journal.discover(f.binding), []);
});
