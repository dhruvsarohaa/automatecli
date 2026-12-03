import { constants, type Stats } from "node:fs";
import { lstat, mkdir, open, realpath, link, unlink } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";

export type BlobReceipt = Readonly<{ objectKey: string; sha256: string; bytes: number }>;
export interface ArtifactByteProvider {
  readonly maxBytes: number;
  put(objectKey: string, input: AsyncIterable<Uint8Array>, expected: { sha256: string; bytes: number }, signal?: AbortSignal): Promise<BlobReceipt>;
  read(receipt: BlobReceipt, signal?: AbortSignal): Promise<Uint8Array>;
  remove?(objectKey: string): Promise<void>;
}
async function nextBytes(iterator: AsyncIterator<Uint8Array>, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (!signal) return iterator.next();
  let abort!: () => void;
  const interrupted = new Promise<never>((_, reject) => { abort = () => reject(signal.reason ?? Error("Artifact transfer aborted.")); signal.addEventListener("abort", abort, { once: true }); });
  try { return await Promise.race([iterator.next(), interrupted]); } finally { signal.removeEventListener("abort", abort); }
}
/** Qualification adapter: its dedicated operator-owned directory must not be
 * writable by repositories, runners or sandbox users. It has no caller paths. */
export class LocalPrivateArtifactProvider implements ArtifactByteProvider {
  readonly maxBytes: number;
  private readonly directory: string;
  constructor(directory: string, options: { maxBytes?: number } = {}) {
    this.directory = path.resolve(directory); this.maxBytes = options.maxBytes ?? 1048576;
    if (!Number.isInteger(this.maxBytes) || this.maxBytes < 1 || this.maxBytes > 67108864) throw Error("Invalid private artifact byte limit.");
  }
  private file(key: string) {
    if (!/^blob\/[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(key)) throw Error("Invalid opaque private artifact key.");
    return path.join(this.directory, key.slice(5));
  }
  private expected(value: { sha256: string; bytes: number }) {
    if (!/^[a-f0-9]{64}$/.test(value.sha256) || !Number.isSafeInteger(value.bytes) || value.bytes < 0 || value.bytes > this.maxBytes) throw Error("Invalid private artifact size or checksum.");
  }
  private async root(create = true) {
    if (create) await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const info = await lstat(this.directory), canonical = await realpath(this.directory);
    const samePath = process.platform === "win32" ? canonical.toLowerCase() === this.directory.toLowerCase() : canonical === this.directory;
    if (!info.isDirectory() || info.isSymbolicLink() || !samePath) throw Error("Private artifact storage requires an operator-owned real directory.");
    return canonical;
  }
  async storeIdentity() {
    await this.root(false);
    const info = await lstat(this.directory, { bigint: true });
    return createHash("sha256").update(JSON.stringify([this.directory, info.dev.toString(), info.ino.toString()])).digest("hex");
  }
  async read(receipt: BlobReceipt, signal?: AbortSignal): Promise<Uint8Array> {
    this.expected(receipt); signal?.throwIfAborted();
    const file = this.file(receipt.objectKey), canonical = await this.root(), info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size !== receipt.bytes) throw Error("Private artifact is incomplete or unavailable.");
    const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.size !== receipt.bytes || opened.dev !== info.dev || opened.ino !== info.ino || await realpath(file) !== path.join(canonical, path.basename(file))) throw Error("Private artifact identity changed.");
      const bytes = new Uint8Array(receipt.bytes), hash = createHash("sha256"); let offset = 0;
      while (offset < bytes.byteLength) { signal?.throwIfAborted(); const chunk = await handle.read(bytes, offset, Math.min(65536, bytes.byteLength - offset), offset); if (!chunk.bytesRead) throw Error("Private artifact was truncated."); hash.update(bytes.subarray(offset, offset + chunk.bytesRead)); offset += chunk.bytesRead; }
      const after = await handle.stat(); signal?.throwIfAborted();
      if (after.size !== receipt.bytes || opened.mtimeMs !== after.mtimeMs || opened.ctimeMs !== after.ctimeMs || hash.digest("hex") !== receipt.sha256) throw Error("Private artifact checksum or identity changed.");
      return bytes;
    } finally { await handle.close(); }
  }
  async put(objectKey: string, input: AsyncIterable<Uint8Array>, expected: { sha256: string; bytes: number }, signal?: AbortSignal): Promise<BlobReceipt> {
    this.expected(expected); signal?.throwIfAborted();
    const file = this.file(objectKey); await this.root();
    const receipt = Object.freeze({ objectKey, ...expected });
    const exists = async () => { try { await lstat(file); return true; } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; } };
    const consume = async (handle?: Awaited<ReturnType<typeof open>>) => {
      let size = 0; const hash = createHash("sha256"), iterator = input[Symbol.asyncIterator]();
      while (true) {
        const next = await nextBytes(iterator, signal); if (next.done) break; const chunk = next.value;
        signal?.throwIfAborted(); if (!(chunk instanceof Uint8Array)) throw Error("Private artifact stream must contain bytes.");
        size += chunk.byteLength; if (size > expected.bytes || size > this.maxBytes) throw Error("Private artifact exceeds its issued byte limit.");
        hash.update(chunk); let offset = 0;
        while (handle && offset < chunk.byteLength) { const written = await handle.write(chunk, offset, chunk.byteLength - offset); if (!written.bytesWritten) throw Error("Private artifact write stopped."); offset += written.bytesWritten; }
      }
      if (size !== expected.bytes || hash.digest("hex") !== expected.sha256) throw Error("Private artifact size or checksum does not match its grant.");
      signal?.throwIfAborted();
    };
    // Existing immutable bytes are never rewritten or duplicated on disk.
    if (await exists()) { await this.read(receipt, signal); await consume(); await this.read(receipt, signal); return receipt; }
    // One deterministic staging path per grant/key prevents parallel uploads
    // multiplying physical storage. A crashed producer is reconciled explicitly.
    const temporary = path.join(this.directory, `.upload-${objectKey.slice(5)}`), handle = await open(temporary, "wx", 0o600);
    try {
      try {
        if (await exists()) { await this.read(receipt, signal); await consume(); return receipt; }
        await consume(handle); await handle.sync();
      } finally { await handle.close(); }
      await this.root(); signal?.throwIfAborted();
      try { await link(temporary, file); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; await this.read({ objectKey, ...expected }, signal); }
      if (process.platform !== "win32") { const directory = await open(this.directory, constants.O_RDONLY); try { await directory.sync(); } finally { await directory.close(); } }
      await this.read(receipt, signal); return receipt;
    } finally { await unlink(temporary).catch(() => {}); }
  }
  /** Cleanup applies only to an owned artifact after its producer has stopped. */
  async remove(objectKey: string): Promise<void> {
    const file = this.file(objectKey); await this.root();
    const ownedFiles: { filename: string; info: Stats }[] = [];
    for (const owned of [file, path.join(this.directory, `.upload-${objectKey.slice(5)}`)]) {
      let info; try { info = await lstat(owned); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
      if (!info.isFile() || info.isSymbolicLink()) throw Error("Orphan cleanup requires an owned regular private blob.");
      ownedFiles.push({ filename: owned, info });
    }
    for (const { info } of ownedFiles) {
      const links = ownedFiles.filter(candidate => candidate.info.dev === info.dev && candidate.info.ino === info.ino).length;
      if (Number(info.nlink) > links) throw Error("The private blob has an unexpected hard link.");
    }
    for (const { filename } of ownedFiles) await unlink(filename);
    if (process.platform !== "win32") { const directory = await open(this.directory, constants.O_RDONLY); try { await directory.sync(); } finally { await directory.close(); } }
  }
}
