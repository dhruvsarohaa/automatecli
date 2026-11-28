import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import type { Project, Run, Settings, StoreData } from "../../server/types";
import type { Contribution, ContributionPreview, PublicationOperation, UpdatePreview } from "../../server/contribution";
import type { ContributionPolicy } from "../../server/contribution-policy";
import type { ContributionStatus } from "../../server/contribution-status";

// Production UI, deterministic intercepted APIs. No Store, model, credentials or customer repository is opened.
const output = path.resolve("test-results/saas-second-batch");
await mkdir(output, { recursive: true });
const reserve = createServer(); await new Promise<void>(resolve => reserve.listen(0, "127.0.0.1", resolve));
const port = (reserve.address() as { port: number }).port; await new Promise<void>(resolve => reserve.close(() => resolve()));
const origin = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
let serverLog = "", browser: Browser | undefined;
server.stdout.on("data", data => { serverLog += data; }); server.stderr.on("data", data => { serverLog += data; });
const results: unknown[] = [];
const at = "2026-11-16T07:15:00Z", base = "b".repeat(40), policyDigest = "1".repeat(64);
const settings: Settings = { aider: { command: "fixture-aider", args: [] }, greptile: { command: "fixture-review", args: [] }, python: { command: "fixture-python", args: [] },
  model: "fixture-model", memoryProvider: "compatible", memoryMode: "local", graphRecall: false, memoryModel: "", embeddingModel: "", rerankerModel: "", memoryBaseUrl: "", embeddingBaseUrl: "",
  maxAttempts: 3, timeoutSeconds: 600, reviewMode: "selected-model", reviewPolicy: "required", learning: { enabled: true }, engineRegistry: { repair: "aider", review: "greptile", memory: "graphiti" } };
const project = (id: string): Project => ({ id, name: `fixture/${id}`, path: `/fixture/${id}`, namespace: id, sourceUrl: `https://github.com/fixture/${id}.git`, baseBranch: "main", language: "TypeScript", createdAt: at,
  checks: [{ command: "node", args: ["--test"] }], setup: [], contextPolicy: "local-only", visibility: "private", runtime: { mode: "host", toolchain: "node", requirements: [], notes: [] } });
const run = (id: string, projectId: string, sha: string): Run => ({ id, projectId, projectName: `fixture/${projectId}`, kind: "change", task: `${projectId} regression repair`, createdAt: at, updatedAt: at, status: "completed", phases: ["prepare", "diagnose", "edit", "validate", "review"].map(id => ({ id: id as Run["phases"][number]["id"], status: "done", detail: "Deterministic browser fixture" })),
  attempt: 1, branch: `fixture/${id}`, worktree: `/fixture/worktrees/${id}`, baseSha: base, candidateSha: sha, reviewedSha: sha, settings, facts: [], findings: [], checks: [{ command: { command: "node", args: ["--test"] }, code: 0, output: "One fixture test passed", at, commitSha: sha }],
  baseline: { startedAt: at, completedAt: at, plan: [{ command: "node", args: ["--test"] }], checks: [{ command: { command: "node", args: ["--test"] }, code: 1, output: "Fixture baseline failed", at, commitSha: base }] },
  integrity: { baseSha: base, candidateSha: sha, flags: [] }, reviewEvidence: { engine: "fixture-reviewer", commit: sha, coverage: "complete", files: ["src/value.ts"] }, diff: "diff --git a/src/value.ts b/src/value.ts\n--- a/src/value.ts\n+++ b/src/value.ts\n@@ -1 +1 @@\n-export const value = 1;\n+export const value = 2;\n", changedFiles: ["src/value.ts"], events: [] });
const policy: ContributionPolicy = { ai: { stance: "permitted", evidence: { file: "CONTRIBUTING.md", line: 3, quote: "AI-assisted changes are permitted when checked and reviewed." } }, readStatus: "complete", readErrors: [], digest: policyDigest, sourceSha: base,
  contributing: "CONTRIBUTING.md", signOff: { required: false }, cla: { required: false }, conventionalCommits: false, filesRead: ["CONTRIBUTING.md"] };
