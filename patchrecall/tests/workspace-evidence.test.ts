import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RunPanel } from "../src/components/workspace";
import { CandidateReceipt } from "../src/components/candidate-receipt";
import { checkIdentity } from "../src/lib/evidence-presentation";
import { runAnnouncement } from "../src/lib/run-progress";
import type { Run } from "../server/types";

const head = "a".repeat(40), other = "c".repeat(40), base = "b".repeat(40);
const check = (code: number, commitSha?: string) => ({ command: { command: "npm", args: ["test"] }, code, output: code ? "1 failing" : "ok", at: "2026-11-05T00:00:00Z", commitSha });
const run = (patch: Partial<Run> = {}): Run => ({
  id: "12345678-aaaa-bbbb-cccc-000000000000", kind: "change", projectId: "p", projectName: "Project", task: "Fix the parser", createdAt: "2026-11-05T00:00:00Z", updatedAt: "2026-11-05T00:00:00Z",
  status: "awaiting_memory", attempt: 1, branch: "automatecli/12345678", worktree: "", baseSha: base, candidateSha: head, reviewedSha: head,
  settings: { maxAttempts: 2 } as Run["settings"],
  phases: [{ id: "prepare", status: "done", detail: "" }, { id: "diagnose", status: "done", detail: "" }, { id: "edit", status: "done", detail: "" }, { id: "validate", status: "done", detail: "" }, { id: "review", status: "done", detail: "" }],
  facts: [], findings: [], checks: [check(0, head)], diff: "", changedFiles: [], events: [],
  baseline: { startedAt: "x", completedAt: "y", plan: [{ command: "npm", args: ["test"] }], checks: [check(1, base)] },
  integrity: { baseSha: base, candidateSha: head, flags: [] },
  ...patch,
} as Run);
const panel = (value: Run, stage: "diagnose" | "validate" = "validate", extra: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(RunPanel, { run: value, stage, setStage: () => {}, pending: "", onAction: async () => {}, ...extra }));

test("checkIdentity separates a matching commit, another commit and no commit", () => {
  assert.equal(checkIdentity(check(0, head), head).state, "match");
  assert.deepEqual(checkIdentity(check(0, other), head), { state: "different", sha: other, text: `${other.slice(0, 12)}, not ${head.slice(0, 12)}` });
  assert.equal(checkIdentity(check(0), head).state, "missing");
  assert.equal(checkIdentity(check(1, base)).state, "recorded");
});

test("candidate checks show their commit and a pass on another commit is not drawn as a pass", () => {
  const good = panel(run());
  assert.match(good, /data-identity="match"/);
  assert.ok(good.includes(head.slice(0, 12)));
  const stale = panel(run({ checks: [check(0, other)] }));
  assert.match(stale, /data-identity="different"/);
  assert.match(stale, /not tied to the candidate commit/);
  assert.match(stale, /class="check-stale"/);
  assert.match(stale, /ran on cccccccccccc, not aaaaaaaaaaaa/);
  const missing = panel(run({ checks: [check(0)] }));
  assert.match(missing, /No commit recorded/);
  assert.match(missing, /class="check-stale"/);
});

test("baseline checks show the commit they ran on without judging it", () => {
  const html = panel(run(), "diagnose");
  assert.ok(html.includes(base.slice(0, 12)));
  assert.doesNotMatch(html, /data-identity="different"/);
});

test("an unverified receipt lists every reason once, and a verified one lists none", () => {
  const render = (value: Run) => renderToStaticMarkup(createElement(CandidateReceipt, { run: value }));
  const failing = render(run({ checks: [check(1, head)], findings: [{ id: "f", severity: "high", file: "a.ts", body: "bad" }] as Run["findings"] }));
  assert.match(failing, /Why this candidate is not verified/);
  assert.match(failing, /Every candidate check must complete and pass\./);
  assert.match(failing, /review findings/);
  const mismatch = render(run({ checks: [check(0, other)] }));
  assert.equal((mismatch.match(/Some check commits are missing or differ/g) || []).length, 1);
  assert.doesNotMatch(mismatch, /belongs to a different commit/, "the identity note is not repeated in the list");
  assert.doesNotMatch(render(run()), /receipt-reasons/);
});

test("a blocked run offers its settings remedy only when the page can open settings", () => {
  const blocked = run({ status: "blocked", error: "Missing executable: cargo", phases: [{ id: "prepare", status: "failed", detail: "" }] });
  assert.doesNotMatch(panel(blocked), /Repository settings/);
  const html = panel(blocked, "validate", { onOpenSettings: () => {} });
  assert.equal((html.match(/Repository settings/g) || []).length, 1, "one button, not one in the header and one in the banner");
});

test("run details that failed to refresh are marked as possibly out of date", () => {
  assert.doesNotMatch(panel(run()), /out of date/);
  assert.match(panel(run(), "validate", { staleReason: "Run not found." }), /may be out of date[\s\S]*Run not found\./);
});

test("the live region says where a run is and changes only with the phase", () => {
  const running = run({ status: "running", phases: [{ id: "prepare", status: "done", detail: "" }, { id: "edit", status: "running", detail: "" }] });
  assert.equal(runAnnouncement(running), "Run in progress: Edit.");
  assert.equal(runAnnouncement(run({ ...running, updatedAt: "later" })), runAnnouncement(running));
  assert.equal(runAnnouncement({ ...running, phases: [{ id: "validate", status: "running", detail: "" }] } as Run), "Run in progress: Checks.");
  assert.equal(runAnnouncement(run({ status: "failed", phases: [{ id: "validate", status: "failed", detail: "" }] })), "Run failed at Checks.");
  assert.match(runAnnouncement(run({ status: "awaiting_fix", findings: [{ id: "f" }] as Run["findings"] })), /1 review finding needs/);
  assert.match(panel(running), /role="status" aria-live="polite"[^>]*>Run in progress: Edit\./);
});
