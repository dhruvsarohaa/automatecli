import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RunPanel } from "../src/components/workspace";
import { VerifyEntry } from "../src/components/verify-entry";
import { VerifyResult } from "../src/components/verify-result";
import type { Project, Run } from "../server/types";

const head = "a".repeat(40), base = "b".repeat(40);
const check = (code: number, commitSha: string) => ({ command: { command: "npm", args: ["test"] }, code, output: code ? "1 failing" : "ok", at: "2026-11-05T00:00:00Z", commitSha });
const settings = { aider: { command: "fixture", args: [] }, greptile: { command: "fixture", args: [] }, python: { command: "fixture", args: [] }, model: "fixture", memoryProvider: "compatible", memoryModel: "fixture", embeddingModel: "fixture", rerankerModel: "fixture", memoryBaseUrl: "", embeddingBaseUrl: "", maxAttempts: 1, timeoutSeconds: 30 };
const verifyRun = (patch: Partial<Run> = {}): Run => ({
  id: "12345678-aaaa-bbbb-cccc-000000000000", kind: "verify", projectId: "p", projectName: "Recorded project", task: "Verify fix-branch against bbbbbbbb", createdAt: "2026-11-05T00:00:00Z", updatedAt: "2026-11-05T00:00:00Z",
  status: "completed", attempt: 1, branch: "automatecli/12345678", worktree: "wt", baseSha: base, candidateSha: head, reviewedSha: head, settings: settings as Run["settings"],
  phases: [{ id: "prepare", status: "done", detail: "Prepared" }, { id: "diagnose", status: "done", detail: "Base" }, { id: "validate", status: "done", detail: "Head" }, { id: "review", status: "done", detail: "Reviewed" }],
  facts: [], findings: [], checks: [check(0, head)], diff: "", changedFiles: [], events: [],
  baseline: { startedAt: "x", completedAt: "y", plan: [{ command: "npm", args: ["test"] }], checks: [check(0, base)] },
  integrity: { baseSha: base, candidateSha: head, flags: [] },
  verify: { headRef: "fix-branch", integrity: [], diffSha256: "c".repeat(64), reviewer: { kind: "local", engine: "local-model", model: "qwen", endpointHost: "127.0.0.1:11434" }, verdict: { status: "verified", reasons: ["All 1 check(s) pass on the candidate commit aaaaaaaa."] } },
  ...patch,
});
const blockedVerify = (reasons: string[], patch: Partial<Run> = {}) => verifyRun({ status: "blocked", error: "Verification stopped before it finished: raw", verify: { ...verifyRun().verify!, verdict: { status: "blocked", reasons } }, ...patch });
const panel = (run: Run, stage: "prepare" | "diagnose" | "validate" | "review" = "validate") => renderToStaticMarkup(createElement(RunPanel, { run, stage, setStage: () => {}, pending: "", onAction: async () => {} }));

test("a verified run shows the verdict, refs with short SHAs, reasons, clean integrity, the local reviewer and evidence links", () => {
  const html = panel(verifyRun());
  assert.match(html, /Verification result/);
  assert.match(html, /<strong>Verified<\/strong>/);
  assert.match(html, /data-verified="true"/);
  assert.match(html, /fix-branch[\s\S]*aaaaaaaa/);
  assert.match(html, /Merge base[\s\S]*bbbbbbbb/);
  assert.match(html, /All 1 check\(s\) pass on the candidate commit aaaaaaaa\./);
  assert.match(html, /No deterministic test-integrity flags\. Semantic weakening can still require human review\./);
  assert.match(html, /Local reviewer/);
  assert.match(html, /Host 127\.0\.0\.1:11434/);
  assert.doesNotMatch(html, /diff was sent/);
  assert.match(html, /href="\/api\/runs\/12345678-aaaa-bbbb-cccc-000000000000\/evidence\.md"/);
  assert.match(html, /href="\/api\/runs\/12345678-aaaa-bbbb-cccc-000000000000\/evidence\.json"/);
  assert.match(html, /Verify · fix-branch/);
});

test("a stored Verified label cannot survive missing or stale candidate evidence", () => {
  const original = verifyRun();
  for (const change of [{ integrity: undefined }, { checks: [check(0, base)] }, { reviewError: "Review failed" }]) {
    const html = panel({ ...original, ...change });
    assert.match(html, /data-verdict="blocked"/);
    assert.doesNotMatch(html, /data-verified="true"|<strong>Verified<\/strong>/);
  }
  assert.equal(original.verify?.verdict?.status, "verified", "the original historical record is preserved");
});

test("verify runs offer no repair, convention, resume or apply actions", () => {
  const reasons = ["Check 1 (npm test) passed at baseline and fails on the candidate."];
  const resume = { index: 0, attempt: 1, identity: "i", receiptId: "r" };
  for (const run of [verifyRun(), blockedVerify(reasons, { phaseResume: resume }), verifyRun({ status: "awaiting_fix", findings: [{ id: "f", file: "a.ts", severity: "high", body: "b" }] })]) {
    const html = panel(run);
    assert.doesNotMatch(html, /Repair findings|Add convention|Accept convention|Finish \(keep evidence\)|Finish with findings|Resume phase/);
  }
});

