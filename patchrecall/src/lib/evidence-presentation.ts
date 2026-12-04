import type { Run } from "../../server/types";
import { verifyVerdictLabels } from "../../server/status";
import { recordedVerifyVerdict } from "../../server/verification";
export { candidateVerified } from "../../server/verification";

/** History shows an outcome; the original reason belongs beside the task. */
export function historyStatusLabel(run: Partial<Run>): string {
  if (run.status === "completed" && run.kind === "ask") return "Answered";
  if (run.kind === "verify" && run.verify?.verdict && ["completed", "blocked", "failed"].includes(run.status || "")) return verifyVerdictLabels[recordedVerifyVerdict(run)!.status];
  if (["completed", "awaiting_memory"].includes(run.status || "") && run.reviewError) return "Unreviewed";
  return ({ running: "In progress", awaiting_fix: "Review needs attention", awaiting_memory: "Finished", completed: "Finished", blocked: "Blocked", failed: "Failed", cancelled: "Stopped" } as Record<string, string>)[run.status || ""] || run.status || "Pending";
}

export function historyReason(run?: Partial<Run> | null): string {
  // A verify run states why in its verdict; the raw error behind a blocked verdict repeats it with stack-level detail.
  if (run?.kind === "verify" && run.verify?.verdict && ["completed", "blocked", "failed"].includes(run.status || "")) return recordedVerifyVerdict(run)!.reasons[0] || "";
  return [...new Set([run?.error, run?.reviewError].filter((reason): reason is string => Boolean(reason)))].join("\n");
}

export type CheckIdentity = { state: "match" | "different" | "missing" | "recorded"; sha?: string; text: string };
/**
 * Which commit a recorded check belongs to. Given the commit the check is supposed to cover, a check that ran on another commit
 * (or that recorded none) is called out, so a pass on the wrong commit is never read as evidence for this candidate.
 */
export function checkIdentity(check: { commitSha?: string }, expected?: string): CheckIdentity {
  const short = (sha: string) => sha.slice(0, 12);
  if (!check.commitSha) return { state: "missing", text: "No commit recorded" };
  if (!expected) return { state: "recorded", sha: check.commitSha, text: short(check.commitSha) };
  if (check.commitSha === expected) return { state: "match", sha: check.commitSha, text: short(check.commitSha) };
  return { state: "different", sha: check.commitSha, text: `${short(check.commitSha)}, not ${short(expected)}` };
}
