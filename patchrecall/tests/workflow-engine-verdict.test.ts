import test from "node:test";
import assert from "node:assert/strict";
import { verifyVerdict } from "../server/verification";
import type { Run } from "../server/types";

const base = "a".repeat(40), head = "b".repeat(40), other = "c".repeat(40);
const command = { command: "npm", args: ["test"] };
const check = (code: number, commitSha?: string) => ({ command, code, output: "", at: "2026-01-01T00:00:00.000Z", commitSha });
function run(baselineCommit: string | undefined): Run {
  return { kind: "verify", id: "r", status: "completed", baseSha: base, candidateSha: head, reviewedSha: head, findings: [], phases: [{ id: "review", status: "done", detail: "" }],
    checks: [check(0, head)], baseline: { startedAt: "", plan: [command], checks: [check(1, baselineCommit)] }, integrity: { baseSha: base, candidateSha: head, flags: [] }, events: [] } as unknown as Run;
}

test("a baseline that ran on another commit cannot back a verdict", () => {
  const verdict = verifyVerdict(run(other));
  assert.equal(verdict.status, "blocked");
  assert.match(verdict.reasons[0], /baseline check\(s\) ran on cccccccc, not on the run's base aaaaaaaa/);
});

test("a baseline on the base commit, or an older record without a commit, is compared as before", () => {
  assert.equal(verifyVerdict(run(base)).status, "verified");
  assert.equal(verifyVerdict(run(undefined)).status, "verified");
});