test("a blocked run lists its reasons as the verdict, not as a separate error banner", () => {
  const html = panel(blockedVerify(["Check 1 (npm test) passed at baseline and fails on the candidate."]));
  assert.match(html, /<strong>Blocked<\/strong>/);
  assert.match(html, /data-verdict="blocked"/);
  assert.doesNotMatch(html, /status-action-banner/);
  assert.match(html, /passed at baseline and fails on the candidate/);
});

test("test-integrity flags list each file and reason", () => {
  const html = panel(verifyRun({ verify: { ...verifyRun().verify!, integrity: [{ file: "tests/login.test.ts", kind: "test_deleted", reason: "The test file was deleted." }], verdict: { status: "needs_attention", reasons: ["Test integrity: tests/login.test.ts: The test file was deleted."] } } }));
  assert.match(html, /<strong>Needs attention<\/strong>/);
  assert.match(html, /<code>tests\/login\.test\.ts<\/code> The test file was deleted\./);
  assert.doesNotMatch(html, /No test files were deleted/);
});

test("a hosted reviewer is named with the host the diff was sent to", () => {
  const verify = { ...verifyRun().verify!, reviewer: { kind: "hosted" as const, engine: "context-review", model: "gpt-x", endpointHost: "api.openai.com" } };
  const html = panel(verifyRun({ verify }));
  assert.match(html, /Hosted reviewer/);
  assert.match(html, /The diff was sent to api\.openai\.com\./);
});

test("checks are shown at base and at head, without the repair wording", () => {
  const html = panel(verifyRun({ checks: [check(1, head)] }));
  assert.match(html, /Checks at base and head/);
  assert.match(html, /Base · bbbbbbbb/);
  assert.match(html, /Head · aaaaaaaa/);
  assert.doesNotMatch(html, /Before and after repair|Before repair/);
  assert.doesNotMatch(html, /Code review<\/th>/);
  assert.match(html, />Base checks</);
  assert.match(html, />Head checks</);
});

test("a run blocked for want of a reviewer points to Connections and Project context, not CLI flags", () => {
  const error = "This project is local-only. Choose a loopback local model in Connections, or explicitly allow scoped external access in Project context.";
  const run = verifyRun({ status: "blocked", error, checks: [], verify: { integrity: [], headRef: "fix-branch", diffSha256: "c".repeat(64), reviewerUnavailable: true, verdict: { status: "blocked", reasons: [`Verification stopped before it finished: ${error}`] } } });
  const html = renderToStaticMarkup(createElement(VerifyResult, { run, onOpenEngines: () => {}, onOpenContext: () => {} }));
  assert.match(html, /No reviewer could run for this project/);
  assert.match(html, /Connections/);
  assert.match(html, /Project context/);
  assert.match(html, /No reviewer ran/);
  assert.doesNotMatch(html, /--reviewer|--base/);
});

test("a run still in progress shows no verdict, evidence links or clean-integrity claim", () => {
  const html = renderToStaticMarkup(createElement(VerifyResult, { run: verifyRun({ status: "running", checks: [], verify: { headRef: "fix-branch", integrity: [] } }) }));
  assert.match(html, /<strong>In progress<\/strong>/);
  assert.match(html, /Not checked yet\./);
  assert.match(html, /Chosen when the review starts/);
  assert.doesNotMatch(html, /evidence\.md/);
});

test("the entry has labelled fields, a start button that waits for a head, and a plain default for the base", () => {
  const html = renderToStaticMarkup(createElement(VerifyEntry, { project: { id: "p" } as Project, disabled: false, onStarted: () => {} }));
  assert.match(html, /<span>Branch, tag or commit to verify<\/span>/);
  assert.match(html, /<span>Compare against \(optional\)<\/span>/);
  assert.match(html, /Leave empty to use the merge base/);
  assert.match(html, /Defaults to the merge base with the branch you have checked out\./);
  assert.match(html, /<button[^>]*disabled=""[^>]*>Verify branch/);
});

test("checks that have not run yet are not counted as failures while the run is in progress", () => {
  const running = (patch: Partial<Run>) => renderToStaticMarkup(createElement(VerifyResult, { run: verifyRun({ status: "running", verify: { headRef: "fix-branch", integrity: [] }, ...patch }) }));
  assert.match(running({ checks: [], baseline: { startedAt: "x", plan: [{ command: "npm", args: ["test"] }], checks: [] } }), /Not run yet at base · Not run yet at head/);
  assert.match(running({ checks: [] }), /1 of 1 at base · Not run yet at head/);
  assert.match(panel(verifyRun()), /1 of 1 at base · 1 of 1 at head/);
});

test("the reviewer setup hint is plain inline text links, without an outward arrow", () => {
  const run = blockedVerify(["Review did not complete."], { verify: { ...verifyRun().verify!, reviewerUnavailable: true, verdict: { status: "blocked", reasons: ["Review did not complete."] } } });
  const hint = renderToStaticMarkup(createElement(VerifyResult, { run, onOpenEngines: () => {}, onOpenContext: () => {} })).match(/<p class="verify-setup">[\s\S]*?<\/p>/)![0];
  assert.match(hint, /<button type="button" class="text-link">Connections<\/button>/);
  assert.doesNotMatch(hint, /<svg/);
});
