import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { estimateDifficulty, githubRepository, IssueService, localIssues, sortIssues } from "../server/project-issues";
import type { Project, Run } from "../server/types";
import type { RepositorySnapshot } from "../server/repository-context";

const project: Project = { id: "issues", name: "Fixture", namespace: "issues_fixture", path: ".", sourceUrl: "https://github.com/example/fixture.git", createdAt: "2026-10-28T10:00:00Z", baseBranch: "main", language: "TypeScript", setup: [], checks: [] };
test("difficulty honors explicit repository labels and marks title inference as estimated", () => {
  assert.equal(estimateDifficulty("Architecture migration", ["good first issue"]).difficulty, "easy");
  assert.equal(estimateDifficulty("Architecture migration", ["good first issue"]).estimated, false);
  assert.equal(estimateDifficulty("Fix spelling").difficulty, "easy");
  assert.equal(estimateDifficulty("Migrate authentication service").difficulty, "hard");
  assert.equal(estimateDifficulty("Unexpected response").difficulty, "medium");
  assert.equal(estimateDifficulty("Unexpected response").estimated, true);
  assert.deepEqual(githubRepository("git@github.com:example/fixture.git"), { owner: "example", repo: "fixture" });
  assert.equal(githubRepository("https://github.com.evil.test/example/fixture"), null);
});
test("GitHub issues paginate, exclude pull requests, cache on disk and preserve stale evidence on failure", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "issues-cache-"));
  let calls = 0, unavailable = false;
  const fetcher = (async (input: string | URL | Request) => {
    calls++; if (unavailable) return new Response("Unavailable", { status: 403 });
    const page = new URL(String(input)).searchParams.get("page");
    return Response.json(page === "1" ? [{ number: 1, state: "open", title: "Authentication migration", labels: [], html_url: "https://github.com/example/fixture/issues/1" }, { number: 2, state: "open", title: "Pull request", pull_request: {}, labels: [] }] : [{ number: 3, state: "open", title: "Fix README typo", labels: [{ name: "good first issue" }] }, { number: 4, state: "closed", title: "Closed issue", labels: [] }], { headers: page === "1" ? { link: '<https://api.github.com/repos/example/fixture/issues?page=2>; rel="next"' } : {} });
  }) as typeof fetch;
  try {
    const service = new IssueService(directory, fetcher);
    const loaded = await service.github(project); assert.equal(loaded.status, "available"); assert.equal(loaded.issues.length, 2); assert.equal(loaded.issues[0].difficulty, "easy"); assert.equal(calls, 2);
    await service.github(project); assert.equal(calls, 2);
    const restored = new IssueService(directory, fetcher); await restored.github(project); assert.equal(calls, 2);
    unavailable = true; const failed = await restored.github(project, true);
    assert.equal(failed.status, "unavailable"); assert.equal(failed.stale, true); assert.equal(failed.issues.length, 2); assert.match(failed.detail!, /HTTP 403/);
    const afterFailure = calls;
    assert.equal((await restored.github(project)).status, "unavailable");
    assert.equal(calls, afterFailure, "filters must retain the outage state without repeating failed requests");
    const isolated = new IssueService(path.join(directory, "empty"), fetcher); const unknown = await isolated.github(project); assert.equal(unknown.status, "unavailable"); assert.equal(unknown.stale, false);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
test("local findings label historical check evidence and source annotations precisely", () => {
  const snapshot: RepositorySnapshot = { sha: "current", files: ["src/parser.ts"], texts: { "src/parser.ts": "// TODO: Document parser boundaries\nconst value = true;" }, languages: [], modules: [], dirty: false, inspectedAt: "2026-10-28T12:00:00Z", truncated: false };
  const runs = [{ id: "run", projectId: project.id, createdAt: "2026-10-28T11:00:00Z", checks: [{ command: { command: "npm", args: ["test"] }, code: 1, output: "Assertion failed", commitSha: "old", at: "2026-10-28T11:00:00Z" }], candidateSha: "old", findings: [] }] as unknown as Run[];
  const issues = sortIssues(localIssues(project, runs, snapshot));
  assert.equal(issues.length, 3);
  assert.match(issues.find(issue => issue.source === "check")!.body, /does not prove the current checkout fails/);
  assert.match(issues.find(issue => issue.source === "annotation")!.body, /not an independently verified bug/);
  assert.equal(issues.find(issue => issue.source === "annotation")!.line, 1);
});
