import { createHash, randomUUID } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { lstat, mkdir, open, readFile, readdir, realpath, rename, rmdir, unlink } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { claimFileLock } from "../store-lock";

const roots = ["cluster", "artifacts"] as const;
const segment = /^[^<>:"/\\|?*\x00-\x1f]+$/;
function validName(name: string) {
  return segment.test(name) && !/[. ]$/.test(name);
}
const snapshotPath = z.string().refine(value => {
  const [root, ...parts] = value.split("/");
  return roots.some(item => item === root) && parts.every(validName);
});
const manifestSchema = z.strictObject({
  schemaVersion: z.literal(1), createdAt: z.iso.datetime(), platform: z.string(), arch: z.string(),
  postgresMajor: z.string().regex(/^\d+$/),
  directories: z.array(snapshotPath),
  files: z.array(z.strictObject({ path: snapshotPath, bytes: z.number().int().nonnegative(), sha256: z.string().regex(/^[a-f0-9]{64}$/) })),
});
type BackupManifest = z.infer<typeof manifestSchema>;
type Inventory = Pick<BackupManifest, "directories" | "files">;
type SnapshotRoots = Partial<Record<typeof roots[number], string>>;
const retentionPeriod = 35 * 24 * 60 * 60 * 1000;
const registration = z.strictObject({
  schemaVersion: z.literal(1), id: z.uuid(), createdAt: z.iso.datetime(), directoryIdentity: z.string().regex(/^\d+:\d+$/),
  manifestSha256: z.string().regex(/^[a-f0-9]{64}$/),
});

async function statIfPresent(filename: string) {
  try { return await lstat(filename, { bigint: true }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
}

async function realDirectory(directory: string) {
  const declared = path.resolve(directory);
  const resolved = await realpath(declared);
  const info = await lstat(declared);
  const matches = process.platform === "win32" ? declared.toLowerCase() === resolved.toLowerCase() : declared === resolved;
  if (!matches || !info.isDirectory() || info.isSymbolicLink()) throw Error("Backup inputs must use real directories.");
  return resolved;
}

function inside(root: string, candidate: string) {
  const relative = path.relative(root, candidate);
  return !relative || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

async function newDestination(directory: string, inputs: string[]) {
  const specified = path.resolve(directory);
  const parent = await realDirectory(path.dirname(specified));
  const target = path.join(parent, path.basename(specified));
  if (inputs.some(root => inside(root, target) || inside(target, root))) throw Error("Backup destinations must be separate from their inputs.");
  await mkdir(target, { mode: 0o700 });
  return target;
}

async function assertStopped(cluster: string) {
  try { await lstat(path.join(cluster, "postmaster.pid")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
  throw Error("PostgreSQL must be stopped before a cold snapshot.");
}

function sameFile(first: Stats, second: Stats) {
  return first.dev === second.dev && first.ino === second.ino && first.size === second.size &&
    first.mtimeMs === second.mtimeMs && first.ctimeMs === second.ctimeMs;
}

async function copyAndHash(source: string, target?: string) {
  const before = await lstat(source);
  if (!before.isFile() || before.isSymbolicLink()) throw Error("Snapshots support only regular files.");
  const input = await open(source, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    if (!sameFile(before, await input.stat())) throw Error("Snapshot input changed before it opened.");
    const output = target ? await open(target, "wx", process.platform === "win32" ? 0o600 : before.mode & 0o777) : undefined;
    try {
      const digest = createHash("sha256"), buffer = Buffer.allocUnsafe(64 * 1024);
      let bytes = 0;
      for (;;) {
        const read = await input.read(buffer, 0, buffer.length, bytes);
        if (!read.bytesRead) break;
        digest.update(buffer.subarray(0, read.bytesRead));
        if (output) {
          let offset = 0;
          while (offset < read.bytesRead) {
            const written = await output.write(buffer, offset, read.bytesRead - offset);
            if (!written.bytesWritten) throw Error("Snapshot output stopped.");
            offset += written.bytesWritten;
          }
        }
        bytes += read.bytesRead;
      }
      if (bytes !== before.size || !sameFile(before, await input.stat()) || !sameFile(before, await lstat(source))) {
        throw Error("Snapshot input changed during copying.");
      }
      await output?.sync();
      return { bytes, sha256: digest.digest("hex") };
    } finally { await output?.close(); }
  } finally { await input.close(); }
}

async function inspect(root: SnapshotRoots, destination?: string): Promise<Inventory> {
  const directories: string[] = [], files: BackupManifest["files"] = [];
  async function walk(source: string, relative: string) {
    directories.push(relative);
    if (destination) await mkdir(path.join(destination, relative), { mode: 0o700 });
    const names = (await readdir(source)).sort();
    for (const name of names) {
      if (!validName(name)) throw Error("A snapshot entry has an unsupported path.");
      const child = path.join(source, name);
      const logical = `${relative}/${name}`;
      const stat = await lstat(child);
      if (stat.isSymbolicLink()) throw Error("Cold snapshots do not follow links or external tablespaces.");
      if (stat.isDirectory()) await walk(child, logical);
      else files.push({ path: logical, ...await copyAndHash(child, destination ? path.join(destination, logical) : undefined) });
    }
    const after = (await readdir(source)).sort();
    if (names.length !== after.length || names.some((name, index) => name !== after[index])) throw Error("Snapshot directory contents changed.");
    if (destination && process.platform !== "win32") {
      const opened = await open(path.join(destination, relative), "r");
      try { await opened.sync(); } finally { await opened.close(); }
    }
  }
  for (const name of roots) {
    const source = root[name];
    if (source) await walk(source, name);
  }
  return { directories, files };
}

async function seal(directory: string, name: string, value: object) {
  const handle = await open(path.join(directory, name), "wx", 0o600);
  try { await handle.writeFile(JSON.stringify(value) + "\n"); await handle.sync(); }
  finally { await handle.close(); }
  await syncDirectory(directory);
  await syncDirectory(path.dirname(directory));
}

async function syncDirectory(directory: string) {
  if (process.platform === "win32") return;
  const handle = await open(directory, "r");
  try { await handle.sync(); } finally { await handle.close(); }
}

async function verifyPostgres(cluster: string) {
  await assertStopped(cluster);
  const version = path.join(cluster, "PG_VERSION"), info = await lstat(version);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 32) throw Error("Expected a regular PostgreSQL version file.");
  const major = (await readFile(version, "utf8")).trim();
  if (!/^\d+$/.test(major) || !(await lstat(path.join(cluster, "global", "pg_control"))).isFile()) {
    throw Error("Expected a physical PostgreSQL cluster.");
  }
  return major;
}

export async function createBackup(postgres: string, artifactStore: string, output: string) {
  const cluster = await realDirectory(postgres), artifacts = await realDirectory(artifactStore);
  if (inside(cluster, artifacts) || inside(artifacts, cluster)) throw Error("The database and artifact store must be separate sources.");
  const postgresMajor = await verifyPostgres(cluster);
  const destination = await newDestination(output, [cluster, artifacts]);
  const inventory = await inspect({ cluster, artifacts }, destination);
  if (await verifyPostgres(cluster) !== postgresMajor) throw Error("The database identity changed during backup.");
  const manifest: BackupManifest = {
    schemaVersion: 1, createdAt: new Date().toISOString(), platform: process.platform, arch: process.arch, postgresMajor, ...inventory,
  };
  if (!inventoryMatches(manifest, await inspect({ cluster, artifacts }))) throw Error("The stopped sources changed during backup.");
  await seal(destination, "manifest.json", manifest);
  return { files: manifest.files.length, postgresMajor };
}

function inventoryMatches(manifest: BackupManifest, inventory: Inventory) {
  return JSON.stringify(manifest.directories) === JSON.stringify(inventory.directories) &&
    JSON.stringify(manifest.files) === JSON.stringify(inventory.files);
}

async function readManifest(directory: string) {
  const filename = path.join(directory, "manifest.json");
  if (!(await lstat(filename)).isFile()) throw Error("The backup manifest must be a regular file.");
  const bytes = await readFile(filename);
  return { manifest: manifestSchema.parse(JSON.parse(bytes.toString("utf8"))), sha256: createHash("sha256").update(bytes).digest("hex") };
}

export async function verifyBackup(input: string, restoreTo?: string) {
  const directory = await realDirectory(input);
  const entries = (await readdir(directory)).sort();
  if (entries.join("/") !== "artifacts/cluster/manifest.json") throw Error("A sealed backup requires a manifest, cluster and artifact store.");
  const { manifest } = await readManifest(directory);
  if (manifest.platform !== process.platform || manifest.arch !== process.arch) throw Error("The backup uses a different PostgreSQL platform.");
  const cluster = await realDirectory(path.join(directory, "cluster")), artifacts = await realDirectory(path.join(directory, "artifacts"));
  if (await verifyPostgres(cluster) !== manifest.postgresMajor) throw Error("The cluster version differs from its manifest.");
  let destination: string | undefined;
  if (restoreTo !== undefined) {
    // Corrupt snapshots should never populate a restore directory.
    if (!inventoryMatches(manifest, await inspect({ cluster, artifacts }))) throw Error("The backup contents differ from its manifest.");
    destination = await newDestination(restoreTo, [directory]);
  }
  if (!inventoryMatches(manifest, await inspect({ cluster, artifacts }, destination))) throw Error("The backup contents differ from its manifest.");
  if (destination) await seal(destination, "restore.json", { schemaVersion: 1, sourceCreatedAt: manifest.createdAt, postgresMajor: manifest.postgresMajor });
  return { files: manifest.files.length, postgresMajor: manifest.postgresMajor };
}

async function backupDirectoryIdentity(directory: string) {
  const stat = await lstat(await realDirectory(directory), { bigint: true });
  return `${stat.dev}:${stat.ino}`;
}

export async function createManagedBackup(postgres: string, artifacts: string, root: string) {
  const directory = await realDirectory(root);
  const id = randomUUID(), output = path.join(directory, `backup-${id}`);
  const summary = await createBackup(postgres, artifacts, output);
  const { manifest, sha256 } = await readManifest(output);
  const staging = `.registration-${id}.pending`;
  await seal(directory, staging, {
    schemaVersion: 1, id, createdAt: manifest.createdAt, directoryIdentity: await backupDirectoryIdentity(output), manifestSha256: sha256,
  });
  await rename(path.join(directory, staging), path.join(directory, `managed-${id}.json`));
  await syncDirectory(directory);
  return { id, ...summary };
}

async function expireRegisteredBackup(directory: string, entry: z.infer<typeof registration>) {
  const current = path.join(directory, `backup-${entry.id}`);
  const retiring = path.join(directory, `.expired-${entry.id}`);
  const original = await statIfPresent(current);
  const existing = await statIfPresent(retiring);
  if (original) {
    if (existing || await backupDirectoryIdentity(current) !== entry.directoryIdentity) throw Error("A registered backup changed identity.");
    const { manifest, sha256 } = await readManifest(current);
    if (sha256 !== entry.manifestSha256 || manifest.createdAt !== entry.createdAt) throw Error("The registered backup manifest changed.");
    await verifyBackup(current);
    await rename(current, retiring);
    await syncDirectory(directory);
  } else if (!existing) return;
  if (await backupDirectoryIdentity(retiring) !== entry.directoryIdentity) throw Error("An expiration directory changed identity.");
  const names = await readdir(retiring);
  if (!names.length) { await rmdir(retiring); await syncDirectory(directory); return; }
  if (names.some(name => name !== "manifest.json" && name !== "cluster" && name !== "artifacts")) throw Error("Unexpected file in a retiring backup.");
  const { manifest, sha256 } = await readManifest(retiring);
  if (sha256 !== entry.manifestSha256 || manifest.createdAt !== entry.createdAt) throw Error("The retiring backup manifest changed.");
  const source: SnapshotRoots = {};
  for (const name of roots) if (names.includes(name)) source[name] = await realDirectory(path.join(retiring, name));
  const remaining = await inspect(source);
  const expectedFiles = new Map(manifest.files.map(file => [file.path, file]));
  const expectedDirectories = new Set(manifest.directories);
  if (remaining.directories.some(name => !expectedDirectories.has(name)) || remaining.files.some(file => {
    const expected = expectedFiles.get(file.path);
    return expected?.bytes !== file.bytes || expected.sha256 !== file.sha256;
  })) throw Error("The retiring backup contains unexpected data.");
  for (const file of remaining.files) {
    const target = path.join(retiring, file.path);
    const stat = await lstat(target);
    if (!stat.isFile() || stat.nlink !== 1) throw Error("A retiring backup file changed identity.");
    await realDirectory(path.dirname(target));
    await unlink(target);
  }
  for (const relative of remaining.directories.toReversed()) {
    const target = await realDirectory(path.join(retiring, relative));
    await rmdir(target);
  }
  await syncDirectory(retiring);
  await unlink(path.join(retiring, "manifest.json"));
  await rmdir(retiring);
  await syncDirectory(directory);
}

export async function expireManagedBackups(root: string, now = Date.now(), signal?: AbortSignal) {
  const directory = await realDirectory(root);
  const release = await claimFileLock(path.join(directory, ".backup-retention.lock"));
  let expired = 0, failed = 0;
  try {
    for (const filename of (await readdir(directory)).sort()) {
      if (signal?.aborted) break;
      const match = /^managed-([a-f0-9-]{36})\.json$/.exec(filename);
      if (!match) continue;
      const registered = path.join(directory, filename);
      try {
        const stat = await lstat(registered);
        if (!stat.isFile() || stat.size > 4096) throw Error("Invalid backup registration.");
        const entry = registration.parse(JSON.parse(await readFile(registered, "utf8")));
        if (entry.id !== match[1]) throw Error("A backup registration has a different identity.");
        if (Date.parse(entry.createdAt) > now - retentionPeriod) continue;
        await expireRegisteredBackup(directory, entry);
        await unlink(registered);
        await syncDirectory(directory);
        if (++expired === 16) break;
      } catch {
        failed++;
      }
    }
  } finally { await release(); }
  return { expired, failed };
}
