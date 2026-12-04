import { constants } from "node:fs";
import { lstat, realpath, mkdir, open, rename, link, unlink, readdir, readFile, rm } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { z } from "zod";

const hash = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
const jsonHash = (value: unknown) => hash(JSON.stringify(value));
const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/), sha = z.string().regex(/^[a-f0-9]{64}$/);
const relative = z.string().min(1).max(1024).refine(value => !value.includes("\\") && !value.includes(":") && !/[\x00-\x1f\x7f]/.test(value) && !value.startsWith("/") && !value.split("/").some(piece => !piece || piece === "." || piece === ".." || /[. ]$/.test(piece) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(piece)));
const identitySchema = z.strictObject({ dev: z.string(), ino: z.string(), bytes: z.number().int().min(0).max(2 * 1024 * 1024), sha256: sha, mode: z.number().int().min(0).max(511), mtimeMs: z.number().finite() });
type Identity = z.infer<typeof identitySchema>;
const bindingSchema = z.strictObject({ runId: id, projectId: id, snapshotId: id, baseSha: z.string().regex(/^[a-f0-9]{40,64}$/), candidateSha: z.string().regex(/^[a-f0-9]{40,64}$/), manifestDigest: sha, root: z.string().min(1).max(32768), rootIdentity: z.string().min(1).max(32768) });
export type FolderApplyBinding = z.infer<typeof bindingSchema>;
export type FolderApplyChange = { path: string; action: "write" | "delete"; bytes?: Buffer; mode?: number; original?: { sha256: string; mode: number } };
const jobSchema = z.strictObject({ version: z.literal(1), operationId: z.string().uuid(), binding: bindingSchema, rootDev: z.string(), rootIno: z.string(), backupDev: z.string(), backupIno: z.string(), createdAt: z.iso.datetime(),
  paths: z.array(z.strictObject({ path: relative, action: z.enum(["write", "delete"]), before: identitySchema.nullable(), after: identitySchema.nullable() })).min(1).max(5000) })
  .refine(value => new Set(value.paths.map(item => item.path)).size === value.paths.length && value.paths.every(item => (item.action === "write") === Boolean(item.after)));
type Job = z.infer<typeof jobSchema>;
const stageSchema = z.enum(["claim-intent", "claimed", "install-intent", "applied", "restore-intent", "candidate-claimed", "restored", "conflict", "apply-complete", "restore-complete"]);
const receiptSchema = z.strictObject({ version: z.literal(1), revision: z.number().int().min(1).max(60000), jobDigest: sha, previousDigest: sha, at: z.iso.datetime(), stage: stageSchema,
  index: z.number().int().min(0).max(4999).optional(), restore: identitySchema.optional(), reason: z.string().max(4000).optional() });
type Receipt = z.infer<typeof receiptSchema>;
type Loaded = { job: Job; jobDigest: string; revision: number; digest: string; receipts: Receipt[]; directory: string; backup: string };
export type FolderRecoveryPath = { path: string; action: "write" | "delete"; current: "original" | "candidate" | "missing" | "restored" | "conflict"; backupVerified: boolean; canRestore: boolean; reason?: string };
export type FolderRecoverySummary = { operationId: string; revision: number; digest: string; runId: string; projectId: string; snapshotId: string; candidateSha: string;
  status: "pending" | "applied" | "restored" | "conflict" | "invalid"; backupDirectory: string; paths: FolderRecoveryPath[]; applied: string[]; restored: string[]; conflicts: { path: string; reason: string }[] };
export type FolderRecoveryRequest = { operationId: string; expectedRevision: number; expectedDigest: string; candidateSha: string; snapshotId: string };
export type FolderApplyBoundary = "prepared" | "claim-intent" | "original-claimed" | "install-intent" | "candidate-installed" | "path-applied" | "apply-complete" | "restore-intent" | "candidate-claimed" | "original-restored" | "path-restored" | "restore-complete";
export type FolderApplyHooks = { boundary?: (point: FolderApplyBoundary, detail: { operationId: string; path?: string }) => void | Promise<void> };

