import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CandidateReceipt } from "../src/components/candidate-receipt";
import type { Run } from "../server/types";

const sha = "a".repeat(40);
const base = {
  kind: "change", candidateSha: sha, reviewedSha: sha, baseSha: "base", integrity: { baseSha: "base", candidateSha: sha, flags: [] },
  phases: [{ id: "review", status: "done", detail: "Reviewed" }],
  checks: [{ command: { command: "npm", args: ["test"] }, code: 0, output: "ok", commitSha: sha }],
  findings: [],
} as unknown as Run;
const render = (run: Run) => renderToStaticMarkup(createElement(CandidateReceipt, { run }));

test("receipt reserves verified treatment for matching checks and a clean review", () => {
  const html = render(base);
  assert.match(html, /data-verified="true"/);
  assert.match(html, /Checks passed · review clear/);
  assert.match(html, /1 of 1 recorded passed/);
  assert.ok(html.includes(sha.slice(0, 12)));
});

test("stale or missing evidence is explicitly unverified", () => {
  const staleReview = render({ ...base, reviewedSha: "b".repeat(40) });
  assert.match(staleReview, /data-verified="false"/);
  assert.match(staleReview, /reviewed commit differs/);
  const staleCheck = render({ ...base, checks: [{ ...base.checks[0], commitSha: undefined }] });
  assert.match(staleCheck, /data-verified="false"/);
  assert.match(staleCheck, /check commits are missing or differ/);
  const failed = render({ ...base, checks: [{ ...base.checks[0], code: 1 }] });
  assert.match(failed, /0 of 1 recorded passed/);
  assert.match(failed, /data-verified="false"/);
  const skipped = render({ ...base, phases: [{ id: "review", status: "skipped", detail: "Skipped" }] });
  assert.match(skipped, /Review skipped/);
  assert.match(skipped, /data-verified="false"/);
});

test("repository questions and attempts with no candidate evidence omit the receipt", () => {
  assert.equal(render({ ...base, kind: "ask" }), "");
  assert.equal(render({ ...base, candidateSha: "", reviewedSha: "", checks: [] }), "");
});
