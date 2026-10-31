import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ClaimSources } from "../src/components/claim-evidence";
import type { ClaimEvidence, EvidenceBasis } from "../server/claim-evidence";

const claim = (basis: EvidenceBasis): ClaimEvidence => ({ path: "/coreFeatures/0/description", text: "Calculate a sum.", status: "referenced", basis: [basis], references: [{ id: "source", basis, commitSha: "a".repeat(40), file: "src/calculate.ts", startLine: 4, endLine: 8, symbol: { name: "calculate", kind: "function", startLine: 4, endLine: 8 }, qualification: "Static source only; no runtime outcome is inferred." }] });
test("evidence labels distinguish documentation, code and configuration with expandable precise locations", () => {
  for (const [basis, label] of [["documented_intent", "Documented intent"], ["code_visible", "Visible in code"], ["configured_infrastructure", "Configured"]] as const) {
    const html = renderToStaticMarkup(createElement(ClaimSources, { claim: claim(basis) }));
    assert.ok(html.includes(label)); assert.match(html, /<details/); assert.match(html, /src\/calculate.ts:4–8/); assert.match(html, /Symbol:.*calculate/); assert.match(html, /aaaaaaaaaaaa/);
    assert.ok(!html.includes("Recorded check"));
  }
});
test("unreferenced statements are visibly unverified", () => {
  assert.match(renderToStaticMarkup(createElement(ClaimSources, {})), /Unverified/);
  assert.match(renderToStaticMarkup(createElement(ClaimSources, { claim: { ...claim("code_visible"), status: "unverified", references: [] } })), /Unverified/);
});
test("recorded failures retain their run identity and are not displayed as passing checks", () => {
  const value = claim("recorded_test");
  value.references[0].test = { recordId: "check", runId: "recorded-run", outcome: "failed", command: "node --test", stage: "candidate", attempt: 2, at: "2026-10-30T12:00:00Z" };
  const html = renderToStaticMarkup(createElement(ClaimSources, { claim: value }));
  assert.match(html, /Recorded check/); assert.match(html, /data-outcome="failed"/); assert.match(html, /recorded-run/); assert.match(html, /candidate.*2/);
});
