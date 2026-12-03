import test from "node:test";
import assert from "node:assert/strict";
import { candidateEligibility, candidateVerified, verifyVerdict } from "../server/verification";
import { ContributionService, type CommandRunner } from "../server/contribution";
import { testIntegrityFlags } from "../server/verify-integrity";
import type { Project, Run } from "../server/types";

const base = "a".repeat(40), candidate = "b".repeat(40);
const command = { command: "node", args: ["--test"] };
const check = { command, code: 0, at: "", output: "", commitSha: candidate };
function eligible(): Run {
  return { kind: "change", id: "candidate", projectId: "project", task: "Repair parser", status: "awaiting_memory", baseSha: base, candidateSha: candidate, reviewedSha: candidate,
    checks: [check], baseline: { startedAt: "", checks: [{ ...check, commitSha: base }], plan: [command] }, phases: [{ id: "review", status: "done", detail: "" }], findings: [],
    integrity: { baseSha: base, candidateSha: candidate, flags: [] }, changedFiles: ["parser.ts"], events: [] } as unknown as Run;
}
const changes: Record<string, Partial<Run>> = {
  missingCheckSha: { checks: [{ ...check, commitSha: undefined }] },
  wrongCheckSha: { checks: [{ ...check, commitSha: base }] },
  reviewError: { reviewError: "Reviewer failed" },
  skippedReview: { phases: [{ id: "review", status: "skipped", detail: "Best effort" }] },
  incompleteReview: { reviewEvidence: { engine: "model", commit: candidate, coverage: "incomplete", files: [] } },
  wrongReviewEvidence: { reviewEvidence: { engine: "model", commit: base, coverage: "complete", files: [] } },
  missingIntegrity: { integrity: undefined },
  staleIntegrity: { integrity: { baseSha: base, candidateSha: base, flags: [] } },
  weakenedTests: { integrity: { baseSha: base, candidateSha: candidate, flags: [{ file: "test/parser.test.ts", kind: "tests_skipped", reason: "Test skipped" }] } },
  partialPlan: { baseline: { startedAt: "", checks: [], plan: [command, command] } },
  substitutedCheck: { checks: [{ ...check, command: { command: "npm", args: ["run", "build"] } }] },
};
test("one eligibility result refuses incomplete evidence in Verify, publish and follow-up", async () => {
  const writes: string[] = [];
  const runner: CommandRunner = async spec => {
    if (spec.args.some(arg => ["push", "fork", "create", "commit-tree"].includes(arg))) writes.push(spec.args.join(" "));
    const stdout = spec.args[0] === "rev-parse" ? base : spec.args[0] === "api" ? "owner" : spec.args[1] === "user.name" ? "Owner" : spec.args[1] === "user.email" ? "owner@example.com" : "";
    return { code: 0, stdout, output: stdout };
  };
  const service = new ContributionService("unused", runner, () => "gh");
  const project = { id: "project", path: ".", sourceUrl: "https://github.com/owner/repo.git", baseBranch: "main" } as Project;
  const parent = { ...eligible(), contribution: { sha: base, upstream: "owner/repo", head: "owner:change", number: 1, url: "https://github.com/owner/repo/pull/1", openedAt: "", draft: true as const } };
  assert.equal(candidateVerified(eligible()), true);
  for (const [name, change] of Object.entries(changes)) {
    const run = { ...eligible(), ...change };
    assert.equal(candidateEligibility(run).eligible, false, name);
    assert.notEqual(verifyVerdict(run).status, "verified", name);
    assert.equal((await service.preview(run, project)).ready, false, name);
    assert.equal((await service.previewUpdate(run, parent, project)).ready, false, name);
    await assert.rejects(service.publish(run, project, { title: "Parser fix", body: "Fix and test the parser.", policyDigest: "" }), /not verified/, name);
    await assert.rejects(service.update(run, parent, project, { message: "Parser fix", policyDigest: "" }), /not verified/, name);
  }
  assert.deepEqual(writes, []);
});

function diff(file: string, before: string, after: string) { return `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1 +1 @@\n-${before}\n+${after}\n`; }
test("integrity catches disabled tests and test discovery changes while permitting added regressions", () => {
  for (const line of ["test.skip('sum', () => expect(sum()).toBe(5))", "describe.only('sum', () => {})", "test('sum', { skip: true }, () => {})", "@pytest.mark.skip", "t.Skip(\"later\")"]) {
    assert.ok(testIntegrityFlags("M\ttests/sum.test.ts", diff("tests/sum.test.ts", "test('sum', () => expect(sum()).toBe(5))", line)).some(flag => flag.kind === "tests_skipped"), line);
  }
  assert.equal(testIntegrityFlags("M\tvitest.config.ts", diff("vitest.config.ts", "export default {}", "export default { exclude: ['tests/**'] }")).at(0)?.kind, "test_config_changed");
  assert.equal(testIntegrityFlags("M\tpackage.json", diff("package.json", '"test": "node --test"', '"test": "echo ok"')).at(0)?.kind, "test_config_changed");
  assert.deepEqual(testIntegrityFlags("A\ttests/new.test.ts", diff("tests/new.test.ts", "", "test('regression', () => expect(sum()).toBe(5))")), []);
  assert.deepEqual(testIntegrityFlags("M\tpackage.json", diff("package.json", '"lodash": "4.17.20"', '"lodash": "4.17.21"')), []);
});
