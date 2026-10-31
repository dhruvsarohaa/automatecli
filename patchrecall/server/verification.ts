import type { Run } from "./types";
import { checkPassed } from "./diagnostics";

/** Checks and completed review must belong to the same candidate commit. */
export function candidateVerified(run?: Partial<Run> | null): boolean {
  return Boolean(run && run.kind !== "ask" && run.candidateSha && run.reviewedSha === run.candidateSha
    && !run.reviewError && run.phases?.some(phase => phase.id === "review" && phase.status === "done")
    && run.checks?.length && run.checks.every(check => checkPassed(check) && check.commitSha === run.candidateSha)
    && run.findings?.length === 0);
}
