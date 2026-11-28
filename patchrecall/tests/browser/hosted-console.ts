import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes, randomUUID, X509Certificate } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { createServer, request, type Server } from "node:http";
import { createServer as createTlsServer, type Server as TlsServer } from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, type Browser, type Page } from "playwright";
import { PostgresDispatcher, type RunnerDispatchAccess } from "../../server/dispatch";
import { HostedApi } from "../../server/hosted/api";
import { ArtifactCoordinator, LocalPrivateArtifactProvider } from "../../server/hosted/artifacts";
import { RunnerApi } from "../../server/hosted/runner-api";
import { HttpIntrospectionProvider } from "../../server/hosted/auth";
import { migrateHostedDatabase, PostgresPersistence } from "../../server/persistence/postgres";
import { protocolDigest, type RunnerOutcome } from "../../server/protocol";
import { runnerMayReceive } from "../../server/protocol/runner";
import { buildJobTemplate, seedHostedJobs } from "../fixtures/hosted-jobs";
import { startTestPostgres } from "../helpers/postgres";
import { createLoopbackCertificate } from "../helpers/loopback-tls";
import { installRunnerFixture } from "../helpers/runner-cli";
import { runnerVaultKey, systemRunnerVault } from "../../cli/runner-vault";
import { parsePairingCode } from "../../cli/runner-client";
import { qualifyBrowserRepair, readLiveBrowserModel } from "./hosted-console-repair";
import { readZipEntries } from "../helpers/zip";

async function listen(server: Server | TlsServer) {
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return address.port;
}

async function close(server: Server | TlsServer) {
  if (!server.listening) return;
  await new Promise<void>((resolve, reject) => { server.close(error => error ? reject(error) : resolve()); server.closeAllConnections(); });
}

async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>(resolve => { child.once("exit", () => resolve()); child.kill(); });
}

async function waitForRequest(pending: Promise<void>) {
  await Promise.race([pending, delay(8_000, undefined, { ref: false }).then(() => { throw Error("The console did not request the expected resource."); })]);
}

