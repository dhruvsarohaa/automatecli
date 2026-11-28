import type { PhaseId, ReviewerRecord, Run } from "../../server/types";
import { recordedVerifyVerdict } from "../../server/verification";

/** Name for a run in lists and headings. A verify run is named by its head, not by the generated task sentence. */
export function runTitle(run: Pick<Run, "task"> & Partial<Pick<Run, "kind" | "verify">>): string {
  return run.kind === "verify" && run.verify?.headRef ? `Verify · ${run.verify.headRef}` : run.task;
}

const verdictClass = { verified: "completed", needs_attention: "awaiting_fix", blocked: "failed" } as const;
/** The existing status colour a run is drawn with: a verify run takes its verdict's tone (success, warning, error), everything else its run status. */
export function statusTone(run: Partial<Run> | null | undefined, status: string): string {
  const verdict = run?.kind === "verify" && ["completed", "blocked", "failed"].includes(run.status || "") ? recordedVerifyVerdict(run) : undefined;
  return verdict ? verdictClass[verdict.status] : status;
}

/** Stage names for verify runs: the baseline is the base commit and the candidate checks are the head's. */
export function stageTitle(run: Partial<Run>, id: PhaseId, fallback: string): string {
  if (run.kind !== "verify") return fallback;
  return ({ diagnose: "Base checks", validate: "Head checks" } as Partial<Record<PhaseId, string>>)[id] ?? fallback;
}

export type VerifyFormInput = { head: string; base: string };
/** Trims both fields and leaves an empty base out, which means "use the merge base". Ref syntax is checked by the server, whose messages are shown as they come. */
export function verifyRequest(input: VerifyFormInput): { ok: true; head: string; base?: string } | { ok: false; error: string } {
  const head = input.head.trim(), base = input.base.trim();
  if (!head) return { ok: false, error: "Enter the branch, tag or commit to verify." };
  return { ok: true, head, ...(base ? { base } : {}) };
}

const loopback = (host: string) => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host);
const reviewerKinds = { local: "Local reviewer", hosted: "Hosted reviewer", "saved-settings": "Reviewer from saved settings" } as const;

export type ReviewerView = { summary: string; details: string[]; disclosure?: string };
/**
 * How the evidence describes who reviewed the head. `reviewState` is the review phase's status: a diff only counts as sent once a
 * reviewer has been chosen, and the sentence says so only as far as the run got.
 */
export function reviewerView(reviewer: ReviewerRecord | undefined, reviewState: string | undefined, verdictKnown: boolean): ReviewerView {
  if (!reviewer) return { summary: verdictKnown ? "No reviewer ran" : "Chosen when the review starts", details: [] };
  const details = [reviewer.engine && `Engine ${reviewer.engine}`, reviewer.model && `Model ${reviewer.model}`, reviewer.endpointHost && `Host ${reviewer.endpointHost}`].filter((item): item is string => Boolean(item));
  const remote = reviewer.endpointHost ? !loopback(reviewer.endpointHost) : reviewer.kind === "hosted";
  let disclosure: string | undefined;
  if (remote) {
    const target = reviewer.endpointHost || reviewer.engine || "the hosted reviewer";
    disclosure = reviewState === "done" ? `The diff was sent to ${target}.` : reviewState === "running" ? `The diff is being sent to ${target}.` : `Review was routed to ${target} but did not complete.`;
  }
  return { summary: reviewerKinds[reviewer.kind], details, ...(disclosure ? { disclosure } : {}) };
}

/** Whether the integrity step ran, so "none found" is only claimed after it did. */
export function integrityChecked(run: Pick<Run, "verify">): boolean { return Boolean(run.verify?.diffSha256); }

/**
 * True when a verify run was blocked because the project's policy or saved settings leave no usable reviewer, as opposed to a review
 * that started and failed for another reason. The server records that as `verify.reviewerUnavailable` when the policy refuses the reviewer.
 */
export function needsReviewerSetup(run: Partial<Run> | null | undefined): boolean {
  return run?.kind === "verify" && run.verify?.verdict?.status === "blocked" && run.verify.reviewerUnavailable === true;
}

/** Server messages are written for the CLI too. In the app the flags are fields, so say that instead. */
export function verifyErrorMessage(message: string): string {
  return message
    .replace(/ Pass the base with --base instead\./, ' Put the base in "Compare against" instead.')
    .replace(/ Pass --base explicitly\./, ' Fill in "Compare against".');
}
