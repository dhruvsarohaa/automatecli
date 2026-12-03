import { eligibleCandidate } from "./fixtures/eligible-candidate";
import test from "node:test";
import assert from "node:assert/strict";
import { integrityChecked, needsReviewerSetup, reviewerView, runTitle, stageTitle, statusTone, verifyErrorMessage, verifyRequest } from "../src/lib/verify-presentation";
import type { Run } from "../server/types";

const verify = (patch: Partial<NonNullable<Run["verify"]>> = {}): NonNullable<Run["verify"]> => ({ headRef: "fix-branch", integrity: [], ...patch });

test("a verify run is named by its head; other runs keep their task", () => {
  assert.equal(runTitle({ task: "Verify fix-branch against abc12345", kind: "verify", verify: verify() }), "Verify · fix-branch");
  assert.equal(runTitle({ task: "Fix the login bug", kind: "change" }), "Fix the login bug");
  assert.equal(runTitle({ task: "Old run" }), "Old run");
  assert.equal(runTitle({ task: "Verify without refs", kind: "verify" }), "Verify without refs");
});

test("verify runs take their verdict's existing tone and other runs keep their status", () => {
  const done = (status: Run["status"], v: "verified" | "needs_attention" | "blocked") => ({ ...eligibleCandidate(), kind: "verify" as const, status, verify: verify({ verdict: { status: v, reasons: [] } }) });
  assert.equal(statusTone(done("completed", "verified"), "completed"), "completed");
  assert.equal(statusTone(done("completed", "needs_attention"), "completed"), "awaiting_fix");
  assert.equal(statusTone(done("blocked", "blocked"), "blocked"), "failed");
  assert.equal(statusTone(done("cancelled", "blocked"), "cancelled"), "cancelled");
  assert.equal(statusTone({ ...eligibleCandidate(), kind: "verify", status: "running", verify: verify() }, "running"), "running");
  assert.equal(statusTone({ kind: "change", status: "completed" }, "completed"), "completed");
  assert.equal(statusTone(null, "blocked"), "blocked");
});

test("stage titles name the base and head checks for verify runs only", () => {
  assert.equal(stageTitle({ ...eligibleCandidate(), kind: "verify" }, "diagnose", "Baseline"), "Base checks");
  assert.equal(stageTitle({ ...eligibleCandidate(), kind: "verify" }, "validate", "Checks"), "Head checks");
  assert.equal(stageTitle({ ...eligibleCandidate(), kind: "verify" }, "review", "Review"), "Review");
  assert.equal(stageTitle({ kind: "change" }, "diagnose", "Baseline"), "Baseline");
});

test("the entry trims both refs, refuses an empty head and leaves an empty base out", () => {
  assert.deepEqual(verifyRequest({ head: "  fix-branch  ", base: "  " }), { ok: true, head: "fix-branch" });
  assert.deepEqual(verifyRequest({ head: "fix-branch", base: " main " }), { ok: true, head: "fix-branch", base: "main" });
  const empty = verifyRequest({ head: "   ", base: "main" });
  assert.equal(empty.ok, false);
  assert.match(empty.ok ? "" : empty.error, /Enter the branch, tag or commit/);
});

test("the reviewer is described with its engine, model and host, and a hosted one says the diff left this machine", () => {
  assert.deepEqual(reviewerView(undefined, undefined, true), { summary: "No reviewer ran", details: [] });
  assert.equal(reviewerView(undefined, undefined, false).summary, "Chosen when the review starts");
  const local = reviewerView({ kind: "local", engine: "local-model", model: "qwen2.5-coder", endpointHost: "127.0.0.1:11434" }, "done", true);
  assert.equal(local.summary, "Local reviewer");
  assert.deepEqual(local.details, ["Engine local-model", "Model qwen2.5-coder", "Host 127.0.0.1:11434"]);
  assert.equal(local.disclosure, undefined);
  const hosted = { kind: "hosted" as const, engine: "context-review", model: "gpt-x", endpointHost: "api.openai.com" };
  assert.equal(reviewerView(hosted, "done", true).disclosure, "The diff was sent to api.openai.com.");
  assert.equal(reviewerView(hosted, "running", false).disclosure, "The diff is being sent to api.openai.com.");
  assert.equal(reviewerView(hosted, "failed", true).disclosure, "Review was routed to api.openai.com but did not complete.");
  assert.equal(reviewerView({ kind: "saved-settings", engine: "context-review", model: "m", endpointHost: "openrouter.ai" }, "done", true).disclosure, "The diff was sent to openrouter.ai.");
  assert.equal(reviewerView({ kind: "hosted", engine: "greptile", model: null, endpointHost: null }, "done", true).disclosure, "The diff was sent to greptile.");
  assert.equal(reviewerView({ kind: "saved-settings", engine: "local-model", model: "m", endpointHost: "localhost:11434" }, "done", true).disclosure, undefined);
});

test("integrity is only called clean after the integrity step recorded a diff hash", () => {
  assert.equal(integrityChecked({ verify: verify() }), false);
  assert.equal(integrityChecked({ verify: verify({ diffSha256: "a".repeat(64) }) }), true);
});

test("a blocked verify run whose policy leaves no reviewer points to the settings; other blocked runs do not", () => {
  const blocked = (reviewerUnavailable?: boolean): Partial<Run> => ({ ...eligibleCandidate(), kind: "verify", status: "blocked", error: "x", verify: verify({ reviewerUnavailable, verdict: { status: "blocked", reasons: ["x"] } }) });
  assert.equal(needsReviewerSetup(blocked(true)), true);
  // Message text alone never triggers it: the server records the refusal as a fact.
  assert.equal(needsReviewerSetup({ ...blocked(), error: "This project is local-only. Choose a loopback local model in Connections." }), false);
  assert.equal(needsReviewerSetup(blocked(false)), false);
  assert.equal(needsReviewerSetup({ kind: "change", status: "blocked", verify: verify({ reviewerUnavailable: true }) }), false);
  assert.equal(needsReviewerSetup({ ...blocked(true), verify: verify({ reviewerUnavailable: true, verdict: { status: "needs_attention", reasons: [] } }) }), false);
  assert.equal(needsReviewerSetup(null), false);
});

test("server messages that mention CLI flags are reworded for the app's fields", () => {
  assert.equal(verifyErrorMessage('The head must be one commit, not a range containing "..". Pass the base with --base instead.'), 'The head must be one commit, not a range containing "..". Put the base in "Compare against" instead.');
  assert.equal(verifyErrorMessage("The head shares no history with this repository's HEAD. Pass --base explicitly."), "The head shares no history with this repository's HEAD. Fill in \"Compare against\".");
  assert.equal(verifyErrorMessage("The head is the base commit, so there is no patch to verify."), "The head is the base commit, so there is no patch to verify.");
});
