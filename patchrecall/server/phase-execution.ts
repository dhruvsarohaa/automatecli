import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, readlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { redact } from "./process";
import type { ImplementationPhase, Run } from "./types";
import type { PhasePatchContext } from "./engines/phase-patch";

export class PhaseDeadlineError extends Error {
  constructor(public budgetMs: number) {
    super(`Phase deadline exceeded after ${budgetMs / 1000} seconds. Evidence and completed work were retained. Slow models can need longer: raise "Timeout (seconds)" in Engines → Advanced settings, or choose a faster model.`);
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
};

export async function saveReceipt(folder: string, receipt: ExecutionReceipt) {
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await writeFile(path.join(folder, "receipt.json"), JSON.stringify(receipt, null, 2), { mode: 0o600 });
}

export async function savePhaseSnapshot(folder: string, context: PhasePatchContext) {
  const files = [...context.snapshots.values()].map(file => ({ path: file.path, baseHash: file.baseHash, mode: file.mode, contentBase64: file.bytes?.toString("base64") }));
  await writeFile(path.join(folder, "source-snapshot.json"), JSON.stringify({ files }, null, 2), { mode: 0o600 });
}

/** Hash the complete candidate identity, including index and untracked content.
 * Store only its digest; never put raw repository diffs into checkpoint state. */
export async function candidateIdentity(worktree: string, git: (args: string[]) => Promise<string>) {
  const hash = createHash("sha256");
  for (const args of [["rev-parse", "HEAD"], ["ls-files", "--stage", "-z"]]) hash.update(await git(args)).update("\0");
  const changed = await git(["diff", "--name-only", "-z", "HEAD", "--", "."]);
  const untracked = await git(["ls-files", "--others", "--exclude-standard", "-z"]);
  const files = [...new Set((changed + "\0" + untracked).split("\0").filter(Boolean))].sort();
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
    else if (stat.isFile()) for await (const chunk of createReadStream(target)) hash.update(chunk);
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
