import test from "node:test";
import assert from "node:assert/strict";
import { clearSubmittedDraft, retainProjectDrafts, updateProjectDraft, type ProjectDrafts } from "../src/lib/project-drafts";

test("repository drafts keep task, kind, security identity and follow-up parent together", () => {
  let drafts: ProjectDrafts = {};
  drafts = updateProjectDraft(drafts, "alpha", { task: "Fix vulnerable dependency", securityPackage: "lodash" });
  const alpha = drafts.alpha;
  drafts = updateProjectDraft(drafts, "beta", { task: "Address feedback", followUpOf: "beta-parent" });
  assert.equal(drafts.alpha, alpha);
  assert.equal(drafts.beta.securityPackage, "");
  assert.equal(drafts.alpha.followUpOf, "");
  assert.equal(drafts.beta.followUpOf, "beta-parent");
  const submitted = drafts.beta;
  drafts = updateProjectDraft(drafts, "beta", { task: "Another task while the request returns" });
  assert.equal(clearSubmittedDraft(drafts, "beta", submitted), drafts, "late response keeps newer input");
  drafts = clearSubmittedDraft(drafts, "alpha", alpha);
  assert.equal(drafts.alpha, undefined);
  assert.equal(drafts.beta.task, "Another task while the request returns");
  assert.deepEqual(retainProjectDrafts(drafts, ["alpha"]), {}, "deleted projects drop metadata and text");
});

test("clearing a draft or choosing a read-only task clears change metadata", () => {
  const original = updateProjectDraft({}, "alpha", { task: "Fix dependency", securityPackage: "lodash", followUpOf: "parent" });
  for (const patch of [{ task: "" }, { taskKind: "ask" as const }, { taskKind: "verify" as const }]) {
    const next = updateProjectDraft(original, "alpha", patch).alpha;
    assert.equal(next.securityPackage, ""); assert.equal(next.followUpOf, "");
  }
  assert.equal(updateProjectDraft(original, "", { task: "orphan" }), original);
});