const status = (feedback: ContributionStatus["feedback"]): ContributionStatus => ({ checkedAt: at, state: "open", ci: { state: "passing", failing: [], total: 1 }, reviewDecision: "", headSha: "c".repeat(40), headBranch: "approved-repair", headOwner: "fixture-owner", feedback });
const pull = (title: string, number = 7): Contribution => ({ url: `https://github.com/fixture/beta/pull/${number}`, number, upstream: "fixture/beta", head: "fixture-owner:approved-repair", sha: "c".repeat(40), openedAt: at, draft: true, title });
async function nav(page: Page, name: string) { await page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name, exact: true }).click(); }
async function selectProject(page: Page, id: string) { await page.locator(`.repository-item[title="fixture/${id}"]`).click(); await nav(page, "Workbench"); }
async function checkWidth(page: Page, label: string) { assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `No horizontal document overflow: ${label}`); }
try {
  const deadline = Date.now() + 30_000;
  while (true) {
    if (server.exitCode !== null) throw Error(serverLog);
    try { if ((await fetch(`${origin}/workspace`)).ok) break; } catch { /* Server startup. */ }
    if (Date.now() > deadline) throw Error(`Next startup timed out: ${serverLog}`);
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  browser = await chromium.launch({ headless: true, ...(process.env.BROWSER_CHANNEL ? { channel: process.env.BROWSER_CHANNEL } : process.platform === "win32" ? { channel: "chrome" } : {}) });
  for (const width of [1280, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    const errors: string[] = [], requests: { route: string; method: string; data?: Record<string, unknown> }[] = [];
    page.on("pageerror", error => { errors.push(error.message); console.error("Browser error:", error.message); });
    const source = run("publish-run", "alpha", "a".repeat(40)), follow = { ...run("follow-run", "beta", "f".repeat(40)), followUpOf: "beta-parent", baseSha: "c".repeat(40), integrity: { baseSha: "c".repeat(40), candidateSha: "f".repeat(40), flags: [] } };
    follow.baseline!.checks = follow.baseline!.checks.map(check => ({ ...check, commitSha: follow.baseSha }));
    const state: StoreData = { schemaVersion: 3, settings, projects: [project("alpha"), project("beta")], runs: [source, follow], imports: [], recovery: { reason: "Primary JSON was truncated; a valid backup was recovered.", restoredFrom: "backups/state-2026-11-16.json", preservedState: "state.corrupt-browser-fixture.json" } };
    const operations = new Map<string, PublicationOperation>(); let prepares = 0, publications = 0, updates = 0, issueReads = 0;
    const parent = pull("Current review request"), old = pull("Resolved discussion", 8);
    parent.status = status([{ id: "current", kind: "inline", author: "maintainer", bot: false, body: "Current review request: handle zero values.", file: "src/value.ts", line: 4, at },
      { id: "resolved", kind: "inline", author: "maintainer", bot: false, body: "Resolved request should not appear", at, resolved: true },
      { id: "stale", kind: "review", author: "maintainer", bot: false, body: "Stale request should not appear", at, stale: true }]);
    old.status = status([{ id: "resolved-old", kind: "inline", author: "maintainer", bot: false, body: "Resolved old request", at, resolved: true }, { id: "stale-old", kind: "review", author: "maintainer", bot: false, body: "Superseded old request", at, stale: true }]);
    await page.route("**/api/**", async route => {
      const url = new URL(route.request().url()), method = route.request().method(), data = method === "POST" ? route.request().postDataJSON() as Record<string, unknown> : undefined;
      requests.push({ route: `${url.pathname}${url.search}`, method, ...(data ? { data } : {}) });
      const reply = (json: unknown, statusCode = 200) => route.fulfill({ status: statusCode, contentType: "application/json", body: JSON.stringify(json) });
      if (url.pathname === "/api/state/lightweight") return reply(state);
      if (url.pathname === "/api/runs/publish-run") return reply(source);
      if (url.pathname === "/api/runs/follow-run") return reply(follow);
      const contribution = url.pathname.match(/^\/api\/runs\/(publish-run|follow-run)\/contribution$/);
      if (contribution) {
        const id = contribution[1], child = id === follow.id, current = child ? follow : source;
        if (method === "GET") {
          const operation = operations.get(id);
          const ownUpdateReachedGitHub = child && parent.status?.headSha === operation?.sha && operation?.stage === "reconciliation-required";
          const updateReady = !child || parent.status?.headSha === current.baseSha || ownUpdateReachedGitHub;
          const preview: ContributionPreview | UpdatePreview = child
            ? { mode: "update", ready: updateReady, blockers: updateReady ? [] : ["The pull request has moved on since this run started."], parent, identity: { name: "Fixture author", email: "fixture@example.test" }, title: "Address review feedback", files: current.changedFiles, policy, operation }
            : { ready: true, blockers: [], upstream: "fixture/alpha", base: "main", login: "fixture-owner", head: "approved-repair", needsFork: true, identity: { name: "Fixture author", email: "fixture@example.test" }, title: "Repair alpha regression", body: "I reviewed this bounded change and its complete evidence. This repair was prepared with AI assistance.", files: current.changedFiles, policy, operation };
          return reply(preview);
        }
        if (data?.action === "prepare") {
          prepares++;
          const sha = (child ? "e" : prepares === 1 ? "d" : "9").repeat(40), digest = String(prepares).repeat(64).slice(0, 64);
          const operation: PublicationOperation = { version: 1, id: `operation-${prepares}`, runId: id, projectId: current.projectId, mode: child ? "update" : "publish", ...(child ? { parentRunId: "beta-parent" } : {}), stage: "prepared", createdAt: at, updatedAt: at, expiresAt: "2026-11-16T09:15:00Z", digest,
            candidateSha: current.candidateSha, tree: "8".repeat(40), parentSha: current.baseSha, sha, upstream: child ? "fixture/beta" : "fixture/alpha", base: "main", remoteBaseSha: base, owner: "fixture-owner", branch: "approved-repair", expectedHead: child ? parent.sha : null,
            actor: "fixture-owner", identity: { name: "Fixture author", email: "fixture@example.test" }, policyDigest, policyConfirmed: false, claSigned: false, title: String(data.title), body: String(data.body || ""), needsFork: !child,
            evidence: { runId: `verification-${id}-${prepares}`, candidateSha: sha, baseSha: current.baseSha, checks: current.checks.map(check => ({ ...check, commitSha: sha })), baseline: current.baseline, reviewedSha: sha, reviewEvidence: { engine: "fixture-reviewer", commit: sha, coverage: "complete", files: current.changedFiles }, integrity: { baseSha: current.baseSha, candidateSha: sha, flags: [] }, findings: [], phases: current.phases } };
          operations.set(id, operation); return reply(operation);
        }
        const operation = operations.get(id)!;
        assert.equal(data?.confirm, true); assert.equal(data?.operationDigest, operation.digest);
        assert.equal(data?.title, operation.title); assert.equal(data?.policyDigest, policyDigest);
        if (child) {
          updates++;
          if (updates === 1) { parent.status!.headSha = operation.sha; operations.set(id, { ...operation, stage: "reconciliation-required", resumeStage: "branch-confirmed", error: "Fixture lost the push response; the approved commit is retained." }); return reply({ error: "Push response was lost. Resume the same operation to reconcile it." }, 400); }
          return reply({ ...parent, sha: operation.sha, updated: true });
        }
        publications++;
        if (publications === 1) { operations.set(id, { ...operation, stage: "reconciliation-required", resumeStage: "branch-confirmed", error: "Fixture lost the PR response; the approved branch is retained." }); return reply({ error: "Publication response was lost. Resume the same operation to reconcile it." }, 400); }
        return reply({ ...pull(operation.title, 77), upstream: "fixture/alpha", url: "https://github.com/fixture/alpha/pull/77", head: "fixture-owner:approved-repair", sha: operation.sha });
      }
      if (url.pathname.endsWith("/issues")) {
        issueReads++;
        return reply({ issues: [{ id: "finding-alpha", source: "security", securityPackage: "fixture-dependency", title: "Fixture dependency advisory", body: "A retained finding from the last successful scan.", difficulty: "easy", reason: "Retained baseline advisory evidence", severity: "high", updatedAt: at }], total: 1, counts: { all: 1, easy: 1, medium: 0, hard: 0 }, github: { status: "not_connected", count: 0, detail: "GitHub issue data is omitted from this fixture." },
          security: { status: "stale", total: 1, scanner: "npm audit", scannerVersion: "11.20.0", scannedAt: at, detail: "The package lockfile changed after the last successful scan.", counts: { critical: 0, high: 1, moderate: 0, low: 0, info: 0 }, source: { revision: "7".repeat(40), lockfileSha256: "6".repeat(64) }, advisorySha256: "5".repeat(64), lastAttempt: { at, status: "failed", detail: "Fixture registry timeout" }, advisoryChanged: true, sourceUnchangedSincePreviousSuccess: true } });
      }
      if (url.pathname === "/api/contributions" || url.pathname === "/api/contributions/refresh") return reply({ items: [
        { runId: "beta-parent", projectId: "beta", projectName: "fixture/beta", task: "Current review request", contribution: parent, followUpTask: "Address current review only: handle zero values." },
        { runId: "resolved-parent", projectId: "beta", projectName: "fixture/beta", task: "Resolved discussion", contribution: old, followUpTask: "" },
      ] });
      if (url.pathname.endsWith("/overview")) return reply({ commitSha: base, snapshot: { dirty: false, files: 3, inspectedAt: at }, detected: { language: "TypeScript" }, modules: [], structure: [], tests: { total: 0, passed: 0, failed: 0 }, suggestedQuestions: [], readme: { excerpt: "Fixture repository" } });
      if (url.pathname.endsWith("/credentials")) return reply({ keys: [] });
      if (url.pathname.endsWith("/engines")) return reply({ attributions: [], notices: [] });
      return reply({ error: "Optional data is unavailable in this deterministic browser fixture." }, 503);
    });
    await page.goto(`${origin}/workspace`, { waitUntil: "networkidle" });
    await page.getByText("Local state was restored from a backup.", { exact: false }).waitFor();
    assert.equal(await page.getByText("backups/state-2026-11-16.json", { exact: true }).count(), 1);
    await page.getByRole("button", { name: "Prepare pull request", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Open a draft pull request" });
    await dialog.locator("#contribution-title").waitFor();
    assert.equal(await dialog.getByRole("checkbox", { name: /Publish this checked commit/ }).count(), 0);
    assert.equal(await dialog.getByRole("button", { name: "Open draft pull request", exact: true }).count(), 0);
    await dialog.locator("#contribution-title").fill("Keep zero values in alpha");
    await dialog.getByRole("button", { name: "Check final commit", exact: true }).click();
    await dialog.getByText("Final commit checked and reviewed", { exact: true }).waitFor();
    const firstPrepare = requests.find(request => request.data?.action === "prepare")!.data!;
    assert.equal(firstPrepare.confirm, undefined); assert.equal(firstPrepare.operationDigest, undefined);
    assert.equal(await dialog.getByRole("button", { name: "Open draft pull request", exact: true }).isDisabled(), true);
    assert.equal(await dialog.getByRole("checkbox", { name: /Publish this checked commit/ }).isChecked(), false);
    await dialog.locator("#contribution-title").fill("Keep zero values with the approved title");
    await dialog.getByText("Final commit checked and reviewed", { exact: true }).waitFor({ state: "hidden" });
    assert.equal(await dialog.getByRole("checkbox", { name: /Publish this checked commit/ }).count(), 0);
    assert.equal(await dialog.getByRole("button", { name: "Open draft pull request", exact: true }).count(), 0);
    await dialog.getByRole("button", { name: "Check final commit", exact: true }).click();
    await dialog.getByText("Final commit checked and reviewed", { exact: true }).waitFor();
    const prepared = operations.get(source.id)!;
    assert.match(await dialog.locator("[role=status]").innerText(), new RegExp(prepared.sha!.slice(0, 12)));
    assert.equal(await dialog.getByRole("link", { name: "Verification evidence", exact: true }).getAttribute("href"), `/api/runs/${prepared.evidence!.runId}/evidence.md`);
    await checkWidth(page, "prepared publication"); await page.screenshot({ path: path.join(output, `prepared-publication-${width}.png`), fullPage: false });
    await dialog.getByRole("checkbox", { name: /Publish this checked commit/ }).check();
    await dialog.getByRole("button", { name: "Open draft pull request", exact: true }).click();
    await dialog.getByRole("button", { name: "Resume publication", exact: true }).waitFor();
    assert.equal(await dialog.getByRole("checkbox", { name: /Publish this checked commit/ }).isChecked(), false);
    assert.equal(await dialog.getByRole("button", { name: "Resume publication", exact: true }).isDisabled(), true);
    await page.screenshot({ path: path.join(output, `publication-reconciliation-${width}.png`), fullPage: false });
    await dialog.getByRole("checkbox", { name: /Publish this checked commit/ }).check();
    await dialog.getByRole("button", { name: "Resume publication", exact: true }).click();
    await page.getByText("Draft pull request #77", { exact: true }).waitFor();
    assert.equal(publications, 2);
    const publishRequests = requests.filter(request => request.route.endsWith("publish-run/contribution") && request.data?.confirm === true);
    assert.deepEqual(publishRequests.map(request => request.data?.operationDigest), [prepared.digest, prepared.digest]);

    await selectProject(page, "beta"); await page.getByRole("button", { name: "Prepare update", exact: true }).click();
    const update = page.getByRole("dialog", { name: "Add a commit to the pull request" });
    await update.locator("#update-title").waitFor();
    assert.equal(await update.getByRole("button", { name: "Push commit", exact: true }).count(), 0);
    await update.locator("#update-title").fill("Handle zero values from current review");
    await update.getByRole("button", { name: "Check final commit", exact: true }).click();
    await update.getByText("Final commit checked and reviewed", { exact: true }).waitFor();
    assert.equal(await update.getByRole("button", { name: "Push commit", exact: true }).isDisabled(), true);
    const preparedUpdate = operations.get(follow.id)!;
    const updatePrepare = requests.find(request => request.route.endsWith("follow-run/contribution") && request.data?.action === "prepare")!.data!;
    assert.equal(updatePrepare.confirm, undefined); assert.equal(updatePrepare.operationDigest, undefined);
    assert.equal(await update.getByRole("link", { name: "Verification evidence", exact: true }).getAttribute("href"), `/api/runs/${preparedUpdate.evidence!.runId}/evidence.md`);
    await checkWidth(page, "prepared update"); await page.screenshot({ path: path.join(output, `prepared-update-${width}.png`), fullPage: false });
    await update.getByRole("checkbox", { name: /Push this checked commit/ }).check();
    await update.getByRole("button", { name: "Push commit", exact: true }).click();
    await update.getByRole("button", { name: "Resume update", exact: true }).waitFor();
    assert.equal(parent.status?.headSha, preparedUpdate.sha, "the remote head advanced even though its push response was lost");
    assert.notEqual(parent.status?.headSha, follow.baseSha, "the retry must reconcile its own pushed revision rather than treating it as unrelated movement");
    assert.equal(await update.getByRole("checkbox", { name: /Push this checked commit/ }).isChecked(), false);
    await update.getByRole("checkbox", { name: /Push this checked commit/ }).check();
    await update.getByRole("button", { name: "Resume update", exact: true }).click();
    await page.getByText("Pushed to the pull request", { exact: true }).waitFor();
    const updateRequests = requests.filter(request => request.route.endsWith("follow-run/contribution") && request.data?.confirm === true);
    assert.deepEqual(updateRequests.map(request => request.data?.operationDigest), [preparedUpdate.digest, preparedUpdate.digest]);

    await selectProject(page, "alpha"); await nav(page, "Project");
    await page.getByRole("group", { name: "Project view" }).getByRole("button", { name: "Issues", exact: true }).click();
    const scan = page.locator(".security-scan");
    await scan.getByText("Dependency evidence is out of date", { exact: true }).waitFor();
    assert.equal(await scan.getAttribute("data-status"), "stale");
    assert.match(await scan.innerText(), /Last attempt failed.*last successful result is retained/s);
    assert.match(await scan.innerText(), /Source.*777777777777.*lockfile.*666666666666.*advisories.*555555555555/s);
    assert.match(await scan.innerText(), /advisory feed changed while the source stayed the same/);
    const reads = issueReads;
    await page.getByRole("button", { name: "Refresh project evidence", exact: true }).click();
    await scan.getByText("Dependency evidence is out of date", { exact: true }).waitFor();
    assert.ok(issueReads > reads); assert.equal(await scan.getAttribute("data-status"), "stale");
    assert.equal(requests.filter(request => request.method === "POST" && request.route.endsWith("security-scan")).length, 0, "refreshing the panel does not fabricate a successful rescan");
    await checkWidth(page, "stale dependency evidence"); await page.screenshot({ path: path.join(output, `dependency-evidence-${width}.png`), fullPage: true });

    await nav(page, "Contributions");
    const current = page.locator(".contribution-item").filter({ has: page.getByRole("heading", { name: "Current review request", exact: true }) });
    const resolved = page.locator(".contribution-item").filter({ has: page.getByRole("heading", { name: "Resolved discussion", exact: true }) });
    await current.getByRole("button", { name: "Address feedback", exact: true }).waitFor();
    await current.locator("summary").click();
    assert.equal(await current.locator("summary").innerText(), "1 reviewer comment");
    assert.match(await current.innerText(), /handle zero values/); assert.doesNotMatch(await current.innerText(), /Resolved request should not appear|Stale request should not appear/);
    assert.equal(await resolved.getByRole("button", { name: "Address feedback", exact: true }).count(), 0);
    assert.equal(await resolved.locator("summary").count(), 0);
    await checkWidth(page, "filtered contribution feedback"); await page.screenshot({ path: path.join(output, `feedback-and-recovery-${width}.png`), fullPage: true });
    await current.getByRole("button", { name: "Address feedback", exact: true }).click();
    await page.locator("#task").waitFor(); assert.equal(await page.locator("#task").inputValue(), "Address current review only: handle zero values.");
    assert.equal(requests.filter(request => request.route === "/api/runs" && request.method === "POST").length, 0);
    assert.deepEqual(errors, []);
    results.push({ width, exactCommitApproval: "passed", changedTitleInvalidatesPreparation: "passed", publicationRetry: "passed", updateRetry: "passed", staleScanRefresh: "passed", advisoryProvenance: "passed", feedbackFiltering: "passed", backupRecoveryNotice: "passed", prepares, publications, updates, errors });
    await page.close();
  }
  console.log(JSON.stringify(results, null, 2));
} finally {
  await browser?.close(); server.kill();
  await writeFile(path.join(output, "server.log"), serverLog);
  await writeFile(path.join(output, "results.json"), JSON.stringify(results, null, 2));
}