async function rootAt(value: string) {
  if (!path.isAbsolute(value)) throw Error("Folder recovery root must be absolute.");
  let current = path.parse(value).root;
  for (const part of path.relative(current, path.resolve(value)).split(path.sep).filter(Boolean)) {
    current = path.join(current, part); const info = await lstat(current);
    if (!info.isDirectory() || info.isSymbolicLink()) throw Error("Folder recovery path became a link or special directory.");
  }
  return realpath(value);
}
async function parents(root: string, name: string, create = false) {
  relative.parse(name); await rootAt(root); let current = root;
  for (const part of name.split("/").slice(0, -1)) {
    current = path.join(current, part);
    if (create) await mkdir(current).catch(error => { if (error.code !== "EEXIST") throw error; });
    const info = await lstat(current); if (!info.isDirectory() || info.isSymbolicLink()) throw Error("Folder recovery parent became a link or special directory.");
  }
}
async function readBounded(root: string, name: string, ownedLinks = false): Promise<{ bytes: Buffer; identity: Identity }> {
  await parents(root, name); const target = path.join(root, name), before = await lstat(target);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink > (ownedLinks ? 2 : 1) || before.size > 2 * 1024 * 1024) throw Error("Folder recovery needs a bounded regular file without unowned hard links.");
  const handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const actual = await handle.stat(); if (actual.dev !== before.dev || actual.ino !== before.ino || !actual.isFile()) throw Error("File changed during recovery read.");
    const buffer = Buffer.alloc(2 * 1024 * 1024 + 1); let size = 0;
    while (size < buffer.length) { const read = await handle.read(buffer, size, buffer.length - size, null); if (!read.bytesRead) break; size += read.bytesRead; }
    const bytes = buffer.subarray(0, size); const after = await handle.stat(), current = await lstat(target);
    if (bytes.length > 2 * 1024 * 1024 || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs || current.dev !== before.dev || current.ino !== before.ino || current.isSymbolicLink()) throw Error("File changed during recovery read.");
    return { bytes, identity: { dev: String(before.dev), ino: String(before.ino), bytes: bytes.length, sha256: hash(bytes), mode: before.mode & 0o777, mtimeMs: before.mtimeMs } };
  } finally { await handle.close(); }
}
function sameFile(actual: Identity, expected: Identity) {
  return actual.dev === expected.dev && actual.ino === expected.ino && actual.sha256 === expected.sha256 && actual.bytes === expected.bytes && actual.mtimeMs === expected.mtimeMs && (process.platform === "win32" || actual.mode === expected.mode);
}
function sameContent(actual: Identity, expected: Identity) { return actual.sha256 === expected.sha256 && actual.bytes === expected.bytes && (process.platform === "win32" || actual.mode === expected.mode); }
async function exists(root: string, name: string) {
  try { await parents(root, name); return await lstat(path.join(root, name)); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}
async function writeDurable(root: string, name: string, bytes: Buffer | string, mode = 0o600) {
  await parents(root, name, true); const file = await open(path.join(root, name), "wx", mode);
  try { await file.writeFile(bytes); await file.sync(); } finally { await file.close(); }
}
async function atomicJson(root: string, name: string, value: unknown) {
  const temporary = `.pending-${randomUUID()}`;
  await writeDurable(root, temporary, JSON.stringify(value));
  await rename(path.join(root, temporary), path.join(root, name));
}

/** Local durable receipts, independent of Store history saves. This is not a
 * hosted ledger or an adversarial filesystem sandbox. Every recovery write
 * rechecks identity, then uses a no-overwrite link; contested bytes are retained. */
export class FolderApplyJournal {
  constructor(private directory: string, private hooks: FolderApplyHooks = {}) {}
  private operationDirectory(binding: FolderApplyBinding, operationId: string) {
    id.parse(binding.runId); z.string().uuid().parse(operationId);
    return path.join(this.directory, "folder-apply", binding.runId, operationId);
  }
  private async boundary(point: FolderApplyBoundary, loaded: Loaded, index?: number) { await this.hooks.boundary?.(point, { operationId: loaded.job.operationId, ...(index === undefined ? {} : { path: loaded.job.paths[index].path }) }); }
  private async assertRoots(loaded: Loaded) {
    await rootAt(loaded.job.binding.root); await rootAt(loaded.backup); const source = await lstat(loaded.job.binding.root), backup = await lstat(loaded.backup);
    if (String(source.dev) !== loaded.job.rootDev || String(source.ino) !== loaded.job.rootIno || String(backup.dev) !== loaded.job.backupDev || String(backup.ino) !== loaded.job.backupIno) throw Error("Original or backup directory identity changed. No recovery writes are allowed.");
  }
  private async append(loaded: Loaded, stage: Receipt["stage"], index?: number, extra: Partial<Pick<Receipt, "restore" | "reason">> = {}) {
    const receipt = receiptSchema.parse({ version: 1, revision: loaded.revision + 1, jobDigest: loaded.jobDigest, previousDigest: loaded.digest, at: new Date().toISOString(), stage, ...(index === undefined ? {} : { index }), ...extra });
    await atomicJson(loaded.directory, `${String(receipt.revision).padStart(6, "0")}.json`, receipt);
    loaded.revision = receipt.revision; loaded.digest = jsonHash(receipt); loaded.receipts.push(receipt);
  }
  private async load(binding: FolderApplyBinding, operationId: string): Promise<Loaded> {
    const directory = this.operationDirectory(binding, operationId); await rootAt(directory);
    const job = jobSchema.parse(JSON.parse(await readFile(path.join(directory, "intent.json"), "utf8")));
    if (job.operationId !== operationId || JSON.stringify(job.binding) !== JSON.stringify(bindingSchema.parse(binding))) throw Error("Folder apply identity changed. Use the original run, snapshot, candidate and root.");
    const jobDigest = jsonHash(job), loaded: Loaded = { job, jobDigest, directory, backup: path.join(binding.root, `.automatecli-backup-${operationId}`), revision: 0, digest: jobDigest, receipts: [] };
    const names = (await readdir(directory)).filter(name => /^\d{6}\.json$/.test(name)).sort();
    if (names.length > 60000) throw Error("Folder recovery receipt limit exceeded.");
    for (const name of names) {
      const record = receiptSchema.parse(JSON.parse(await readFile(path.join(directory, name), "utf8")));
      if (record.revision !== loaded.revision + 1 || name !== `${String(record.revision).padStart(6, "0")}.json` || record.jobDigest !== jobDigest || record.previousDigest !== loaded.digest || (record.index !== undefined && record.index >= job.paths.length)) throw Error("Folder recovery receipt chain is invalid. Preserve the journal and backups for manual reconciliation.");
      loaded.revision = record.revision; loaded.digest = jsonHash(record); loaded.receipts.push(record);
    }
    await this.assertRoots(loaded); return loaded;
  }
  private async prepare(binding: FolderApplyBinding, changes: FolderApplyChange[]): Promise<Loaded> {
    binding = bindingSchema.parse(binding); const root = await rootAt(binding.root), rootInfo = await lstat(root);
    const operationId = randomUUID(), directory = this.operationDirectory(binding, operationId), backup = path.join(root, `.automatecli-backup-${operationId}`);
    let job: Job, jobDigest: string;
    try {
      await mkdir(directory, { recursive: true }); await rootAt(directory); await mkdir(backup); const backupInfo = await lstat(backup);
      const paths: Job["paths"] = [];
      for (const [index, change] of changes.entries()) {
        relative.parse(change.path);
        let before: Identity | null = null, after: Identity | null = null;
        if (change.original) {
          const original = await readBounded(root, change.path);
          if (original.identity.sha256 !== change.original.sha256 || (process.platform !== "win32" && original.identity.mode !== change.original.mode)) throw Error(`Original changed since import: ${change.path}`);
          before = original.identity; await writeDurable(backup, change.path, original.bytes, before.mode);
          if (!sameContent((await readBounded(backup, change.path)).identity, before)) throw Error("Original backup verification failed.");
        } else if (await exists(root, change.path)) throw Error(`New path is occupied: ${change.path}`);
        if (change.action === "write") {
          if (!change.bytes) throw Error("Missing staged candidate bytes.");
          await writeDurable(backup, `.candidates/${index}`, change.bytes, change.mode);
          after = (await readBounded(backup, `.candidates/${index}`)).identity;
        }
        paths.push({ path: change.path, action: change.action, before, after });
      }
      job = jobSchema.parse({ version: 1, operationId, binding, rootDev: String(rootInfo.dev), rootIno: String(rootInfo.ino), backupDev: String(backupInfo.dev), backupIno: String(backupInfo.ino), createdAt: new Date().toISOString(), paths });
      await atomicJson(directory, "intent.json", job); jobDigest = jsonHash(job);
    } catch (error) {
      // Nothing in the source folder has been touched before the intent exists. Do not leave a backup folder in the
      // user's directory or an unreadable operation that would block every later apply.
      if (!await lstat(path.join(directory, "intent.json")).then(() => true, () => false)) {
        await rm(backup, { recursive: true, force: true }).catch(() => {}); await rm(directory, { recursive: true, force: true }).catch(() => {});
      }
      throw error;
    }
    const loaded: Loaded = { job, jobDigest, revision: 0, digest: jobDigest, receipts: [], directory, backup };
    await this.boundary("prepared", loaded); return loaded;
  }
  private async paths(loaded: Loaded): Promise<FolderRecoveryPath[]> {
    const result: FolderRecoveryPath[] = [];
    for (const [index, item] of loaded.job.paths.entries()) {
      const states = loaded.receipts.filter(receipt => receipt.index === index), restored = states.findLast(receipt => receipt.restore)?.restore;
      let current: FolderRecoveryPath["current"] = "conflict", backupVerified = !item.before, reason: string | undefined;
      try {
        if (item.before) backupVerified = sameContent((await readBounded(loaded.backup, item.path)).identity, item.before);
        const claimedOriginal = item.before ? await exists(loaded.backup, `.claims/${index}`) : null;
        const claimedOriginalChanged = claimedOriginal && !sameFile((await readBounded(loaded.backup, `.claims/${index}`)).identity, item.before!);
        const info = await exists(loaded.job.binding.root, item.path);
        if (!info) current = "missing";
        else {
          const actual = (await readBounded(loaded.job.binding.root, item.path, true)).identity;
          current = restored && sameFile(actual, restored) ? "restored" : item.before && sameFile(actual, item.before) ? "original" : item.after && sameFile(actual, item.after) ? "candidate" : "conflict";
        }
        if (!backupVerified) reason = "Original backup checksum or mode no longer matches.";
        else if (claimedOriginalChanged) reason = "The claimed original has intervening edits or a changed file identity. Its latest bytes remain in the backup claims directory; automatic recovery will not replace them with the older backup.";
        else if (current === "conflict") reason = "Source has intervening edits or a changed file identity. Its contents will not be overwritten.";
        else if (current === "missing" && item.after && states.some(receipt => receipt.stage === "install-intent")) {
          const claim = await exists(loaded.backup, `.recovery-claims/${index}`);
          if (!claim || !sameFile((await readBounded(loaded.backup, `.recovery-claims/${index}`, true)).identity, item.after)) reason = "Installation began, but the candidate is now missing and no verified recovery claim explains its removal. It may have been removed by you. Preserve the verified backup for manual recovery; automatic recovery will not reverse that possible edit.";
        }
      } catch (error) { reason = (error as Error).message; current = "conflict"; }
      result.push({ path: item.path, action: item.action, current, backupVerified, canRestore: backupVerified && current !== "conflict" && !reason, ...(reason ? { reason } : {}) });
    }
    return result;
  }
  private async summarize(loaded: Loaded): Promise<FolderRecoverySummary> {
    const paths = await this.paths(loaded), conflicts = paths.filter(item => item.reason).map(item => ({ path: item.path, reason: item.reason! }));
    const applied = paths.filter((item, index) => item.current === "candidate" || item.current === "missing" && loaded.job.paths[index].action === "delete" && loaded.receipts.some(receipt => receipt.index === index && ["claimed", "install-intent", "applied"].includes(receipt.stage))).map(item => item.path);
    const restored = paths.filter(item => item.current === "restored" || item.current === "original" || item.current === "missing" && item.action === "write" && !loaded.job.paths.find(plan => plan.path === item.path)!.before).map(item => item.path);
    const last = loaded.receipts.at(-1)?.stage;
    return { operationId: loaded.job.operationId, revision: loaded.revision, digest: loaded.digest, ...loaded.job.binding, status: conflicts.length ? "conflict" : last === "restore-complete" ? "restored" : last === "apply-complete" ? "applied" : "pending",
      backupDirectory: loaded.backup, paths, applied, restored, conflicts };
  }
  async discover(binding: FolderApplyBinding): Promise<FolderRecoverySummary[]> {
    const parent = path.join(this.directory, "folder-apply", id.parse(binding.runId));
    const names = await readdir(parent).catch(error => { if (error.code === "ENOENT") return []; throw error; });
    if (names.length > 1000) throw Error("Too many folder apply operations; preserve history before applying again.");
    const result: FolderRecoverySummary[] = [];
    for (const name of names.filter(name => z.string().uuid().safeParse(name).success)) {
      // An operation with no intent never reached the source folder (its preparation stopped first), so it has nothing to recover and must not block a new apply.
      if (!await lstat(path.join(parent, name, "intent.json")).then(() => true, error => { if (error.code === "ENOENT") return false; throw error; })) continue;
      try { result.push(await this.summarize(await this.load(binding, name))); }
      catch (error) { result.push({ operationId: name, revision: 0, digest: "", runId: binding.runId, projectId: binding.projectId, snapshotId: binding.snapshotId, candidateSha: binding.candidateSha, status: "invalid", backupDirectory: path.join(binding.root, `.automatecli-backup-${name}`), paths: [], applied: [], restored: [], conflicts: [{ path: "Recovery journal", reason: (error as Error).message }] }); }
    }
    return result;
  }
  async apply(binding: FolderApplyBinding, changes: FolderApplyChange[]): Promise<FolderRecoverySummary> {
    const loaded = await this.prepare(binding, changes);
    for (const [index, item] of loaded.job.paths.entries()) {
      try {
        await this.assertRoots(loaded); await parents(binding.root, item.path, true);
        const current = await exists(binding.root, item.path);
        if (item.before ? !current || !sameFile((await readBounded(binding.root, item.path)).identity, item.before) : Boolean(current)) throw Error("Original file changed before apply. No further paths were changed.");
        await this.append(loaded, "claim-intent", index); await this.boundary("claim-intent", loaded, index);
        if (item.before) {
          await parents(loaded.backup, `.claims/${index}`, true); await rename(path.join(binding.root, item.path), path.join(loaded.backup, `.claims/${index}`));
          await this.boundary("original-claimed", loaded, index);
          if (!sameFile((await readBounded(loaded.backup, `.claims/${index}`)).identity, item.before)) throw Error("The claimed original changed during apply. Its latest bytes remain in the backup claims directory.");
        }
        await this.append(loaded, "claimed", index); await this.append(loaded, "install-intent", index); await this.boundary("install-intent", loaded, index);
        await this.assertRoots(loaded); await parents(binding.root, item.path);
        if (item.after) {
          if (!sameFile((await readBounded(loaded.backup, `.candidates/${index}`)).identity, item.after)) throw Error("Staged candidate identity changed.");
          await link(path.join(loaded.backup, `.candidates/${index}`), path.join(binding.root, item.path)); await this.boundary("candidate-installed", loaded, index);
          await unlink(path.join(loaded.backup, `.candidates/${index}`));
        }
        await this.append(loaded, "applied", index); await this.boundary("path-applied", loaded, index);
      } catch (error) { await this.append(loaded, "conflict", index, { reason: (error as Error).message }); return this.summarize(loaded); }
    }
    await this.append(loaded, "apply-complete"); await this.boundary("apply-complete", loaded); return this.summarize(loaded);
  }
  async recover(binding: FolderApplyBinding, request: FolderRecoveryRequest): Promise<FolderRecoverySummary> {
    const loaded = await this.load(binding, request.operationId);
    if (request.expectedRevision !== loaded.revision || request.expectedDigest !== loaded.digest || request.candidateSha !== binding.candidateSha || request.snapshotId !== binding.snapshotId) throw Error("Folder recovery approval is stale. Reload the exact operation and review its current paths.");
    const observations = await this.paths(loaded);
    for (const [index, item] of loaded.job.paths.entries()) {
      const observation = observations[index];
      if (!observation.canRestore) continue;
      try {
        await this.assertRoots(loaded); await parents(binding.root, item.path, true);
        const existingRestore = loaded.receipts.filter(receipt => receipt.index === index).findLast(receipt => receipt.restore)?.restore;
        const actual = await exists(binding.root, item.path);
        if (!actual && observation.current !== "missing") throw Error("Source was removed after recovery preview. Its deletion will not be reversed.");
        if (actual) {
          const identity = (await readBounded(binding.root, item.path, true)).identity;
          if (existingRestore && sameFile(identity, existingRestore) || item.before && sameFile(identity, item.before)) { if (!loaded.receipts.some(receipt => receipt.index === index && receipt.stage === "restored")) await this.append(loaded, "restored", index); continue; }
          if (!item.after || !sameFile(identity, item.after)) throw Error("Source changed after recovery preview. Its bytes will not be overwritten.");
        }
        const restoreName = `.restore/${index}`, claimName = `.recovery-claims/${index}`;
        let restore = existingRestore;
        if (item.before && !restore) {
          const original = await readBounded(loaded.backup, item.path); if (!sameContent(original.identity, item.before)) throw Error("Original backup checksum changed.");
          if (!await exists(loaded.backup, restoreName)) await writeDurable(loaded.backup, restoreName, original.bytes, item.before.mode);
          restore = (await readBounded(loaded.backup, restoreName)).identity;
          if (!sameContent(restore, item.before)) throw Error("Retained restore staging differs from the verified original backup.");
        }
        await this.append(loaded, "restore-intent", index, restore ? { restore } : {}); await this.boundary("restore-intent", loaded, index);
        if (actual) {
          await parents(loaded.backup, claimName, true);
          if (await exists(loaded.backup, claimName)) throw Error("A prior recovery claim already exists; preserve it for reconciliation.");
          await rename(path.join(binding.root, item.path), path.join(loaded.backup, claimName)); await this.boundary("candidate-claimed", loaded, index);
          if (!sameFile((await readBounded(loaded.backup, claimName, true)).identity, item.after!)) {
            await link(path.join(loaded.backup, claimName), path.join(binding.root, item.path)).catch(() => {});
            throw Error("A concurrent user edit was claimed during recovery. It is preserved in place or in the recovery claims directory; no backup overwrote it.");
          }
        }
        await this.append(loaded, "candidate-claimed", index, restore ? { restore } : {});
        await this.assertRoots(loaded); await parents(binding.root, item.path);
        if (restore) {
          if (!sameFile((await readBounded(loaded.backup, restoreName, true)).identity, restore)) throw Error("Restore staging identity changed.");
          await link(path.join(loaded.backup, restoreName), path.join(binding.root, item.path)); await this.boundary("original-restored", loaded, index);
          await unlink(path.join(loaded.backup, restoreName));
        }
        await this.append(loaded, "restored", index, restore ? { restore } : {}); await this.boundary("path-restored", loaded, index);
      } catch (error) { await this.append(loaded, "conflict", index, { reason: (error as Error).message }); }
    }
    const current = await this.paths(loaded);
    if (current.every(item => item.canRestore && ["original", "restored", "missing"].includes(item.current))) { await this.append(loaded, "restore-complete"); await this.boundary("restore-complete", loaded); }
    return this.summarize(loaded);
  }
}
