import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildProjectOverview, cleanReadmeExcerpt } from "../server/project-overview";
import { Store } from "../server/store";
import { Api } from "../server/api";
import { git } from "../server/process";
import type { Project, Run } from "../server/types";

test("cleanReadmeExcerpt strips markdown badges, images, and raw HTML while preserving readable prose", () => {
  const raw = [
    "# My Awesome Project",
    "[![Build Status](https://travis-ci.org/org/repo.svg)](https://travis-ci.org/org/repo)",
    "![Coverage](https://img.shields.io/badge/coverage-95%25-green)",
    "<div align=\"center\"><p>Fast and robust orchestrator.</p></div>",
    "",
    "This tool coordinates autonomous repairs and verification checks.",
    "Preserves context across runs.",
  ].join("\n");

  const cleaned = cleanReadmeExcerpt(raw);
  assert.match(cleaned, /My Awesome Project/);
  assert.match(cleaned, /This tool coordinates autonomous repairs/);
  assert.doesNotMatch(cleaned, /\[!\[/);
  assert.doesNotMatch(cleaned, /<div/);
  assert.doesNotMatch(cleaned, /img\.shields\.io/);
});

test("cleanReadmeExcerpt handles null, empty, or undefined input safely", () => {
  assert.equal(cleanReadmeExcerpt(""), "");
  assert.equal(cleanReadmeExcerpt(null as any), "");
  assert.equal(cleanReadmeExcerpt(undefined as any), "");
});

test("escaped README headings do not become a project description", () => {
  const text = cleanReadmeExcerpt('\\# TruthLens\n\nA fact-checking research project.\n\n\\- \\*\\*Features\\*\\*');
  assert.ok(text.startsWith('# TruthLens'));
  assert.ok(!text.includes('\\#'));
  assert.equal(text.split(/\n\n/).find(line => !/^(#|[-*] )/.test(line)), 'A fact-checking research project.');
});

test("buildProjectOverview builds full overview with README, detected repo facts, and accepted conventions", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "overview-test-"));
  try {
    // 1. Create a git repo with README.md and package.json
    await git(dir, ["init", "-b", "main"]);
    await git(dir, ["config", "user.name", "Tester"]);
    await git(dir, ["config", "user.email", "test@example.com"]);

    await writeFile(
      path.join(dir, "README.md"),
      "# Widget Engine\n\nA resilient engine for automating widget repair and verification.\n"
    );
    await writeFile(
      path.join(dir, "package.json"),
      JSON.stringify({
        name: "widget-engine",
        scripts: {
          test: "node --test",
          build: "tsc",
          lint: "eslint .",
        },
      }, null, 2)
    );

    await git(dir, ["add", "-A"]);
    await git(dir, ["commit", "-m", "Initial commit"]);
    const commitSha = (await git(dir, ["rev-parse", "HEAD"])).trim();

    const mockProject: Project = {
      id: "p-test-1",
      name: "widget-engine",
      path: dir,
      namespace: "ns_test_1",
      baseBranch: "main",
      language: "TypeScript",
      createdAt: new Date().toISOString(),
      setup: [{ command: "npm", args: ["ci"] }],
      checks: [{ command: "npm", args: ["test"] }],
      runtime: {
        mode: "host",
        toolchain: "Node.js",
        requirements: ["node"],
        notes: [],
      },
    };

    const mockRuns: Run[] = [
      {
        id: "r1",
        projectId: "p-test-1",
        projectName: "widget-engine",
        task: "Fix widget sum calculation",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        status: "completed",
        phases: [],
        attempt: 1,
        branch: "attempt-1",
        worktree: dir,
        baseSha: commitSha,
        candidateSha: commitSha,
        reviewedSha: commitSha,
        settings: {} as any,
        facts: [],
        findings: [],
        checks: [],
        diff: "",
        changedFiles: [],
        events: [],
        memoryNote: "Always preserve BigInt precision when calculating sums.",
      },
    ];

    const overview = await buildProjectOverview(mockProject, mockRuns);

    // Assert README section
    assert.equal(overview.projectId, "p-test-1");
    assert.equal(overview.readme.present, true);
    assert.match(overview.readme.excerpt, /Widget Engine/);
    assert.equal(overview.readme.commitSha, commitSha.slice(0, 12));
    assert.equal(overview.readme.sourceLabel, "From README");

    // Assert Detected from repo section
    assert.equal(overview.detected.language, "TypeScript");
    assert.equal(overview.detected.toolchain, "Node.js");
    assert.equal(overview.detected.testCommand, "npm test");
    assert.equal(overview.detected.sourceLabel, "Detected from repo");
    assert.ok(overview.detected.scripts);
    assert.equal(overview.detected.scripts?.test, "node --test");
    assert.equal(overview.detected.scripts?.build, "tsc");

    // Assert Accepted by you section
    assert.equal(overview.acceptedConventions.count, 1);
    assert.equal(overview.acceptedConventions.sourceLabel, "Accepted by you");
    assert.equal(overview.acceptedConventions.conventions[0].note, "Always preserve BigInt precision when calculating sums.");
    assert.equal(overview.acceptedConventions.conventions[0].sourceLabel, "Accepted by you");

    // Assert Suggested questions
    assert.equal(overview.suggestedQuestions.length, 3);
    assert.ok(overview.suggestedQuestions.includes("What conventions have been accepted?"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("Api exposes GET /api/projects/:id/overview endpoint", async () => {
  const storeDir = await mkdtemp(path.join(tmpdir(), "store-test-"));
  const repoDir = await mkdtemp(path.join(tmpdir(), "repo-test-"));

  try {
    await git(repoDir, ["init", "-b", "main"]);
    await git(repoDir, ["config", "user.name", "Tester"]);
    await git(repoDir, ["config", "user.email", "test@example.com"]);
    await writeFile(path.join(repoDir, "README.md"), "# API Overview Test\nDocumentation here.\n");
    await git(repoDir, ["add", "-A"]);
    await git(repoDir, ["commit", "-m", "init"]);

    const store = new Store(storeDir);
    await store.load();

    const project: Project = {
      id: "proj-123",
      name: "test-proj",
      path: repoDir,
      namespace: "ns_123",
      baseBranch: "main",
      language: "JavaScript",
      createdAt: new Date().toISOString(),
      setup: [],
      checks: [{ command: "node", args: ["--test"] }],
    };
    store.data.projects.push(project);
    await store.save();

    const api = new Api(store, "http://127.0.0.1:3000");

    let status = 0;
    let payload = "";
    const mockReq: any = {
      method: "GET",
      url: "/api/projects/proj-123/overview",
      headers: { host: "127.0.0.1:3000" },
    };
    const mockRes: any = {
      writeHead: (code: number) => { status = code; },
      end: (data: string) => { payload = data; },
      setHeader: () => {},
    };

    await api.handle(mockReq, mockRes);
    await api.intelligence.wait("proj-123");
    assert.equal(status, 200);
    const data = JSON.parse(payload);
    assert.equal(typeof data.summary, "object");
    assert.equal(data.summary.whatItDoes.length, 2);
    assert.ok(Array.isArray(data.claimEvidence));
    assert.ok(data.claimEvidence.some((claim: { path: string; basis: string[] }) => claim.path === "/whatItDoes/0" && claim.basis.includes("inspection")));
    assert.deepEqual(Object.keys(data.summary).sort(), ["whatItDoes", "coreFeatures", "mainWorkflows", "architecture", "gettingStarted", "contributionStartingPoints", "unknowns"].sort());
    assert.equal(data.projectId, "proj-123");
    assert.equal(data.readme.present, true);
    assert.match(data.readme.excerpt, /API Overview Test/);
    assert.equal(data.detected.testCommand, "node --test");
    assert.equal(data.readme.sourceLabel, "From README");
    assert.equal(data.detected.sourceLabel, "Detected from repo");
    assert.equal(data.acceptedConventions.sourceLabel, "Accepted by you");
  } finally {
    await rm(storeDir, { recursive: true, force: true });
    await rm(repoDir, { recursive: true, force: true });
  }
});
