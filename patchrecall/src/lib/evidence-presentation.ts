import type { Run } from "../../server/types";
export { candidateVerified } from "../../server/verification";

/** History shows an outcome; the original reason belongs beside the task. */
export function historyStatusLabel(run: Partial<Run>): string {
  if (run.status === "completed" && run.kind === "ask") return "Answered";
  if (run.kind === "verify" && run.verify?.verdict) return { verified: "Verified", needs_attention: "Verify: needs attention", blocked: "Verify: blocked" }[run.verify.verdict.status];
  if (["completed", "awaiting_memory"].includes(run.status || "") && run.reviewError) return "Unreviewed";
  return ({ running: "In progress", awaiting_fix: "Review needs attention", awaiting_memory: "Finished", completed: "Finished", blocked: "Blocked", failed: "Failed", cancelled: "Stopped" } as Record<string, string>)[run.status || ""] || run.status || "Pending";
}

export function historyReason(run?: Partial<Run> | null): string {
  return [...new Set([run?.error, run?.reviewError].filter((reason): reason is string => Boolean(reason)))].join("\n");
}
