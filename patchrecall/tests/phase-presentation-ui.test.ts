import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RunPanel } from "../src/components/workspace";
import { phaseStatusLabel } from "../server/phase-status";
import type { ImplementationPhase, Run } from "../server/types";

const statuses: ImplementationPhase["status"][] = ["completed", "applied", "no-change-needed", "pending", "building", "validating", "verified", "failed", "cancelled"];
const run: Run = {
  id: "phase-presentation", projectId: "project", projectName: "Recorded project", task: "A recorded repair", createdAt: "2026-10-31T00:00:00Z", updatedAt: "2026-10-31T00:00:00Z",
  status: "completed", phases: [{ id: "plan", status: "done", detail: "Recorded plan" }, { id: "edit", status: "done", detail: "Recorded patch" }], attempt: 1, branch: "candidate", worktree: "recorded-worktree",
  baseSha: "b".repeat(40), candidateSha: "a".repeat(40), reviewedSha: "a".repeat(40),
  settings: { aider: { command: "fixture", args: [] }, greptile: { command: "fixture", args: [] }, python: { command: "fixture", args: [] }, model: "fixture", memoryProvider: "compatible", memoryModel: "fixture", embeddingModel: "fixture", rerankerModel: "fixture", memoryBaseUrl: "", embeddingBaseUrl: "", maxAttempts: 1, timeoutSeconds: 30 },
  facts: [], findings: [], checks: [], diff: "", changedFiles: [], events: [],
  implementationPhases: statuses.map((status, i) => ({ id: status, number: i + 1, title: status + " phase", description: "Saved phase evidence", status })),
};

for (const stage of ["plan", "edit"] as const) {
  test(`${stage} presents legacy/applied outcomes without a verification check and preserves the phase ledger`, () => {
    const html = renderToStaticMarkup(createElement(RunPanel, { run, stage, setStage: () => {}, pending: "", onAction: async () => {} }));
    for (const phase of run.implementationPhases!) {
      const card = html.match(new RegExp(`<div[^>]*data-phase-status="${phase.status}"[\\s\\S]*?(?=<div[^>]*data-phase-status=|$)`))?.[0];
      assert.ok(card, `Missing saved ${phase.status} phase`);
      assert.ok(card.includes(phaseStatusLabel(phase)), `Changed the saved ${phase.status} label`);
      const marker = card.match(/<span class="(?:step-card-icon|plan-phase-num)">([\s\S]*?)<\/span>/)?.[1];
      assert.ok(marker, `Missing ${phase.status} marker`);
      if (phase.status === "verified") {
        assert.match(marker, /<svg/);
        assert.doesNotMatch(marker, /spin/);
      } else if (phase.status === "building") {
        assert.match(marker, /spin/);
      } else {
        assert.equal(marker, String(phase.number), `${phase.status} must keep a neutral numbered marker`);
      }
    }
    if (stage === "plan") assert.ok(html.includes("5 of 9 phase outcomes"));
    else {
      assert.ok(html.includes("Building Phase 5 of 9"));
      const settled = { ...run, implementationPhases: run.implementationPhases!.map(p => p.status === "building" ? { ...p, status: "pending" as const } : p) };
      const ledger = renderToStaticMarkup(createElement(RunPanel, { run: settled, stage, setStage: () => {}, pending: "", onAction: async () => {} }));
      assert.ok(ledger.includes("5 of 9 phase outcomes · 1 checked + reviewed"));
    }
  });
}
