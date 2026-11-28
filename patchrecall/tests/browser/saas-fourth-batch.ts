import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser } from "playwright";
import { defaults } from "../../server/store";
import { persistedRun } from "../fixtures/persisted-run";
import type { Project, StoreData } from "../../server/types";
import type { FolderRecoverySummary } from "../../server/folder-apply-journal";
const output = path.resolve("test-results/saas-fourth-batch"); await mkdir(output, { recursive: true });
const reserve = createServer(); await new Promise<void>(resolve => reserve.listen(0, "127.0.0.1", resolve)); const port = (reserve.address() as { port: number }).port; await new Promise<void>(resolve => reserve.close(() => resolve()));
const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
let log = ""; server.stdout.on("data", bytes => log += bytes); server.stderr.on("data", bytes => log += bytes);
const origin = `http://127.0.0.1:${port}`, results: unknown[] = [];
let browser: Browser | undefined;
try {
  const deadline = Date.now() + 30_000;
  while (true) {
    if (server.exitCode !== null) throw Error(log);
    if (await fetch(origin + "/workspace").then(response => response.ok, () => false)) break;
    if (Date.now() > deadline) throw Error(`Next startup timed out: ${log}`);
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  browser = await chromium.launch({ headless: true, ...(process.env.BROWSER_CHANNEL ? { channel: process.env.BROWSER_CHANNEL } : process.platform === "win32" ? { channel: "chrome" } : {}) });
  for (const width of [1280, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" }), errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    const settings = { ...defaults(), model: "fixture-model" }, at = "2026-11-16T00:00:00Z";
    const project: Project = { id: "fixture-project", name: "Recovery fixture", path: "/fixture/copy", namespace: "fixture", baseBranch: "main", language: "Node", setup: [], checks: [{ command: "node", args: ["--test"] }], createdAt: at, source: { kind: "local_folder", location: "/fixture/original", ownership: "user" }, folder: { rootIdentity: "fixture-root", snapshotId: "snapshot", snapshots: [] }, contextPolicy: "local-only" };
    const run = persistedRun({ id: "fixture-run", status: "blocked", projectId: project.id, projectName: project.name, task: "Recover this preserved change", settings, sourceSnapshotId: "snapshot", candidateSha: "b".repeat(40), baseSha: "a".repeat(40), error: "The application stopped during validation.", phases: ["prepare", "diagnose", "recall", "plan", "edit", "validate", "review", "remember"].map(id => ({ id: id as any, status: "pending", detail: "Fixture" })), executionRecovery: { version: 1, decision: "available", stage: "validate", operationId: "operation", attempt: 1, identity: "c".repeat(64), at, reason: "Candidate identity is valid. Resume reruns checks and review." } });
    let operation: FolderRecoverySummary = { operationId: "00000000-0000-4000-8000-000000000001", revision: 4, digest: "d".repeat(64), runId: run.id, projectId: project.id, snapshotId: "snapshot", candidateSha: run.candidateSha, status: "pending", backupDirectory: "/fixture/original/.automatecli-backup-operation", paths: [{ path: "src/" + "long-folder-".repeat(9) + "/file.ts", action: "write", current: "candidate", backupVerified: true, canRestore: true }], applied: ["src/file.ts"], restored: [], conflicts: [] };
    const state: StoreData = { schemaVersion: 3, settings, projects: [project], runs: [run] }, requests: any[] = [];
    await page.route("**/api/**", async route => {
      const pathname = new URL(route.request().url()).pathname, method = route.request().method(), body = method === "POST" ? route.request().postDataJSON() : undefined;
      const reply = (value: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(value) });
      if (pathname === "/api/state/lightweight") return reply(state);
      if (pathname === "/api/runs/fixture-run") return reply(run);
      if (pathname.endsWith("/action")) { requests.push(body); run.status = "completed"; delete run.executionRecovery; return reply(run); }
      if (pathname.endsWith("/folder-recovery")) {
        if (method === "GET") return reply({ operations: [operation] });
        assert.equal(body.confirmed, true); assert.equal(body.expectedRevision, operation.revision); assert.equal(body.expectedDigest, operation.digest); assert.equal(body.candidateSha, run.candidateSha); requests.push(body);
        operation = { ...operation, revision: 8, digest: "e".repeat(64), status: "restored", applied: [], restored: ["src/file.ts"], paths: operation.paths.map(item => ({ ...item, current: "restored" })) }; return reply(operation);
      }
      return reply({ error: "Optional browser fixture panel" }, 503);
    });
    await page.goto(origin + "/workspace", { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Resume validate", exact: true }).waitFor();
    const recovery = page.getByRole("button", { name: "Review backup recovery", exact: true }); await recovery.waitFor();
    await page.screenshot({ path: path.join(output, `${width}-recovery.png`), fullPage: true });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "No page overflow");
    await recovery.click(); const modal = page.getByRole("dialog", { name: "Restore original files from backups?" });
    const restore = modal.getByRole("button", { name: "Restore verified originals", exact: true }); assert.equal(await restore.isDisabled(), true);
    await page.screenshot({ path: path.join(output, `${width}-confirmation.png`), fullPage: true });
    await page.keyboard.press("Escape"); await modal.waitFor({ state: "hidden" }); await recovery.click();
    await modal.getByRole("checkbox", { name: /I reviewed these paths/ }).check(); await restore.click(); await modal.waitFor({ state: "hidden" });
    await page.getByText("Original files restored", { exact: true }).first().waitFor();
    await page.getByRole("button", { name: "Resume validate", exact: true }).click();
    assert.ok(requests.some(body => body.action === "resume")); assert.equal(requests.filter(body => body.confirmed).length, 1); assert.deepEqual(errors, []);
    results.push({ width, overflow: false, explicitRestore: true, resumedValidation: true, pageErrors: errors }); await page.close();
  }
  await writeFile(path.join(output, "results.json"), JSON.stringify(results, null, 2)); console.log(JSON.stringify(results));
} finally { await browser?.close(); server.kill(); await writeFile(path.join(output, "server.log"), log); }
