import type { Run } from "../../server/types";
/** Complete, explicitly synthetic evidence for presentation tests. */
export function eligibleCandidate(): Partial<Run> {
  const command = { command: "npm", args: ["test"] }, candidateSha = "a".repeat(40), baseSha = "b".repeat(40);
  const check = { command, code: 0, output: "", at: "2026-11-16T00:00:00Z", commitSha: candidateSha };
  return { candidateSha, baseSha, reviewedSha: candidateSha, checks: [check], baseline: { startedAt: "", checks: [{ ...check, commitSha: baseSha }], plan: [command] },
    phases: [{ id: "review", status: "done", detail: "Synthetic review" }], findings: [], integrity: { baseSha, candidateSha, flags: [] } };
}
