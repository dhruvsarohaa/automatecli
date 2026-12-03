import test from "node:test";
import assert from "node:assert/strict";
import { candidateVerified, historyReason, historyStatusLabel } from "../src/lib/evidence-presentation";
import type { Run } from "../server/types";
const sha = "a".repeat(40);
const verified: Partial<Run> = { status:"completed", baseSha:"base", integrity:{baseSha:"base",candidateSha:sha,flags:[]}, candidateSha:sha, reviewedSha:sha, phases:[{id:"review",status:"done",detail:"Recorded review"}], checks:[{command:{command:"test",args:[]},code:0,output:"passed",at:"2026-10-31",commitSha:sha}], findings:[] };
test("verification identifies the exact checked and reviewed candidate", () => assert.equal(candidateVerified(verified), true));
for (const [name, change] of Object.entries({ legacy:{checks:[]}, applied:{reviewedSha:""}, staleReview:{reviewedSha:"b".repeat(40)}, staleCheck:{checks:[{...verified.checks![0],commitSha:"b".repeat(40)}]}, missingCheckIdentity:{checks:[{...verified.checks![0],commitSha:undefined}]}, failure:{checks:[{...verified.checks![0],code:1}]}, launchError:{checks:[{...verified.checks![0],error:"Command failed to launch"}]}, findings:{findings:[{id:"f",file:"file.ts",severity:"high",body:"Recorded finding"}]}, incompleteReview:{reviewError:"Reviewer unavailable"}, skippedReview:{phases:[{id:"review" as const,status:"skipped" as const,detail:"Skipped by policy"}]}, answer:{kind:"ask" as const} })) {
  test(name + " does not receive verification styling", () => assert.equal(candidateVerified({...verified,...change}), false));
}
test("absent record stays neutral", () => { assert.equal(candidateVerified(null),false); assert.equal(candidateVerified(),false); });
test("history separates compact outcomes from original multi-line task and review reasons", () => {
  const error = "Original failure.\nKeep this output verbatim.";
  const reviewError = "Original review failure.\nMore detail.";
  const record = { status: "completed" as const, task: "Keep task punctuation.", error, reviewError };
  assert.equal(historyStatusLabel(record), "Unreviewed");
  assert.equal(historyReason(record), error + "\n" + reviewError);
  assert.equal(historyReason({ error, reviewError: error }), error);
  assert.equal(record.task, "Keep task punctuation.");
});

test("verify runs show their verdict in history and give its first reason instead of the raw error", () => {
  const verify = { headRef: "fix-branch", integrity: [], verdict: { status: "blocked" as const, reasons: ["Review did not run, so the candidate is unreviewed.", "Another reason."] } };
  const blocked = { kind: "verify" as const, status: "blocked" as const, error: "Verification stopped: stack detail", verify };
  assert.equal(historyStatusLabel(blocked), "Blocked");
  assert.equal(historyReason(blocked), "Review did not run, so the candidate is unreviewed.");
  assert.equal(historyStatusLabel({ ...blocked, status: "completed", verify: { ...verify, verdict: { status: "needs_attention", reasons: ["x"] } } }), "Needs attention");
  assert.equal(historyStatusLabel({ ...blocked, status: "cancelled" }), "Stopped");
  assert.equal(historyReason({ ...blocked, status: "cancelled" }), "Verification stopped: stack detail");
});
