import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, readlink, open, rename, unlink } from "node:fs/promises";
import path from "node:path";
import { redact } from "./process";
import type { ImplementationPhase, Run } from "./types";
import type { PhasePatchContext } from "./engines/phase-patch";
import { timeoutSettingLocation } from "./ui-routes";

export class PhaseDeadlineError extends Error {
  constructor(public budgetMs: number) {
    super(`Phase deadline exceeded after ${budgetMs / 1000} seconds. Evidence and completed work were retained. Slow models can need longer: raise ${timeoutSettingLocation}, or choose a faster model.`);
    this.name = "PhaseDeadlineError";
  }
}

/** One scope spans preparation, generation, correction and application. Only
 * read-only/model operations race cancellation; patch rollback must finish. */
export function phaseScope(parent: AbortSignal, budgetMs: number) {
  const controller = new AbortController();
  const stop = () => controller.abort(parent.reason);
  if (parent.aborted) stop(); else parent.addEventListener("abort", stop, { once: true });
  const timer = setTimeout(() => controller.abort(new PhaseDeadlineError(budgetMs)), budgetMs);
  const signal = controller.signal;
  return {
    signal,
    async wait<T>(operation: () => Promise<T>): Promise<T> {
      signal.throwIfAborted();
      let onAbort: () => void;
      const cancelled = new Promise<never>((_, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener("abort", onAbort, { once: true });
      });
      try { return await Promise.race([Promise.resolve().then(() => { signal.throwIfAborted(); return operation(); }), cancelled]); }
      finally { signal.removeEventListener("abort", onAbort!); }
    },
    close() { clearTimeout(timer); parent.removeEventListener("abort", stop); },
  };
}

export function phaseBudgetMs(run: Run, phase: ImplementationPhase) {
  const seconds = run.settings.phaseTimeoutSeconds?.[phase.id || ""] ?? run.settings.phaseTimeoutSeconds?.[String(phase.number)] ?? run.settings.timeoutSeconds;
  if (!Number.isFinite(seconds) || seconds < 1 || seconds > 1800) throw new Error("Phase deadline must be between 1 and 1800 seconds.");
  return seconds * 1000;
}

export type ExecutionReceipt = {
  id: string; phase: number; attempt: number; startedAt: string; deadlineAt: string; budgetMs: number;
  status: "running" | "succeeded" | "failed" | "cancelled" | "timed-out";
  stage: string; finishedAt?: string; elapsedMs?: number; reason?: string;
  snapshot?: string; outputs: string[]; captureError?: string; resumeBlocked?: string;
  admissionSha256?: string; beforeIdentity?: string; afterIdentity?: string;
};

async function atomicPrivateJson(file: string, value: unknown) {
  const temporary = `${file}.${randomUUID()}.tmp`, handle = await open(temporary, "wx", 0o600);
  try {
    try { await handle.writeFile(JSON.stringify(value, null, 2)); await handle.sync(); } finally { await handle.close(); }
    await rename(temporary, file);
  } finally { await unlink(temporary).catch(() => {}); }
}
export async function saveReceipt(folder: string, receipt: ExecutionReceipt) {
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await atomicPrivateJson(path.join(folder, "receipt.json"), receipt);
}

export async function savePhaseSnapshot(folder: string, context: PhasePatchContext) {
  const files = [...context.snapshots.values()].map(file => ({ path: file.path, baseHash: file.baseHash, mode: file.mode, contentBase64: file.bytes?.toString("base64") }));
  await atomicPrivateJson(path.join(folder, "source-snapshot.json"), { files });
}

export const RECOVERY_IDENTITY_LIMITS = { files: 50_000, fileBytes: 64 * 1024 * 1024, totalBytes: 256 * 1024 * 1024 };

/** Hash actual tracked bytes even when Git's stat cache or index flags hide edits.
 * Reads are streamed and bounded. Symlinks contribute their targets, never target
 * contents; submodules require their own qualification and cannot be resumed.
 * Store only the digest; never put raw repository contents into checkpoint state. */
