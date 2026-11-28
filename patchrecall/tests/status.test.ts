import { eligibleCandidate } from "./fixtures/eligible-candidate";
import test from "node:test";
import assert from "node:assert/strict";
import { getRunStatusInfo } from "../server/status";
import type { Run } from "../server/types";

test("getRunStatusInfo handles empty, null, and undefined input safely", () => {
  const nullResult = getRunStatusInfo(null);
  assert.equal(nullResult.status, "running");
  assert.equal(nullResult.iconName, "running");
  assert.ok(nullResult.label.includes("In progress"));

  const undefinedResult = getRunStatusInfo(undefined);
  assert.equal(undefinedResult.status, "running");

  const emptyResult = getRunStatusInfo({});
  assert.equal(emptyResult.status, "running");
});

test("getRunStatusInfo handles malformed or unknown status gracefully", () => {
  const weirdResult = getRunStatusInfo({ status: "some_unknown_status" as any });
  assert.equal(weirdResult.status, "some_unknown_status");
  assert.equal(weirdResult.label, "some_unknown_status");
  assert.equal(weirdResult.iconName, "default");
});

test("getRunStatusInfo explains validation failure after attempt limit with View failing check action", () => {
  const run: Partial<Run> = {
    status: "blocked",
    attempt: 3,
    settings: { maxAttempts: 3 } as any,
    error: "Validation still fails at the attempt limit. Inspect the checks and preserved worktree.",
    checks: [
      { command: { command: "npm", args: ["test"] }, code: 1, output: "AssertionError: 2 != 5", at: new Date().toISOString() },
    ],
  };

  const info = getRunStatusInfo(run);
  assert.equal(info.status, "blocked");
  assert.equal(info.label, "Blocked: validation failed after 3 attempts");
  assert.equal(info.iconName, "blocked");
  assert.ok(info.action);
  assert.equal(info.action?.label, "View failing check");
  assert.equal(info.action?.kind, "view_check");
  assert.match(info.explanation, /1 validation check\(s\) did not pass/);
});

test("getRunStatusInfo explains Greptile pushed branch requirement with How to fix link", () => {
  const run: Partial<Run> = {
    status: "blocked",
    error: "Review account & repository: This local repository has no remote. Connect a GitHub/GitLab remote and enable it in your Greptile organization for hosted review.",
  };

  const info = getRunStatusInfo(run);
  assert.equal(info.status, "blocked");
  assert.equal(info.label, "Blocked: Greptile needs a pushed branch");
  assert.equal(info.iconName, "blocked");
  assert.ok(info.action);
  assert.equal(info.action?.label, "How to fix");
  assert.equal(info.action?.kind, "link");
  assert.equal(info.action?.href, "https://app.greptile.com/");
  assert.match(info.explanation, /pushed remote branch/);
});

test("getRunStatusInfo explains baseline check modification with View failing check action", () => {
  const run: Partial<Run> = {
    status: "blocked",
    error: "Setup or baseline checks modified committed source. Baseline evidence is preserved, but coding is blocked.",
  };

  const info = getRunStatusInfo(run);
  assert.equal(info.status, "blocked");
  assert.equal(info.label, "Blocked: baseline checks modified committed source");
  assert.equal(info.action?.label, "View failing check");
  assert.equal(info.action?.kind, "view_check");
});

test("getRunStatusInfo explains toolchain missing executable", () => {
  const run: Partial<Run> = {
    status: "blocked",
    error: "Toolchain & dependencies: Missing executable(s): mvn. Install the required tools or configure a container image.",
  };

  const info = getRunStatusInfo(run);
  assert.equal(info.status, "blocked");
  assert.equal(info.label, "Blocked: missing toolchain executable");
  assert.equal(info.action?.kind, "settings");
});

