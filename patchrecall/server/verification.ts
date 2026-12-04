import type { CheckResult, Run, VerifyVerdict } from "./types";
import { checkPassed } from "./diagnostics";
import { describeCommand, onlyWeakChecks, weakChecks } from "./check-strength";
import { findingBaselineProblem, findingCandidateProblem, isFindingCheck } from "./security-evidence";

export type EligibilityBlocker = { code: "candidate" | "checks" | "check_identity" | "check_plan" | "dependency_evidence" | "weak_checks" | "review" | "findings" | "integrity_missing" | "integrity_identity" | "integrity"; reason: string };
/** Shared by generated repairs, Verify, publication, UI and accepted memory. A skipped/best-effort review is diagnostic. */
export function candidateEligibility(run?: Partial<Run> | null): { eligible: boolean; blockers: EligibilityBlocker[] } {
  const blockers: EligibilityBlocker[] = [];
  const block = (code: EligibilityBlocker["code"], reason: string) => blockers.push({ code, reason });
  if (!run || run.kind === "ask" || !run.candidateSha) block("candidate", "No code candidate is recorded.");
  const checks = run?.checks ?? [];
  if (!checks.length || checks.some(check => !checkPassed(check))) block("checks", "Every candidate check must complete and pass.");
  if (checks.some(check => !check.commitSha || check.commitSha !== run?.candidateSha)) block("check_identity", "A check is missing its candidate commit or belongs to a different commit.");
  const plan = run?.baseline?.plan;
  if (plan && (plan.length !== checks.length || plan.some((command, index) => command.command !== checks[index]?.command.command || JSON.stringify(command.args) !== JSON.stringify(checks[index]?.command.args) || JSON.stringify(command.runnerCapability) !== JSON.stringify(checks[index]?.command.runnerCapability)))) block("check_plan", "Candidate checks do not match the complete configured check plan.");
  for (const [index, command] of (plan || checks.map(check => check.command)).entries()) if (isFindingCheck(command)) {
    const baseline = run?.baseline?.checks[index], candidate = checks[index];
    const before = baseline ? findingBaselineProblem(baseline) : "The pinned dependency finding has no baseline evidence.";
    const after = candidate ? findingCandidateProblem(candidate) : "The pinned dependency finding has no candidate evidence.";
    if (!baseline?.command.runnerCapability || JSON.stringify(baseline.command.runnerCapability) !== JSON.stringify(command.runnerCapability)) block("dependency_evidence", "The dependency baseline does not match the pinned source and advisory evidence.");
    if (before) block("dependency_evidence", before);
    if (after) block("dependency_evidence", after);
  }
  if (checks.length && onlyWeakChecks(checks.map(check => check.command))) block("weak_checks", "The only checks on this run do not test the code. Configure a real test or build command and run again.");
  if (!run?.candidateSha || run.reviewedSha !== run.candidateSha || run.reviewError || !run.phases?.some(phase => phase.id === "review" && phase.status === "done") || (run.reviewEvidence && (run.reviewEvidence.coverage !== "complete" || run.reviewEvidence.commit !== run.candidateSha))) block("review", "A completed clean review must cover the exact candidate; skipped, failed or incomplete review does not qualify.");
  if (!run?.findings || run.findings.length) block("findings", "The candidate has review findings or no recorded finding result.");
  if (!run?.integrity) block("integrity_missing", "Test-integrity inspection is missing. Run verification again; historical evidence is retained as diagnostics.");
  else {
    if (!run.baseSha || run.integrity.baseSha !== run.baseSha || run.integrity.candidateSha !== run.candidateSha) block("integrity_identity", "Test-integrity inspection belongs to a different base or candidate.");
    for (const flag of run.integrity.flags) block("integrity", `Test integrity: ${flag.file}: ${flag.reason}`);
  }
  // Preserve flags on older Verify records, even if an additive integrity receipt is also present.
  for (const flag of run?.verify?.integrity ?? []) if (!run?.integrity?.flags.some(item => item.file === flag.file && item.kind === flag.kind)) block("integrity", `Test integrity: ${flag.file}: ${flag.reason}`);
  return { eligible: blockers.length === 0, blockers };
}
export function candidateVerified(run?: Partial<Run> | null): boolean { return candidateEligibility(run).eligible; }

/** Keep historical verdicts, but never display a stored success that its current evidence cannot support. */
export function recordedVerifyVerdict(run?: Partial<Run> | null): VerifyVerdict | undefined {
  const verdict = run?.verify?.verdict;
  if (verdict?.status !== "verified") return verdict;
  const eligibility = candidateEligibility(run);
  return eligibility.eligible ? verdict : { status: "blocked", reasons: eligibility.blockers.map(blocker => blocker.reason) };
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
  // The comparison below is only meaningful if the baseline ran on the commit this run started from. Older records carry no commit on
  // their baseline checks, so only a recorded, different commit counts as a mismatch.
  const misplaced = run.baseSha ? baseline.filter(check => check.commitSha && check.commitSha !== run.baseSha) : [];
  if (misplaced.length) blocked.push(`${misplaced.length} baseline check(s) ran on ${short(misplaced[0].commitSha)}, not on the run's base ${short(run.baseSha)}, so they cannot be compared with the candidate.`);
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
  for (const blocker of candidateEligibility(run).blockers) {
    if (blocker.code === "integrity") attention.push(blocker.reason);
    else if (["check_identity", "check_plan", "dependency_evidence", "integrity_missing", "integrity_identity"].includes(blocker.code)) blocked.push(blocker.reason);
    else if (blocker.code === "review" && run.reviewEvidence?.coverage === "incomplete") blocked.push(blocker.reason);
  }
  if (failure && !blocked.length) blocked.push(`Verification stopped before it finished: ${failure}`);
  if (blocked.length) return { status: "blocked", reasons: [...blocked, ...attention] };
  if (attention.length) return { status: "needs_attention", reasons: [...attention, ...notes] };
  if (!planned || candidate.length !== planned || !candidateVerified(run)) return { status: "blocked", reasons: ["The recorded evidence is incomplete, so no pass is claimed."] };
  return { status: "verified", reasons: [`All ${planned} check(s) pass on the candidate commit ${short(run.candidateSha)}.`, ...notes, "The deterministic test-integrity inspection found no flags. Semantic weakening can still require human review."] };
}