export async function candidateIdentity(worktree: string, git: (args: string[]) => Promise<string>) {
  const hash = createHash("sha256");
  const head = await git(["rev-parse", "HEAD"]), index = await git(["ls-files", "--stage", "-z"]);
  hash.update(head).update("\0").update(index).update("\0");
  const tracked = index.split("\0").filter(Boolean).map(entry => {
    const match = entry.match(/^([0-7]{6}) [a-f0-9]{40,64} [0-3]\t([\s\S]+)$/);
    if (!match) throw new Error("Checkpoint cannot parse the tracked index identity.");
    if (match[1] === "160000") throw new Error("Checkpoint recovery does not support submodule source. Preserve its worktree and start a qualified run.");
    return match[2];
  });
  const changed = await git(["diff", "--name-only", "-z", "HEAD", "--", "."]);
  const untracked = await git(["ls-files", "--others", "--exclude-standard", "-z"]);
  const files = [...new Set([...tracked, ...(changed + "\0" + untracked).split("\0").filter(Boolean)])].sort();
  if (files.length > RECOVERY_IDENTITY_LIMITS.files) throw new Error("Checkpoint source exceeds the 50,000-file recovery limit. Split the repository before starting a resumable run.");
  let totalBytes = 0;
  for (const file of files) {
    const target = path.resolve(worktree, file), relative = path.relative(worktree, target);
    if (relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) throw new Error("Checkpoint path leaves candidate.");
    let parent = path.dirname(target);
    while (parent !== path.resolve(worktree)) {
      if ((await lstat(parent)).isSymbolicLink()) throw new Error("Checkpoint cannot follow a directory symlink.");
      parent = path.dirname(parent);
    }
    const stat = await lstat(target).catch(error => { if (error.code === "ENOENT") return null; throw error; });
    if (!stat) { hash.update(file).update("\0deleted\0"); continue; }
    hash.update(file).update(String(stat.mode)).update("\0");
    if (stat.isSymbolicLink()) hash.update(await readlink(target));
    else if (stat.isFile()) {
      if (stat.size > RECOVERY_IDENTITY_LIMITS.fileBytes || totalBytes + stat.size > RECOVERY_IDENTITY_LIMITS.totalBytes) throw new Error("Checkpoint source exceeds the recovery byte budget (64 MiB per file, 256 MiB total). Split the repository before starting a resumable run.");
      let readBytes = 0;
      for await (const chunk of createReadStream(target)) {
        readBytes += chunk.length; totalBytes += chunk.length;
        if (readBytes > RECOVERY_IDENTITY_LIMITS.fileBytes || totalBytes > RECOVERY_IDENTITY_LIMITS.totalBytes) throw new Error("Checkpoint source grew beyond its recovery byte budget during capture.");
        hash.update(chunk);
      }
      const after = await lstat(target);
      if (!after.isFile() || stat.dev !== after.dev || stat.ino !== after.ino || stat.size !== after.size || readBytes !== stat.size || stat.mtimeMs !== after.mtimeMs || stat.ctimeMs !== after.ctimeMs) throw new Error("Source changed during checkpoint capture. No recovery identity was accepted.");
    }
    else throw new Error("Checkpoint contains an unsupported untracked entry.");
    hash.update("\0");
  }
  return hash.digest("hex");
}

export function beginReceipt(run: Run, phase: ImplementationPhase, budgetMs: number): ExecutionReceipt {
  const now = Date.now();
  return { id: randomUUID(), phase: phase.number, attempt: run.attempt, startedAt: new Date(now).toISOString(), deadlineAt: new Date(now + budgetMs).toISOString(), budgetMs, status: "running", stage: "context", outputs: [] };
}

export function finishReceipt(receipt: ExecutionReceipt, error?: unknown, signal?: AbortSignal) {
  const reason = signal?.aborted ? signal.reason : error;
  receipt.status = reason ? reason instanceof PhaseDeadlineError ? "timed-out" : signal?.aborted ? "cancelled" : "failed" : "succeeded";
  if (reason) receipt.reason = redact(reason instanceof Error ? reason.message : String(reason));
  receipt.finishedAt = new Date().toISOString();
  receipt.elapsedMs = Date.now() - Date.parse(receipt.startedAt);
}
