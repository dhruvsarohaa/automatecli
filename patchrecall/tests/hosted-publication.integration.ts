import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:https";
import { mkdtemp, realpath, rename, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { HostedApi } from "../server/hosted/api";
import { RunnerApi } from "../server/hosted/runner-api";
import { AuthenticationError, type IdentityProvider } from "../server/hosted/auth";
import { ArtifactCoordinator, LocalPrivateArtifactProvider } from "../server/hosted/artifacts";
import { ArtifactRetention } from "../server/hosted/artifacts/retention";
import { PostgresDispatcher, type DispatchClaim } from "../server/dispatch";
import { migrateHostedDatabase, PostgresPersistence } from "../server/persistence/postgres";
import { protocolDigest, type ArtifactDescriptor, type CandidateEvidence, type ExecutionState } from "../server/protocol";
import { digestRunnerSecret, RUNNER_PROTOCOL_VERSION, type RunnerBinding, type RunnerResultEvent } from "../server/protocol/runner";
import type { ProviderFeedback } from "../server/protocol/publication-feedback";
import { RunnerClient, RunnerRequestError } from "../cli/runner-client";
import { PublicationError, PublicationGrantService, PublicationWebhookService, PostgresPublicationService, type GitHubGrantProvider, type PublicationClaim, type PublicationObservation, type PublicationPreview, type RepositorySnapshot } from "../server/hosted/publication";
import { CandidateObjectSource, runTrustedGit } from "../server/hosted/publication/candidate";
import { LocalBareGitTransport } from "../server/hosted/publication/git-transport";
import { TrustedPublisher, type DraftPullProvider } from "../server/hosted/publication/publisher";
import { buildJobTemplate, seedHostedJobs } from "./fixtures/hosted-jobs";
import { startTestPostgres } from "./helpers/postgres";
import { createLoopbackCertificate, nativeTransport } from "./helpers/loopback-tls";

const refused = (code: string) => (error: unknown) => error instanceof PublicationError && error.code === code;
const runnerRefused = (status: number) => (error: unknown) => error instanceof RunnerRequestError && error.status === status;
const sqlRefused = (error: unknown) => (error as { code?: string }).code === "42501";
async function* body(bytes: Uint8Array) { yield bytes; }
const candidate = "c".repeat(40), tree = "d".repeat(40);
type RunnerFixture = { client: RunnerClient; binding: RunnerBinding; credential: string; diff: string };
type ResultPayload = { type: "started" } | { type: "completed" }
  | Pick<Extract<RunnerResultEvent, { type: "artifacts-committed" }>, "type" | "manifest">
  | Pick<Extract<RunnerResultEvent, { type: "evidence-recorded" }>, "type" | "evidence">;

test("native PostgreSQL publication authority, immutable approvals, leases and authenticated webhook recovery", { timeout: 180_000 }, async t => {
  const db = await startTestPostgres(); t.after(() => db.close()); await migrateHostedDatabase(db.adminPool);
  const fixture = await seedHostedJobs(db), alice = fixture.principals.alice, bob = fixture.principals.bob, viewer = fixture.principals.viewer;
  const app = await db.createRolePool("publication_app"), worker = await db.createRolePool("publication_worker", "automatecli_worker"), publisher = await db.createRolePool("publication_service", "automatecli_publisher"), artifact = await db.createRolePool("publication_artifacts", "automatecli_artifacts");
  const runnerPool = await db.createRolePool("publication_runner", "automatecli_runner");
  const temporaryRoot = await realpath(tmpdir()), directory = await mkdtemp(path.join(temporaryRoot, "automatecli-publication-native-"));
  t.after(async () => { const resolved = await realpath(directory), relative = path.relative(temporaryRoot, resolved); if (!relative || relative.startsWith("..") || path.isAbsolute(relative) || !path.basename(resolved).startsWith("automatecli-publication-native-")) throw Error("Refused unsafe publication fixture cleanup."); await rm(resolved, { recursive: true, force: true }); });
  const snapshots = new Map<string, RepositorySnapshot>(); let providerFailure = false, delayProvider: (() => Promise<void>) | undefined, evidenceMode = "ok", observation: PublicationObservation[] = [];
  const grantProvider: GitHubGrantProvider = { qualification: "local-fixture", async refresh(_installation, repository, signal) { signal.throwIfAborted(); if (providerFailure) throw Error("private-provider-canary-token/path"); if (delayProvider) await delayProvider(); signal.throwIfAborted(); const value = snapshots.get(repository); if (!value) throw Error("Fixture repository missing."); return structuredClone(value); } };
  const grants = new PublicationGrantService(publisher, grantProvider), coordinator = new ArtifactCoordinator(artifact, new LocalPrivateArtifactProvider(path.join(directory, "objects"))), persistence = new PostgresPersistence(app), dispatcher = new PostgresDispatcher(worker, { resolveArtifacts: claim => coordinator.resolveCompleted(claim) });
  const service = new PostgresPublicationService(publisher, grants, async (state) => {
    if (evidenceMode === "throw") throw Error("private-evidence-canary/path"); if (evidenceMode === "empty") return [];
    const records = await coordinator.resolveCompleted({ jobId: stateToJobs.get(state.job.scope.runId)!, attemptId: state.job.scope.attemptId, job: state.job, state, lease: state.lease!, heartbeatSeconds: 15 });
    return evidenceMode === "wrong" ? records.map(record => ({ ...record, scope: { ...record.scope, workspaceId: fixture.workspaceB } })) : records;
  }, async () => structuredClone(observation));
  const key = randomBytes(32), webhooks = new PublicationWebhookService(publisher, key); t.after(() => webhooks.close());
  const signed = (payload: unknown, deliveryId: string = randomUUID(), event = "installation") => { const bytes = Buffer.from(JSON.stringify(payload)); return { bytes, headers: { signatures: [`sha256=${createHmac("sha256", key).update(bytes).digest("hex")}`], deliveryIds: [deliveryId], eventNames: [event] } }; };
  const receive = (payload: unknown, deliveryId?: string, event?: string) => { const item = signed(payload, deliveryId, event); return webhooks.receive(item.headers, item.bytes); };
  let repositoryIndex = 100, stateToJobs = new Map<string, string>();
  async function register(projectId = fixture.projectA) {
    const repository = String(++repositoryIndex), installationId = repository;
    snapshots.set(repository, { installationId, accountId: "99", repositoryId: repository, headRepositoryId: repository, owner: "fixture", name: `repo-${repository}`, private: false, thirdPartyFork: false, headProtected: false, permissions: { contents: "write", pullRequests: "write" }, baseRef: "main", baseSha: "a".repeat(40), headOwner: "fixture", headRef: `fix/native-${repository}`, headSha: null, policyFiles: { "README.md": "Synthetic private-policy-canary should never enter API metadata." }, policyReadErrors: [], suspended: false, revoked: false });
    const grantId = await grants.configure({ tenantId: fixture.tenantA, workspaceId: fixture.workspaceA, installationId, accountId: "99", repositoryIds: [repository], privateRepositoriesQualified: false, thirdPartyForksQualified: false }, projectId, repository);
    const binding = { tenantId: fixture.tenantA, workspaceId: fixture.workspaceA, projectId };
    fixture.templates.a.authority.repositoryGrants = [...fixture.templates.a.authority.repositoryGrants, { id: grantId, repositoryId: repository, binding }];
    return { grantId, repository, installationId };
  }
  async function completeJob(suffix: "A" | "B" = "A", identity: { sha: string; treeHash: string; baseSha?: string; baseTree?: string } = { sha: candidate, treeHash: tree }, runner?: RunnerFixture) {
    const baseTemplate = suffix === "A" ? fixture.templates.a : fixture.templates.b;
    const { tenantId, workspaceId, projectId } = baseTemplate.job.scope;
    const template = runner ? buildJobTemplate({ tenantId, workspaceId, projectId }, runner.binding.deviceId) : baseTemplate;
    template.authority.repositoryGrants = baseTemplate.authority.repositoryGrants;
    if (identity.baseSha) template.job.snapshot.baseSha = identity.baseSha; if (identity.baseTree) template.job.snapshot.treeHash = identity.baseTree;
    template.job.policy.sourceSharing = "approved-source"; template.job.policy.digest = protocolDigest({ version: 1, review: "required", sourceSharing: "approved-source", integrity: "required" }); template.authority.jobDigest = protocolDigest(template.job);
    await db.adminPool.query("UPDATE automatecli.project_execution_templates SET job_json=$2,authority_json=$3,revision=revision+1 WHERE project_id=$1", [projectId, JSON.stringify(template.job), JSON.stringify(template.authority)]);
    const submitted = await persistence.transaction(suffix === "A" ? alice : bob, suffix === "A" ? fixture.workspaceA : fixture.workspaceB, async tx => { const run = await tx.createRun({ projectId, task: "Synthetic completed P2 publication qualification." }); return tx.submitJob({ runId: run.id, expectedRunRevision: run.revision, idempotencyKey: randomUUID(), executionMode: "local", deadlineSeconds: 900 }); });
    const delivery = await runner?.client.pullLease(runner.binding, runner.credential);
    if (runner) assert.equal(delivery?.jobId, submitted.job.id);
    const claim = await dispatcher.claim(runner?.binding.deviceId ?? fixture.workerId, undefined, runner && {
      ...runner.binding, protocolVersion: RUNNER_PROTOCOL_VERSION, credentialDigest: digestRunnerSecret("device", runner.credential),
    });
    assert.ok(claim);
    stateToJobs.set(claim.job.scope.runId, claim.jobId);
    const lease = { jobId: claim.jobId, attemptId: claim.attemptId, leaseId: claim.lease.id, fence: claim.lease.fencingToken };
    const persistedState = async (): Promise<ExecutionState> => (await db.adminPool.query("SELECT state_json FROM automatecli.jobs WHERE id=$1", [claim.jobId])).rows[0].state_json;
    const send = async (payload: ResultPayload, identity?: { sequence: number; dedupId: string; occurredAt: string }) => {
      const event = { ...payload, scope: claim.job.scope, ...(identity ?? { sequence: (await persistedState()).lastSequence + 1, dedupId: randomUUID(), occurredAt: new Date().toISOString() }) };
      if (!runner) {
        await dispatcher.appendEvent(claim, { ...event, protocolVersion: 1, runnerId: claim.lease.runnerId, leaseId: claim.lease.id, fencingToken: claim.lease.fencingToken });
        return;
      }
      if (event.type === "artifacts-committed" || event.type === "evidence-recorded") return runner.client.reportLeaseResult(runner.binding, runner.credential, lease, event);
      return runner.client.reportLeaseEvent(runner.binding, runner.credential, lease, event);
    };
    await send({ type: "started" });
    if (runner) await assert.rejects(send({ type: "completed" }), runnerRefused(401));
    const roles: Exclude<ArtifactDescriptor["role"], "source-snapshot">[] = ["diff", "evidence", "review-log", "integrity-report", "check-log"], descriptors: ArtifactDescriptor[] = [];
    for (const role of roles) {
      const bytes = Buffer.from(role === "diff" && runner ? runner.diff : `Exact synthetic ${role} bytes for ${claim.jobId}\n`);
      const request = { idempotencyKey: randomUUID(), sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length, role, mediaType: "text/plain" };
      if (runner) {
        const upload = await runner.client.issueArtifactUpload(runner.binding, runner.credential, lease, request);
        descriptors.push(await runner.client.uploadArtifact(runner.binding, runner.credential, upload, request, bytes));
      } else {
        const upload = await coordinator.issueUpload(claim, request);
        descriptors.push(await coordinator.upload(upload.credential, body(bytes)));
      }
    }
    if (runner) await assert.rejects(send({ type: "artifacts-committed", manifest: { protocolVersion: 1, scope: claim.job.scope,
      artifacts: [{ ...descriptors[0], sha256: "0".repeat(64) }] } }), runnerRefused(409));
    await send({ type: "artifacts-committed", manifest: { protocolVersion: 1, scope: claim.job.scope, artifacts: descriptors } });
    const now = new Date().toISOString(), evidence: CandidateEvidence = { protocolVersion: 1, policyVersion: 1, verificationVersion: 1, policyDigest: claim.job.policy.digest, checkPlanDigest: claim.job.checkPlanDigest, scope: claim.job.scope, provenance: "customer-runner-reported", candidate: { baseSha: claim.job.snapshot.baseSha, sha: identity.sha, treeHash: identity.treeHash }, modelRoute: claim.job.settings.modelRoute, runtime: claim.job.assignment, checks: claim.job.settings.checkPlan.commands.map(command => ({ command, candidateSha: identity.sha, treeHash: identity.treeHash, state: "passed", exitCode: 0, outputExcerpt: "Synthetic check accepted", artifactId: descriptors[4].id, completedAt: now })), review: { reviewer: claim.job.settings.reviewer, candidateSha: identity.sha, treeHash: identity.treeHash, state: "passed", coverage: "complete", findings: [], artifactId: descriptors[2].id, completedAt: now }, integrity: { baseSha: claim.job.snapshot.baseSha, candidateSha: identity.sha, treeHash: identity.treeHash, coverage: "complete", artifactId: descriptors[3].id, flags: [] }, diffArtifactId: descriptors[0].id, evidenceArtifactId: descriptors[1].id };
    if (runner) {
      await assert.rejects(send({ type: "evidence-recorded", evidence: { ...evidence, candidate: { ...evidence.candidate, treeHash: "0".repeat(40) } } }), runnerRefused(409));
      evidence.checks[0].outputExcerpt = "Synthetic check evidence ".repeat(110);
      const event = { sequence: 3, dedupId: randomUUID(), occurredAt: new Date().toISOString() };
      const accepted = await send({ type: "evidence-recorded", evidence }, event);
      assert.deepEqual(accepted, { duplicate: false, lastSequence: 3, eventCursor: 3 });
      assert.deepEqual(await send({ type: "evidence-recorded", evidence }, event), { ...accepted, duplicate: true });
      const object = path.join(directory, "objects", path.basename(descriptors[0].objectKey));
      await rename(object, `${object}.held`);
      try {
        await assert.rejects(send({ type: "completed" }), runnerRefused(503));
        assert.equal((await persistedState()).lifecycle, "running");
      } finally { await rename(`${object}.held`, object); }
    } else await send({ type: "evidence-recorded", evidence });
    await send({ type: "completed" });
    const finished = await persistedState();
    assert.equal(finished.lifecycle, "completed");
    assert.equal(finished.verification.status, "verified");
    return { jobId: claim.jobId, claim, descriptors, submitted };
  }
  const prepare = (jobId: string, grantId: string) => service.prepare(alice, fixture.workspaceA, { jobId, grantId, action: "draft-pr", title: "Fix synthetic publication regression", body: "Synthetic fixture, no actual model or GitHub operation." });
  async function approve(jobId: string, grantId: string) { const preview = await prepare(jobId, grantId); return service.approve(alice, fixture.workspaceA, preview.id, preview.revision); }
  const rawOperation = async (id: string) => (await db.adminPool.query("SELECT * FROM automatecli.publication_operations WHERE id=$1", [id])).rows[0];
  const expire = (id: string) => db.adminPool.query("UPDATE automatecli.publication_operations SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [id]);
  function external(repository: string, pull = false): PublicationObservation { const snapshot=snapshots.get(repository)!; return { baseSha:snapshot.baseSha,headSha:snapshot.headSha,...(pull?{pull:{id:1,state:"open" as const,draft:true,repositoryId:repository,headOwner:snapshot.headOwner,headRef:snapshot.headRef,baseRef:snapshot.baseRef,headSha:candidate,title:"Fix synthetic publication regression",body:"Synthetic fixture, no actual model or GitHub operation.",url:`https://github.com/fixture/repo-${repository}/pull/1`}}:{})}; }
  async function pushStages(claim: PublicationClaim, repository: string) { await service.checkpoint(claim, "push-intent", external(repository)); const next={...claim,stage:"push-intent" as const}; snapshots.set(repository,{...snapshots.get(repository)!,headSha:candidate}); await service.assertCurrent(next); await service.checkpoint(next,"branch-confirmed",external(repository)); return {...next,stage:"branch-confirmed" as const}; }

  await t.test("service-role separation and FORCE RLS deny raw API, worker, operator and mixed logins", async () => {
    await grants.assertServiceRole(); await persistence.assertApplicationRole();
    for (const pool of [app, worker, db.adminPool]) await assert.rejects(new PublicationGrantService(pool, grantProvider).list(alice, fixture.workspaceA));
    await assert.rejects(app.query("SELECT snapshot_json FROM automatecli.publication_repository_grants"), sqlRefused); await assert.rejects(app.query("SELECT intent_json FROM automatecli.publication_operations"), sqlRefused); await assert.rejects(worker.query("SELECT * FROM automatecli.publication_previews"), sqlRefused);
    await assert.rejects(publisher.query("UPDATE automatecli.publication_operations SET intent_json='{}'"), sqlRefused);
    await assert.rejects(app.query("SELECT * FROM automatecli.publication_repository_revocations"),sqlRefused);await assert.rejects(worker.query("SELECT * FROM automatecli.publication_repository_revocations"),sqlRefused);await assert.rejects(publisher.query("UPDATE automatecli.publication_repository_revocations SET repository_id='999'"),sqlRefused);await assert.rejects(publisher.query("DELETE FROM automatecli.publication_repository_revocations"),sqlRefused);
    const mixed=await db.createRolePool("publication_mixed","automatecli_publisher");await db.adminPool.query("GRANT automatecli_worker TO publication_mixed");await assert.rejects(new PublicationGrantService(mixed,grantProvider).assertServiceRole());
  });
  const main=await register(), job=await completeJob();
  await t.test("confirmed P2 artifacts remain usable after execution lease expiry and missing independent bytes/records refuse approval", async () => {
    const row=(await db.adminPool.query("SELECT state_json FROM automatecli.jobs WHERE id=$1",[job.jobId])).rows[0], state=row.state_json;assert.equal(state.lifecycle,"completed");
    for(const mode of ["empty","throw","wrong"]){evidenceMode=mode;await assert.rejects(prepare(job.jobId,main.grantId),refused("approval_invalid"));}evidenceMode="ok";
    // The execution lease is historical, separate from publication authority.
    const old=state.lease.expiresAt;state.lease.expiresAt=new Date(Date.parse(state.lastAcceptedAt)+1).toISOString();await db.adminPool.query("UPDATE automatecli.jobs SET state_json=$2 WHERE id=$1",[job.jobId,JSON.stringify(state)]);
    try{const preview=await prepare(job.jobId,main.grantId);assert.equal(preview.candidateSha,candidate);}finally{state.lease.expiresAt=old;await db.adminPool.query("UPDATE automatecli.jobs SET state_json=$2 WHERE id=$1",[job.jobId,JSON.stringify(state)]);}
  });
  const tls = await createLoopbackCertificate(directory), sendHttps = nativeTransport(tls.cert);
  let api: HostedApi, runnerApi: RunnerApi;
  const server = createServer(tls, (req, res) => {
    if (req.url?.startsWith("/runner/v1/")) void runnerApi.handle(req, res);
    else void api.handle(req, res);
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve, reject) => { server.closeAllConnections(); server.close(error => error ? reject(error) : resolve()); }));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const origin = `https://127.0.0.1:${address.port}`;
  const identity: IdentityProvider = { async verify(token) { if (token === "alice") return alice; if (token === "bob") return bob; if (token === "viewer") return viewer; throw new AuthenticationError(); } };
  api = new HostedApi(persistence, identity, origin, { publication: service, runnerEnrollment: true });
  runnerApi = await RunnerApi.connect(runnerPool, origin, dispatcher, coordinator);
  async function http(route:string,options:{method?:string;body?:unknown;token?:string;workspace?:string}={}){const response=await sendHttps(`${origin}/hosted/v1/workspaces/${options.workspace??fixture.workspaceA}/${route}`,{method:options.method??"GET",headers:{authorization:`Bearer ${options.token??"alice"}`,...(options.body===undefined?{}:{"content-type":"application/json"})},...(options.body===undefined?{}:{body:JSON.stringify(options.body)})});const text=await response.text();return {status:response.status,text,data:JSON.parse(text)};}
  let mainPreview:PublicationPreview,mainId:string;
  await t.test("enabled HTTP preview/approval journey exposes bounded metadata and rejects cross-tenant/viewer authority",async()=>{
    const refreshed=await http(`repository-grants/${main.grantId}/refresh`,{method:"POST",body:{}});assert.equal(refreshed.status,200);for(const privateValue of ["private-policy-canary","snapshot","policyFiles","permissions","sessionId"])assert.ok(!refreshed.text.includes(privateValue));
    assert.equal((await http(`repository-grants/${main.grantId}`,{token:"bob",workspace:fixture.workspaceB})).status,404);assert.equal((await http(`repository-grants/${main.grantId}/refresh`,{method:"POST",body:{},token:"viewer"})).status,403);
    const prepared=await http("publication-previews",{method:"POST",body:{jobId:job.jobId,grantId:main.grantId,action:"draft-pr",title:"Fix synthetic publication regression",body:"Synthetic fixture, no actual model or GitHub operation."}});assert.equal(prepared.status,201);mainPreview=prepared.data;
    assert.equal((await http(`publication-previews/${mainPreview.id}/approve`,{method:"POST",body:{expectedRevision:0},token:"viewer"})).status,403);
    const approved=await http(`publication-previews/${mainPreview.id}/approve`,{method:"POST",body:{expectedRevision:0}});assert.equal(approved.status,201);mainId=approved.data.id;
    assert.equal((await http(`publication-previews/${mainPreview.id}/approve`,{method:"POST",body:{expectedRevision:0}})).status,409);
    for(const route of ["publications",`publications/${mainId}`]){const read=await http(route);assert.equal(read.status,200);for(const privateValue of ["private-policy-canary","principal","intent","leaseId","fence","sessionId","observations"])assert.ok(!read.text.includes(privateValue));}
    assert.equal((await http(`publications/${mainId}/reconcile`,{method:"POST",body:{expectedRevision:0,observations:[]}})).status,400);
  });
  await t.test("one publication lease wins; checkpoint CAS rejects stale stages, fence/worker substitution and new approvals bypassing uncertainty",async()=>{
    await db.adminPool.query("UPDATE automatecli.artifact_confirmations SET confirmed_at=clock_timestamp()-interval '31 days' WHERE job_id=$1", [job.jobId]);
    await db.adminPool.query("UPDATE automatecli.job_attempts SET finished_at=clock_timestamp()-interval '31 days' WHERE job_id=$1", [job.jobId]);
    const retention = new ArtifactRetention(artifact, new LocalPrivateArtifactProvider(path.join(directory, "objects")));
    assert.deepEqual(await retention.sweep(new AbortController().signal), { expired: 0, failed: 0 });
    const claims=await Promise.all([service.claim(mainId,"publisher-1"),service.claim(mainId,"publisher-2")]);assert.equal(claims.filter(Boolean).length,1);const claim=claims.find(Boolean)!;
    await service.assertCurrent(claim);await assert.rejects(service.assertCurrent({...claim,fence:claim.fence+1}),refused("reconciliation_required"));
    const branch=await pushStages(claim,main.repository);await assert.rejects(service.checkpoint(claim,"push-intent",external(main.repository)),refused("reconciliation_required"));
    await service.checkpoint(branch,"pr-intent",external(main.repository));await service.requireReconciliation({...branch,stage:"pr-intent"},"private-provider-canary/path");assert.equal((await rawOperation(mainId)).reason,"Publication outcome requires reconciliation.");
    await assert.rejects(prepare(job.jobId,main.grantId),refused("reconciliation_required"));assert.equal(await service.claim(mainId,"publisher-3"),null);
    const foreignGrant=await grants.configure({tenantId:fixture.tenantB,workspaceId:fixture.workspaceB,installationId:main.installationId,accountId:"99",repositoryIds:[main.repository],privateRepositoriesQualified:false,thirdPartyForksQualified:false},fixture.projectB,main.repository);
    fixture.templates.b.authority.repositoryGrants=[{id:foreignGrant,repositoryId:main.repository,binding:{tenantId:fixture.tenantB,workspaceId:fixture.workspaceB,projectId:fixture.projectB}}];const foreignJob=await completeJob("B");
    await assert.rejects(service.prepare(bob,fixture.workspaceB,{jobId:foreignJob.jobId,grantId:foreignGrant,action:"draft-pr",title:"Other authorized workspace draft",body:"Cannot bypass a foreign uncertain publication."}),refused("reconciliation_required"));
  });
  await t.test("empty or conflicting reads after PR intent stay uncertain; exact trusted PR records completion without replaying creation",async()=>{
    observation=[external(main.repository)];let operation=await service.getOperation(alice,fixture.workspaceA,mainId);operation=await service.reconcile(alice,fixture.workspaceA,mainId,{expectedRevision:operation.revision});assert.equal(operation.stage,"reconciliation-required");
    observation=[external(main.repository,true),external(main.repository,true)];operation=await service.reconcile(alice,fixture.workspaceA,mainId,{expectedRevision:operation.revision});assert.equal(operation.stage,"reconciliation-required");
    observation=[external(main.repository,true)];const freshSession={...alice,sessionId:"jobs-alice-fresh",expiresAt:new Date(Date.now()+60000).toISOString()};await db.adminPool.query("INSERT INTO automatecli.sessions(account_id,provider_session_id,expires_at) VALUES($1,$2,$3)",[fixture.alice,freshSession.sessionId,freshSession.expiresAt]);await db.adminPool.query("UPDATE automatecli.sessions SET revoked_at=clock_timestamp() WHERE provider_session_id=$1",[alice.sessionId]);
    try{operation=await service.reconcile(freshSession,fixture.workspaceA,mainId,{expectedRevision:operation.revision});assert.equal(operation.stage,"complete");assert.equal(operation.pull?.number,1);assert.equal(await service.claim(mainId,"publisher-replay"),null);}finally{await db.adminPool.query("UPDATE automatecli.sessions SET revoked_at=NULL WHERE provider_session_id=$1",[alice.sessionId]);}
    // Even a transient empty provider read cannot erase the completed draft's
    // durable lineage and authorize a second draft on the same branch.
    await assert.rejects(prepare(job.jobId,main.grantId),refused("approval_invalid"));
    snapshots.set(main.repository,{...snapshots.get(main.repository)!,pull:observation[0].pull});await assert.rejects(prepare(job.jobId,main.grantId),refused("approval_invalid"));
  });
  await t.test("expired publisher lease requires reconciliation and new monotonic fence invalidates the old producer",async()=>{
    const item=await register(),completed=await completeJob(),operation=await approve(completed.jobId,item.grantId),claim=await service.claim(operation.id,"old-producer");assert.ok(claim);await service.checkpoint(claim,"push-intent",external(item.repository));await expire(operation.id);assert.equal(await service.claim(operation.id,"new-producer"),null);await assert.rejects(service.assertCurrent({...claim,stage:"push-intent"}),refused("reconciliation_required"));
    snapshots.set(item.repository,{...snapshots.get(item.repository)!,headSha:candidate});observation=[external(item.repository)];const uncertain=await service.getOperation(alice,fixture.workspaceA,operation.id),reconciled=await service.reconcile(alice,fixture.workspaceA,operation.id,{expectedRevision:uncertain.revision});assert.equal(reconciled.stage,"branch-confirmed");const next=await service.claim(operation.id,"new-producer");assert.ok(next&&next.fence>claim.fence);await assert.rejects(service.checkpoint({...claim,stage:"push-intent"},"branch-confirmed",external(item.repository)),refused("reconciliation_required"));
  });
  await t.test("publication health reports waiting, active, stalled and reconciliation counts without identifiers", async () => {
    const health = async () => (await worker.query("SELECT * FROM automatecli.publication_health()")).rows[0];
    await assert.rejects(app.query("SELECT * FROM automatecli.publication_health()"), sqlRefused);
    await assert.rejects(publisher.query("SELECT * FROM automatecli.publication_health()"), sqlRefused);
    const before = await health();
    assert.deepEqual(Object.keys(before).sort(), ["oldestUnresolvedMs", "oldestWaitingMs", "publishing", "reconciliationRequired", "stalled", "waiting"]);
    const delta = async () => {
      const now = await health();
      return { publishing: now.publishing - before.publishing, waiting: now.waiting - before.waiting,
        stalled: now.stalled - before.stalled, reconciliationRequired: now.reconciliationRequired - before.reconciliationRequired };
    };
    const item = await register(), completed = await completeJob(), operation = await approve(completed.jobId, item.grantId);
    assert.deepEqual(await delta(), { publishing: 0, waiting: 1, stalled: 0, reconciliationRequired: 0 });
    const claim = await service.claim(operation.id, "health-producer"); assert.ok(claim);
    assert.deepEqual(await delta(), { publishing: 1, waiting: 0, stalled: 0, reconciliationRequired: 0 });
    await service.checkpoint(claim, "push-intent", external(item.repository)); await expire(operation.id);
    assert.deepEqual(await delta(), { publishing: 0, waiting: 0, stalled: 1, reconciliationRequired: 0 });
    const stalled = await health();
    const url = new URL(db.connectionString);
    url.username = worker.options.user!;
    url.password = worker.options.password as string;
    const output = await promisify(execFile)(process.execPath, ["--import", "tsx", "server/hosted/maintenance.ts", "--once"], {
      timeout: 15_000, windowsHide: true, env: { ...process.env, HOSTED_WORKER_DATABASE_URL: url.href },
    });
    const lines = (text: string) => text.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
    const { timestamp: _timestamp, oldestWaitingMs: _waiting, oldestUnresolvedMs, ...reported } = lines(output.stdout).find(event => event.event === "publication_health");
    assert.deepEqual(reported, { event: "publication_health", level: "info", publishing: stalled.publishing, waiting: stalled.waiting,
      stalled: stalled.stalled, reconciliationRequired: stalled.reconciliationRequired });
    assert.ok(oldestUnresolvedMs >= 0);
    const { timestamp: _time, durationMs, ...warning } = lines(output.stderr).find(event => event.event === "publication_attention");
    assert.deepEqual(warning, { level: "warn", event: "publication_attention", stalled: stalled.stalled, reconciliationRequired: stalled.reconciliationRequired });
    assert.ok(durationMs >= 0);
    assert.doesNotMatch(output.stdout + output.stderr, new RegExp(`${operation.id}|${completed.jobId}|${fixture.workspaceA}|repo-${item.repository}`));
    assert.equal(await service.claim(operation.id, "health-producer-2"), null);
    assert.deepEqual(await delta(), { publishing: 0, waiting: 0, stalled: 0, reconciliationRequired: 1 });
  });
  await t.test("preview approval CAS rejects policy/base changes and cross-project grants",async()=>{
    const item=await register(),completed=await completeJob(),preview=await prepare(completed.jobId,item.grantId);snapshots.set(item.repository,{...snapshots.get(item.repository)!,policyFiles:{"CONTRIBUTING.md":"AI contributions are banned."}});await assert.rejects(service.approve(alice,fixture.workspaceA,preview.id,0),refused("approval_invalid"));
    const otherProject=randomUUID();await db.adminPool.query("INSERT INTO automatecli.projects(tenant_id,workspace_id,id,name) VALUES($1,$2,$3,'Other project')",[fixture.tenantA,fixture.workspaceA,otherProject]);const unrelated=await register(otherProject);await assert.rejects(prepare(completed.jobId,unrelated.grantId),refused("not_found"));
  });
  await t.test("approval independently reloads artifacts; concurrent approvers create one immutable operation",async()=>{
    const item=await register(),completed=await completeJob(),preview=await prepare(completed.jobId,item.grantId);evidenceMode="empty";try{await assert.rejects(service.approve(alice,fixture.workspaceA,preview.id,0),refused("approval_invalid"));}finally{evidenceMode="ok";}
    const results=await Promise.allSettled([service.approve(alice,fixture.workspaceA,preview.id,0),service.approve(alice,fixture.workspaceA,preview.id,0)]);assert.equal(results.filter(result=>result.status==="fulfilled").length,1);assert.ok(results.filter(result=>result.status==="rejected").every(result=>refused("revision_conflict")(result.reason)));
    const operation=results.find(result=>result.status==="fulfilled");assert.ok(operation&&operation.status==="fulfilled");const claim=await service.claim(operation.value.id,"membership-check");assert.ok(claim);
    await db.adminPool.query("UPDATE automatecli.memberships SET revoked_at=clock_timestamp() WHERE workspace_id=$1 AND account_id=$2",[fixture.workspaceA,fixture.alice]);try{await assert.rejects(service.assertCurrent(claim),refused("access_denied"));}finally{await db.adminPool.query("UPDATE automatecli.memberships SET revoked_at=NULL WHERE workspace_id=$1 AND account_id=$2",[fixture.workspaceA,fixture.alice]);}
  });
  await t.test("authoritative permission reduction persists terminal revocation; transient provider failure remains generic and cannot emit effects",async()=>{
    const item=await register();await grants.refresh(alice,fixture.workspaceA,item.grantId);providerFailure=true;try{await assert.rejects(grants.refresh(alice,fixture.workspaceA,item.grantId),error=>refused("provider_unavailable")(error)&&!(error as Error).message.includes("private-provider"));}finally{providerFailure=false;}assert.equal((await grants.get(alice,fixture.workspaceA,item.grantId)).status,"active");snapshots.get(item.repository)!.permissions.contents="read";await assert.rejects(grants.refresh(alice,fixture.workspaceA,item.grantId),refused("grant_revoked"));assert.equal((await grants.get(alice,fixture.workspaceA,item.grantId)).status,"revoked");
  });
  await t.test("explicit authoritative protected head blocks preparation and persists the refused grant",async()=>{
    const item=await register(),completed=await completeJob();await grants.refresh(alice,fixture.workspaceA,item.grantId);snapshots.set(item.repository,{...snapshots.get(item.repository)!,headProtected:true});await assert.rejects(prepare(completed.jobId,item.grantId),refused("grant_revoked"));assert.equal((await grants.get(alice,fixture.workspaceA,item.grantId)).status,"revoked");
  });
  await t.test("webhook delivery dedup and revocation are atomic; replacement payload/header and malformed authoritative events refuse",async()=>{
    const item=await register(),delivery=randomUUID(),payload={action:"suspend",installation:{id:Number(item.installationId)}};assert.deepEqual(await receive(payload,delivery),{duplicate:false});assert.deepEqual(await receive(payload,delivery),{duplicate:true});await assert.rejects(receive({...payload,action:"deleted"},delivery),refused("invalid_input"));await assert.rejects(receive(payload,delivery,"installation_repositories"),refused("invalid_input"));
    await receive({action:"deleted",installation:{id:item.installationId}});assert.equal((await db.adminPool.query("SELECT status FROM automatecli.publication_installations WHERE installation_id=$1",[item.installationId])).rows[0].status,"revoked");await receive({action:"unsuspend",installation:{id:item.installationId}});await assert.rejects(grants.refresh(alice,fixture.workspaceA,item.grantId),refused("grant_revoked"));
    const malformed=randomUUID();await assert.rejects(receive({action:"removed",installation:{id:item.installationId},repositories_removed:[{id:0}]},malformed,"installation_repositories"),refused("invalid_input"));assert.equal((await db.adminPool.query("SELECT count(*)::int AS n FROM automatecli.publication_webhook_deliveries WHERE delivery_id=$1",[malformed])).rows[0].n,0);
  });
  await t.test("delayed authoritative refresh cannot restore grants revoked by removal webhook",async()=>{
    const item=await register();await grants.refresh(alice,fixture.workspaceA,item.grantId);let release!:()=>void,entered!:()=>void;const enteredPromise=new Promise<void>(resolve=>entered=resolve),blocked=new Promise<void>(resolve=>release=resolve);delayProvider=async()=>{entered();await blocked;};const refresh=grants.refresh(alice,fixture.workspaceA,item.grantId);await enteredPromise;
    try{await receive({action:"removed",installation:{id:item.installationId},repositories_removed:[{id:item.repository}]},undefined,"installation_repositories");}finally{release();delayProvider=undefined;}await assert.rejects(refresh,refused("grant_revoked"));assert.equal((await grants.get(alice,fixture.workspaceA,item.grantId)).status,"revoked");assert.equal((await db.adminPool.query("SELECT count(*)::int AS n FROM automatecli.publication_audit_events WHERE action='github.repositories.removed' AND resource_id=$1",[item.installationId])).rows[0].n,1);
  });
  await t.test("immutable removal tombstones deny new grant IDs and bindings arriving after the webhook",async()=>{
    const installationId="90909",repository="90909",delivery=randomUUID();await receive({action:"removed",installation:{id:installationId},repositories_removed:[{id:repository}]},delivery,"installation_repositories");const binding={tenantId:fixture.tenantA,workspaceId:fixture.workspaceA,installationId,accountId:"99",repositoryIds:[repository],privateRepositoriesQualified:false,thirdPartyForksQualified:false};await assert.rejects(grants.configure(binding,fixture.projectA,repository),refused("grant_revoked"));await receive({action:"added",installation:{id:installationId},repositories_added:[{id:repository}]},undefined,"installation_repositories");await assert.rejects(grants.configure(binding,fixture.projectA,repository),refused("grant_revoked"));
    assert.equal((await db.adminPool.query("SELECT count(*)::int AS n FROM automatecli.publication_installations WHERE installation_id=$1",[installationId])).rows[0].n,0);assert.equal((await db.adminPool.query("SELECT delivery_id FROM automatecli.publication_repository_revocations WHERE installation_id=$1 AND repository_id=$2",[installationId,repository])).rows[0].delivery_id,delivery);
    const item=await register();await receive({action:"removed",installation:{id:item.installationId},repositories_removed:[{id:item.repository}]},undefined,"installation_repositories");await assert.rejects(grants.configure({tenantId:fixture.tenantA,workspaceId:fixture.workspaceA,installationId:item.installationId,accountId:"99",repositoryIds:[item.repository],privateRepositoriesQualified:false,thirdPartyForksQualified:false},fixture.projectA,item.repository),refused("grant_revoked"));await assert.rejects(grants.refresh(alice,fixture.workspaceA,item.grantId),refused("grant_revoked"));
  });
  await t.test("a paired HTTPS runner reaches owner approval, an exact draft and a feedback-based update",async()=>{
    const gitOptions={controlDirectory:path.join(directory,"git-control"),enabled:true},working=path.join(directory,"git-working"),sourceDirectory=path.join(directory,"candidate.git"),remoteDirectory=path.join(directory,"remote.git");
    const git=async(args:string[],gitDir?:string)=>{const result=await runTrustedGit(args,gitDir,gitOptions);assert.equal(result.code,0,result.stderr);return result.stdout.trim();};
    await git(["init",working]);await git(["-C",working,"config","user.name","Fixture Author"]);await git(["-C",working,"config","user.email","fixture@example.test"]);await mkdir(path.join(working,"src"));await writeFile(path.join(working,"src/index.ts"),"export const value = 1;\n");await git(["-C",working,"add","--","src/index.ts"]);await git(["-C",working,"commit","--no-gpg-sign","-m","fix: fixture baseline"]);const baseSha=await git(["-C",working,"rev-parse","HEAD"]),baseTree=await git(["-C",working,"rev-parse","HEAD^{tree}"]);
    await writeFile(path.join(working,"src/index.ts"),"export const value = 2;\n");await git(["-C",working,"add","--","src/index.ts"]);await git(["-C",working,"commit","--no-gpg-sign","-m","fix: exact approved fixture"]);const sha=await git(["-C",working,"rev-parse","HEAD"]),treeHash=await git(["-C",working,"rev-parse","HEAD^{tree}"]);await git(["init","--bare",sourceDirectory]);await git(["init","--bare",remoteDirectory]);await git(["-C",working,"push","--no-verify",sourceDirectory,`${sha}:refs/heads/approved`]);await git(["-C",working,"push","--no-verify",remoteDirectory,`${baseSha}:refs/heads/main`]);
    const client = new RunnerClient(origin, sendHttps);
    const pairing = await client.issue(fixture.workspaceA, "Publication runner fixture", "alice");
    const binding = { workspaceId: fixture.workspaceA, deviceId: pairing.deviceId }, credential = randomBytes(32).toString("hex");
    await client.redeem(pairing.pairingCode, binding, credential);
    await db.adminPool.query("INSERT INTO automatecli.dispatcher_workers(id,version,protocol_version) VALUES($1,'1.0.0',1)", [binding.deviceId]);
    const diff = await git(["-C", working, "diff", "--no-ext-diff", baseSha, sha, "--", "src/index.ts"]);
    const item = await register();
    snapshots.set(item.repository, { ...snapshots.get(item.repository)!, baseSha });
    const completed = await completeJob("A", { sha, treeHash, baseSha, baseTree }, { client, binding, credential, diff: `${diff}\n` });
    const target={kind:"remote-pr" as const,repositoryId:item.repository,grantId:item.grantId,baseRef:"main",baseSha,headOwner:"fixture",headRef:snapshots.get(item.repository)!.headRef,expectedHeadSha:null};
    const jobView = await http(`jobs/${completed.jobId}`);
    assert.equal(jobView.status, 200);
    assert.equal(jobView.data.verification.status, "verified");
    const events = await http(`jobs/${completed.jobId}/events`);
    assert.equal(events.status, 200);
    assert.doesNotMatch(events.text, /"objectKey"|blob\//);
    const transport=new LocalBareGitTransport([{repositoryId:item.repository,headOwner:"fixture",gitDir:remoteDirectory,qualification:"operator-local-bare"}],gitOptions),refresh=grantProvider.refresh.bind(grantProvider);
    let pull: PublicationObservation["pull"], creates = 0, updates = 0;
    const inspect = async (signal?: AbortSignal) => {
      const refs = await transport.inspect(target, signal);
      return pull && refs.headSha ? [{ ...refs, pull: { ...pull, headSha: refs.headSha } }] : [];
    };
    grantProvider.refresh = async (installation, repository, signal) => {
      if (repository === item.repository) {
        const refs = await transport.inspect(target, signal);
        snapshots.set(repository, { ...snapshots.get(repository)!, headSha: refs.headSha,
          ...(pull && refs.headSha ? { pull: { ...pull, headSha: refs.headSha } } : {}) });
      }
      return refresh(installation, repository, signal);
    };
    if (process.env.AUTOMATECLI_PUBLICATION_BROWSER === "1") {
      const { exerciseHostedPublication } = await import("./browser/hosted-publication");
      const original = snapshots.get(item.repository)!;
      await exerciseHostedPublication(origin, sendHttps, { workspaceId: fixture.workspaceA, grantId: item.grantId, candidate: sha,
        tree: treeHash, repository: `${original.owner}/${original.name}`,
        stale: { invalidate: () => { snapshots.set(item.repository, { ...original, policyFiles: { "CONTRIBUTING.md": "AI contributions are banned." } }); },
          restore: () => { snapshots.set(item.repository, original); } },
      });
    } else {
      const preview = await http("publication-previews", { method: "POST", body: { jobId: completed.jobId, grantId: item.grantId, action: "draft-pr", title: "Fix exact synthetic candidate", body: "Verified local publication fixture." } });
      assert.equal(preview.status, 201, preview.text);
      assert.equal(preview.data.candidateSha, sha);
      const approved = await http(`publication-previews/${preview.data.id}/approve`, { method: "POST", body: { expectedRevision: preview.data.revision } });
      assert.equal(approved.status, 201, approved.text);
    }
    const published = await service.listOperations(alice, fixture.workspaceA, completed.jobId);
    assert.equal(published.length, 1);
    const [operation] = published;
    const claim = await service.claim(operation.id, "native-publisher"); assert.ok(claim);
    const candidateSource = (claimed: PublicationClaim, execution: Awaited<ReturnType<typeof completeJob>>) =>
      new CandidateObjectSource([{ scope: claimed.intent.scope, gitDir: sourceDirectory, qualification: "operator-local-bare" }], async intent => {
        const row = await rawOperation(claimed.operationId);
        const current = (await publisher.query("SELECT state_json,authority_json FROM automatecli.jobs WHERE id=$1", [intent.jobId])).rows[0];
        assert.equal(row.intent_digest, protocolDigest(intent));
        return { state: current.state_json, authority: current.authority_json,
          artifacts: await coordinator.resolveCompleted({ ...execution.claim, state: current.state_json, lease: current.state_json.lease }) };
      }, gitOptions);
    const pulls: DraftPullProvider = { qualification: "local-fixture", inspect: (_intent, signal) => inspect(signal),
      async createDraft(intent) {
        creates++;
        pull = { id: 1, state: "open", draft: true, repositoryId: item.repository, headOwner: "fixture", headRef: target.headRef, baseRef: target.baseRef,
          headSha: sha, title: intent.approval.title, body: intent.approval.body, url: `https://github.com/fixture/repo-${item.repository}/pull/1` };
        return (await inspect())[0];
      }, async updateDraft(intent, pullId) {
        assert.ok(pull);
        assert.equal(pullId, pull.id);
        updates++;
        pull = { ...pull, headSha: intent.approval.candidate.sha, title: intent.approval.title, body: intent.approval.body };
        return (await inspect())[0];
      } };
    const orchestrator = new TrustedPublisher(service, candidateSource(claim, completed), transport, pulls, { enabled: true });
    const results = await Promise.all([orchestrator.publish(claim), orchestrator.publish(claim)]);
    assert.deepEqual(results[0], results[1]);
    assert.equal(creates, 1);
    assert.equal(await git(["rev-parse", target.headRef], remoteDirectory), sha);
    assert.equal(await git(["rev-parse", `${target.headRef}^{tree}`], remoteDirectory), treeHash);
    assert.equal((await service.getOperation(alice, fixture.workspaceA, operation.id)).stage, "complete");
    assert.equal(await service.claim(operation.id, "duplicate-native-publisher"), null);

    const review = { id: "inline-17", kind: "inline" as const, author: "reviewer", body: "Preserve the value and use the named constant.", file: "src/index.ts",
      line: 1, at: new Date().toISOString(), commitSha: sha, bot: false, stale: false, resolved: false };
    let reads = 0, mode: "ok" | "partial" | "wrong-head" | "wrong-draft" = "ok";
    let beforeFeedbackReturn: (() => Promise<void>) | undefined;
    grantProvider.readFeedback = async request => {
      reads++;
      assert.equal(request.installationId, item.installationId);
      assert.equal(request.repositoryId, item.repository);
      assert.equal(request.pullNumber, 1);
      await beforeFeedbackReturn?.();
      return { ...request, complete: mode !== "partial", headSha: mode === "wrong-head" ? "f".repeat(40) : request.headSha,
        pullNumber: mode === "wrong-draft" ? 2 : request.pullNumber, items: [review,
          { ...review, id: "prior", commitSha: baseSha }, { ...review, id: "resolved", resolved: true },
          { ...review, id: "unbound", commitSha: undefined }, { ...review, id: "automation", author: "scanner[bot]", body: "sk-fixturePrivateToken1234567890" },
        ] } satisfies ProviderFeedback;
    };
    const feedback = (id = operation.id, as = "alice", workspace = fixture.workspaceA) => http(`publications/${id}/feedback`, { method: "POST", token: as, workspace, body: {} });
    assert.equal((await feedback(operation.id, "viewer")).status, 403);
    assert.equal((await feedback(operation.id, "bob", fixture.workspaceB)).status, 404);
    assert.equal(reads, 0);
    for (const problem of ["partial", "wrong-head", "wrong-draft"] as const) {
      mode = problem;
      const refused = await feedback();
      assert.equal(refused.status, problem === "partial" ? 503 : 409);
      assert.doesNotMatch(refused.text, /Preserve the value|fixturePrivateToken/);
    }
    mode = "ok";
    const feedbackResult = await client.feedback(binding, "alice", operation.id);
    assert.equal(feedbackResult.headSha, sha);
    assert.equal(feedbackResult.grantId, item.grantId);
    assert.deepEqual(feedbackResult.items.map(({ id, status }) => [id, status]), [
      ["inline-17", "actionable"], ["prior", "outdated"], ["resolved", "resolved"], ["unbound", "unbound"], ["automation", "bot"],
    ]);
    assert.equal(feedbackResult.items[0].body, review.body);
    assert.doesNotMatch(JSON.stringify(feedbackResult), /installationId|fixturePrivateToken/);

    await writeFile(path.join(working, "src/index.ts"), "const DEFAULT_VALUE = 2;\nexport const value = DEFAULT_VALUE;\n");
    await git(["-C", working, "add", "--", "src/index.ts"]);
    await git(["-C", working, "commit", "--no-gpg-sign", "-m", "fix: address reviewed feedback"]);
    const nextSha = await git(["-C", working, "rev-parse", "HEAD"]), nextTree = await git(["-C", working, "rev-parse", "HEAD^{tree}"]);
    await git(["-C", working, "push", "--no-verify", sourceDirectory, `${nextSha}:refs/heads/approved`]);
    const followUp = await completeJob("A", { sha: nextSha, treeHash: nextTree, baseSha: feedbackResult.headSha, baseTree: treeHash }, { client, binding, credential,
      diff: `${await git(["-C", working, "diff", sha, nextSha, "--", "src/index.ts"])}\n` });
    if (process.env.AUTOMATECLI_PUBLICATION_BROWSER === "1") {
      const { exerciseHostedPublication } = await import("./browser/hosted-publication");
      await exerciseHostedPublication(origin, sendHttps, { workspaceId: fixture.workspaceA, grantId: item.grantId, candidate: nextSha,
        tree: nextTree, repository: `fixture/repo-${item.repository}`, update: { head: sha, number: 1 } });
    } else {
      const update = await http("publication-previews", { method: "POST", body: { jobId: followUp.jobId, grantId: item.grantId, action: "update-pr", title: "Address scoped review feedback", body: "Verified follow-up in the local fixture." } });
      assert.equal(update.status, 201, update.text);
      assert.equal(update.data.target.baseSha, baseSha);
      assert.equal(update.data.target.expectedHeadSha, sha);
      assert.equal(update.data.pullNumber, 1);
      const updateApproval = await http(`publication-previews/${update.data.id}/approve`, { method: "POST", body: { expectedRevision: update.data.revision } });
      assert.equal(updateApproval.status, 201, updateApproval.text);
    }
    const followUpOperations = await service.listOperations(alice, fixture.workspaceA, followUp.jobId);
    assert.equal(followUpOperations.length, 1);
    const updateId = followUpOperations[0].id;
    const updateClaim = await service.claim(updateId, "native-publisher");
    assert.ok(updateClaim);
    const result = await new TrustedPublisher(service, candidateSource(updateClaim, followUp), transport, pulls, { enabled: true }).publish(updateClaim);
    assert.equal(result.pull?.id, 1);
    assert.equal(result.headSha, nextSha);
    assert.equal(updates, 1);
    assert.equal(creates, 1);
    assert.equal((await feedback()).status, 409);
    const afterUpdate = await client.feedback(binding, "alice", updateId);
    assert.equal(afterUpdate.headSha, nextSha);
    assert.equal(afterUpdate.items[0].status, "outdated");

    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    beforeFeedbackReturn = async () => { entered.resolve(); await release.promise; };
    const racing = feedback(updateId);
    try {
      await Promise.race([entered.promise, racing.then(() => assert.fail("The feedback request ended before provider observation."))]);
      await receive({ action: "deleted", installation: { id: item.installationId } });
    } finally { release.resolve(); beforeFeedbackReturn = undefined; }
    const revoked = await racing;
    assert.equal(revoked.status, 403);
    assert.doesNotMatch(revoked.text, /Preserve the value|fixturePrivateToken/);
    grantProvider.refresh = refresh;
  });
});
