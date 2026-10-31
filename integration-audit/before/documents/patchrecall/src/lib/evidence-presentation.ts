import type { Run } from "../../server/types";
import { checkPassed } from "../../server/diagnostics";

/** Evidence belongs to a candidate only when checks and review name that same commit. */
export function candidateVerified(run?: (Partial<Run> & { kind?: "ask" | "change" }) | null): boolean {
  return Boolean(run && run.kind !== "ask" && run.candidateSha && run.reviewedSha === run.candidateSha
    && !run.reviewError && run.phases?.some(phase => phase.id === "review" && phase.status === "done")
    && run.checks?.length && run.checks.every(check => checkPassed(check) && check.commitSha === run.candidateSha)
    && run.findings?.length === 0);
}

/** History shows an outcome; the original reason belongs beside the task. */
export function historyStatusLabel(run: Partial<Run> & { kind?: "ask" | "change" }): string {
  if (run.status === "completed" && run.kind === "ask") return "Answered";
  if (["completed", "awaiting_memory"].includes(run.status || "") && run.reviewError) return "Unreviewed";
  return ({ running: "In progress", awaiting_fix: "Review needs attention", awaiting_memory: "Finished", completed: "Finished", blocked: "Blocked", failed: "Failed", cancelled: "Stopped" } as Record<string, string>)[run.status || ""] || run.status || "Pending";
}
