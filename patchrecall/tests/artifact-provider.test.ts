import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, readFile, writeFile, readdir, mkdir, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { LocalPrivateArtifactProvider } from "../server/hosted/artifacts/provider";

const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
async function* stream(bytes: Uint8Array) { for (let at = 0; at < bytes.length; at += 7) yield bytes.subarray(at, at + 7); }
async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const root = await realpath(tmpdir()), directory = await mkdtemp(path.join(root, "automatecli-private-artifact-"));
  t.after(async () => { const resolved = await realpath(directory), relative = path.relative(root, resolved); if (!relative || relative.startsWith("..") || path.isAbsolute(relative) || !path.basename(resolved).startsWith("automatecli-private-artifact-")) throw Error("Unsafe private artifact fixture cleanup."); await rm(resolved, { recursive: true, force: true }); });
  return { directory, store: path.join(directory, "store"), provider: new LocalPrivateArtifactProvider(path.join(directory, "store"), { maxBytes: 1024 }), key: `blob/${randomUUID()}` };
}
test("private byte publication is streamed, immutable, exact and survives provider restart", async t => {
  const f = await fixture(t), content = Buffer.from("Actual private artifact bytes.\n"), expected = { sha256: hash(content), bytes: content.length };
  const receipt = await f.provider.put(f.key, stream(content), expected);
  assert.deepEqual(Buffer.from(await f.provider.read(receipt)), content);
  assert.deepEqual(await new LocalPrivateArtifactProvider(f.store).put(f.key, stream(content), expected), receipt);
  assert.deepEqual(Buffer.from(await new LocalPrivateArtifactProvider(f.store).read(receipt)), content);
  const conflicting = Buffer.from("Different private artifact.\n");
  await assert.rejects(f.provider.put(f.key, stream(conflicting), { sha256: hash(conflicting), bytes: conflicting.length }));
  assert.deepEqual(Buffer.from(await f.provider.read(receipt)), content);
  assert.deepEqual(await readdir(f.store), [f.key.slice(5)]);
});
test("oversized, short and checksum-invalid uploads cannot publish a blob", async t => {
  const f = await fixture(t), content = Buffer.from("0123456789");
  await assert.rejects(f.provider.put(f.key, stream(content), { sha256: hash(content), bytes: 9 }));
  await assert.rejects(f.provider.put(f.key, stream(content), { sha256: hash(content), bytes: 11 }));
  await assert.rejects(f.provider.put(f.key, stream(content), { sha256: "a".repeat(64), bytes: content.length }));
  await assert.rejects(f.provider.put(f.key, stream(content), { sha256: hash(content), bytes: 1025 }));
  assert.deepEqual(await readdir(f.store), []);
});
test("abort interrupts a stalled body and closes/removes its owned staging file", { timeout: 2000 }, async t => {
  const f = await fixture(t), controller = new AbortController(); let entered!: () => void;
  const reached = new Promise<void>(resolve => { entered = resolve; });
  const input: AsyncIterable<Uint8Array> = { [Symbol.asyncIterator]() { return { next() { entered(); return new Promise(() => {}); } }; } };
  const uploading = f.provider.put(f.key, input, { sha256: hash(Buffer.alloc(0)), bytes: 0 }, controller.signal);
  await reached; controller.abort(Error("Fixture body deadline."));
  await assert.rejects(uploading, /body deadline/);
  assert.deepEqual(await readdir(f.store), []);
});
test("corrupt, truncated and missing blobs fail fresh byte verification", async t => {
  const f = await fixture(t), content = Buffer.from("secret evidence"), receipt = await f.provider.put(f.key, stream(content), { sha256: hash(content), bytes: content.length });
  const file = path.join(f.store, f.key.slice(5));
  await writeFile(file, Buffer.alloc(content.length, 120)); await assert.rejects(f.provider.read(receipt), /checksum|identity/);
  await writeFile(file, "short"); await assert.rejects(f.provider.read(receipt), /incomplete/);
  await rm(file); await assert.rejects(f.provider.read(receipt));
});
test("opaque keys refuse traversal and junction storage while temporary orphans stay unpublished", async t => {
  const f = await fixture(t), outside = path.join(f.directory, "outside"); await mkdir(outside);
  const expected = { sha256: hash(Buffer.from("private")), bytes: 7 };
  for (const key of ["../outside", "blob/../../outside", "C:/outside", "blob/CON", "blob/" + randomUUID() + ":stream"]) await assert.rejects(f.provider.put(key, stream(Buffer.from("private")), expected));
  await symlink(outside, f.store, process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(f.provider.put(f.key, stream(Buffer.from("private")), expected), /real directory/);
  assert.deepEqual(await readdir(outside), []); await rm(f.store); await mkdir(f.store);
  await writeFile(path.join(f.store, `.upload-${randomUUID()}`), "torn private bytes");
  await assert.rejects(new LocalPrivateArtifactProvider(f.store).read({ objectKey: f.key, ...expected }));
  assert.deepEqual(await readdir(outside), []);
});
