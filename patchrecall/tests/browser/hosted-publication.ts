import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";

export async function exerciseHostedPublication(api: string, transport: typeof fetch, fixture: {
  workspaceId: string; grantId: string; candidate: string; tree: string; repository: string;
  update?: { head: string; number: number }; stale?: { invalidate: () => void; restore: () => void };
}) {
  const reserve = createServer();
  await new Promise<void>(resolve => reserve.listen(0, "127.0.0.1", resolve));
  const address = reserve.address();
  assert.ok(address && typeof address !== "string");
  await new Promise<void>((resolve, reject) => reserve.close(error => error ? reject(error) : resolve()));
  const origin = `http://127.0.0.1:${address.port}`;
  const next = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(address.port)], {
    windowsHide: true, stdio: "ignore", env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" },
  });
  const ended = new Promise<void>(resolve => next.once("close", () => resolve()));
  try {
    for (let i = 0; !await fetch(`${origin}/hosted`, { signal: AbortSignal.timeout(2_000) }).then(r => r.ok, () => false); i++) {
      assert.ok(i < 80 && next.exitCode === null, "The production Next console did not start.");
      await delay(200);
    }
    const browser = await chromium.launch({ ...(process.platform === "win32" ? { channel: "chrome" } : {}) });
    try {
      const page = await browser.newPage({ viewport: { width: 390, height: 850 }, reducedMotion: "reduce" });
      await page.route("**/hosted/v1/**", async route => {
        const req = route.request();
        const url = new URL(req.url());
        assert.equal(url.origin, origin);
        const headers = req.headers();
        delete headers.host;
        if (headers.origin === origin) headers.origin = api;
        const response = await transport(`${api}${url.pathname}${url.search}`, {
          method: req.method(), headers, body: req.postData(), signal: AbortSignal.timeout(12_000),
        });
        await route.fulfill({ status: response.status, contentType: "application/json", body: await response.text() });
      });
      const connect = async (token: string) => {
        const field = page.getByLabel("Session token");
        await field.fill(token);
        await field.press("Enter");
        await page.getByRole("combobox", { name: "Workspace" }).selectOption(fixture.workspaceId);
        await page.getByRole("button", { name: "Publication", exact: true }).first().click();
      };
      await page.goto(`${origin}/hosted`);
      await connect("viewer");
      await page.getByText("No publication activity for this run.").waitFor();
      assert.equal(await page.getByRole("button", { name: "Prepare draft preview" }).count(), 0);
      await page.getByRole("button", { name: "Disconnect" }).click();
      await connect("alice");
      const preview = async () => {
        const repo = page.getByLabel("Repository", { exact: true });
        await repo.selectOption(fixture.grantId, { timeout: 6_000 }).catch(async cause => {
          throw new Error(`Repository selection failed. ${await page.getByRole("main").innerText()}`, { cause });
        });
        if (fixture.update) await page.getByLabel("Draft action", { exact: true }).selectOption("update-pr");
        await page.getByLabel("Title", { exact: true }).fill("Fix the publication fixture");
        await page.getByLabel("Description", { exact: true }).fill("Review this exact candidate.");
        await page.getByRole("button", { name: "Prepare draft preview" }).press("Enter");
        await page.getByRole("heading", { name: fixture.update ? `Review draft #${fixture.update.number} update` : "Review new draft" }).and(page.locator(":focus")).waitFor();
        for (const text of [fixture.candidate, fixture.tree, fixture.repository, "Review this exact candidate."]) await page.getByText(text, { exact: true }).waitFor();
        if (fixture.update) await page.getByText(fixture.update.head, { exact: true }).waitFor();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      };
      await preview();
      const output = path.resolve("test-results/hosted-publication");
      await mkdir(output, { recursive: true });
      for (const width of [390, 1280]) {
        await page.setViewportSize({ width, height: 850 });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        await page.screenshot({ path: path.join(output, `${width}-${fixture.update ? "update-" : ""}preview.png`), fullPage: true });
      }
      if (fixture.stale) {
        fixture.stale.invalidate();
        try {
          await page.getByRole("button", { name: "Approve this draft" }).press("Enter");
          await page.getByRole("alert").filter({ hasText: /preview|eligible/ }).waitFor();
          assert.equal(await page.getByRole("button", { name: "Approve this draft" }).count(), 0);
        } finally { fixture.stale.restore(); }
        await preview();
      }
      await page.getByRole("button", { name: "Approve this draft" }).press("Enter");
      await page.getByText("Approved and queued", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Refresh publication" }).click();
      await page.getByText("Approved and queued", { exact: true }).waitFor();
    } finally { await browser.close(); }
  } finally { next.kill(); await ended; }
}