const systemTemp = await realpath(tmpdir());
const db = await startTestPostgres();
let web: ChildProcess | undefined, browser: Browser | undefined, identity: Server | undefined, front: TlsServer | undefined;
const ownerToken = "owner-browser-session";
let profile: string | undefined;
try {
  profile = await mkdtemp(path.join(systemTemp, "automatecli-hosted-browser-"));
  const { key, cert, certPath } = await createLoopbackCertificate(profile);
  const nativeVault = process.platform === "win32" || (process.platform === "linux" && process.env.AUTOMATECLI_RUNNER_LINUX_SECRET_SERVICE === "1");
  const model = await readLiveBrowserModel();
  if (model) assert.ok(nativeVault, "The live browser repair requires a native test vault.");
  const installed = nativeVault ? await installRunnerFixture(profile, certPath) : undefined;
  await migrateHostedDatabase(db.adminPool);
  const fixture = await seedHostedJobs(db);
  const pool = await db.createRolePool("hosted_browser_app");
  const worker = await db.createRolePool("hosted_browser_worker", "automatecli_worker");
  const runnerRole = await db.createRolePool("hosted_browser_runner", "automatecli_runner");
  const artifactRole = await db.createRolePool("hosted_browser_artifacts", "automatecli_artifacts");
  const artifacts = new ArtifactCoordinator(artifactRole, new LocalPrivateArtifactProvider(path.join(profile, "private-bytes")));
  const persistence = new PostgresPersistence(pool), dispatcher = new PostgresDispatcher(worker);
  await persistence.assertApplicationRole();
  await db.adminPool.query("INSERT INTO automatecli.memberships(tenant_id,workspace_id,account_id,role) VALUES($1,$2,$3,'member')", [fixture.tenantB, fixture.workspaceB, fixture.alice]);
  await db.adminPool.query("INSERT INTO automatecli.usage_tenant_caps(tenant_id,cap_microunits) VALUES($1,25)", [fixture.tenantB]);
  const project = await persistence.transaction(fixture.principals.alice, fixture.workspaceA, tx => tx.createProject({ name: "Empty project" }));
  let access: RunnerDispatchAccess | undefined;
  for (const [label, age] of [["Build laptop", 0], ["Backup laptop", 120]] as const) {
    const paired = await persistence.transaction(fixture.principals.alice, fixture.workspaceA, tx => tx.createRunnerPairing(label));
    const credentialDigest = randomUUID().replaceAll("-", "").repeat(2);
    await db.adminPool.query(`UPDATE automatecli.runner_devices SET pairing_digest=NULL,credential_digest=$2,paired_at=clock_timestamp()-interval '3 minutes',
      credential_expires_at=clock_timestamp()+interval '1 hour',last_seen_at=clock_timestamp()-($3::int * interval '1 second') WHERE id=$1`,
    [paired.deviceId, credentialDigest, age]);
    if (label === "Build laptop") access = { workspaceId: fixture.workspaceA, deviceId: paired.deviceId, protocolVersion: 1, credentialDigest };
  }
  assert.ok(access);
  await db.adminPool.query("INSERT INTO automatecli.dispatcher_workers(id,version,protocol_version) VALUES($1,'1.0.0',1)", [access.deviceId]);
  const jobs = new Map<string, Exclude<RunnerOutcome, "no-change"> | undefined>([
    ["Model busy", "model-busy"], ["Model unavailable", "model-unavailable"],
    ["Task failed", undefined], ["Awaiting local approval", "awaiting-local-approval"],
  ]);
  const runIds = new Map<string, string>();
  const template = buildJobTemplate({ tenantId: fixture.tenantA, workspaceId: fixture.workspaceA, projectId: fixture.projectA }, access.deviceId);
  const provision = (configured: typeof template) => db.adminPool.query("UPDATE automatecli.project_execution_templates SET job_json=$2,authority_json=$3,revision=revision+1 WHERE project_id=$1",
    [fixture.projectA, configured.job, configured.authority]);
  await provision(template);
  const exportedBytes = Buffer.from("A confirmed browser archive fixture.");
  let exportedArtifactId: string | undefined;
  for (const [label, runnerOutcome] of jobs) {
    if (label === "Task failed") {
      const shared = structuredClone(template);
      const { digest: _digest, ...base } = shared.job.policy;
      const policy = { ...base, sourceSharing: "approved-source" as const };
      shared.job.policy = { ...policy, digest: protocolDigest(policy) };
      shared.authority.jobDigest = protocolDigest(shared.job);
      await provision(shared);
    }
    const submitted = await persistence.transaction(fixture.principals.alice, fixture.workspaceA, async tx => {
      const run = await tx.createRun({ projectId: fixture.projectA, task: `local-task-v1:${randomBytes(32).toString("hex")}` });
      return tx.submitJob({ runId: run.id, expectedRunRevision: run.revision, executionMode: "local", idempotencyKey: run.id });
    });
    runIds.set(label, submitted.job.runId);
    const claim = await dispatcher.claim(access.deviceId, runnerMayReceive, access);
    assert.equal(claim?.jobId, submitted.job.id);
    assert.ok(claim);
    const event = { protocolVersion: 1 as const, scope: claim.job.scope, runnerId: claim.lease.runnerId, leaseId: claim.lease.id,
      fencingToken: claim.lease.fencingToken, occurredAt: new Date().toISOString() };
    await dispatcher.appendEvent(claim, { ...event, dedupId: randomUUID(), sequence: 1, type: "started" }, access);
    if (label === "Task failed") {
      const grant = await artifacts.issueUpload(claim, { idempotencyKey: "browser-archive-artifact", role: "diagnostic", mediaType: "text/plain",
        bytes: exportedBytes.byteLength, sha256: createHash("sha256").update(exportedBytes).digest("hex") });
      const confirmed = await artifacts.upload(grant.credential, (async function* () { yield exportedBytes; })());
      exportedArtifactId = confirmed.id;
    }
    await dispatcher.appendEvent(claim, runnerOutcome === "awaiting-local-approval"
      ? { ...event, dedupId: randomUUID(), sequence: 2, type: "completed", runnerOutcome }
      : { ...event, dedupId: randomUUID(), sequence: 2, type: "failed", reason: "execution-failed", runnerOutcome }, access);
    if (label === "Task failed") await provision(template);
  }
  assert.ok(exportedArtifactId);

  const owners = new Map([[ownerToken, fixture.principals.alice], ["viewer-browser-session", fixture.principals.viewer]]);
  identity = createServer(async (req, res) => {
    const parts: Buffer[] = [];
    for await (const chunk of req) parts.push(chunk);
    const user = owners.get(new URLSearchParams(Buffer.concat(parts).toString()).get("token") ?? "");
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(user ? { active: true, sub: user.subject, sid: user.sessionId,
      aud: "automatecli", iss: user.issuer, exp: Math.floor(Date.parse(user.expiresAt) / 1000) } : { active: false }));
  });
  const issuerPort = await listen(identity);
  const verifier = new HttpIntrospectionProvider({ endpoint: `http://127.0.0.1:${issuerPort}/introspect`, issuer: fixture.principals.alice.issuer,
    audience: "automatecli", clientId: "console-fixture", clientSecret: "console-fixture" }, { allowLoopbackHttpForTests: true });
  const reserve = createServer();
  const nextPort = await listen(reserve);
  await close(reserve);
  web = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(nextPort)],
    { windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" } });
  let logs = "";
  web.stdout?.on("data", chunk => { logs = (logs + chunk).slice(-8_000); });
  web.stderr?.on("data", chunk => { logs = (logs + chunk).slice(-8_000); });
  const pagePath = "/hosted", upstream = `http://127.0.0.1:${nextPort}`;
  for (let attempt = 0; !await fetch(upstream + pagePath, { signal: AbortSignal.timeout(3_000) }).then(response => response.ok, () => false); attempt++) {
    assert.ok(attempt < 80 && web.exitCode === null, `Hosted Next page did not start. ${logs}`);
    await delay(200);
  }

  let api: HostedApi, withoutEnrollment: HostedApi, runner: RunnerApi;
  let enrollment = true;
  const prefixA = `/hosted/v1/workspaces/${fixture.workspaceA}`;
  const prefixB = `/hosted/v1/workspaces/${fixture.workspaceB}`;
  let gate: { reached: () => void; release: Promise<void> } | undefined;
  let holdEmptyRuns: { reached: () => void; release: Promise<void> } | undefined;
  let unavailableUsage = false;
  let unavailableExport = false;
  let holdExport: { reached: () => void; release: Promise<void>; closed: () => void } | undefined;
  front = createTlsServer({ key, cert }, async (req, res) => {
    if (req.url?.startsWith("/runner/v1/")) { await runner.handle(req, res); return; }
    if (req.url?.startsWith("/hosted/v1/")) {
      if (req.url === `${prefixA}/export`) {
        if (unavailableExport) {
          res.writeHead(503, { "content-type": "application/json" }).end('{"error":"persistence_unavailable"}');
          return;
        }
        if (holdExport) {
          res.once("close", holdExport.closed);
          holdExport.reached();
          await holdExport.release;
        }
      }
      if (unavailableUsage && req.url === `${prefixB}/usage`) {
        res.writeHead(503, { "content-type": "application/json", "cache-control": "no-store" }).end('{"error":"persistence_unavailable"}');
        return;
      }
      const pause = req.url === `${prefixB}/projects` ? gate : req.url === `${prefixA}/runs?projectId=${project.id}` ? holdEmptyRuns : undefined;
      if (pause) { pause.reached(); await pause.release; }
      if (!res.destroyed) await (enrollment ? api : withoutEnrollment).handle(req, res);
      return;
    }
    const forwarded = request(upstream + (req.url || "/"), { method: req.method, headers: { accept: req.headers.accept ?? "*/*" } }, origin => {
      res.writeHead(origin.statusCode ?? 502, origin.headers);
      origin.pipe(res);
    });
    forwarded.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    forwarded.end();
  });
  const origin = `https://127.0.0.1:${await listen(front)}`;
  api = new HostedApi(persistence, verifier, origin, { runnerEnrollment: true, artifacts });
  withoutEnrollment = new HostedApi(persistence, verifier, origin);
  runner = await RunnerApi.connect(runnerRole, origin, dispatcher);
  const output = path.resolve("test-results/hosted-console");
  await mkdir(output, { recursive: true });
  const fixtureSpki = createHash("sha256").update(new X509Certificate(cert).publicKey.export({ type: "spki", format: "der" })).digest("base64");
  browser = await chromium.launch({ headless: true, args: [`--ignore-certificate-errors-spki-list=${fixtureSpki}`],
    ...(process.env.BROWSER_CHANNEL ? { channel: process.env.BROWSER_CHANNEL } : process.platform === "win32" ? { channel: "chrome" } : {}) });

  const connect = async (page: Page, token: string) => {
    const input = page.getByLabel("Session token", { exact: true });
    await input.fill(token);
    await input.press("Enter");
  };
  const show = (page: Page, label: string) => page.getByText(label, { exact: true }).last().waitFor();
  for (const width of [1280, 390]) {
    await db.adminPool.query("UPDATE automatecli.runner_devices SET last_seen_at=clock_timestamp() WHERE workspace_id=$1 AND label='Build laptop'", [fixture.workspaceA]);
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    const failures: string[] = [];
    page.on("pageerror", error => failures.push(error.message));
    await page.goto(origin + pagePath);
    await page.screenshot({ path: path.join(output, `${width}-connect.png`), fullPage: true });
    await connect(page, ownerToken);
    const menu = page.getByRole("combobox", { name: "Workspace" });
    await menu.selectOption(fixture.workspaceA);
    await page.getByRole("heading", { name: "Workspace A", exact: true }).waitFor();
    await show(page, "Online");
    await show(page, "Offline");
    await show(page, "Awaiting local approval");
    assert.equal(await page.getByText(/^local-task-v1:/).count(), 0);
    assert.equal(await page.getByText("Runner evidence verified").count(), 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    assert.ok(await page.evaluate(() => ![...Object.values(localStorage), ...Object.values(sessionStorage), location.href, document.cookie].some(value => value.includes("owner-browser-session"))));
    await page.screenshot({ path: path.join(output, `${width}-workspace.png`), fullPage: true });
    const usageToggle = page.getByText("Usage and budget", { exact: true });
    const usageDetails = page.locator("details").filter({ has: usageToggle });
    await usageToggle.press("Enter");
    await usageDetails.getByText("Settled platform charges", { exact: true }).waitFor();
    assert.equal(await usageDetails.getByText("USD 0.00", { exact: true }).count(), 4);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.screenshot({ path: path.join(output, `${width}-usage.png`), fullPage: true });
    await usageToggle.press("Enter");
    const dataToggle = page.getByText("Workspace data", { exact: true });
    const exportButton = page.getByRole("button", { name: "Download workspace metadata" });
    await dataToggle.press("Enter");
    await exportButton.waitFor();
    await page.screenshot({ path: path.join(output, `${width}-workspace-data.png`), fullPage: true });
    unavailableExport = true;
    try {
      await exportButton.press("Enter");
      await page.getByRole("alert").getByText("The download could not start. Try again.").waitFor();
    } finally { unavailableExport = false; }
    const [download] = await Promise.all([page.waitForEvent("download"), exportButton.press("Enter")]);
    assert.equal(download.suggestedFilename(), `automatecli-workspace-${fixture.workspaceA}.json`);
    const downloaded = await readFile(await download.path(), "utf8");
    const metadata = JSON.parse(downloaded);
    assert.equal(metadata.scope.workspaceId, fixture.workspaceA);
    assert.ok(metadata.projects.some((project: { id: string }) => project.id === fixture.projectA));
    assert.ok(metadata.jobs.length > 0 && metadata.jobEvents.length > 0);
    assert.ok(!/objectKey|sessionId|owner-browser-session|Project B/.test(downloaded));
    await page.getByRole("status").getByText("Download started.").waitFor();
    const archiveButton = page.getByRole("button", { name: "Download workspace archive" });
    const [archive] = await Promise.all([page.waitForEvent("download"), archiveButton.press("Enter")]);
    assert.equal(archive.suggestedFilename(), `automatecli-workspace-${fixture.workspaceA}.zip`);
    const archiveParts = readZipEntries(await readFile(await archive.path()));
    assert.deepEqual(archiveParts.get(`artifacts/${exportedArtifactId}`), exportedBytes);
    assert.equal(JSON.parse(archiveParts.get("manifest.json")!.toString()).workspaceId, fixture.workspaceA);
    assert.deepEqual(JSON.parse(archiveParts.get("workspace.json")!.toString()), metadata);
    const reachedExport = Promise.withResolvers<void>(), releaseExport = Promise.withResolvers<void>(), closedExport = Promise.withResolvers<void>();
    holdExport = { reached: reachedExport.resolve, release: releaseExport.promise, closed: closedExport.resolve };
    try {
      await exportButton.press("Enter");
      await waitForRequest(reachedExport.promise);
      await page.getByRole("button", { name: "Preparing download…" }).waitFor();
      await menu.selectOption(fixture.workspaceB);
      await waitForRequest(closedExport.promise);
      assert.equal(await page.getByText("Download started.", { exact: true }).count(), 0);
      await menu.selectOption(fixture.workspaceA);
      await show(page, "Awaiting local approval");
    } finally { holdExport = undefined; releaseExport.resolve(); }

    const pairLabel = `Browser pairing ${width}`;
    await page.getByRole("button", { name: "Pair a device", exact: true }).press("Enter");
    const deviceName = page.getByLabel("Device name", { exact: true });
    await deviceName.and(page.locator(":focus")).waitFor();
    await deviceName.fill(pairLabel);
    await deviceName.press("Enter");
    const pairing = page.getByRole("textbox", { name: "Pairing code", exact: true });
    await pairing.and(page.locator(":focus")).waitFor();
    const pairingCode = await pairing.inputValue();
    const workspaceId = await page.getByRole("textbox", { name: "Workspace ID", exact: true }).inputValue();
    assert.ok(/^[a-f0-9-]{36}\.[a-f0-9]{64}$/.test(pairingCode), "A one-use pairing code is displayed only in the confirmation");
    assert.equal(workspaceId, fixture.workspaceA);
    await page.getByText(`node runner-launcher.mjs run register --origin ${origin}`, { exact: true }).waitFor();
    await page.screenshot({ path: path.join(output, `${width}-pairing.png`), fullPage: true, mask: [pairing], maskColor: "#30383c" });
    await page.getByRole("button", { name: "Done", exact: true }).press("Enter");
    await pairing.waitFor({ state: "detached" });
    const device = page.getByRole("listitem").filter({ hasText: pairLabel });
    await device.getByText("Pairing pending", { exact: true }).waitFor();
    await page.waitForFunction(() => document.activeElement?.textContent === "Pair a device" || document.activeElement?.id === "hc-device-title");

    if (installed && width === 1280) {
      const { deviceId, secret } = parsePairingCode(pairingCode);
      const binding = { deviceId, workspaceId };
      const bindingArgs = ["--origin", origin, "--workspace", workspaceId, "--device", deviceId];
      const vault = systemRunnerVault(), vaultKey = runnerVaultKey(origin, binding);
      const registerArgs = ["register", "--origin", origin];
      const confirmation = `${pairingCode}\n${workspaceId}\n`;
      const refresh = () => page.getByRole("button", { name: "Refresh", exact: true }).click();
      try {
        const unknownCertificate = await installed(registerArgs, confirmation, undefined, "");
        assert.equal(unknownCertificate.code, 1);
        const wrongWorkspace = await installed(registerArgs, `${pairingCode}\n${fixture.workspaceB}\n`);
        assert.equal(wrongWorkspace.code, 1);
        assert.equal(await vault.read(vaultKey), undefined);
        const registered = await installed(registerArgs, confirmation);
        assert.equal(registered.code, 0, registered.stderr);
        assert.equal(JSON.parse(registered.stdout).deviceId, deviceId);
        assert.ok(await vault.read(vaultKey));
        const used = await installed(registerArgs, confirmation);
        assert.equal(used.code, 1);
        const status = await installed(["status", ...bindingArgs]);
        assert.equal(status.code, 0, status.stderr);
        assert.equal(JSON.parse(status.stdout).label, pairLabel);
        assert.ok(![registered, wrongWorkspace, used, status].some(outcome => `${outcome.stdout}${outcome.stderr}`.includes(secret)));
        await refresh();
        await device.getByText("Online", { exact: true }).waitFor();

        if (model) {
          await db.adminPool.query("INSERT INTO automatecli.dispatcher_workers(id,version,protocol_version) VALUES($1,'1.0.0',1)", [deviceId]);
          const selectRun = async (runId: string) => {
            await refresh();
            await page.getByRole("button", { name: new RegExp(`Run ${runId.slice(0, 8)}`) }).press("Enter");
          };
          await qualifyBrowserRepair({ installed, profile, vaultKey, bindingArgs, ownerToken, tenantId: fixture.tenantA, projectId: fixture.projectA,
            admin: db.adminPool, model }, {
            queue: async runId => {
              await selectRun(runId);
              const openReview = page.getByRole("button", { name: "Review runner configuration" });
              const review = page.getByRole("region", { name: "Local runner configuration" });
              const submit = review.getByRole("button", { name: "Queue on this runner" });
              await openReview.press("Enter");
              await review.getByText("browser-repair", { exact: true }).waitFor();
              await review.getByText(model.name, { exact: true }).waitFor();
              await review.getByText(deviceId, { exact: true }).waitFor();
              await review.getByText("Metadata only", { exact: true }).waitFor();
              await review.getByText("Platform charge", { exact: true }).waitFor();
              await review.getByText("Settled platform charges", { exact: true }).waitFor();
              assert.equal(await review.getByText("USD 0.00", { exact: true }).count(), 4);
              await page.screenshot({ path: path.join(output, `${width}-run-queue.png`), fullPage: true });
              await db.adminPool.query("UPDATE automatecli.project_execution_templates SET revision=revision+1 WHERE project_id=$1", [fixture.projectA]);
              await submit.press("Enter");
              await review.getByRole("alert").getByText(/execution configuration changed/).waitFor();
              assert.equal((await db.adminPool.query("SELECT id FROM automatecli.jobs WHERE run_id=$1", [runId])).rowCount, 0);
              await review.getByRole("button", { name: "Refresh run" }).press("Enter");
              await page.setViewportSize({ width: 390, height: 900 });
              await openReview.press("Enter");
              await submit.waitFor();
              assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
              await page.screenshot({ path: path.join(output, "390-run-queue.png"), fullPage: true });
              await submit.press("Enter");
              await page.getByRole("region", { name: "Execution" }).getByText("Queued", { exact: true }).waitFor();
              assert.equal(await page.getByText(/^local-task-v1:/).count(), 0);
              await page.setViewportSize({ width, height: 900 });
            },
            observe: async (runId, statusLabel) => {
              await selectRun(runId);
              await page.getByRole("region", { name: "Execution" }).getByText(statusLabel, { exact: true }).waitFor();
              assert.equal(await page.getByText(/^local-task-v1:/).count(), 0);
              assert.equal(await page.getByText("Runner evidence verified").count(), 0);
            },
          });
        }

        const revoked = await installed(["revoke", ...bindingArgs], `${ownerToken}\n`);
        assert.equal(revoked.code, 0, revoked.stderr);
        assert.equal(await vault.read(vaultKey), undefined);
        assert.equal((await installed(["status", ...bindingArgs])).code, 1);
        await refresh();
        await device.getByText("Revoked", { exact: true }).waitFor();
        console.log("Browser-issued pairing reached the installed runner's native vault, reported online and revoked cleanly.");
      } finally { await vault.remove(vaultKey); }
    }

    for (const status of ["Model busy", "Model unavailable", "Task failed"]) {
      await page.getByRole("button", { name: new RegExp(`Run ${runIds.get(status)!.slice(0, 8)}`) }).press("Enter");
      await show(page, status);
    }
    const support = page.getByRole("button", { name: "Download support details", exact: true });
    const [supportDownload] = await Promise.all([page.waitForEvent("download"), support.press("Enter")]);
    const supportDetails = JSON.parse(await readFile(await supportDownload.path(), "utf8"));
    assert.equal(supportDownload.suggestedFilename(), `automatecli-support-${supportDetails.jobId}.json`);
    assert.equal(supportDetails.runId, runIds.get("Task failed"));
    assert.equal(supportDetails.queueStatus, "failed");
    assert.equal(supportDetails.events.at(-1)?.reason, "execution-failed");
    assert.ok(!JSON.stringify(supportDetails).includes("local-task-v1:"));
    await page.getByRole("region", { name: "Execution" }).getByRole("status").getByText("Download started.").waitFor();
    await page.screenshot({ path: path.join(output, `${width}-support.png`), fullPage: true });
    const empty = Promise.withResolvers<void>(), finishEmpty = Promise.withResolvers<void>();
    holdEmptyRuns = { reached: empty.resolve, release: finishEmpty.promise };
    try {
      await page.getByRole("button", { name: "Empty project", exact: true }).press("Enter");
      await waitForRequest(empty.promise);
      await show(page, "Loading project runs…");
      assert.equal(await page.getByText("Task failed", { exact: true }).count(), 0);
      await page.getByRole("button", { name: "Project A", exact: true }).press("Enter");
      await show(page, "Awaiting local approval");
    } finally { holdEmptyRuns = undefined; finishEmpty.resolve(); }

    await page.getByRole("button", { name: "Empty project", exact: true }).press("Enter");
    await show(page, "No runs in this project yet.");
    await menu.selectOption(fixture.workspaceB);
    await page.getByRole("button", { name: "Project B", exact: true }).waitFor();
    await show(page, "No execution has been submitted for this run.");
    assert.equal(await page.getByRole("heading", { name: "Runner devices" }).count(), 0);
    assert.equal(await usageDetails.getByText("Settled platform charges", { exact: true }).count(), 0);
    unavailableUsage = true;
    try {
      await usageToggle.press("Enter");
      await usageDetails.getByRole("alert").getByText(/could not load/).waitFor();
      assert.equal(await usageDetails.getByText(/^USD /).count(), 0);
    } finally { unavailableUsage = false; }
    await usageToggle.press("Enter");
    await usageDetails.locator('[role="alert"]').waitFor({ state: "detached" });
    const [restoredUsage] = await Promise.all([
      page.waitForResponse(response => response.url() === origin + prefixB + "/usage"),
      usageToggle.press("Enter"),
    ]);
    assert.equal(restoredUsage.status(), 200);
    assert.equal((await restoredUsage.json()).tenantCapMicrounits, "25");
    await usageDetails.getByText("USD 0.000025", { exact: true }).waitFor();
    await menu.selectOption(fixture.workspaceA);
    await show(page, "Awaiting local approval");

    enrollment = false;
    try {
      await page.getByRole("button", { name: "Refresh", exact: true }).click();
      await page.getByRole("alert").filter({ hasText: "Device enrollment is unavailable" }).waitFor();
      await show(page, "Awaiting local approval");
      assert.equal(await page.getByText("Build laptop", { exact: true }).count(), 0);
    } finally { enrollment = true; }

    const reached = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    gate = { reached: reached.resolve, release: release.promise };
    try {
      await menu.selectOption(fixture.workspaceB);
      await waitForRequest(reached.promise);
      await show(page, "Loading projects…");
      assert.equal(await page.getByText("Awaiting local approval", { exact: true }).count(), 0);
      await db.adminPool.query("UPDATE automatecli.memberships SET revoked_at=clock_timestamp() WHERE account_id=$1 AND workspace_id=$2", [fixture.alice, fixture.workspaceB]);
      release.resolve();
      await page.getByRole("alert").filter({ hasText: "Workspace access changed" }).waitFor();
      await menu.locator(`option[value="${fixture.workspaceB}"]`).waitFor({ state: "detached" });
      assert.equal(await page.getByRole("heading", { name: "Workspace B" }).count(), 0);
    } finally {
      gate = undefined;
      release.resolve();
      await db.adminPool.query("UPDATE automatecli.memberships SET revoked_at=NULL WHERE account_id=$1 AND workspace_id=$2", [fixture.alice, fixture.workspaceB]);
    }

    await page.getByRole("button", { name: "Disconnect", exact: true }).click();
    await connect(page, "viewer-browser-session");
    await page.getByRole("heading", { name: "Workspace A", exact: true }).waitFor();
    await show(page, "Viewer");
    assert.equal(await usageToggle.count(), 0);
    await dataToggle.press("Enter");
    await exportButton.waitFor();
    assert.equal(await archiveButton.count(), 0);
    const deletionButton = page.getByRole("button", { name: "Request workspace deletion" });
    assert.equal(await deletionButton.count(), 0);
    assert.equal(await page.getByRole("heading", { name: "Runner devices" }).count(), 0);
    assert.equal(await menu.locator(`option[value="${fixture.workspaceB}"]`).count(), 0);
    owners.delete("viewer-browser-session");
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await page.getByRole("alert").filter({ hasText: "Your workspace session ended" }).waitFor();
    assert.equal(await page.getByRole("heading", { name: "Workspace A" }).count(), 0);
    owners.set("viewer-browser-session", fixture.principals.viewer);
    const disposed = randomUUID(), disposedName = `Disposable workspace ${width}`;
    await db.adminPool.query("INSERT INTO automatecli.workspaces(tenant_id,id,name) VALUES($1,$2,$3)", [fixture.tenantA, disposed, disposedName]);
    await db.adminPool.query("INSERT INTO automatecli.memberships(tenant_id,workspace_id,account_id,role) VALUES($1,$2,$3,'owner')", [fixture.tenantA, disposed, fixture.alice]);
    await connect(page, ownerToken);
    await menu.selectOption(disposed);
    await page.getByRole("heading", { name: disposedName, exact: true }).waitFor();
    await dataToggle.press("Enter");
    await deletionButton.press("Enter");
    const typed = page.getByLabel(`Type ${disposedName} to confirm`);
    const confirmDeletion = page.getByRole("button", { name: "Confirm deletion request" });
    await typed.and(page.locator(":focus")).waitFor();
    assert.equal(await confirmDeletion.isEnabled(), false);
    await page.getByRole("button", { name: "Cancel", exact: true }).press("Enter");
    await deletionButton.and(page.locator(":focus")).waitFor();
    await deletionButton.press("Enter");
    await typed.fill(disposedName);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.screenshot({ path: path.join(output, `${width}-workspace-deletion.png`), fullPage: true });
    await confirmDeletion.press("Enter");
    await page.getByRole("status").getByText(`Deletion requested for ${disposedName}. Purge pending.`, { exact: false }).waitFor();
    await menu.locator(`option[value="${disposed}"]`).waitFor({ state: "detached" });
    const tombstone = await db.adminPool.query("SELECT requested_by FROM automatecli.workspace_deletions WHERE workspace_id=$1", [disposed]);
    assert.equal(tombstone.rows[0]?.requested_by, fixture.alice);
    assert.deepEqual(failures, []);
    console.log(`${width}px passed workspace, keyboard run selection, stale data, device visibility and revocation checks.`);
    await page.close();
  }
} finally {
  if (browser) await browser.close();
  if (front) await close(front);
  if (identity) await close(identity);
  if (web) await stop(web);
  await db.close();
  if (profile) {
    const actual = await realpath(profile);
    assert.equal(path.dirname(actual), systemTemp);
    assert.match(path.basename(actual), /^automatecli-hosted-browser-/);
    await rm(actual, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
}
