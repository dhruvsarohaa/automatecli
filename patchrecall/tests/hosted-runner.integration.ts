import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { createServer as createModelServer } from "node:http";
import { createServer, type Server } from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { HostedApi } from "../server/hosted/api";
import { AuthenticationError } from "../server/hosted/auth";
import { RunnerApi } from "../server/hosted/runner-api";
import { ArtifactCoordinator } from "../server/hosted/artifacts/coordinator";
import { LocalPrivateArtifactProvider } from "../server/hosted/artifacts/provider";
import { PostgresPublicationService, PublicationGrantService, type GitHubGrantProvider, type PublicationObservation } from "../server/hosted/publication";
import { CandidateObjectSource } from "../server/hosted/publication/candidate";
import { LocalBareGitTransport } from "../server/hosted/publication/git-transport";
import { GitHubAppConnection, GitHubDraftPullProvider } from "../server/hosted/publication/github-app";
import { LivePublisher } from "../server/hosted/publication/live";
import { generateKeyPairSync } from "node:crypto";
import { startFakeGitHub } from "./fixtures/fake-github";
import { PostgresPersistence, migrateHostedDatabase } from "../server/persistence/postgres";
import { PostgresDispatcher } from "../server/dispatch";
import { maintainRunnerPresence, parsePairingCode, RunnerClient, RunnerRequestError } from "../cli/runner-client";
import { registerRunner } from "../cli/runner";
import { runnerVaultKey, systemRunnerVault, type RunnerVault } from "../cli/runner-vault";
import { buildJobTemplate, seedHostedJobs } from "./fixtures/hosted-jobs";
import { gitShaSchema, protocolDigest } from "../server/protocol";
import { digestRunnerSecret, RUNNER_ARTIFACT_GRANT_HEADER, RUNNER_OUTCOME_HEADER, RUNNER_WORKSPACE_HEADER } from "../server/protocol/runner";
import { runModelCall } from "../server/model-scheduler";
import { findExecutable, git } from "../server/process";
import { startTestPostgres } from "./helpers/postgres";
import { createLoopbackCertificate, nativeTransport } from "./helpers/loopback-tls";
import { runnerCli as cli } from "./helpers/runner-cli";

const exec = promisify(execFile);
const makeSecret = () => randomBytes(32).toString("hex");
const refused = (status: number) => (cause: unknown) => cause instanceof RunnerRequestError && cause.status === status;
const ownerA = "runner-owner-a";
const ownerB = "runner-owner-b";
const viewer = "runner-viewer";
const fixtureArtifact = (content: Uint8Array, idempotencyKey: string) => ({
  idempotencyKey, sha256: createHash("sha256").update(content).digest("hex"), bytes: content.byteLength, role: "diff" as const, mediaType: "text/plain",
});

function memoryVault(): RunnerVault & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return { values, async read(key) { return values.get(key); }, async write(key, value) { values.set(key, value); }, async remove(key) { values.delete(key); } };
}

const liveModelPort = process.env.AUTOMATECLI_RUNNER_LIVE_OLLAMA_PORT;
const nativeVault = process.platform === "win32" ? "Windows Credential Manager" :
  process.platform === "linux" && (process.env.AUTOMATECLI_RUNNER_LINUX_SECRET_SERVICE === "1" || liveModelPort) ? "Linux Secret Service" : undefined;

