import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, realpath, rename, unlink } from "node:fs/promises";
import { readFileSync, unlinkSync } from "node:fs";
import path from "node:path";

/**
 * Replacing a file that another process briefly holds open (a virus scanner, a backup tool, an editor) fails with EPERM, EBUSY or
 * EACCES on Windows even though the very next attempt succeeds. A save that gives up on the first of these loses a write the
 * user was told succeeded, so the replace is retried for about a second. Any other error is raised at once.
 */
export async function renameWithRetry(from: string, to: string, replace: typeof rename = rename, attempts = 8, delayMs = 40) {
  for (let attempt = 1; ; attempt++) {
    try { return await replace(from, to); }
    catch (error) {
      if (attempt >= attempts || !["EPERM", "EBUSY", "EACCES"].includes((error as NodeJS.ErrnoException).code || "")) throw error;
      await new Promise(resolve => setTimeout(resolve, delayMs * attempt));
    }
  }
}

type LockInfo = { pid: number; token: string; createdAt: number };
function alive(pid: number) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
}
function parse(raw: string): LockInfo {
  const value = JSON.parse(raw);
  if (!value || !Number.isSafeInteger(value.pid) || value.pid <= 0 || typeof value.createdAt !== "number" || (value.token !== undefined && typeof value.token !== "string")) throw Error("Invalid lock owner record");
  return value;
}
async function removeOwned(file: string, info: LockInfo) {
  try { if (parse(await readFile(file, "utf8")).token === info.token) await unlink(file); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
}
async function create(file: string): Promise<LockInfo> {
  const handle = await open(file, "wx", 0o600), info = { pid: process.pid, token: randomUUID(), createdAt: Date.now() };
  try { await handle.writeFile(JSON.stringify(info), "utf8"); await handle.sync(); }
  catch (error) { await handle.close(); await unlink(file).catch(() => {}); throw error; }
  await handle.close(); return info;
}

/** A live PID is never reclaimed because of its age. Malformed ownership is
 * preserved: treating a half-written record as a dead owner creates two writers. */
export async function claimFileLock(file: string, timeoutMs = 5000, waitForLive = true): Promise<() => Promise<void>> {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    try { const info = await create(file); return () => removeOwned(file, info); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    let raw: string, info: LockInfo;
    try { raw = await readFile(file, "utf8"); info = parse(raw); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      if (Date.now() < deadline && waitForLive) { await new Promise(resolve => setTimeout(resolve, 25)); continue; }
      throw Error(`Store lock ${file} has an unreadable owner. Its contents were preserved; verify no app is using this directory before recovering the lock.`);
    }
    if (!alive(info.pid)) {
      const recovery = `${file}.reclaim`;
      let recoveryInfo: LockInfo;
      try { recoveryInfo = await create(recovery); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        throw Error(`Store lock recovery is already active at ${recovery}. Retry after the owner exits; preserve the lock if recovery was interrupted.`);
      }
      try {
        // Re-read under the recovery mutex so a contender cannot remove a new owner.
        if (await readFile(file, "utf8").catch(error => { if (error.code === "ENOENT") return ""; throw error; }) === raw) {
          await unlink(file);
          const replacement = await create(file);
          return () => removeOwned(file, replacement);
        }
      } finally { await removeOwned(recovery, recoveryInfo); }
      continue;
    }
    if (!waitForLive || Date.now() >= deadline) throw Error(`A live AutomateCLI writer (PID ${info.pid}) owns ${file}. Close that app before opening this store in another process.`);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

type OwnerLifecycle = { beforeRelease?: () => Promise<void>; onWaitingForRelease?: () => void };
type Owner = { instances: Set<object>; release: () => Promise<void>; file: string; token: string; closing?: Promise<void>; lifecycle: OwnerLifecycle };
const owners = new Map<string, Owner>();
const acquiring = new Map<string, Promise<Owner>>();
process.once("exit", () => {
  for (const owner of owners.values()) try { if (parse(readFileSync(owner.file, "utf8")).token === owner.token) unlinkSync(owner.file); } catch { /* A dead owner is safely reclaimed on the next start. */ }
});
export async function claimStoreOwner(directory: string, instance: object, lifecycle: OwnerLifecycle = {}): Promise<() => Promise<void>> {
  await mkdir(directory, { recursive: true });
  const resolved = await realpath(directory), key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
  let owner: Owner;
  while (true) {
    const current = owners.get(key);
    if (current?.closing) {
      current.lifecycle.onWaitingForRelease?.();
      await current.closing;
      continue;
    }
    if (current) { owner = current; owner.instances.add(instance); break; }
    let pending = acquiring.get(key);
    if (!pending) {
      pending = (async () => {
        const file = path.join(resolved, ".store.owner"), release = await claimFileLock(file, 500, false);
        try {
          const result = { file, release, token: parse(await readFile(file, "utf8")).token, instances: new Set<object>(), lifecycle };
          owners.set(key, result); return result;
        } catch (error) { await release(); throw error; }
      })();
      acquiring.set(key, pending);
    }
    try { await pending; } finally { if (acquiring.get(key) === pending) acquiring.delete(key); }
  }
  let released = false;
  return async () => {
    if (released) return;
    released = true; owner.instances.delete(instance);
    if (!owner.instances.size) {
      // Keep the old owner visible as closing until its file is released. A new
      // instance must wait and acquire a new token rather than borrow this one.
      owner.closing = (async () => {
        try { await owner.lifecycle.beforeRelease?.(); await owner.release(); }
        finally { if (owners.get(key) === owner) owners.delete(key); }
      })();
      await owner.closing;
    }
  };
}
