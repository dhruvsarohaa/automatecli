import type { CheckResult, Run, VerifyVerdict } from "./types";
import { checkPassed } from "./diagnostics";
import { describeCommand, onlyWeakChecks, weakChecks } from "./check-strength";

/** Checks and completed review must belong to the same candidate commit. */
export function candidateVerified(run?: Partial<Run> | null): boolean {
  return Boolean(run && run.kind !== "ask" && run.candidateSha && run.reviewedSha === run.candidateSha
    && !run.reviewError && run.phases?.some(phase => phase.id === "review" && phase.status === "done")
    && run.checks?.length && run.checks.every(check => checkPassed(check) && check.commitSha === run.candidateSha)
    // A pass needs at least one check that could have failed: `git status` or `echo ok` exits 0 whatever the code does.
    && !onlyWeakChecks(run.checks.map(check => check.command))
    && run.findings?.length === 0);
}

const short = (sha = "") => sha.slice(0, 8);
const checkName = (check: CheckResult, index: number) => {
  const command = [check.command.command, ...check.command.args].join(" ");
  return `Check ${index + 1} (${command.length > 80 ? command.slice(0, 77) + "..." : command})`;
};

/**
 * Judges a verify run from recorded evidence alone. `blocked` means the evidence is incomplete or the patch regressed
 * a check, `needs_attention` means a person must look, and `verified` repeats the conditions of candidateVerified
 * plus a complete check ledger and no test-integrity flags. `failure` is the error that ended the run, if any.
 */
export function verifyVerdict(run: Partial<Run>, failure?: string): VerifyVerdict {
  const blocked: string[] = [], attention: string[] = [], notes: string[] = [];
  const baseline = run.baseline?.checks ?? [], candidate = run.checks ?? [], planned = run.baseline?.plan.length ?? 0;
  let baselineComplete = true;
  for (const [stage, checks] of [["baseline", baseline], ["candidate", candidate]] as const) {
    const errored = checks.map((check, index) => ({ check, index })).filter(item => item.check.error);
    for (const { check, index } of errored) blocked.push(`${checkName(check, index)} could not complete at the ${stage}: ${check.error}`);
    if (!errored.length && checks.length < planned && (stage === "baseline" || baselineComplete)) blocked.push(`${stage === "baseline" ? "Baseline" : "Candidate"} checks did not finish (${checks.length} of ${planned}).`);
    if (stage === "baseline") baselineComplete = !errored.length && checks.length >= planned;
  }
  candidate.forEach((check, index) => {
    if (check.error) return;
    const before = baseline[index];
    if (checkPassed(check)) { if (before && !before.error && !checkPassed(before)) notes.push(`${checkName(check, index)} failed at baseline and passes on the candidate.`); }
    else if (before && checkPassed(before)) blocked.push(`${checkName(check, index)} passed at baseline and fails on the candidate.`);
    else attention.push(before ? `${checkName(check, index)} fails on the candidate and also failed at baseline (pre-existing failure).` : `${checkName(check, index)} fails on the candidate and has no baseline result.`);
  });
  const review = run.phases?.find(phase => phase.id === "review");
  if (run.reviewError) {
    if (review?.status === "skipped") attention.push(`Review was skipped, so the candidate is unreviewed: ${run.reviewError}`);
    else blocked.push(`Review did not complete: ${run.reviewError}`);
  } else if (run.reviewedSha && run.reviewedSha !== run.candidateSha) {
    blocked.push(`Review covered ${short(run.reviewedSha)}, not the candidate ${short(run.candidateSha)}.`);
  } else if (review?.status === "done" && run.reviewedSha === run.candidateSha) {
    const findings = run.findings ?? [];
    if (findings.length) attention.push(`Review reported ${findings.length} finding(s): ${findings.slice(0, 3).map(item => `${item.file}${item.line ? `:${item.line}` : ""} (${item.severity})`).join(", ")}${findings.length > 3 ? ", ..." : ""}.`);
    else notes.push(`Review of the exact candidate commit ${short(run.candidateSha)} reported no findings.`);
  } else if (!blocked.length && !failure) blocked.push("Review did not run, so the candidate is unreviewed.");
  // A check that cannot fail on a bug is no evidence. Beside a real test it is only noted; on its own, nothing was tested.
  const plan = run.baseline?.plan ?? candidate.map(check => check.command), weak = weakChecks(plan);
  for (const { index, command, reason } of weak) notes.push(`Check ${index + 1} (${describeCommand(command)}) proves nothing: ${reason}. It was not counted as a test.`);
  if (plan.length && weak.length === plan.length) attention.push(`No test ran: ${plan.length === 1 ? "the only configured check cannot" : `none of the ${plan.length} configured checks can`} fail on a bug, so no pass is claimed. Set a real test command (for example npm test or pytest) in Repository settings and verify again.`);
  for (const flag of run.verify?.integrity ?? []) attention.push(`Test integrity: ${flag.file}: ${flag.reason}`);
  if (failure && !blocked.length) blocked.push(`Verification stopped before it finished: ${failure}`);
  if (blocked.length) return { status: "blocked", reasons: [...blocked, ...attention] };
  if (attention.length) return { status: "needs_attention", reasons: [...attention, ...notes] };
  if (!planned || candidate.length !== planned || !candidateVerified(run)) return { status: "blocked", reasons: ["The recorded evidence is incomplete, so no pass is claimed."] };
  return { status: "verified", reasons: [`All ${planned} check(s) pass on the candidate commit ${short(run.candidateSha)}.`, ...notes, "No test files were deleted, renamed away or stripped of assertions."] };
}