test("workspace runner pairing and repair on native PostgreSQL and verified HTTPS", { timeout: 420_000 }, async t => {
  const systemTemp = await realpath(tmpdir()), directory = await mkdtemp(path.join(systemTemp, "automatecli-runner-tls-profile-"));
  t.after(async () => {
    const actual = await realpath(directory);
    assert.equal(path.dirname(actual), systemTemp);
    assert.match(path.basename(actual), /^automatecli-runner-tls-/);
    await rm(actual, { recursive: true, force: true });
  });
  const { key, cert, certPath } = await createLoopbackCertificate(directory);
  const database = await startTestPostgres();
  let server: Server | undefined;
  try {
    await migrateHostedDatabase(database.adminPool);
    const fixture = await seedHostedJobs(database);
    const app = await database.createRolePool("runner_enrollment_app"), pool = await database.createRolePool("runner_enrollment_service", "automatecli_runner");
    const worker = await database.createRolePool("runner_dispatch_worker", "automatecli_worker");
    const artifactPool = await database.createRolePool("runner_private_artifacts", "automatecli_artifacts");
    const provider = new LocalPrivateArtifactProvider(path.join(directory, "blobs"));
    let afterArtifactWrite: (() => Promise<void>) | undefined;
    const artifacts = new ArtifactCoordinator(artifactPool, {
      maxBytes: provider.maxBytes, read: (receipt, signal) => provider.read(receipt, signal),
      async put(key, bytes, expected, signal) {
        const receipt = await provider.put(key, bytes, expected, signal);
        await afterArtifactWrite?.();
        return receipt;
      },
    });
    const persistence = new PostgresPersistence(app);
    const tokens = new Map([[ownerA, fixture.principals.alice], [ownerB, fixture.principals.bob], [viewer, fixture.principals.viewer]]);
    const identity = { async verify(token: string) { const principal = tokens.get(token); if (!principal) throw new AuthenticationError(); return principal; } };
    let runner: RunnerApi, api: HostedApi;
    let advertiseOutcomes = true;
    const listener = server = createServer({ key, cert }, (req, res) => {
      if (!advertiseOutcomes) {
        const setHeader = res.setHeader.bind(res);
        res.setHeader = (name, value) => name === RUNNER_OUTCOME_HEADER ? res : setHeader(name, value);
      }
      if (req.url?.startsWith("/runner/v1/")) void runner.handle(req, res);
      else void api.handle(req, res);
    });
    await new Promise<void>((resolve, reject) => listener.once("error", reject).listen(0, "127.0.0.1", resolve));
    const address = listener.address();
    assert.ok(address && typeof address !== "string");
    const origin = `https://127.0.0.1:${address.port}`;
    const dispatcher = new PostgresDispatcher(worker, { resolveArtifacts: claim => artifacts.resolveCompleted(claim) });
    runner = await RunnerApi.connect(pool, origin);
    api = new HostedApi(persistence, identity, origin, { runnerEnrollment: true });
    const send = nativeTransport(cert), client = new RunnerClient(origin, send);
    const issue = (label = "Local workstation") => client.issue(fixture.workspaceA, label, ownerA);
    const scope = (deviceId: string) => ({ deviceId, workspaceId: fixture.workspaceA });
    const raw = (url: string, token: string, body?: object) => send(`${origin}${url}`, { method: body ? "POST" : "GET",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });

    await t.test("separate service role and owner-only issuance", async () => {
      await assert.rejects(RunnerApi.connect(app, origin));
      await assert.rejects(new PostgresPersistence(pool).assertApplicationRole());
      await assert.rejects(new PostgresDispatcher(pool).assertWorkerRole());
      await assert.rejects(RunnerApi.connect(pool, origin.replace("https", "http")), /HTTPS/);
      for (const restricted of [app, pool, artifactPool]) await assert.rejects(restricted.query("SELECT pairing_digest FROM automatecli.runner_devices"), { code: "42501" });
      await assert.rejects(client.issue(fixture.workspaceA, "Other tenant", ownerB), refused(403));
      await assert.rejects(client.issue(fixture.workspaceA, "Viewer", viewer), refused(403));
      assert.throws(() => new RunnerClient(origin.replace("https", "http")), /HTTPS/);
    });

    await t.test("only the confirmed workspace can win a one-use pairing; the winning credential can reconnect", async () => {
      const pairing = await issue(), binding = scope(pairing.deviceId);
      const info = await client.inspect(pairing.pairingCode);
      assert.equal(info.workspaceName, "Workspace A");
      assert.equal(info.workspaceId, binding.workspaceId);
      const first = makeSecret(), second = makeSecret();
      await assert.rejects(client.redeem(pairing.pairingCode, { ...binding, workspaceId: fixture.workspaceB }, first), refused(401));
      const results = await Promise.allSettled([client.redeem(pairing.pairingCode, binding, first), client.redeem(pairing.pairingCode, binding, second)]);
      assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
      const credential = results[0].status === "fulfilled" ? first : second, rejected = credential === first ? second : first;
      await assert.rejects(client.inspect(pairing.pairingCode), refused(401));
      await assert.rejects(client.redeem(pairing.pairingCode, binding, credential), refused(401));
      await assert.rejects(client.presence(binding, rejected, "status"), refused(401));
      await assert.rejects(client.presence({ ...binding, workspaceId: fixture.workspaceB }, credential, "heartbeat"), refused(401));
      const incompatible = await raw(`/runner/v1/devices/${binding.deviceId}/heartbeat`, credential, { workspaceId: binding.workspaceId, protocolVersion: 2 });
      assert.equal(incompatible.status, 409);
      const status = await client.presence(binding, credential, "heartbeat");
      assert.equal(status.deviceId, binding.deviceId);
      const list = await raw(`/hosted/v1/workspaces/${fixture.workspaceA}/runner-devices`, ownerA);
      const listing = await list.text();
      assert.doesNotMatch(listing, new RegExp(`${credential}|${parsePairingCode(pairing.pairingCode).secret}|digest`));
      assert.equal(JSON.parse(listing)[0].state, "paired");
      assert.equal(JSON.parse(listing)[0].connection, "online");
      const stored = (await database.adminPool.query("SELECT pairing_digest,credential_digest FROM automatecli.runner_devices WHERE id=$1", [binding.deviceId])).rows[0];
      assert.equal(stored.pairing_digest, null);
      assert.notEqual(stored.credential_digest, credential);
      await assert.rejects(client.revoke(binding, ownerB), refused(403));
      await client.revoke(binding, ownerA);
      await client.revoke(binding, ownerA);
      await assert.rejects(client.presence(binding, credential, "status"), refused(401));
    });

    await t.test("expiry and loss of issuing authority invalidate pending pairing proofs", async () => {
      const expired = await issue(), revoked = await issue();
      await database.adminPool.query("UPDATE automatecli.runner_devices SET pairing_expires_at=now()-interval '1 second' WHERE id=$1", [expired.deviceId]);
      await assert.rejects(client.inspect(expired.pairingCode), refused(401));
      await assert.rejects(client.redeem(expired.pairingCode, scope(expired.deviceId), makeSecret()), refused(401));
      await database.adminPool.query("UPDATE automatecli.memberships SET role='member' WHERE workspace_id=$1 AND account_id=$2", [fixture.workspaceA, fixture.alice]);
      try { await assert.rejects(client.redeem(revoked.pairingCode, scope(revoked.deviceId), makeSecret()), refused(401)); }
      finally { await database.adminPool.query("UPDATE automatecli.memberships SET role='owner' WHERE workspace_id=$1 AND account_id=$2", [fixture.workspaceA, fixture.alice]); }
    });

    await t.test("the runner recovers a committed pairing after a lost response and reconnects over HTTPS", async () => {
      const pairing = await issue(), vault = memoryVault(), binding = scope(pairing.deviceId);
      let lost = false;
      const flaky = new RunnerClient(origin, async (input, init) => {
        const response = await send(input, init);
        if (!lost && response.ok && String(input).endsWith("/redeem")) { lost = true; throw new Error("Fixture lost response after commit."); }
        return response;
      });
      const noFileLock = async <T>(_key: string, fn: () => Promise<T>) => fn();
      await assert.rejects(registerRunner(flaky, vault, pairing.pairingCode, async () => fixture.workspaceB, noFileLock), /confirmation/);
      assert.equal(vault.values.size, 0);
      const status = await registerRunner(flaky, vault, pairing.pairingCode, async () => fixture.workspaceA, noFileLock);
      const credential = await vault.read(runnerVaultKey(origin, binding));
      assert.ok(credential && lost && status.workspaceId === fixture.workspaceA);
      const stop = new AbortController(), states: string[] = [], sleeps: number[] = [];
      let calls = 0;
      const reconnecting = new RunnerClient(origin, (input, init) => {
        calls++;
        if (calls <= 2) return Promise.reject(new Error("Fixture transport unavailable."));
        return send(input, init);
      });
      await maintainRunnerPresence(reconnecting, binding, credential, stop.signal, state => states.push(state), async ms => {
        sleeps.push(Number(ms));
        if (calls === 3) await client.revoke(binding, ownerA);
      }).then(() => assert.fail("Expected revoked authority to stop the loop."), error => assert.ok(refused(401)(error)));
      assert.deepEqual(states, ["disconnected", "connected"]);
      assert.deepEqual(sleeps, [1000, 2000, 15000]);
    });

    await t.test("the bundled runner ships a verifiable checksum and starts without repository dependencies", async () => {
      await exec(process.execPath, ["scripts/build-runner.mjs"], { windowsHide: true, timeout: 20_000 });
      const [distribution, launcherBytes, manifest] = await Promise.all(["runner.mjs", "runner-launcher.mjs", "SHA256SUMS"].map(name => readFile(path.join(".runner-build", name))));
      const digest = createHash("sha256").update(distribution).digest("hex");
      const launcherDigest = createHash("sha256").update(launcherBytes).digest("hex");
      assert.equal(manifest.toString("utf8"), `${digest}  runner.mjs\n${launcherDigest}  runner-launcher.mjs\n`);
      const program = path.join(directory, "runner.mjs");
      const launcher = path.join(directory, "runner-launcher.mjs");
      await Promise.all([writeFile(program, distribution), writeFile(launcher, launcherBytes)]);
      const help = await cli(program, ["--help"], "", directory, certPath);
      assert.equal(help.code, 0, help.stderr);
      assert.match(help.stdout, /AutomateCLI customer runner/);
      distribution[0] ^= 1;
      const tampered = path.join(directory, "tampered-runner.mjs");
      await writeFile(tampered, distribution);
      const corrupt = await cli(launcher, ["install", "--bundle", tampered, "--sha256", digest], "", directory, certPath);
      assert.equal(corrupt.code, 1);
      assert.match(corrupt.stderr, /does not match the trusted SHA-256 digest/);
      const install = await cli(launcher, ["install", "--bundle", program, "--sha256", digest], "", directory, certPath);
      assert.equal(install.code, 0, install.stderr);
      assert.equal(JSON.parse(install.stdout).active.sha256, digest);
      const installed = await cli(launcher, ["run", "--help"], "", directory, certPath);
      assert.equal(installed.code, 0, installed.stderr);
      assert.equal(installed.stdout, help.stdout);
    });

    await t.test(`the installed bundle registers over TLS and uses ${nativeVault ?? "the native vault"} across processes`, { skip: !nativeVault }, async () => {
      const pairing = await issue("Native OS vault"), binding = scope(pairing.deviceId), vault = systemRunnerVault();
      const vaultKey = runnerVaultKey(origin, binding);
      const launcher = path.join(directory, "runner-launcher.mjs");
      const installed = (args: string[], input = "") => cli(launcher, ["run", ...args], input, directory, certPath);
      try {
        const registration = await installed(["register", "--origin", origin], `${pairing.pairingCode}\n${fixture.workspaceA}\n`);
        assert.equal(registration.code, 0, registration.stderr);
        assert.equal(JSON.parse(registration.stdout).deviceId, binding.deviceId);
        assert.ok(await vault.read(vaultKey));
        const bindingArgs = ["--origin", origin, "--workspace", binding.workspaceId, "--device", binding.deviceId];
        const status = await installed(["status", ...bindingArgs]);
        assert.equal(status.code, 0, status.stderr);
        assert.equal(JSON.parse(status.stdout).label, "Native OS vault");
        assert.doesNotMatch(registration.stdout + registration.stderr + status.stdout, new RegExp(parsePairingCode(pairing.pairingCode).secret));
        await database.adminPool.query("UPDATE automatecli.runner_devices SET paired_at=now()-interval '2 days',credential_expires_at=now()-interval '1 day' WHERE id=$1", [binding.deviceId]);
        const expired = await installed(["status", ...bindingArgs]);
        assert.equal(expired.code, 1);
        assert.match(expired.stderr, /credentials or workspace authority were refused/);
        assert.ok(await vault.read(vaultKey));
        const removal = await installed(["revoke", ...bindingArgs], `${ownerA}\n`);
        assert.equal(removal.code, 0, removal.stderr);
        assert.equal(await vault.read(vaultKey), undefined);
      } finally { await vault.remove(vaultKey); }
    });

    await t.test("bad-origin and absent claim routes expose no execution envelope", async () => {
      const device = randomUUID(), target = `${origin}/runner/v1/pairings/${device}/inspect`;
      const denied = await send(target, { method: "POST", headers: { origin: "https://other.invalid", authorization: `Bearer ${makeSecret()}`, "content-type": "application/json" }, body: "{}" });
      assert.equal(denied.status, 403);
      const claim = await raw(`/runner/v1/devices/${device}/claim`, makeSecret(), { workspaceId: fixture.workspaceA });
      assert.equal(claim.status, 404);
    });

    await t.test("outbound leases resume the same fence and replay a lost event receipt", async t => {
      runner = await RunnerApi.connect(pool, origin, dispatcher, artifacts);
      const pairing = await issue("Queue fixture"), binding = scope(pairing.deviceId), credential = makeSecret();
      await client.redeem(pairing.pairingCode, binding, credential);
      await database.adminPool.query("INSERT INTO automatecli.dispatcher_workers(id,version,protocol_version) VALUES($1,'1.0.0',1)", [binding.deviceId]);
      const connection = async () => {
        const response = await raw(`/hosted/v1/workspaces/${fixture.workspaceA}/runner-devices`, ownerA);
        assert.equal(response.status, 200);
        return (await response.json()).find((device: { id: string }) => device.id === binding.deviceId).connection;
      };
      const agePresence = () => database.adminPool.query("UPDATE automatecli.runner_devices SET paired_at=now()-interval '5 minutes',last_seen_at=now()-interval '2 minutes' WHERE id=$1", [binding.deviceId]);
      await agePresence();
      assert.equal(await connection(), "offline");
      await assert.rejects(client.pullLease(binding, makeSecret()), refused(401));
      assert.equal(await connection(), "offline");
      async function configure(tenant: "A" | "B", approved: boolean, runnerId = binding.deviceId) {
        const template = buildJobTemplate({ tenantId: fixture[`tenant${tenant}`], workspaceId: fixture[`workspace${tenant}`], projectId: fixture[`project${tenant}`] }, runnerId);
        if (approved) {
          template.job.policy.sourceSharing = "approved-source";
          template.job.policy.digest = protocolDigest({ version: 1, integrity: "required", sourceSharing: "approved-source", review: "required" });
          template.authority.jobDigest = protocolDigest(template.job);
        }
        await database.adminPool.query("UPDATE automatecli.project_execution_templates SET job_json=$2,authority_json=$3,revision=revision+1 WHERE project_id=$1",
          [template.job.scope.projectId, template.job, template.authority]);
      }
      const submit = (tenant: "A" | "B", task = "Synthetic runner transport proof.") => persistence.transaction(tenant === "A" ? fixture.principals.alice : fixture.principals.bob, fixture[`workspace${tenant}`], async tx => {
        const run = await tx.createRun({ projectId: fixture[`project${tenant}`], task });
        return (await tx.submitJob({ runId: run.id, expectedRunRevision: 0, idempotencyKey: run.id, executionMode: "local" })).job;
      });
      await configure("A", false); const privateJob = await submit("A");
      await configure("B", true); const otherJob = await submit("B");
      assert.equal(await client.pullLease(binding, credential), null);
      assert.equal(await connection(), "online");
      await t.test("metadata-only leases refuse the result route and keep lifecycle receipts", async () => {
        const job = await submit("A", `local-task-v1:${makeSecret()}`);
        const pulled = await client.pullLease(binding, credential, undefined, true);
        assert.ok(pulled);
        assert.equal(pulled.jobId, job.id);
        const lease = { jobId: pulled.jobId, attemptId: pulled.attemptId, leaseId: pulled.lease.id, fence: pulled.lease.fencingToken };
        const header = { scope: pulled.job.scope, sequence: 1, dedupId: randomUUID(), occurredAt: new Date().toISOString() };
        await client.reportLeaseEvent(binding, credential, lease, { ...header, type: "started" });
        const artifact = fixtureArtifact(Buffer.from("Private fixture descriptor"), "private-result");
        const completion = { ...header, sequence: 2, dedupId: randomUUID() };
        await assert.rejects(client.reportLeaseResult(binding, credential, lease, { ...completion, type: "artifacts-committed",
          manifest: { protocolVersion: 1, scope: pulled.job.scope, artifacts: [{ id: randomUUID(), objectKey: `blob/${randomUUID()}`,
            bytes: artifact.bytes, sha256: artifact.sha256, role: artifact.role, mediaType: artifact.mediaType }] } }), refused(401));
        assert.deepEqual(await client.reportLeaseEvent(binding, credential, lease, { ...completion, type: "completed" }), { duplicate: false, lastSequence: 2, eventCursor: 2 });
      });
      await configure("A", true); const allowed = await submit("A");
      const first = await client.pullLease(binding, credential);
      assert.ok(first);
      assert.equal(first.jobId, allowed.id);
      assert.equal(first.lastSequence, 0);
      assert.equal(first.eventCursor, 0);
      assert.equal(first.reportsOutcomes, true);
      const lease = { jobId: first.jobId, attemptId: first.attemptId, leaseId: first.lease.id, fence: first.lease.fencingToken };
      const resumed = await client.pullLease(binding, credential);
      assert.deepEqual(resumed, first);
      await assert.rejects(client.renewLease(binding, credential, { ...lease, jobId: otherJob.id }), refused(404));
      await assert.rejects(client.renewLease(binding, credential, { ...lease, fence: lease.fence + 1 }), refused(409));
      const event = { type: "started" as const, scope: first.job.scope, sequence: 1, dedupId: randomUUID(), occurredAt: new Date().toISOString() };
      await assert.rejects(client.reportLeaseEvent(binding, credential, lease, { ...event, sequence: 3 }), refused(409));
      const receipt = await client.reportLeaseEvent(binding, credential, lease, event);
      assert.deepEqual(receipt, { duplicate: false, lastSequence: 1, eventCursor: 1 });
      assert.deepEqual(await client.reportLeaseEvent(binding, credential, lease, event), { ...receipt, duplicate: true });
      const reconnect = await client.pullLease(binding, credential);
      assert.equal(reconnect?.eventCursor, 1);
      assert.equal(reconnect?.lastSequence, 1);
      assert.deepEqual(reconnect?.lease, first.lease);
      await agePresence();
      assert.equal(await connection(), "offline");
      const renewed = await client.renewLease(binding, credential, lease);
      assert.equal(renewed.lease.id, lease.leaseId);
      assert.equal(renewed.eventCursor, 1);
      assert.equal(await connection(), "online");
      await assert.rejects(client.reportLeaseEvent(binding, credential, lease, { ...event, type: "failed", reason: "execution-failed", runnerOutcome: "model-busy", sequence: 2, dedupId: randomUUID() }), refused(409));
      const noisy = await raw(`/runner/v1/devices/${binding.deviceId}/leases/events`, credential, { workspaceId: binding.workspaceId,
        protocolVersion: 1, lease, event: { ...event, type: "progress", phase: "prepare", sequence: 2, message: "Private fixture text" } });
      assert.equal(noisy.status, 400);
      await t.test("approved-source upload requires both credentials and confirms exact bytes", async () => {
        const content = Buffer.from("Synthetic fixture patch.\n");
        const descriptor = fixtureArtifact(content, "transport-proof");
        await assert.rejects(client.issueArtifactUpload(binding, makeSecret(), lease, descriptor), refused(403));
        await assert.rejects(client.issueArtifactUpload({ ...binding, workspaceId: fixture.workspaceB }, credential, lease, descriptor), refused(403));
        await assert.rejects(client.issueArtifactUpload(binding, credential, { ...lease, fence: lease.fence + 1 }, descriptor), refused(403));
        const grant = await client.issueArtifactUpload(binding, credential, lease, descriptor);
        const reissued = await client.issueArtifactUpload(binding, credential, lease, descriptor);
        assert.equal(reissued.artifactId, grant.artifactId);
        assert.notEqual(reissued.credential, grant.credential);
        await assert.rejects(client.uploadArtifact(binding, credential, grant, descriptor, content), refused(409));
        const otherPairing = await issue("Different device"), otherBinding = scope(otherPairing.deviceId), otherCredential = makeSecret();
        await client.redeem(otherPairing.pairingCode, otherBinding, otherCredential);
        await assert.rejects(client.uploadArtifact(otherBinding, otherCredential, reissued, descriptor, content), refused(403));
        const corrupt = Uint8Array.from(content);
        corrupt[0] ^= 1;
        const denied = await send(`${origin}/runner/v1/devices/${binding.deviceId}/leases/artifacts/body`, { method: "PUT", body: corrupt.buffer,
          headers: { authorization: `Bearer ${credential}`, [RUNNER_ARTIFACT_GRANT_HEADER]: reissued.credential, [RUNNER_WORKSPACE_HEADER]: binding.workspaceId,
            "content-type": "application/octet-stream", "content-length": String(corrupt.byteLength) } });
        assert.equal(denied.status, 422);
        const confirmed = await client.uploadArtifact(binding, credential, reissued, descriptor, content);
        assert.equal(confirmed.id, grant.artifactId);
        assert.deepEqual(Buffer.from(await provider.read(confirmed)), content);
        assert.deepEqual(await client.uploadArtifact(binding, credential, reissued, descriptor, content), confirmed);
        const claim = await dispatcher.claim(binding.deviceId, undefined, { ...binding, protocolVersion: first.job.protocolVersion,
          credentialDigest: digestRunnerSecret("device", credential) });
        assert.ok(claim);
        assert.deepEqual((await artifacts.resolveCompleted(claim)).map(x => x.descriptor), [confirmed]);
        await client.revoke(otherBinding, ownerA);
      });
      const unknown = (await database.adminPool.query("SELECT queue_status FROM automatecli.jobs WHERE id=ANY($1::uuid[])", [[privateJob.id, otherJob.id]])).rows;
      assert.deepEqual(unknown.map(row => row.queue_status), ["queued", "queued"]);
      // Advance the server's recorded lease past its deadline as if a sleeping
      // device missed its renewals. A reconnect cannot mint a second lease.
      await database.adminPool.query("UPDATE automatecli.job_attempts SET issued_at=now()-interval '2 minutes',expires_at=now()-interval '1 second' WHERE id=$1", [lease.attemptId]);
      await assert.rejects(client.pullLease(binding, credential), refused(409));
      await assert.rejects(client.renewLease(binding, credential, lease), refused(409));
      await dispatcher.sweepExpired();
      assert.equal((await database.adminPool.query("SELECT queue_status FROM automatecli.jobs WHERE id=$1", [first.jobId])).rows[0].queue_status, "reconciliation_required");
      assert.equal(await client.pullLease(binding, credential), null);
      await client.revoke(binding, ownerA);
      assert.equal(await connection(), "revoked");
      await assert.rejects(client.pullLease(binding, credential), refused(401));
      await assert.rejects(client.renewLease(binding, credential, lease), refused(401));
      const queue = (await database.adminPool.query("SELECT r.state,j.revision FROM automatecli.job_reservations r JOIN automatecli.jobs j ON j.id=r.job_id WHERE j.id=$1", [first.jobId])).rows[0];
      assert.equal(queue.state, "held");
      await dispatcher.reconcile(first.jobId, { expectedRevision: Number(queue.revision), decision: "abort", confirmedStopped: true, effectsSafe: true,
        reason: "The transport fixture started no repository, model or check processes." });

      await t.test("device revocation during transfer prevents artifact confirmation", async () => {
        const pairing = await issue("Revocable upload"), binding = scope(pairing.deviceId), credential = makeSecret();
        await client.redeem(pairing.pairingCode, binding, credential);
        await database.adminPool.query("INSERT INTO automatecli.dispatcher_workers(id,version,protocol_version) VALUES($1,'1.0.0',1)", [binding.deviceId]);
        await configure("A", true, binding.deviceId);
        const job = await submit("A");
        const pulled = await client.pullLease(binding, credential);
        assert.ok(pulled);
        assert.equal(pulled.jobId, job.id);
        const lease = { jobId: pulled.jobId, attemptId: pulled.attemptId, leaseId: pulled.lease.id, fence: pulled.lease.fencingToken };
        const content = Buffer.from("Synthetic artifact held before confirmation.");
        const descriptor = fixtureArtifact(content, "revocation-proof");
        const grant = await client.issueArtifactUpload(binding, credential, lease, descriptor);
        const written = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
        afterArtifactWrite = async () => { written.resolve(); await release.promise; };
        const upload = client.uploadArtifact(binding, credential, grant, descriptor, content);
        const result = upload.catch(error => error);
        try {
          await Promise.race([written.promise, result.then(() => assert.fail("The transfer finished before the confirmation barrier."))]);
          await client.revoke(binding, ownerA);
        } finally { afterArtifactWrite = undefined; release.resolve(); }
        assert.ok(refused(403)(await result));
        await assert.rejects(client.uploadArtifact(binding, credential, grant, descriptor, content), refused(403));
        assert.equal((await database.adminPool.query("SELECT 1 FROM automatecli.artifact_confirmations WHERE artifact_id=$1", [grant.artifactId])).rowCount, 0);
      });
    });

    if (!liveModelPort) await t.test("the bundled runner repairs a metadata-only task and applies the exact locally approved candidate", { skip: !nativeVault || Number(process.versions.node.split(".")[0]) < 26 }, async t => {
      const source = path.join(directory, "local-repo"), policyFile = path.join(directory, "policy.json");
      await mkdir(source);
      const initial = "export const sum = (a,b) => a - b;\n", edited = initial.replace("a - b", "a + b");
      const secondInitial = "export const twice = (n) => n * 3;\n", secondEdited = secondInitial.replace("n * 3", "n * 2");
      const folderTask = "FOLDER-ONLY-9815 Fix sum and twice in their respective source files.";
      await writeFile(path.join(source, "sum.mjs"), initial);
      await writeFile(path.join(source, "check.mjs"), "import assert from 'node:assert/strict'; import {sum} from './sum.mjs'; assert.equal(process.permission.has('net'), false); assert.equal(sum(2,3),5);\n");
      await git(source, ["init", "-b", "main"]); await git(source, ["add", "."]);
      await git(source, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", "Fixture baseline"]);
      const baseSha = await git(source, ["rev-parse", "HEAD"]), treeHash = await git(source, ["rev-parse", "HEAD^{tree}"]);
      await writeFile(path.join(source, "uncommitted.txt"), "Preserve original checkout dirt.");
      const model = { id: "local-ollama", name: "runner-fixture:latest", digest: "a".repeat(64) };
      const canary = "PRIVATE-RUNNER-TASK-4716 Fix sum to add two numbers.";
      const requests: string[] = [];
      let tagFailure: "missing" | "digest-mismatch" | "unavailable" | undefined;
      const modelEntered = Promise.withResolvers<void>(), continueModel = Promise.withResolvers<void>();
      const fixtureModel = createModelServer(async (req, res) => {
        if (req.url === "/api/tags") {
          assert.equal(req.method, "GET");
          assert.equal(req.headers.authorization, undefined);
          if (tagFailure === "unavailable") { res.writeHead(503).end(); return; }
          const tags = tagFailure === "missing" ? [] : [{ ...model, digest: tagFailure === "digest-mismatch" ? "b".repeat(64) : model.digest }];
          res.end(JSON.stringify({ models: tags }));
          return;
        }
        if (req.url === "/api/ps") { res.end(JSON.stringify({ models: [{ name: model.name, context_length: 16_384 }] })); return; }
        let body = ""; for await (const chunk of req) body += chunk;
        if (req.url === "/api/show") { res.end(JSON.stringify({ model_info: { "fixture.context_length": 16_384 } })); return; }
        const prompt = JSON.parse(body).messages[0].content as string;
        requests.push(prompt);
        if (requests.length === 1) { modelEntered.resolve(); await continueModel.promise; }
        const folderJob = prompt.includes(folderTask);
        const result = prompt.includes("Create a concise, dependency-ordered implementation plan")
          ? { phases: [{ id: "fix-sum", title: "Repair arithmetic", description: "Correct the arithmetic exports.", dependencies: [], permittedFiles: folderJob ? ["sum.mjs", "twice.mjs"] : ["sum.mjs"], acceptanceCriteria: ["The arithmetic checks pass."] }] }
          : prompt.includes("Review this candidate diff") ? { findings: [] }
            : { edits: [{ path: "sum.mjs", baseHash: createHash("sha256").update(initial).digest("hex"), changes: [{ search: "a - b", replace: "a + b" }] },
              ...(folderJob ? [{ path: "twice.mjs", baseHash: createHash("sha256").update(secondInitial).digest("hex"), changes: [{ search: "n * 3", replace: "n * 2" }] }] : [])] };
        res.end(JSON.stringify({ model: model.name, done: true, done_reason: "stop", message: { content: JSON.stringify(result) } }));
      });
      await new Promise<void>((resolve, reject) => fixtureModel.once("error", reject).listen(0, "127.0.0.1", resolve));
      const modelAddress = fixtureModel.address(); assert.ok(modelAddress && typeof modelAddress !== "string");
      const launcher = path.join(directory, "runner-launcher.mjs"), vault = systemRunnerVault();
      const manage = (args: string[]) => cli(launcher, args, "", directory, certPath);
      const installed = (args: string[], input = "") => cli(launcher, ["run", ...args], input, directory, certPath);
      let vaultKey: string | undefined;
      try {
        const checks = [{ id: "sum-check", toolRef: "node", args: ["check.mjs"], cwd: ".", timeoutSeconds: 15, secretRefs: [] }];
        await writeFile(policyFile, JSON.stringify({ version: 1, repositories: [{ alias: "fixture-repository", projectId: fixture.projectB, root: source,
          git: findExecutable("git"), files: ["sum.mjs"], checks, model: { ...model, port: modelAddress.port }, deadlineSeconds: 120, contextTokens: 16_384, outputTokens: 1_024, modelCalls: 5 }] }));
        const doctorArgs = ["doctor", "--policy", policyFile, "--alias", "fixture-repository"];
        const ready = await installed(doctorArgs);
        assert.equal(ready.code, 0, ready.stderr);
        const diagnosis = JSON.parse(ready.stdout);
        assert.equal(diagnosis.git.status, "ready");
        assert.equal(diagnosis.ollama.model, "ready");
        assert.equal(diagnosis.docker.required, false);
        assert.doesNotMatch(ready.stdout, /runner-fixture|fixture-repository|aaaaaaaaaa/);
        for (const failure of ["missing", "digest-mismatch", "unavailable"] as const) {
          tagFailure = failure;
          const refused = await installed(doctorArgs);
          assert.equal(refused.code, 1);
          const report = JSON.parse(refused.stdout);
          if (failure === "unavailable") assert.equal(report.ollama.service, "unavailable");
          else assert.equal(report.ollama.model, failure);
        }
        tagFailure = undefined;
        assert.equal(requests.length, 0);
        const pairing = await client.issue(fixture.workspaceB, "Private repair fixture", ownerB);
        const binding = { workspaceId: fixture.workspaceB, deviceId: pairing.deviceId };
        vaultKey = runnerVaultKey(origin, binding);
        const bindingArgs = ["--origin", origin, "--workspace", binding.workspaceId, "--device", binding.deviceId];
        const paired = await installed(["register", "--origin", origin], `${pairing.pairingCode}\n${binding.workspaceId}\n`);
        assert.equal(paired.code, 0, paired.stderr);
        await database.adminPool.query("INSERT INTO automatecli.dispatcher_workers(id,version,protocol_version) VALUES($1,'1.0.0',1)", [binding.deviceId]);
        const staged = await installed(["stage", ...bindingArgs, "--policy", policyFile, "--alias", "fixture-repository"], `${canary}\n`);
        assert.equal(staged.code, 0, staged.stderr);
        const { runId } = JSON.parse(staged.stdout);
        const template = await installed(["template", ...bindingArgs, "--policy", policyFile, "--run", runId, "--tenant", fixture.tenantB]);
        assert.equal(template.code, 0, template.stderr);
        assert.ok(!template.stdout.includes(canary) && !template.stdout.includes(JSON.stringify(source).slice(1, -1)));
        const spec = JSON.parse(template.stdout);
        assert.equal(spec.job.snapshot.baseSha, baseSha);
        assert.equal(spec.job.snapshot.treeHash, treeHash);
        await database.adminPool.query("UPDATE automatecli.project_execution_templates SET job_json=$2,authority_json=$3,revision=revision+1 WHERE project_id=$1",
          [fixture.projectB, spec.job, spec.authority]);
        const submitArgs = ["submit", ...bindingArgs, "--policy", policyFile, "--run", runId];
        const submitted = await installed(submitArgs, `${ownerB}\n`);
        assert.equal(submitted.code, 0, submitted.stderr);
        const jobId = JSON.parse(submitted.stdout).job.id;
        const resend = await installed(submitArgs, `${ownerB}\n`);
        assert.equal(resend.code, 0, resend.stderr);
        assert.deepEqual(JSON.parse(resend.stdout).duplicate, true);
        const original = await manage(["status"]);
        assert.equal(original.code, 0, original.stderr);
        const active = JSON.parse(original.stdout).active;
        const components = (active.version as string).split(".").map(Number);
        const nextVersion = `${components[0]}.${components[1]}.${components[2] + 1}`;
        const oldBundle = await readFile(path.join(directory, "runner.mjs"), "utf8");
        const nextBundle = oldBundle.replace(/^\/\/ AutomateCLI runner release [^\n]+/, line => line.replace(`"version":"${active.version}"`, `"version":"${nextVersion}"`));
        assert.notEqual(nextBundle, oldBundle);
        const nextFile = path.join(directory, "runner-next.mjs");
        await writeFile(nextFile, nextBundle);
        const nextDigest = createHash("sha256").update(nextBundle).digest("hex");
        const startArgs = ["start", ...bindingArgs, "--policy", policyFile, "--once"];
        const executing = installed(startArgs);
        try {
          await Promise.race([modelEntered.promise, executing.then(result => assert.fail(`Job exited before the model hold: ${result.stderr} ${result.stdout}`))]);
          assert.equal((await database.adminPool.query("SELECT queue_status FROM automatecli.jobs WHERE id=$1", [jobId])).rows[0].queue_status, "running");
          const activeJob = (await database.adminPool.query(`SELECT a.id AS attempt_id,a.lease_id,j.fencing_token FROM automatecli.jobs j
            JOIN automatecli.job_attempts a ON a.id=j.current_attempt_id WHERE j.id=$1`, [jobId])).rows[0];
          const deviceCredential = await vault.read(vaultKey);
          assert.ok(deviceCredential);
          await assert.rejects(client.issueArtifactUpload(binding, deviceCredential, { jobId, attemptId: activeJob.attempt_id,
            leaseId: activeJob.lease_id, fence: Number(activeJob.fencing_token) }, fixtureArtifact(Buffer.from("No source transfer"), "denied-private")), refused(403));
          const updated = await manage(["update", "--bundle", nextFile, "--sha256", nextDigest]);
          assert.equal(updated.code, 0, updated.stderr);
          assert.equal(JSON.parse(updated.stdout).active.version, nextVersion);
          const busyUninstall = await manage(["uninstall", "--keep-data", "--keep-enrollment"]);
          assert.equal(busyUninstall.code, 1);
          assert.match(busyUninstall.stderr, /runner installation is in use/);
          assert.equal((await installed(startArgs)).code, 1);
          assert.equal(requests.length, 1);
        } finally { continueModel.resolve(); }
        const execution = await executing;
        const stateBase = path.join(directory, ".automatecli", "execution", vaultKey.slice(0, 32));
        const attempts = (await readdir(stateBase)).filter(file => file.startsWith("attempt-"));
        const diagnostic = attempts[0] ? await readFile(path.join(stateBase, attempts[0], "work", "state.json"), "utf8").then(raw => {
          const run = JSON.parse(raw).runs[0];
          return JSON.stringify({ status: run?.status, error: run?.error, phases: run?.phases });
        }).catch(() => "No workflow state written.") : "No attempt reserved.";
        assert.equal(execution.code, 0, execution.stderr + execution.stdout + diagnostic);
        assert.equal(attempts.length, 1, execution.stdout);
        const attempt = path.join(stateBase, attempts[0]);
        const localResult = JSON.parse(execution.stdout);
        assert.equal(localResult.state, "candidate-ready", await readFile(path.join(attempt, "work", "state.json"), "utf8")
          .catch(() => readFile(path.join(attempt, "failure.json"), "utf8").catch(() => "No workflow state written.")));
        assert.ok(requests.length >= 3 && requests.some(prompt => prompt.includes(canary)));
        const editPrompt = requests.find(prompt => prompt.includes("Implement only the current phase"));
        assert.ok(editPrompt?.includes("Before editing, 1 of 1 configured checks did not pass."));
        assert.ok(!editPrompt?.includes("AssertionError"));
        const local = JSON.parse(await readFile(path.join(attempt, "work", "state.json"), "utf8")).runs[0];
        assert.equal(local.reviewedSha, local.candidateSha);
        assert.equal(local.checks[0].code, 0);
        assert.equal(await readFile(path.join(local.worktree, "sum.mjs"), "utf8"), edited);
        assert.equal(await readFile(path.join(source, "sum.mjs"), "utf8"), initial);
        assert.equal(await readFile(path.join(source, "uncommitted.txt"), "utf8"), "Preserve original checkout dirt.");
        const hosted = (await database.adminPool.query("SELECT queue_status,snapshot,job_json,state_json FROM automatecli.jobs WHERE id=$1", [jobId])).rows[0];
        assert.equal(hosted.queue_status, "completed");
        assert.equal(hosted.state_json.verification.status, "pending");
        assert.equal(hosted.state_json.artifacts.length, 0);
        const events = (await database.adminPool.query("SELECT payload FROM automatecli.job_events WHERE job_id=$1 ORDER BY sequence", [jobId])).rows;
        assert.deepEqual(events.map(item => item.payload.type), ["started", "completed"]);
        const resultView = await raw(`/hosted/v1/workspaces/${binding.workspaceId}/jobs/${jobId}`, ownerB);
        assert.equal(resultView.status, 200);
        const projected = await resultView.json();
        assert.equal(projected.runnerOutcome, "awaiting-local-approval");
        assert.equal(projected.verification.status, "pending");
        assert.equal(events[1].payload.runnerOutcome, "awaiting-local-approval");
        const wireRecord = JSON.stringify({ hosted, events });
        for (const forbidden of [canary, source, initial.trim(), edited.trim(), local.candidateSha]) {
          assert.ok(!wireRecord.includes(JSON.stringify(forbidden).slice(1, -1)));
        }

        assert.equal(localResult.jobId, jobId);
        assert.equal(localResult.candidateSha, local.candidateSha);
        const branch = `automatecli-${localResult.runId}`, ref = `refs/heads/${branch}`;
        const applyArgs = ["apply", ...bindingArgs, "--policy", policyFile, "--run", localResult.runId,
          "--job", localResult.jobId, "--attempt", localResult.attemptId, "--candidate"];
        const apply = (confirmation: string, sha = local.candidateSha) => installed([...applyArgs, sha], `${confirmation}\n`);
        const wrongCandidate = await apply(baseSha, baseSha);
        assert.equal(wrongCandidate.code, 1);
        assert.match(wrongCandidate.stderr, /differs from the locally verified attempt/);
        const declined = await apply("decline");
        assert.equal(declined.code, 1);
        assert.match(declined.stderr, /approval did not match/);
        assert.equal(await git(source, ["for-each-ref", "--format=%(refname)", ref]), "");

        await git(source, ["branch", branch, baseSha]);
        const collision = await apply(local.candidateSha);
        assert.equal(collision.code, 1);
        assert.match(collision.stderr, /branch already exists/);
        assert.equal(await git(source, ["rev-parse", ref]), baseSha);
        await git(source, ["branch", "-d", branch]);

        await git(source, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "--allow-empty", "-m", "Moved baseline"]);
        const moved = await git(source, ["rev-parse", "HEAD"]);
        const stale = await apply(local.candidateSha);
        assert.equal(stale.code, 1);
        assert.match(stale.stderr, /HEAD moved since this task was staged/);
        assert.equal(await git(source, ["for-each-ref", "--format=%(refname)", ref]), "");
        await git(source, ["update-ref", "refs/heads/main", baseSha, moved]);

        await writeFile(path.join(source, "sum.mjs"), `${initial}// user working edit\n`);
        await git(source, ["add", "uncommitted.txt"]);
        const userState = await git(source, ["status", "--porcelain=v1"]);
        const applied = await Promise.all([apply(local.candidateSha), apply(local.candidateSha)]);
        for (const response of applied) assert.equal(response.code, 0, response.stderr);
        assert.deepEqual(applied.map(response => JSON.parse(response.stdout).state).sort(), ["already-applied", "applied"]);
        assert.equal(await git(source, ["rev-parse", ref]), local.candidateSha);
        assert.equal(await git(source, ["reflog", "show", "--format=%H %gs", ref]), `${local.candidateSha} AutomateCLI: locally approved candidate`);
        assert.equal(await git(source, ["show", `${ref}:sum.mjs`]), edited.trim());
        assert.equal(await git(source, ["symbolic-ref", "HEAD"]), "refs/heads/main");
        assert.equal(await git(source, ["rev-parse", "HEAD"]), baseSha);
        assert.equal(await git(source, ["status", "--porcelain=v1"]), userState);
        assert.equal(await readFile(path.join(source, "sum.mjs"), "utf8"), `${initial}// user working edit\n`);
        assert.equal((await database.adminPool.query("SELECT count(*)::int AS count FROM automatecli.job_events WHERE job_id=$1", [jobId])).rows[0].count, 2);

        const rolledBack = await manage(["rollback"]);
        assert.equal(rolledBack.code, 0, rolledBack.stderr);
        assert.equal(JSON.parse(rolledBack.stdout).active.sha256, active.sha256);
        assert.equal(await readFile(path.join(local.worktree, "sum.mjs"), "utf8"), edited);
        const idleUpdated = await manage(["update", "--bundle", nextFile, "--sha256", nextDigest]);
        assert.equal(idleUpdated.code, 0, idleUpdated.stderr);
        assert.equal(JSON.parse(idleUpdated.stdout).active.sha256, nextDigest);
        await writeFile(path.join(directory, ".automatecli", "runner-installation", `${nextDigest}.mjs`), "Corrupted installed bytes.");
        const tampered = await installed(["--help"]);
        assert.equal(tampered.code, 1);
        assert.match(tampered.stderr, /does not match the trusted SHA-256 digest/);
        const recovered = await manage(["rollback"]);
        assert.equal(recovered.code, 0, recovered.stderr);
        assert.equal(JSON.parse(recovered.stdout).active.sha256, active.sha256);
        const badRollback = await manage(["rollback"]);
        assert.equal(badRollback.code, 1);
        assert.match(badRollback.stderr, /does not match the trusted SHA-256 digest/);
        const again = await installed(["stage", ...bindingArgs, "--policy", policyFile, "--alias", "fixture-repository"], `${canary}\n`);
        assert.equal(again.code, 0, again.stderr);
        spec.job.settings.checkPlan.commands[0].args = ["outside-policy.mjs"];
        spec.job.settingsDigest = protocolDigest(spec.job.settings);
        spec.job.checkPlanDigest = protocolDigest(spec.job.settings.checkPlan);
        spec.authority.jobDigest = protocolDigest(spec.job);
        await database.adminPool.query("UPDATE automatecli.project_execution_templates SET job_json=$2,authority_json=$3,revision=revision+1 WHERE project_id=$1",
          [fixture.projectB, spec.job, spec.authority]);
        const deniedJob = await installed(["submit", ...bindingArgs, "--policy", policyFile, "--run", JSON.parse(again.stdout).runId], `${ownerB}\n`);
        assert.equal(deniedJob.code, 0, deniedJob.stderr);
        const callsBefore = requests.length;
        const rejected = await installed(startArgs);
        assert.equal(rejected.code, 0, rejected.stderr);
        assert.equal(JSON.parse(rejected.stdout).state, "policy-refused");
        assert.equal(requests.length, callsBefore);

        await t.test("installed runner shares actual repair evidence and resumes an interrupted upload", async () => {
          const task = "SHARED-TASK-3901 Fix sum to add its arguments.";
          const staged = await installed(["stage", ...bindingArgs, "--policy", policyFile, "--alias", "fixture-repository", "--share-candidate"], `${task}\n`);
          assert.equal(staged.code, 0, staged.stderr);
          const { runId } = JSON.parse(staged.stdout);
          const configured = await installed(["template", ...bindingArgs, "--policy", policyFile, "--run", runId, "--tenant", fixture.tenantB]);
          assert.equal(configured.code, 0, configured.stderr);
          const share = JSON.parse(configured.stdout);
          assert.equal(share.job.policy.sourceSharing, "approved-source");
          const publisherPool = await database.createRolePool("installed_runner_publisher", "automatecli_publisher");
          const candidateGit = path.join(directory, "installed-candidate.git"), remoteGit = path.join(directory, "installed-remote.git");
          await git(source, ["init", "--bare", candidateGit]);
          await git(source, ["init", "--bare", remoteGit]);
          await git(source, ["push", candidateGit, `${baseSha}:refs/heads/main`]);
          await git(source, ["push", remoteGit, `${baseSha}:refs/heads/main`]);
          const repositoryId = "4446", installationId = "4447", headOwner = "fixture", headRef = "fix/installed-candidate";
          const gitOptions = { enabled: true, controlDirectory: path.join(directory, "installed-git-control") };
          const transport = new LocalBareGitTransport([{ repositoryId, headOwner, gitDir: remoteGit, qualification: "operator-local-bare" }], gitOptions);
          let grantId: string;
          let draft: PublicationObservation["pull"], created = 0;
          const target = () => ({ kind: "remote-pr" as const, repositoryId, grantId, headOwner, headRef, baseRef: "main", baseSha, expectedHeadSha: null });
          const grantProvider: GitHubGrantProvider = { qualification: "local-fixture", async refresh(_installation, _repository, signal) {
            const refs = await transport.inspect(target(), signal);
            return { installationId, accountId: "99", repositoryId, headRepositoryId: repositoryId, owner: headOwner, name: "installed-candidate",
              private: false, thirdPartyFork: false, headProtected: false, permissions: { contents: "write", pullRequests: "write" },
              headOwner, headRef, baseRef: "main", ...refs, ...(draft ? { pull: draft } : {}), policyFiles: {}, policyReadErrors: [], suspended: false, revoked: false };
          }, async readFeedback(request) {
            assert.equal(request.pullNumber, draft?.id);
            assert.equal(request.headSha, draft?.headSha);
            const current = { id: "inline-local", kind: "inline" as const, author: "fixture-reviewer", body: "Add a comment that explains the sum contract.",
              file: "sum.mjs", line: 1, at: new Date().toISOString(), commitSha: request.headSha, bot: false, stale: false, resolved: false };
            return { ...request, complete: true, items: [current, { ...current, id: "resolved", resolved: true }] };
          } };
          const grants = new PublicationGrantService(publisherPool, grantProvider);
          const projectBinding = { tenantId: fixture.tenantB, workspaceId: binding.workspaceId, projectId: fixture.projectB };
          grantId = await grants.configure({ tenantId: projectBinding.tenantId, workspaceId: projectBinding.workspaceId, installationId, accountId: "99", repositoryIds: [repositoryId],
            privateRepositoriesQualified: false, thirdPartyForksQualified: false }, fixture.projectB, repositoryId);
          share.authority.repositoryGrants = [{ id: grantId, repositoryId, binding: projectBinding }];
          await database.adminPool.query("UPDATE automatecli.project_execution_templates SET job_json=$2,authority_json=$3,revision=revision+1 WHERE project_id=$1",
            [fixture.projectB, share.job, share.authority]);
          const submitted = await installed(["submit", ...bindingArgs, "--policy", policyFile, "--run", runId], `${ownerB}\n`);
          assert.equal(submitted.code, 0, submitted.stderr);
          const jobId = JSON.parse(submitted.stdout).job.id;
          const privatePoll = await installed(startArgs);
          assert.equal(privatePoll.code, 0, privatePoll.stderr);
          assert.equal(JSON.parse(privatePoll.stdout).state, "idle");

          let shareWrites = 0;
          afterArtifactWrite = async () => { if (++shareWrites === 3) throw Error("Fixture interruption before confirming the third upload."); };
          const shareArgs = [...startArgs, "--share-candidate"];
          try {
            const interrupted = await installed(shareArgs);
            assert.equal(interrupted.code, 1, interrupted.stderr + interrupted.stdout);
            assert.match(interrupted.stderr, /HTTP 422/);
            assert.equal((await database.adminPool.query("SELECT count(*)::int AS n FROM automatecli.artifact_confirmations WHERE job_id=$1", [jobId])).rows[0].n, 2);
          } finally { afterArtifactWrite = undefined; }
          const callsAfterRepair = requests.length;
          assert.ok(requests.some(prompt => prompt.includes(task)));
          const resumed = await installed(shareArgs);
          assert.equal(resumed.code, 0, resumed.stderr);
          const receipt = JSON.parse(resumed.stdout);
          assert.equal(receipt.state, "result-replayed");
          assert.equal(requests.length, callsAfterRepair);
          const hosted = (await database.adminPool.query("SELECT queue_status,state_json,authority_json FROM automatecli.jobs WHERE id=$1", [jobId])).rows[0];
          const evidence = hosted.state_json.evidence;
          assert.equal(hosted.queue_status, "completed");
          assert.equal(hosted.state_json.verification.status, "verified");
          assert.equal(evidence.candidate.sha, receipt.candidateSha);
          assert.equal(evidence.checks[0].state, "passed");
          assert.equal(evidence.checks[0].candidateSha, evidence.candidate.sha);
          assert.equal(evidence.review.candidateSha, evidence.candidate.sha);
          assert.equal(evidence.integrity.candidateSha, evidence.candidate.sha);
          const descriptors = hosted.state_json.artifacts;
          assert.equal(descriptors.length, 5);
          assert.equal((await database.adminPool.query("SELECT count(*)::int AS n FROM automatecli.artifact_transfers WHERE job_id=$1", [jobId])).rows[0].n, 5);
          const events = (await database.adminPool.query("SELECT payload FROM automatecli.job_events WHERE job_id=$1 ORDER BY sequence", [jobId])).rows;
          assert.deepEqual(events.map(row => row.payload.type), ["started", "artifacts-committed", "evidence-recorded", "completed"]);
          const contents = await Promise.all(descriptors.map(async (descriptor: { objectKey: string; sha256: string; bytes: number }) => Buffer.from(await provider.read(descriptor)).toString("utf8")));
          assert.ok(contents.some(content => content.includes(`+${edited.trim()}`)));
          assert.doesNotMatch(JSON.stringify({ hosted, events, contents }), new RegExp(task));
          assert.ok(!JSON.stringify({ hosted, events, contents }).includes(JSON.stringify(source).slice(1, -1)));

          const sharedAttempt = path.join(stateBase, `attempt-${createHash("sha256").update(`${jobId}:${receipt.attemptId}`).digest("hex").slice(0, 32)}`);
          const localRun = JSON.parse(await readFile(path.join(sharedAttempt, "work", "state.json"), "utf8")).runs[0];
          assert.equal(localRun.candidateSha, evidence.candidate.sha);
          assert.equal(await git(localRun.worktree, ["show", "-s", "--format=%s", localRun.candidateSha]), "fix: AutomateCLI repair");
          const candidateObject = () => git(source, ["--git-dir", candidateGit, "cat-file", "-t", localRun.candidateSha]);
          await assert.rejects(candidateObject());
          const resolveArtifacts = () => artifacts.resolveCompleted({ jobId, attemptId: receipt.attemptId, job: hosted.state_json.job,
            state: hosted.state_json, lease: hosted.state_json.lease, heartbeatSeconds: 15 });
          const publication = new PostgresPublicationService(publisherPool, grants, resolveArtifacts, async () => []);
          const actor = fixture.principals.bob;
          const preview = await publication.prepare(actor, binding.workspaceId, { jobId, grantId, action: "draft-pr", title: "Fix addition in installed runner fixture", body: "Exact checked commit from the installed runner." });
          assert.equal(preview.candidateSha, localRun.candidateSha);
          const approved = await publication.approve(actor, binding.workspaceId, preview.id, preview.revision);
          const claim = await publication.claim(approved.id, "installed-fixture-publisher");
          assert.ok(claim);
          const registration = { binding: projectBinding, grantId, repositoryId, gitDir: candidateGit, qualification: "operator-local-base" as const };
          const resolveCandidate = async () => ({
            state: hosted.state_json, authority: hosted.authority_json, artifacts: await resolveArtifacts(),
          });
          const badBytes = new CandidateObjectSource([registration], resolveCandidate, { ...gitOptions, async readArtifact(descriptor, signal) {
            const bytes = new Uint8Array(await provider.read(descriptor, signal));
            if (descriptor.role === "diff") bytes[0] ^= 1;
            return bytes;
          } });
          await assert.rejects(badBytes.verify(claim.intent), { code: "approval_invalid" });
          await assert.rejects(candidateObject());
          // The live GitHub App worker publishes the approved operation through a fake GitHub serving the same remote.
          const appKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
          const fakeGitHub = await startFakeGitHub({ appId: "4448", publicKey: appKeys.publicKey,
            installation: { id: 4447, accountId: 99, permissions: { metadata: "read", contents: "write", pull_requests: "write" }, repositoryIds: [4446] },
            repositories: [{ id: 4446, owner: headOwner, name: "installed-candidate", defaultBranch: "main", gitDir: remoteGit }] });
          try {
            const connection = new GitHubAppConnection({ appId: "4448", privateKeyPem: appKeys.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
              repositories: [{ installationId, repositoryId, headRef }] }, { apiBaseUrlForTests: fakeGitHub.base, gitBaseUrlForTests: fakeGitHub.base });
            const liveStore = path.join(directory, "live-publisher-store");
            await mkdir(liveStore, { recursive: true });
            const worker = new LivePublisher({ connection, grants, publication, pulls: new GitHubDraftPullProvider(connection) }, publisherPool, artifacts, provider, liveStore, "installed-live-publisher");
            await worker.publish(claim);
            assert.equal(fakeGitHub.pulls.length, 1);
            const pull = fakeGitHub.pulls[0];
            assert.equal(pull.draft, true);
            assert.equal(pull.head, headRef);
            draft = { id: pull.number, state: "open", draft: true, repositoryId, headOwner, headRef, baseRef: "main", headSha: localRun.candidateSha,
              title: pull.title, body: pull.body, url: `https://github.com/${headOwner}/installed-candidate/pull/${pull.number}` };
            created = 1;
            const liveGit = path.join(liveStore, `repository-${repositoryId}.git`);
            assert.equal(await git(source, ["--git-dir", liveGit, "cat-file", "-t", localRun.candidateSha]), "commit");
            assert.equal(await git(source, ["--git-dir", liveGit, "for-each-ref", "--format=%(refname)"]), "refs/heads/main");
            await assert.rejects(candidateObject(), "the local operator base store is not used by the live worker");
            assert.ok(fakeGitHub.log.some(entry => entry.path.endsWith("/git-upload-pack")), "the base was fetched from GitHub");
            assert.ok(fakeGitHub.log.some(entry => entry.path.endsWith("/git-receive-pack")), "the candidate was pushed to GitHub");
          } finally { await fakeGitHub.close(); }
          assert.equal(await git(source, ["--git-dir", remoteGit, "rev-parse", `${headRef}^{tree}`]), evidence.candidate.treeHash);
          assert.equal((await publication.getOperation(actor, binding.workspaceId, approved.id)).stage, "complete");

          const previousApi = api;
          api = new HostedApi(persistence, identity, origin, { publication, runnerEnrollment: true });
          try {
            const findFeedback = [...bindingArgs, "--publication", approved.id];
            const found = await installed(["feedback", ...findFeedback], `${ownerB}\n`);
            assert.equal(found.code, 0, found.stderr);
            assert.deepEqual(JSON.parse(found.stdout).items.map((item: { status: string }) => item.status), ["actionable", "resolved"]);
            const stageFollowUp = ["stage", ...findFeedback, "--policy", policyFile, "--alias", "fixture-repository", "--share-candidate"];
            const stale = await installed([...stageFollowUp, "--feedback-id", "inline-local"], `${ownerB}\n${receipt.candidateSha}\n`);
            assert.equal(stale.code, 1, stale.stderr);
            assert.match(stale.stderr, /checkout is not at the confirmed draft head/);
            const followUpRoot = path.join(directory, "follow-up-checkout"), followUpPolicy = path.join(directory, "follow-up-policy.json");
            await git(source, ["clone", "--branch", headRef, remoteGit, followUpRoot]);
            const localPolicy = JSON.parse(await readFile(policyFile, "utf8"));
            localPolicy.repositories[0].root = followUpRoot;
            await writeFile(followUpPolicy, JSON.stringify(localPolicy));
            const withCheckout = stageFollowUp.map(value => value === policyFile ? followUpPolicy : value);
            const resolved = await installed([...withCheckout, "--feedback-id", "resolved"], `${ownerB}\n`);
            assert.equal(resolved.code, 1, resolved.stderr);
            assert.match(resolved.stderr, /current actionable feedback/);
            const stagedFollowUp = await installed([...withCheckout, "--feedback-id", "inline-local"], `${ownerB}\n${receipt.candidateSha}\n`);
            assert.equal(stagedFollowUp.code, 0, stagedFollowUp.stderr);
            assert.match(stagedFollowUp.stderr, /Add a comment that explains the sum contract/);
            const next = JSON.parse(stagedFollowUp.stdout);
            assert.equal(next.baseSha, receipt.candidateSha);
            const record = JSON.parse(await readFile(path.join(stateBase, `${next.runId}.task.json`), "utf8"));
            assert.deepEqual(record.feedback.ids, ["inline-local"]);
            assert.equal(record.feedback.publicationId, approved.id);
            const prepared = await installed(["template", ...bindingArgs, "--policy", followUpPolicy, "--run", next.runId, "--tenant", fixture.tenantB]);
            assert.equal(prepared.code, 0, prepared.stderr);
            const nextTemplate = JSON.parse(prepared.stdout);
            assert.equal(nextTemplate.job.snapshot.baseSha, receipt.candidateSha);
            assert.equal(nextTemplate.authority.repositoryGrants[0].id, grantId);
            assert.doesNotMatch(prepared.stdout, /explains the sum contract|fixture-reviewer/);
          } finally { api = previousApi; }
        });

        const folder = path.join(directory, "non-git-folder");
        await mkdir(folder);
        await Promise.all([
          writeFile(path.join(folder, "sum.mjs"), initial), writeFile(path.join(folder, "twice.mjs"), secondInitial),
          writeFile(path.join(folder, ".gitattributes"), "*.mjs text eol=crlf\n"),
          writeFile(path.join(folder, "check.mjs"), "import assert from 'node:assert/strict'; import {sum} from './sum.mjs'; import {twice} from './twice.mjs'; assert.equal(sum(2,3),5); assert.equal(twice(4),8);\n"),
        ]);
        const config = JSON.parse(await readFile(policyFile, "utf8"));
        config.repositories.push({ ...config.repositories[0], root: folder, source: "folder", alias: "fixture-folder", files: ["sum.mjs", "twice.mjs"] });
        await writeFile(policyFile, JSON.stringify(config));
        const folderStaged = await installed(["stage", ...bindingArgs, "--policy", policyFile, "--alias", "fixture-folder"], `${folderTask}\n`);
        assert.equal(folderStaged.code, 0, folderStaged.stderr);
        const folderRun = JSON.parse(folderStaged.stdout).runId;
        const folderTemplate = await installed(["template", ...bindingArgs, "--policy", policyFile, "--run", folderRun, "--tenant", fixture.tenantB]);
        assert.equal(folderTemplate.code, 0, folderTemplate.stderr);
        const folderSpec = JSON.parse(folderTemplate.stdout);
        assert.ok(!folderTemplate.stdout.includes(folderTask) && !folderTemplate.stdout.includes(JSON.stringify(folder).slice(1, -1)));
        await database.adminPool.query("UPDATE automatecli.project_execution_templates SET job_json=$2,authority_json=$3,revision=revision+1 WHERE project_id=$1",
          [fixture.projectB, folderSpec.job, folderSpec.authority]);
        const folderSubmit = await installed(["submit", ...bindingArgs, "--policy", policyFile, "--run", folderRun], `${ownerB}\n`);
        assert.equal(folderSubmit.code, 0, folderSubmit.stderr);
        const folderJob = JSON.parse(folderSubmit.stdout).job.id;
        const userEdit = "export const twice = () => 27;\n";
        await writeFile(path.join(folder, "twice.mjs"), userEdit);
        const folderExecution = await installed(startArgs);
        assert.equal(folderExecution.code, 0, folderExecution.stderr);
        const folderCandidate = JSON.parse(folderExecution.stdout);
        if (folderCandidate.state !== "candidate-ready") {
          const attemptKey = createHash("sha256").update(`${folderJob}:${folderCandidate.attemptId}`).digest("hex").slice(0, 32);
          const failure = path.join(stateBase, `attempt-${attemptKey}`);
          const detail = await readFile(path.join(failure, "failure.json"), "utf8").catch(() => readFile(path.join(failure, "work", "state.json"), "utf8").catch(() => ""));
          assert.fail(`${folderExecution.stdout}\n${detail.slice(-3500)}`);
        }
        const selected = { runId: folderRun, jobId: folderJob, attemptId: folderCandidate.attemptId, candidateSha: folderCandidate.candidateSha };
        const select = [...bindingArgs, "--policy", policyFile, "--run", selected.runId, "--job", selected.jobId, "--attempt", selected.attemptId, "--candidate", selected.candidateSha];
        const applyFolder = () => installed(["apply", ...select], `${selected.candidateSha}\n`);
        assert.equal(await readFile(path.join(folder, "sum.mjs"), "utf8"), initial);
        assert.equal(await readFile(path.join(folder, "twice.mjs"), "utf8"), userEdit);
        assert.ok(!(await readdir(folder)).includes(".git"));

        const conflict = await applyFolder();
        assert.equal(conflict.code, 1, conflict.stderr);
        assert.deepEqual(JSON.parse(conflict.stdout).conflicts.map((entry: { path: string }) => entry.path), ["twice.mjs"]);
        assert.equal(await readFile(path.join(folder, "sum.mjs"), "utf8"), initial);
        assert.equal(await readFile(path.join(folder, "twice.mjs"), "utf8"), userEdit);
        await writeFile(path.join(folder, "twice.mjs"), secondInitial);

        const terminationConfig = path.join(directory, "folder-termination.json"), stopped = path.join(directory, "folder-terminated.json");
        await writeFile(terminationConfig, JSON.stringify({ directory: stateBase, binding, policyFile, selected, stopped }));
        await assert.rejects(exec(process.execPath, ["--import", "tsx", "tests/fixtures/runner-folder-termination.ts", terminationConfig], { windowsHide: true, timeout: 30_000 }));
        const terminated = JSON.parse(await readFile(stopped, "utf8"));
        assert.equal(terminated.path, "sum.mjs");
        assert.equal(await readFile(path.join(folder, "sum.mjs"), "utf8"), edited);
        assert.equal(await readFile(path.join(folder, "twice.mjs"), "utf8"), secondInitial);
        const recoveries = async () => {
          const listed = await installed(["recoveries", ...select]);
          assert.equal(listed.code, 0, listed.stderr);
          return JSON.parse(listed.stdout);
        };
        const [operation] = await recoveries();
        assert.equal(operation.operationId, terminated.operationId);
        assert.equal(operation.status, "pending");
        assert.deepEqual(operation.applied, ["sum.mjs"]);
        const recover = (record: { operationId: string; revision: number; digest: string }, revision = record.revision) =>
          installed(["recover", ...select, "--operation", record.operationId, "--revision", String(revision), "--digest", record.digest], `${record.digest}\n`);
        const staleRecovery = await recover(operation, operation.revision - 1);
        assert.equal(staleRecovery.code, 1);
        assert.match(staleRecovery.stderr, /stale/);
        const storedDeviceCredential = await vault.read(vaultKey);
        assert.ok(storedDeviceCredential);
        await vault.remove(vaultKey);
        try {
          assert.equal((await recoveries())[0].operationId, operation.operationId);
          const restored = await recover(operation);
          assert.equal(restored.code, 0, restored.stderr);
          assert.equal(JSON.parse(restored.stdout).status, "restored");
        } finally { await vault.write(vaultKey, storedDeviceCredential); }
        assert.equal(await readFile(path.join(folder, "sum.mjs"), "utf8"), initial);
        assert.equal(await readFile(path.join(folder, "twice.mjs"), "utf8"), secondInitial);

        const reapplied = await applyFolder();
        assert.equal(reapplied.code, 0, reapplied.stderr);
        assert.deepEqual(JSON.parse(reapplied.stdout).applied, ["sum.mjs", "twice.mjs"]);
        assert.equal(await readFile(path.join(folder, "twice.mjs"), "utf8"), secondEdited);
        const [appliedOperation] = (await recoveries()).filter((item: { status: string }) => item.status === "applied");
        const nextEdit = "export const sum = () => 99;\n";
        await writeFile(path.join(folder, "sum.mjs"), nextEdit);
        const selective = await recover(appliedOperation);
        assert.equal(selective.code, 1, selective.stderr);
        assert.equal(JSON.parse(selective.stdout).status, "conflict");
        assert.equal(await readFile(path.join(folder, "sum.mjs"), "utf8"), nextEdit);
        assert.equal(await readFile(path.join(folder, "twice.mjs"), "utf8"), secondInitial);
        const folderEvents = (await database.adminPool.query("SELECT payload FROM automatecli.job_events WHERE job_id=$1 ORDER BY sequence", [folderJob])).rows;
        assert.deepEqual(folderEvents.map(item => item.payload.type), ["started", "completed"]);
        const folderHosted = (await database.adminPool.query("SELECT job_json,state_json FROM automatecli.jobs WHERE id=$1", [folderJob])).rows[0];
        assert.equal(folderHosted.state_json.verification.status, "pending");
        assert.equal(folderHosted.state_json.artifacts.length, 0);
        const wireFolder = JSON.stringify({ folderEvents, folderHosted });
        for (const privateValue of [folderTask, selected.candidateSha, folder, initial.trim(), secondEdited.trim()]) {
          assert.ok(!wireFolder.includes(JSON.stringify(privateValue).slice(1, -1)));
        }
        await t.test("the sealed folder job refuses a replacement directory at the old path", async () => {
          await rename(folder, path.join(directory, "previous-non-git-folder"));
          await mkdir(folder);
          await writeFile(path.join(folder, "sum.mjs"), initial);
          const replaced = await installed(["recoveries", ...select]);
          assert.equal(replaced.code, 1);
          assert.match(replaced.stderr, /folder changed identity/);
          assert.equal(await readFile(path.join(folder, "sum.mjs"), "utf8"), initial);
        });
        await t.test("hosted repair distinguishes model contention, unavailability and legacy failure receipts", async () => {
          const queue = async () => {
            const staged = await installed(["stage", ...bindingArgs, "--policy", policyFile, "--alias", "fixture-repository"], `${canary}\n`);
            assert.equal(staged.code, 0, staged.stderr);
            const runId = JSON.parse(staged.stdout).runId;
            const template = await installed(["template", ...bindingArgs, "--policy", policyFile, "--run", runId, "--tenant", fixture.tenantB]);
            assert.equal(template.code, 0, template.stderr);
            const { job, authority } = JSON.parse(template.stdout);
            await database.adminPool.query("UPDATE automatecli.project_execution_templates SET job_json=$2,authority_json=$3,revision=revision+1 WHERE project_id=$1", [fixture.projectB, job, authority]);
            const submitted = await installed(["submit", ...bindingArgs, "--policy", policyFile, "--run", runId], `${ownerB}\n`);
            assert.equal(submitted.code, 0, submitted.stderr);
            return JSON.parse(submitted.stdout).job.id as string;
          };
          const fail = async (jobId: string, outcome: "model-busy" | "model-unavailable", expected = true) => {
            const before = requests.length;
            const result = await installed(startArgs);
            assert.equal(result.code, 0, result.stderr);
            assert.equal(JSON.parse(result.stdout).runnerOutcome, outcome, result.stdout);
            const view = await raw(`/hosted/v1/workspaces/${binding.workspaceId}/jobs/${jobId}`, ownerB);
            assert.equal(view.status, 200);
            const job = await view.json();
            assert.equal(job.queueStatus, "failed");
            assert.equal(job.verification.status, "blocked");
            assert.deepEqual(job.verification.reasonCodes, ["execution-failed"]);
            assert.equal(job.runnerOutcome, expected ? outcome : undefined);
            const records = (await database.adminPool.query("SELECT payload FROM automatecli.job_events WHERE job_id=$1 ORDER BY sequence", [jobId])).rows;
            assert.deepEqual(records.map(row => row.payload.type), ["started", "failed"]);
            assert.equal(records[1].payload.runnerOutcome, expected ? outcome : undefined);
            assert.ok(!JSON.stringify(records).includes(canary));
            assert.equal(requests.length, before);
          };
          const busy = await queue();
          const locked = Promise.withResolvers<void>(), releaseModel = Promise.withResolvers<void>();
          const owner = runModelCall({ endpoint: `http://127.0.0.1:${modelAddress.port}`, model: model.name }, async () => {
            locked.resolve();
            await releaseModel.promise;
          });
          try {
            await Promise.race([locked.promise, owner.then(() => assert.fail("The fixture did not hold the model slot."))]);
            await fail(busy, "model-busy");
          } finally { releaseModel.resolve(); await owner; }

          tagFailure = "unavailable";
          try {
            await fail(await queue(), "model-unavailable");
            advertiseOutcomes = false;
            await fail(await queue(), "model-unavailable", false);
          } finally { advertiseOutcomes = true; tagFailure = undefined; }
        });
        const missingConsent = await manage(["uninstall", "--keep-data"]);
        assert.equal(missingConsent.code, 1);
        assert.match(missingConsent.stderr, /Confirm retention/);
        const removed = await manage(["uninstall", "--keep-data", "--keep-enrollment"]);
        assert.equal(removed.code, 0, removed.stderr);
        assert.deepEqual(JSON.parse(removed.stdout), { active: null, data: "retained", enrollment: "retained" });
        assert.deepEqual(await readdir(path.join(directory, ".automatecli", "runner-installation")), []);
        assert.equal(await readFile(path.join(local.worktree, "sum.mjs"), "utf8"), edited);
        assert.ok(await vault.read(vaultKey));
        const noInstall = await installed(["--help"]);
        assert.equal(noInstall.code, 1);
        assert.match(noInstall.stderr, /No runner release is installed/);
      } finally {
        if (vaultKey) await vault.remove(vaultKey);
        await new Promise<void>(resolve => { fixtureModel.close(() => resolve()); fixtureModel.closeAllConnections(); });
      }
    });
    const liveSource = process.env.AUTOMATECLI_RUNNER_LIVE_SOURCE ?? "git";
    if (liveModelPort) await t.test(`an installed runner verifies and applies a ${liveSource} candidate produced by real loopback Ollama`, async t => {
      assert.ok(liveSource === "git" || liveSource === "folder", "Select git or folder with AUTOMATECLI_RUNNER_LIVE_SOURCE.");
      const folderMode = liveSource === "folder";
      const shareCandidate = process.env.AUTOMATECLI_RUNNER_LIVE_SHARE === "1";
      assert.ok(!folderMode || !shareCandidate, "The live folder fixture requires metadata-only transport.");
      const shareFlags = shareCandidate ? ["--share-candidate"] : [];
      const port = Number(liveModelPort);
      assert.ok(Number.isInteger(port) && port > 0 && port <= 65_535, "Select a numeric local Ollama port.");
      const name = process.env.AUTOMATECLI_RUNNER_LIVE_OLLAMA_MODEL;
      assert.ok(name, "Select an installed tag with AUTOMATECLI_RUNNER_LIVE_OLLAMA_MODEL.");
      const tags = await fetch(`http://127.0.0.1:${port}/api/tags`, { signal: AbortSignal.timeout(3_000), redirect: "error" });
      assert.equal(tags.status, 200);
      const tag = (await tags.json()).models.find((item: { name: string }) => item.name === name);
      assert.match(tag?.digest ?? "", /^[a-f0-9]{64}$/);

      const source = path.join(directory, `live-${liveSource}`), policy = path.join(directory, "live-policy.json");
      const launcher = path.join(directory, "runner-launcher.mjs"), bundle = path.join(directory, "runner.mjs");
      const installed = (args: string[], input = "", timeoutMs = 75_000) => cli(launcher, ["run", ...args], input, directory, certPath, timeoutMs);
      const vault = systemRunnerVault();
      await mkdir(source);
      const initial = "export const sum = (a,b) => a - b;\n";
      const task = "Fix sum.mjs so sum(a, b) adds two numbers. In the existing export, replace subtraction with addition. Change only sum.mjs.";
      const sumFile = path.join(source, "sum.mjs");
      await writeFile(sumFile, initial);
      await writeFile(path.join(source, "check.mjs"), "import assert from 'node:assert/strict'; import {sum} from './sum.mjs'; assert.equal(sum(2,3),5); assert.equal(sum(-4,2),-2);\n");
      if (!folderMode) {
        await git(source, ["init", "-b", "main"]);
        await git(source, ["add", "."]);
        await git(source, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", "Fixture baseline"]);
      }
      const checksum = createHash("sha256").update(await readFile(bundle)).digest("hex");
      const install = await cli(launcher, ["install", "--bundle", bundle, "--sha256", checksum], "", directory, certPath);
      assert.equal(install.code, 0, install.stderr);
      const pairing = await client.issue(fixture.workspaceB, "Real Ollama repair fixture", ownerB);
      const binding = { workspaceId: fixture.workspaceB, deviceId: pairing.deviceId };
      const key = runnerVaultKey(origin, binding);
      const bindingArgs = ["--origin", origin, "--workspace", binding.workspaceId, "--device", binding.deviceId];
      try {
        const register = await installed(["register", "--origin", origin], `${pairing.pairingCode}\n${binding.workspaceId}\n`);
        assert.equal(register.code, 0, register.stderr);
        await database.adminPool.query("INSERT INTO automatecli.dispatcher_workers(id,version,protocol_version) VALUES($1,'1.0.0',1)", [binding.deviceId]);
        const checks = [{ id: "sum-check", toolRef: "node", args: ["check.mjs"], cwd: ".", timeoutSeconds: 15, secretRefs: [] }];
        await writeFile(policy, JSON.stringify({ version: 1, repositories: [{ alias: "live-repository", projectId: fixture.projectB, root: source, source: liveSource,
          git: findExecutable("git"), files: ["sum.mjs"], checks, model: { id: "local-ollama", name, digest: tag.digest, port },
          deadlineSeconds: 180, contextTokens: 8_192, outputTokens: 768, modelCalls: 6 }] }));
        const doctor = await installed(["doctor", "--policy", policy, "--alias", "live-repository"]);
        assert.equal(doctor.code, 0, doctor.stderr + doctor.stdout);
        const staged = await installed(["stage", ...bindingArgs, "--policy", policy, "--alias", "live-repository", ...shareFlags], `${task}\n`);
        assert.equal(staged.code, 0, staged.stderr);
        const { runId, baseSha } = JSON.parse(staged.stdout);
        gitShaSchema.parse(baseSha);
        if (!folderMode) assert.equal(baseSha, await git(source, ["rev-parse", "HEAD"]));
        const template = await installed(["template", ...bindingArgs, "--policy", policy, "--tenant", fixture.tenantB, "--run", runId]);
        assert.equal(template.code, 0, template.stderr);
        const { job, authority } = JSON.parse(template.stdout);
        assert.equal(job.snapshot.baseSha, baseSha);
        await database.adminPool.query("UPDATE automatecli.project_execution_templates SET job_json=$2,authority_json=$3,revision=revision+1 WHERE project_id=$1", [fixture.projectB, job, authority]);
        const submitted = await installed(["submit", ...bindingArgs, "--policy", policy, "--run", runId], `${ownerB}\n`);
        assert.equal(submitted.code, 0, submitted.stderr);
        const jobId = JSON.parse(submitted.stdout).job.id;
        const warmed = await fetch(`http://127.0.0.1:${port}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model: name, messages: [], stream: false, keep_alive: "90s", options: { num_ctx: 8192 } }),
          signal: AbortSignal.timeout(30_000), redirect: "error" });
        assert.equal(warmed.status, 200, await warmed.text());
        const runtime = await fetch(`http://127.0.0.1:${port}/api/ps`, { signal: AbortSignal.timeout(3_000), redirect: "error" });
        assert.equal(runtime.status, 200);
        const loaded = (await runtime.json()).models.find((item: { digest: string }) => item.digest === tag.digest);
        assert.ok(loaded?.context_length >= 8192, "The loopback runtime must confirm an 8,192-token loaded context.");
        const execution = await installed(["start", ...bindingArgs, "--policy", policy, "--once", ...shareFlags], "", 165_000);
        assert.equal(execution.code, 0, execution.stderr);
        const result = JSON.parse(execution.stdout);
        const deviceState = path.join(directory, ".automatecli", "execution", key.slice(0, 32));
        const attempts = (await readdir(deviceState)).filter(file => file.startsWith("attempt-"));
        assert.equal(attempts.length, 1);
        const attempt = path.join(deviceState, attempts[0]);
        const state = JSON.parse(await readFile(path.join(attempt, "work", "state.json"), "utf8"));
        const run = state.runs[0];
        t.diagnostic(JSON.stringify({ model: name, digest: tag.digest, result: result.state,
          baseSha, candidateSha: run?.candidateSha, reviewedSha: run?.reviewedSha, status: run?.status,
          error: run?.error, phases: run?.phases, plan: run?.implementationPlan?.slice(0, 1_500),
          editOutcomes: run?.implementationPhases?.map(({ status, attempts }: { status: string; attempts?: { reason?: string; error?: string }[] }) => ({ status, decision: attempts?.at(-1) })),
          modelCalls: run?.metrics?.modelCalls?.map(({ step, outcome, requestMs, attempts }: { step?: string; outcome: string; requestMs: number; attempts: number }) => ({ step, outcome, requestMs, attempts })) }));
        const hosted = (await database.adminPool.query("SELECT queue_status,snapshot,job_json,state_json FROM automatecli.jobs WHERE id=$1", [jobId])).rows[0];
        const expectedState = shareCandidate ? "candidate-shared" : "candidate-ready";
        const ready = result.state === expectedState;
        assert.deepEqual((await database.adminPool.query("SELECT payload->>'type' AS type FROM automatecli.job_events WHERE job_id=$1 ORDER BY sequence", [jobId])).rows.map(row => row.type),
          ["started", ...(ready && shareCandidate ? ["artifacts-committed", "evidence-recorded"] : []), ready ? "completed" : "failed"]);
        assert.equal(hosted.state_json.artifacts.length, ready && shareCandidate ? 5 : 0);
        assert.ok(!JSON.stringify(hosted).includes(task));
        assert.equal(await readFile(sumFile, "utf8"), initial);
        if (folderMode) assert.ok(!(await readdir(source)).includes(".git"));
        else assert.equal(await git(source, ["rev-parse", "HEAD"]), baseSha);
        if (!ready) {
          assert.equal(hosted.queue_status, "failed");
          if (!folderMode) assert.equal(await git(source, ["for-each-ref", "--format=%(refname)", `refs/heads/automatecli-${runId}`]), "");
        }
        assert.equal(result.state, expectedState);
        assert.equal(run.candidateSha, run.reviewedSha);
        assert.ok(run.metrics.modelCalls.some((call: { step?: string; outcome: string; attempts: number }) => call.step === "Review" && call.outcome === "answered" && call.attempts === 1));
        assert.equal(run.checks[0].code, 0);
        assert.equal(run.checks[0].commitSha, run.candidateSha);
        const apply = () => installed(["apply", ...bindingArgs, "--policy", policy, "--run", runId, "--job", jobId,
          "--attempt", result.attemptId, "--candidate", run.candidateSha], `${run.candidateSha}\n`);
        if (folderMode) {
          const userEdit = `${initial}// Edited after staging.\n`;
          await writeFile(sumFile, userEdit);
          const conflict = await apply();
          assert.equal(conflict.code, 1, conflict.stderr);
          assert.deepEqual(JSON.parse(conflict.stdout).conflicts.map((entry: { path: string }) => entry.path), ["sum.mjs"]);
          assert.equal(await readFile(sumFile, "utf8"), userEdit);
          await writeFile(sumFile, initial);
        }
        const applied = await apply();
        assert.equal(applied.code, 0, applied.stderr);
        const receipt = JSON.parse(applied.stdout);
        const expected = initial.replace("a - b", "a + b");
        assert.equal(receipt.candidateSha, run.candidateSha);
        if (folderMode) {
          assert.equal(receipt.status, "applied");
          assert.deepEqual(receipt.applied, ["sum.mjs"]);
          assert.equal(await readFile(sumFile, "utf8"), expected);
          assert.ok(!(await readdir(source)).includes(".git"));
        } else {
          assert.equal(await git(source, ["rev-parse", `refs/heads/${receipt.branch}`]), run.candidateSha);
          assert.equal(await git(source, ["show", `${run.candidateSha}:sum.mjs`]), expected.trim());
          assert.equal(await git(source, ["rev-parse", "HEAD"]), baseSha);
        }
        assert.equal(hosted.queue_status, "completed");
        assert.equal(hosted.state_json.verification.status, shareCandidate ? "verified" : "pending");
        if (shareCandidate) assert.equal(hosted.state_json.evidence.candidate.sha, run.candidateSha);
        else assert.ok(!JSON.stringify(hosted).includes(run.candidateSha));
      } finally { await vault.remove(key); }
    });
  } finally {
    if (server) await new Promise<void>((resolve, reject) => { server!.close(error => error ? reject(error) : resolve()); server!.closeAllConnections(); });
    await database.close();
  }
});