test("getRunStatusInfo explains awaiting_memory as Finished: awaiting your decision with Accept and Discard buttons", () => {
  const run: Partial<Run> = {
    status: "awaiting_memory",
    attempt: 1,
    candidateSha: "abcd1234ef5678",
  };

  const info = getRunStatusInfo(run);
  assert.equal(info.status, "awaiting_memory");
  assert.equal(info.label, "Finished: awaiting your decision");
  assert.equal(info.iconName, "awaiting_memory");
  assert.ok(info.actions);
  assert.equal(info.actions?.length, 2);
  assert.equal(info.actions?.[0].label, "Accept");
  assert.equal(info.actions?.[0].kind, "accept");
  assert.equal(info.actions?.[1].label, "Discard");
  assert.equal(info.actions?.[1].kind, "discard");
});

test("getRunStatusInfo explains awaiting_fix with finding count", () => {
  const run: Partial<Run> = {
    status: "awaiting_fix",
    findings: [
      { id: "f1", file: "src/index.ts", severity: "high", body: "Null pointer risk" },
      { id: "f2", file: "src/util.ts", severity: "medium", body: "Unused import" },
    ],
  };

  const info = getRunStatusInfo(run);
  assert.equal(info.status, "awaiting_fix");
  assert.equal(info.label, "Review needs attention: 2 findings");
  assert.equal(info.iconName, "awaiting_fix");
  assert.equal(info.actions?.[0].label, "Repair findings");
  assert.equal(info.actions?.[1].label, "Finish with findings");
});

test("getRunStatusInfo handles completed, running, failed, and cancelled states", () => {
  assert.equal(getRunStatusInfo({ status: "completed" }).label, "Finished");
  assert.equal(getRunStatusInfo({ status: "completed" }).iconName, "completed");

  assert.equal(getRunStatusInfo({ status: "running", attempt: 2 }).label, "In progress · attempt 2");
  assert.equal(getRunStatusInfo({ status: "running" }).iconName, "running");

  assert.ok(getRunStatusInfo({ status: "failed", error: "Internal crash" }).label.includes("Failed"));
  assert.equal(getRunStatusInfo({ status: "failed" }).iconName, "failed");

  assert.equal(getRunStatusInfo({ status: "cancelled" }).label, "Stopped by you");
  assert.equal(getRunStatusInfo({ status: "cancelled" }).iconName, "cancelled");
});

const verifyRun = (status: Run["status"], verdict?: NonNullable<Run["verify"]>["verdict"]): Partial<Run> => ({ ...eligibleCandidate(), kind: "verify", status, error: status === "blocked" ? "Review did not complete: raw internal error." : undefined, verify: { headRef: "fix-branch", integrity: [], ...(verdict ? { verdict } : {}) } });

test("a verify run is labelled by its verdict, whether it ended completed or blocked", () => {
  const verified = getRunStatusInfo(verifyRun("completed", { status: "verified", reasons: ["All 2 check(s) pass."] }));
  assert.equal(verified.label, "Verified");
  assert.equal(verified.iconName, "completed");
  const attention = getRunStatusInfo(verifyRun("completed", { status: "needs_attention", reasons: ["Review reported 1 finding(s)."] }));
  assert.equal(attention.label, "Needs attention");
  assert.equal(attention.iconName, "awaiting_fix");
  const blocked = getRunStatusInfo(verifyRun("blocked", { status: "blocked", reasons: ["Check 1 passed at baseline and fails on the candidate.", "Second reason."] }));
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.label, "Blocked");
  assert.equal(blocked.iconName, "blocked");
  assert.equal(blocked.explanation, "Check 1 passed at baseline and fails on the candidate. Second reason.");
});

test("a stopped or running verify run keeps its run status even when a verdict was recorded while it unwound", () => {
  const stopped = getRunStatusInfo(verifyRun("cancelled", { status: "blocked", reasons: ["Verification stopped before it finished: Stopped by you."] }));
  assert.equal(stopped.label, "Stopped by you");
  const running = getRunStatusInfo(verifyRun("running"));
  assert.equal(running.label, "In progress");
  assert.equal(running.iconName, "running");
});

test("a blocked verify run without a verdict falls back to the generic blocked status", () => {
  assert.match(getRunStatusInfo(verifyRun("blocked")).label, /^Blocked: /);
});
