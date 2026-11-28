import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Page } from "playwright";
import { defaults } from "../../server/store";
import { describeModelTimeout } from "../../server/model-timeout";
import { timeoutSetting, timeoutSettingLocation } from "../../server/ui-routes";
import type { Project, StoreData } from "../../server/types";

// Deterministic UI integration: every API call is intercepted. No Store, model, GitHub or customer repository is opened.
const output = path.resolve("test-results/saas-first-batch");
await mkdir(output, { recursive: true });
const reserve = createServer(); await new Promise<void>(resolve => reserve.listen(0, "127.0.0.1", resolve));
const port = (reserve.address() as { port: number }).port; await new Promise<void>(resolve => reserve.close(() => resolve()));
const origin = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
let serverLog = ""; server.stdout.on("data", data => { serverLog += data; }); server.stderr.on("data", data => { serverLog += data; });
const browser = await chromium.launch({ headless: true, ...(process.env.BROWSER_CHANNEL ? { channel: process.env.BROWSER_CHANNEL } : process.platform === "win32" ? { channel: "chrome" } : {}) });
const results: unknown[] = [];
const project = (id: string): Project => ({ id, name: `fixture/${id}`, path: `/fixture/${id}`, namespace: id, baseBranch: "main", language: "TypeScript", createdAt: "2026-11-16T00:00:00Z", checks: [{ command: "node", args: ["--test"] }], setup: [], contextPolicy: "local-only" });
async function visible(page: Page, selector: string) { await page.locator(selector).waitFor({ state: "visible" }); }
async function selectProject(page: Page, id: string) { await page.locator(`.repository-item[title="fixture/${id}"]`).click(); await page.getByRole("navigation").getByRole("button", { name: "Workbench", exact: true }).click(); }
try {
  const deadline = Date.now() + 30_000;
  while (true) {
    if (server.exitCode !== null) throw Error(serverLog);
    try { if ((await fetch(`${origin}/workspace`)).ok) break; } catch { /* Server startup. */ }
    if (Date.now() > deadline) throw Error(`Next startup timed out: ${serverLog}`);
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  for (const width of [1280, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    const errors: string[] = [], submissions: Record<string, unknown>[] = [];
    page.on("pageerror", error => { errors.push(error.message); console.error("Browser error:", error.message); });
    const state: StoreData = { settings: { ...defaults(), model: "fixture-model", memoryMode: "local", graphRecall: false }, projects: [project("alpha"), project("beta")], runs: [], imports: [] };
    const timeout = describeModelTimeout({ step: "Planning", model: "fixture-model", waitedMs: 90_000, local: true, fromSetting: true, settingSeconds: 90 });
    let releaseSubmission: (() => void) | undefined;
    let delaySubmission = false;
    await page.route("**/api/**", async route => {
      const url = new URL(route.request().url()), method = route.request().method();
      const reply = (json: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(json) });
      if (url.pathname === "/api/state/lightweight") return reply(state);
      if (url.pathname === "/api/runs" && method === "POST") {
        submissions.push(route.request().postDataJSON());
        if (delaySubmission) await new Promise<void>(resolve => { releaseSubmission = resolve; });
        return reply({ error: timeout }, 400);
      }
      if (url.pathname.endsWith("/issues")) return reply({ issues: [{ id: "finding-alpha", source: "security", securityPackage: "lodash", title: "lodash advisory fixture", body: "Fixture advisory", difficulty: "easy", reason: "Test fixture", severity: "high", updatedAt: "2026-11-16T00:00:00Z" }], total: 1, counts: { all: 1, easy: 1, medium: 0, hard: 0 }, github: { status: "not_connected", count: 0, detail: "Fixture data" }, security: { status: "findings", total: 1, scanner: "npm audit", counts: { critical: 0, high: 1, moderate: 0, low: 0, info: 0 } } });
      if (url.pathname === "/api/contributions") return reply({ items: [{ runId: "beta-parent", projectId: "beta", projectName: "fixture/beta", task: "Fix parser", followUpTask: "Address the beta pull request feedback", contribution: { number: 7, url: "https://github.com/fixture/beta/pull/7", upstream: "fixture/beta", head: "owner:fix", sha: "a".repeat(40), openedAt: "2026-11-16T00:00:00Z", draft: true, status: { state: "open", checkedAt: "2026-11-16T00:00:00Z", ci: { state: "failing", failing: ["test"], total: 1 }, feedback: [] } } }] });
      if (url.pathname.endsWith("/overview")) return reply({ commitSha: "a".repeat(40), snapshot: { dirty: false, files: 3, inspectedAt: "2026-11-16T00:00:00Z" }, detected: { language: "TypeScript" }, modules: [], structure: [], tests: { total: 0, passed: 0, failed: 0 }, suggestedQuestions: [], readme: { excerpt: "Fixture repository" } });
      if (url.pathname.endsWith("/credentials")) return reply({ keys: [] });
      if (url.pathname.endsWith("/engines")) return reply({ attributions: [], notices: [] });
      // Auxiliary panels may request optional data; a clear error is safer than inventing a successful shape.
      return reply({ error: "Optional data is unavailable in this browser fixture." }, 503);
    });
    await page.goto(`${origin}/workspace`, { waitUntil: "networkidle" });
    await visible(page, "#task");
    await page.locator("#task").fill("Alpha repository draft");
    await selectProject(page, "beta"); assert.equal(await page.locator("#task").inputValue(), "");
    await page.locator("#task").fill("Beta repository draft");
    await selectProject(page, "alpha"); assert.equal(await page.locator("#task").inputValue(), "Alpha repository draft");
    await page.getByRole("navigation").getByRole("button", { name: "Project", exact: true }).click();
    await page.getByRole("group", { name: "Project view" }).getByRole("button", { name: "Issues", exact: true }).click();
    await page.getByRole("button", { name: "Work on this", exact: true }).click();
    await visible(page, "#task"); assert.match(await page.locator("#task").inputValue(), /lodash advisory/);
    await selectProject(page, "beta"); assert.equal(await page.locator("#task").inputValue(), "Beta repository draft");
    await page.getByRole("navigation").getByRole("button", { name: "Contributions", exact: true }).click();
    await page.getByRole("button", { name: "Address feedback", exact: true }).click();
    await visible(page, "#task"); assert.equal(await page.locator("#task").inputValue(), "Address the beta pull request feedback");
    await selectProject(page, "alpha");
    await page.getByRole("button", { name: "Run task", exact: true }).click();
    await page.getByRole("link", { name: timeoutSettingLocation }).waitFor();
    assert.deepEqual([submissions[0].projectId, submissions[0].securityPackage, submissions[0].followUpOf], ["alpha", "lodash", undefined]);
    await selectProject(page, "beta");
    delaySubmission = true;
    await page.getByRole("button", { name: "Run task", exact: true }).click();
    while (!releaseSubmission) await page.waitForTimeout(20);
    await selectProject(page, "alpha");
    await page.locator("#task").fill("Keep this newer alpha task");
    releaseSubmission();
    await page.getByRole("link", { name: timeoutSettingLocation }).waitFor();
    assert.equal(await page.locator("#task").inputValue(), "Keep this newer alpha task");
    assert.deepEqual([submissions[1].projectId, submissions[1].securityPackage, submissions[1].followUpOf], ["beta", undefined, "beta-parent"]);
    const link = page.getByRole("link", { name: timeoutSettingLocation });
    assert.equal(await link.getAttribute("href"), timeoutSetting.href);
    await page.screenshot({ path: path.join(output, `draft-recovery-${width}.png`), fullPage: true });
    await link.focus(); await page.keyboard.press("Enter");
    await visible(page, `#${timeoutSetting.id}`);
    assert.equal(await page.locator(`#${timeoutSetting.id}`).inputValue(), String(state.settings.timeoutSeconds));
    assert.equal(await page.locator(`#${timeoutSetting.id}`).evaluate(element => element.closest("details")?.open), true);
    assert.equal(await page.locator(`#${timeoutSetting.id}`).evaluate(element => document.activeElement === element), true);
    assert.equal(await page.getByRole("heading", { name: "Connections", exact: true }).count(), 1);
    await page.screenshot({ path: path.join(output, `timeout-setting-${width}.png`), fullPage: true });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "No horizontal document overflow");
    assert.deepEqual(errors, []);
    results.push({ width, drafts: "passed", securityMetadata: "passed", followUpMetadata: "passed", delayedResponse: "passed", timeoutLinkAndFocus: "passed", errors });
    await page.close();
  }
  await writeFile(path.join(output, "results.json"), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
} finally {
  await browser.close(); server.kill();
  await writeFile(path.join(output, "server.log"), serverLog);
}
