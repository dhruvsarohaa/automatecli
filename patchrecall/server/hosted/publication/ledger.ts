import { randomUUID } from "node:crypto";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { z } from "zod";
import { protocolDigest, reduceExecutionEvent, validateExecutionApproval, type ApprovalRecord, type ExecutionState, type JobAuthority } from "../../protocol";
import { publicationFeedback } from "../../protocol/publication-feedback";
import { redact } from "../../process";
import type { AuthPrincipal } from "../auth/types";
import { runSensitiveTransaction } from "../sensitive-transaction";
import { PublicationGrantService, boundedProvider, lockPublication, projectGrant, publicationError, pullObservationSchema } from "./grants";
import { PublicationError, type EvidenceLoader, type HostedPublicationService, type PreparePublicationInput, type PublicationClaim, type PublicationIntent, type PublicationObservation, type PublicationOperation, type PublicationPreview, type PublicationStage, type ReconciliationObserver, type RepositoryGrant } from "./types";

const uuid = z.uuid(), revision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const text = (maximum: number, minimum = 0) => z.string().min(minimum).max(maximum).refine(value => !value.includes("\0") && Buffer.byteLength(value) <= maximum);
const prepareSchema = z.strictObject({ jobId: uuid, grantId: uuid, action: z.enum(["draft-pr", "update-pr"]), title: text(200, 5), body: text(20_000), policyConfirmed: z.boolean().optional(), claSigned: z.boolean().optional() });
const observationSchema = z.strictObject({ baseSha: z.string().regex(/^[a-f0-9]{40,64}$/), headSha: z.string().regex(/^[a-f0-9]{40,64}$/).nullable(), pull: pullObservationSchema.optional() });
const same = (left: unknown, right: unknown) => protocolDigest(left) === protocolDigest(right);
const targetOf = (grant: RepositoryGrant): ApprovalRecord["target"] => ({ kind: "remote-pr", repositoryId: grant.repositoryId, grantId: grant.id, baseRef: grant.snapshot.baseRef, baseSha: grant.snapshot.baseSha, headOwner: grant.snapshot.headOwner, headRef: grant.snapshot.headRef, expectedHeadSha: grant.snapshot.headSha });

export function assertPublicationPolicy(grant: RepositoryGrant, input: Pick<PreparePublicationInput, "body" | "policyConfirmed" | "claSigned">): void {
  const policy = grant.policy;
  if (!policy.digest || policy.readStatus !== "complete" || policy.ai.stance === "banned" || ["conditional", "unknown"].includes(policy.ai.stance) && input.policyConfirmed !== true || policy.cla.required && input.claSigned !== true || policy.ai.stance === "disclosure" && !/\b(?:AI|AutomateCLI|artificial intelligence)\b/i.test(input.body)) throw new PublicationError("policy_blocked");
}

/** Refresh may observe this operation's own pushed head. All other authority stays pinned. */
export function assertPublicationGrant(intent: PublicationIntent, current: RepositoryGrant, stage: PublicationStage): void {
  if(current.snapshot.headProtected!==false)throw new PublicationError("grant_revoked");
  const old = intent.grant, target = intent.approval.target;
  if (target.kind !== "remote-pr" || current.id !== old.id || current.tenantId !== old.tenantId || current.workspaceId !== old.workspaceId || current.projectId !== old.projectId || current.installationId !== old.installationId || current.repositoryId !== old.repositoryId || current.headRepositoryId !== old.headRepositoryId || current.snapshot.owner !== old.snapshot.owner || current.snapshot.name !== old.snapshot.name || current.snapshot.private !== old.snapshot.private || current.snapshot.thirdPartyFork !== old.snapshot.thirdPartyFork || current.snapshot.baseRef !== target.baseRef || current.snapshot.baseSha !== target.baseSha || current.snapshot.headOwner !== target.headOwner || current.snapshot.headRef !== target.headRef || current.policy.digest !== intent.policy.digest || current.snapshot.permissions.contents !== "write" || current.snapshot.permissions.pullRequests !== "write") throw new PublicationError("approval_invalid");
  const ownHead = stage !== "prepared" && current.snapshot.headSha === intent.approval.candidate.sha;
  if (current.snapshot.headSha !== target.expectedHeadSha && !ownHead) throw new PublicationError("approval_invalid");
  assertPublicationPolicy(current, { body: intent.approval.body, policyConfirmed: intent.policyConfirmed, claSigned: intent.claSigned });
}

function exactPull(intent: PublicationIntent, observation: PublicationObservation): boolean {
  const target = intent.approval.target, pull = observation.pull;
  return target.kind === "remote-pr" && Boolean(pull && observation.baseSha === target.baseSha && observation.headSha === intent.approval.candidate.sha && pull.state === "open" && pull.draft && pull.repositoryId === target.repositoryId && pull.headOwner === target.headOwner && pull.headRef === target.headRef && pull.baseRef === target.baseRef && pull.headSha === intent.approval.candidate.sha && pull.title === intent.approval.title && pull.body === intent.approval.body && (intent.pullId === undefined || pull.id === intent.pullId));
}

function publicOperation(row: QueryResultRow): PublicationOperation {
  const intent = row.intent_json as PublicationIntent, approval = intent.approval;
  const observations = (row.observation_json ?? []) as PublicationObservation[], pull = observations.at(-1)?.pull;
  return { id: row.id, jobId: row.job_id, projectId: row.project_id, approvalId: row.approval_id, action: approval.action as PublicationOperation["action"], stage: row.stage, revision: Number(row.revision), candidateSha: approval.candidate.sha, treeSha: approval.candidate.treeHash, title: approval.title, body: approval.body, target: approval.target, expiresAt: approval.expiresAt, ...(pull?.url && exactPull(intent, observations.at(-1)!) ? { pull: { number: pull.id, url: pull.url } } : {}), ...(row.reason ? { reason: "Publication outcome requires reconciliation." } : {}) };
}

/** Local fixture qualification only. The ledger stores no provider credentials. */
export class PostgresPublicationService implements HostedPublicationService {
  constructor(readonly pool: Pool, readonly grants: PublicationGrantService, private readonly evidence: EvidenceLoader, private readonly observe: ReconciliationObserver) {
    if (grants.pool !== pool || typeof evidence !== "function" || typeof observe !== "function") throw new PublicationError("provider_unavailable");
  }
  private async run<T>(principal: AuthPrincipal, workspace: string, callback: Parameters<typeof runSensitiveTransaction<T>>[3]): Promise<T> {
    try { await this.grants.assertServiceRole(); return await runSensitiveTransaction(this.pool, principal, workspace, callback); } catch (cause) { return publicationError(cause); }
  }
  listGrants(principal: AuthPrincipal, workspace: string, projectId?: string) { return this.grants.list(principal, workspace, projectId); }
  getGrant(principal: AuthPrincipal, workspace: string, id: string) { return this.grants.get(principal, workspace, id); }
  async refreshGrant(principal: AuthPrincipal, workspace: string, id: string) { const grant = await this.grants.refresh(principal, workspace, id); return projectGrant({ id: grant.id, tenant_id: grant.tenantId, workspace_id: grant.workspaceId, project_id: grant.projectId, installation_id: grant.installationId, repository_id: grant.repositoryId, head_repository_id: grant.headRepositoryId, status: grant.status, revision: grant.revision, expires_at: grant.expiresAt }); }

  private async job(client: PoolClient, tenant: string, workspace: string, id: string): Promise<{ state: ExecutionState; authority: JobAuthority }> {
    if (!uuid.safeParse(id).success) throw new PublicationError("invalid_input");
    const row = (await client.query("SELECT j.*,a.status AS attempt_status FROM automatecli.jobs j JOIN automatecli.job_attempts a ON a.tenant_id=j.tenant_id AND a.workspace_id=j.workspace_id AND a.job_id=j.id AND a.id=j.current_attempt_id WHERE j.tenant_id=$1 AND j.workspace_id=$2 AND j.id=$3", [tenant, workspace, id])).rows[0];
    if (!row) throw new PublicationError("not_found");
    const state = row.state_json as ExecutionState, authority = row.authority_json as JobAuthority;
    if (row.queue_status !== "completed" || row.attempt_status !== "completed" || state.lifecycle !== "completed" || state.verification.status !== "verified" || !state.evidence || !state.lease || !state.lastAcceptedAt || state.job.scope.tenantId !== tenant || state.job.scope.workspaceId !== workspace || state.job.scope.projectId !== row.project_id || state.job.scope.runId !== row.run_id || state.job.scope.attemptId !== row.current_attempt_id || !same(row.job_json, state.job) || !same(authority.scope, state.job.scope)) throw new PublicationError("approval_invalid");
    return { state, authority };
  }
  private async validate(intent: PublicationIntent, userId: string): Promise<void> {
    try {
      const { state, authority } = intent, artifacts = await boundedProvider(() => this.evidence(state, authority));
      if (!state.lease || !state.lastAcceptedAt || !state.evidence) throw new PublicationError("approval_invalid");
      for (const descriptor of state.artifacts) if (artifacts.filter(record => record.status === "complete" && same(record.scope, intent.scope) && same(record.descriptor, descriptor)).length !== 1) throw new PublicationError("approval_invalid");
      const synthetic: ExecutionState = { ...state, lifecycle: "running", verification: { status: "pending", reasonCodes: ["evidence-missing"] }, receipts: [], lastSequence: 0, revision: 0, evidence: undefined };
      const verified = reduceExecutionEvent(synthetic, { protocolVersion: 1, scope: intent.scope, runnerId: state.lease.runnerId, leaseId: state.lease.id, fencingToken: state.lease.fencingToken, sequence: 1, dedupId: "publication-independent-verification", occurredAt: state.lastAcceptedAt, type: "evidence-recorded", evidence: state.evidence }, { jobAuthority: authority, stateRevision: 0, stateDigest: protocolDigest(synthetic), currentLease: state.lease, now: state.lastAcceptedAt, artifacts });
      if (verified.state.verification.status !== "verified") throw new PublicationError("approval_invalid");
      validateExecutionApproval(state, intent.approval, { jobAuthority: authority, stateRevision: state.revision, stateDigest: protocolDigest(state), currentLease: state.lease, now: new Date().toISOString(), artifacts, userId, expectedAction: intent.approval.action, expectedTarget: intent.approval.target, expectedTitle: intent.approval.title, expectedBody: intent.approval.body });
    } catch { throw new PublicationError("approval_invalid"); }
  }
  private async lineage(client: PoolClient, grant: RepositoryGrant, action: PreparePublicationInput["action"]): Promise<void> {
    // Remote repository IDs are global. A second grant/workspace cannot bypass
    // the durable history for the same repository and branch.
    const rows = (await client.query("SELECT stage,observation_json FROM automatecli.publication_operations WHERE intent_json->'approval'->'target'->>'repositoryId'=$1 AND intent_json->'approval'->'target'->>'headOwner'=$2 AND intent_json->'approval'->'target'->>'headRef'=$3 AND stage<>'aborted' LIMIT 101", [grant.repositoryId, grant.snapshot.headOwner, grant.snapshot.headRef])).rows;
    if (rows.length > 100 || rows.some(row => row.stage !== "complete")) throw new PublicationError("reconciliation_required");
    if (rows.length && action === "draft-pr") throw new PublicationError("approval_invalid");
    if (action === "update-pr" && rows.some(row => { const pull = (row.observation_json ?? []).at(-1)?.pull; return !pull || pull.id !== grant.snapshot.pull?.id; })) throw new PublicationError("approval_invalid");
  }
  async prepare(principal: AuthPrincipal, workspace: string, value: PreparePublicationInput): Promise<PublicationPreview> {
    const parsed = prepareSchema.safeParse(value); if (!parsed.success) throw new PublicationError("invalid_input"); const input = parsed.data;
    await this.grants.refresh(principal, workspace, input.grantId);
    return this.run(principal, workspace, async (client, scope, check) => {
      check(true); await lockPublication(client);
      const grant = await this.grants.current(client, scope.tenantId, scope.workspaceId, input.grantId), current = await this.job(client, scope.tenantId, scope.workspaceId, input.jobId);
      if (grant.projectId !== current.state.job.scope.projectId) throw new PublicationError("not_found");
      await this.lineage(client, grant, input.action); assertPublicationPolicy(grant, input);
      const pull = grant.snapshot.pull, target = targetOf(grant);
      if (input.action === "draft-pr" && pull || input.action === "update-pr" && (!pull || !pull.draft || pull.state !== "open" || pull.repositoryId !== grant.repositoryId || pull.headOwner !== grant.snapshot.headOwner || pull.headRef !== grant.snapshot.headRef || pull.baseRef !== grant.snapshot.baseRef || pull.headSha !== grant.snapshot.headSha)) throw new PublicationError("approval_invalid");
      const id = randomUUID(), issuedAt = new Date().toISOString(), expiresAt = new Date(Date.now() + 600_000).toISOString();
      const approval: ApprovalRecord = { protocolVersion: 1, policyVersion: 1, verificationVersion: 1, scope: current.state.job.scope, id: randomUUID(), userId: scope.accountId, action: input.action, candidate: current.state.evidence!.candidate, evidenceDigest: protocolDigest(current.state.evidence), checkPlanDigest: current.state.job.checkPlanDigest, policyDigest: current.state.job.policy.digest, target, title: input.title, body: input.body, issuedAt, expiresAt };
      const intent: PublicationIntent = { scope: current.state.job.scope, jobId: input.jobId, ...current, approval, grant, policy: grant.policy, principal: { ...principal }, policyConfirmed: input.policyConfirmed, claSigned: input.claSigned, ...(pull ? { pullId: pull.id } : {}) };
      await this.validate(intent, scope.accountId); check(true);
      await client.query("INSERT INTO automatecli.publication_previews(tenant_id,workspace_id,project_id,id,job_id,attempt_id,grant_id,actor_id,action,grant_revision,target_json,input_json,state_digest,policy_digest,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)", [scope.tenantId, scope.workspaceId, grant.projectId, id, input.jobId, current.state.job.scope.attemptId, grant.id, scope.accountId, input.action, grant.revision, JSON.stringify(target), JSON.stringify({ ...input, pullId: intent.pullId }), protocolDigest(current.state), grant.policy.digest, expiresAt]);
      return { id, jobId: input.jobId, projectId: grant.projectId, action: input.action, revision: 0, candidateSha: approval.candidate.sha, treeSha: approval.candidate.treeHash, title: input.title, body: input.body, target, repository: `${grant.owner}/${grant.name}`, ...(pull ? { pullNumber: pull.id } : {}), policyDigest: grant.policy.digest!, expiresAt };
    });
  }
  async approve(principal: AuthPrincipal, workspace: string, id: string, expectedRevision: number): Promise<PublicationOperation> {
    if (!uuid.safeParse(id).success || !revision.safeParse(expectedRevision).success) throw new PublicationError("invalid_input");
    const before = await this.run(principal, workspace, async (client, scope, check) => { check(true); const row = (await client.query("SELECT * FROM automatecli.publication_previews WHERE tenant_id=$1 AND workspace_id=$2 AND id=$3", [scope.tenantId, scope.workspaceId, id])).rows[0]; if (!row) throw new PublicationError("not_found"); if (row.actor_id !== scope.accountId) throw new PublicationError("access_denied"); return row; });
    await this.grants.refresh(principal, workspace, before.grant_id);
    return this.run(principal, workspace, async (client, scope, check) => {
      check(true); await lockPublication(client);
      const row = (await client.query("SELECT *,expires_at>clock_timestamp() AS live FROM automatecli.publication_previews WHERE tenant_id=$1 AND workspace_id=$2 AND id=$3 FOR UPDATE", [scope.tenantId, scope.workspaceId, id])).rows[0];
      if (!row || row.actor_id !== scope.accountId) throw new PublicationError("access_denied"); if (Number(row.revision) !== expectedRevision) throw new PublicationError("revision_conflict"); if (!row.live) throw new PublicationError("approval_invalid");
      const current = await this.job(client, scope.tenantId, scope.workspaceId, row.job_id), grant = await this.grants.current(client, scope.tenantId, scope.workspaceId, row.grant_id), input = row.input_json as PreparePublicationInput & { pullId?: number };
      if (Number(row.grant_revision) !== grant.revision || row.state_digest !== protocolDigest(current.state) || row.policy_digest !== grant.policy.digest || !same(row.target_json, targetOf(grant))) throw new PublicationError("approval_invalid");
      await this.lineage(client, grant, input.action); assertPublicationPolicy(grant, input);
      if (input.action === "update-pr" && input.pullId !== grant.snapshot.pull?.id || input.action === "draft-pr" && grant.snapshot.pull) throw new PublicationError("approval_invalid");
      const approval: ApprovalRecord = { protocolVersion: 1, policyVersion: 1, verificationVersion: 1, scope: current.state.job.scope, id: randomUUID(), userId: scope.accountId, action: input.action, candidate: current.state.evidence!.candidate, evidenceDigest: protocolDigest(current.state.evidence), checkPlanDigest: current.state.job.checkPlanDigest, policyDigest: current.state.job.policy.digest, target: row.target_json, title: input.title, body: input.body, issuedAt: new Date().toISOString(), expiresAt: new Date(row.expires_at).toISOString() };
      const intent: PublicationIntent = { scope: current.state.job.scope, jobId: row.job_id, ...current, approval, grant, policy: grant.policy, principal: { ...principal }, policyConfirmed: input.policyConfirmed, claSigned: input.claSigned, ...(input.pullId ? { pullId: input.pullId } : {}) };
      await this.validate(intent, scope.accountId); check(true);
      await client.query("INSERT INTO automatecli.publication_approvals(tenant_id,workspace_id,project_id,id,preview_id,actor_id,approval_json) VALUES($1,$2,$3,$4,$5,$6,$7)", [scope.tenantId, scope.workspaceId, grant.projectId, approval.id, id, scope.accountId, JSON.stringify(approval)]);
      const operationId = randomUUID();
      const operation = (await client.query("INSERT INTO automatecli.publication_operations(tenant_id,workspace_id,project_id,id,job_id,attempt_id,grant_id,approval_id,actor_id,intent_json,intent_digest) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *", [scope.tenantId, scope.workspaceId, grant.projectId, operationId, row.job_id, row.attempt_id, grant.id, approval.id, scope.accountId, JSON.stringify(intent), protocolDigest(intent)])).rows[0];
      await client.query("UPDATE automatecli.publication_previews SET revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND id=$3", [scope.tenantId, scope.workspaceId, id]);
      await client.query("INSERT INTO automatecli.publication_audit_events(tenant_id,workspace_id,id,actor_id,action,resource_id) VALUES($1,$2,$3,$4,'publication.approved',$5)", [scope.tenantId, scope.workspaceId, randomUUID(), scope.accountId, operationId]);
      return publicOperation(operation);
    });
  }
  private async operation(client: PoolClient, tenant: string, workspace: string, id: string): Promise<QueryResultRow> {
    if (!uuid.safeParse(id).success) throw new PublicationError("invalid_input");
    const row = (await client.query("SELECT * FROM automatecli.publication_operations WHERE tenant_id=$1 AND workspace_id=$2 AND id=$3", [tenant, workspace, id])).rows[0];
    if (!row) throw new PublicationError("not_found"); if (protocolDigest(row.intent_json) !== row.intent_digest) throw new PublicationError("approval_invalid"); return row;
  }
  getOperation(principal: AuthPrincipal, workspace: string, id: string) { return this.run(principal, workspace, async (client, scope, check) => { check(); return publicOperation(await this.operation(client, scope.tenantId, scope.workspaceId, id)); }); }

  async getFeedback(principal: AuthPrincipal, workspace: string, id: string) {
    const completed = (row: QueryResultRow) => {
      const intent = row.intent_json as PublicationIntent, observed = (row.observation_json as PublicationObservation[] | undefined)?.at(-1);
      if (row.stage !== "complete" || !observed?.pull || !exactPull(intent, observed)) throw new PublicationError("approval_invalid");
      return { intent, pull: observed.pull };
    };
    const grantId = await this.run(principal, workspace, async (client, scope, check) => {
      check(true);
      const row = await this.operation(client, scope.tenantId, scope.workspaceId, id);
      return completed(row).intent.grant.id;
    });
    const current = () => this.run(principal, workspace, async (client, scope, check) => {
      check(true);
      await lockPublication(client);
      const { intent, pull } = completed(await this.operation(client, scope.tenantId, scope.workspaceId, id));
      const grant = await this.grants.current(client, scope.tenantId, scope.workspaceId, grantId);
      const snapshot = grant.snapshot, live = snapshot.pull;
      if (intent.grant.id !== grant.id || grant.projectId !== intent.scope.projectId || grant.installationId !== intent.grant.installationId ||
        grant.repositoryId !== pull.repositoryId || grant.headRepositoryId !== pull.repositoryId || snapshot.thirdPartyFork ||
        !live || live.state !== "open" || !live.draft || live.id !== pull.id || live.repositoryId !== pull.repositoryId ||
        live.headOwner !== pull.headOwner || snapshot.headOwner !== pull.headOwner || live.headRef !== pull.headRef || snapshot.headRef !== pull.headRef ||
        live.baseRef !== pull.baseRef || snapshot.baseRef !== pull.baseRef || live.headSha !== pull.headSha || snapshot.headSha !== pull.headSha) {
        throw new PublicationError("revision_conflict");
      }
      await this.lineage(client, grant, "update-pr");
      return { grantRevision: grant.revision, projectId: grant.projectId, workspaceId: scope.workspaceId, target: {
        installationId: grant.installationId, repositoryId: grant.repositoryId, pullNumber: pull.id, headSha: pull.headSha,
      } };
    });
    await this.grants.refresh(principal, workspace, grantId);
    const before = await current();
    const items = await this.grants.readFeedback(before.target);
    await this.grants.refresh(principal, workspace, grantId);
    if (!same(await current(), before)) throw new PublicationError("revision_conflict");
    const { repositoryId, pullNumber, headSha } = before.target;
    return publicationFeedback.parse({ publicationId: id, grantId, workspaceId: before.workspaceId, projectId: before.projectId, repositoryId, pullNumber, headSha,
      items: items.map(({ bot, stale, resolved, commitSha, author, body, file, ...item }) => {
        const safeBody = safeFeedbackText(body, 800);
        const safePath = file && !/[\p{Cc}\p{Cf}]/u.test(file) ? file : undefined;
        return { ...item, author: safeFeedbackText(author, 80) || "[reviewer]", body: safeBody || "[empty feedback]", ...(safePath ? { file: safePath } : {}),
          status: resolved ? "resolved" : stale || commitSha && commitSha !== headSha ? "outdated" : bot || /(?:\[bot\]|-bot)$/i.test(author) ? "bot" :
            !commitSha || !safeBody || file && !safePath ? "unbound" : "actionable" };
      }) });
  }

  listOperations(principal: AuthPrincipal, workspace: string, jobId?: string) {
    if (jobId && !uuid.safeParse(jobId).success) throw new PublicationError("invalid_input");
    return this.run(principal, workspace, async (client, scope, check) => { check(); const rows = (await client.query("SELECT * FROM automatecli.publication_operations WHERE tenant_id=$1 AND workspace_id=$2 AND ($3::uuid IS NULL OR job_id=$3) ORDER BY created_at,id LIMIT 101", [scope.tenantId, scope.workspaceId, jobId ?? null])).rows; if (rows.length > 100) throw new PublicationError("invalid_input"); return rows.map(publicOperation); });
  }

  /** Operator-only claim. Never an HTTP route or an execution-runner credential. */
  async claim(operationId: string, workerId: string, leaseSeconds = 30): Promise<PublicationClaim | null> {
    if (!uuid.safeParse(operationId).success || !text(128, 1).safeParse(workerId).success || !Number.isInteger(leaseSeconds) || leaseSeconds < 1 || leaseSeconds > 60) throw new PublicationError("invalid_input");
    try { await this.grants.assertServiceRole(); const client = await this.pool.connect(); try {
      await client.query("BEGIN"); await client.query("SET LOCAL statement_timeout='10s'"); await lockPublication(client);
      const rows = (await client.query("SELECT *,lease_expires_at>clock_timestamp() AS leased FROM automatecli.publication_operations WHERE id=$1", [operationId])).rows;
      if (rows.length !== 1) throw new PublicationError("not_found"); const row=rows[0]; if (protocolDigest(row.intent_json) !== row.intent_digest) throw new PublicationError("approval_invalid");
      if (["complete", "aborted", "reconciliation-required"].includes(row.stage) || row.leased) { await client.query("COMMIT"); return null; }
      if (row.lease_id || ["push-intent", "pr-intent"].includes(row.stage)) {
        await client.query("UPDATE automatecli.publication_operations SET resume_stage=stage,stage='reconciliation-required',reason='Lease expired or effect outcome is unknown.',revision=revision+1,updated_at=clock_timestamp() WHERE id=$1", [operationId]); await client.query("COMMIT"); return null;
      }
      const fence = Number((await client.query("UPDATE automatecli.publication_settings SET next_fence=next_fence+1 WHERE id=1 RETURNING next_fence")).rows[0].next_fence), leaseId = randomUUID();
      const claimed = (await client.query("UPDATE automatecli.publication_operations SET lease_id=$2,worker_id=$3,fencing_token=$4,lease_expires_at=clock_timestamp()+make_interval(secs=>$5),revision=revision+1,updated_at=clock_timestamp() WHERE id=$1 RETURNING lease_expires_at", [operationId, leaseId, workerId, fence, leaseSeconds])).rows[0];
      await client.query("COMMIT"); return { operationId, leaseId, fence, workerId, expiresAt: new Date(claimed.lease_expires_at).toISOString(), stage: row.stage, ...(row.resume_stage ? { resumeStage: row.resume_stage } : {}), observations: row.observation_json ?? [], intent: row.intent_json };
    } catch (cause) { await client.query("ROLLBACK").catch(() => {}); throw cause; } finally { client.release(); } } catch (cause) { return publicationError(cause); }
  }
  private async active(client: PoolClient, claim: PublicationClaim): Promise<QueryResultRow> {
    const row = await this.operation(client, claim.intent.scope.tenantId, claim.intent.scope.workspaceId, claim.operationId);
    const live = (await client.query("SELECT $1::timestamptz>clock_timestamp() AS live", [row.lease_expires_at])).rows[0].live;
    if (!live || row.lease_id !== claim.leaseId || row.worker_id !== claim.workerId || Number(row.fencing_token) !== claim.fence || row.stage !== claim.stage || !same(row.intent_json, claim.intent) || ["complete", "aborted", "reconciliation-required"].includes(row.stage)) throw new PublicationError("reconciliation_required");
    return row;
  }
  async assertCurrent(claim: PublicationClaim): Promise<{ grant: RepositoryGrant; policy: RepositoryGrant["policy"] }> {
    await this.grants.refresh(claim.intent.principal, claim.intent.scope.workspaceId, claim.intent.grant.id);
    return this.run(claim.intent.principal, claim.intent.scope.workspaceId, async (client, scope, check) => {
      check(true); await lockPublication(client); await this.active(client, claim);
      if (scope.accountId !== claim.intent.approval.userId || scope.tenantId !== claim.intent.scope.tenantId) throw new PublicationError("access_denied");
      const current = await this.job(client, scope.tenantId, scope.workspaceId, claim.intent.jobId); if (!same(current.state, claim.intent.state) || !same(current.authority, claim.intent.authority)) throw new PublicationError("approval_invalid");
      const grant = await this.grants.current(client, scope.tenantId, scope.workspaceId, claim.intent.grant.id); assertPublicationGrant(claim.intent, grant, claim.stage); await this.validate(claim.intent, scope.accountId); check(true);
      // Evidence resolution may take time; recheck lease/grant with the DB clock.
      await this.active(client, claim); await this.grants.current(client, scope.tenantId, scope.workspaceId, grant.id); return { grant, policy: grant.policy };
    });
  }
  async checkpoint(claim: PublicationClaim, stage: PublicationStage, value?: PublicationObservation): Promise<void> {
    const transitions: Partial<Record<PublicationStage, PublicationStage>> = { prepared: "push-intent", "push-intent": "branch-confirmed", "branch-confirmed": "pr-intent", "pr-intent": "pr-confirmed", "pr-confirmed": "complete" };
    if (transitions[claim.stage] !== stage) throw new PublicationError("revision_conflict"); const parsed = value === undefined ? undefined : observationSchema.safeParse(value); if (parsed && !parsed.success) throw new PublicationError("invalid_input"); const observation = parsed?.data;
    const target = claim.intent.approval.target;
    if (target.kind !== "remote-pr" || observation && observation.baseSha !== target.baseSha || stage === "branch-confirmed" && observation?.headSha !== claim.intent.approval.candidate.sha || ["pr-confirmed", "complete"].includes(stage) && (!observation || !exactPull(claim.intent, observation))) throw new PublicationError("approval_invalid");
    return this.run(claim.intent.principal, claim.intent.scope.workspaceId, async (client, scope, check) => {
      check(true); await lockPublication(client); const row = await this.active(client, claim); if (scope.accountId !== claim.intent.approval.userId) throw new PublicationError("access_denied");
      if (Date.parse(claim.intent.approval.expiresAt) <= Date.now()) throw new PublicationError("approval_invalid");
      const grant = await this.grants.current(client, scope.tenantId, scope.workspaceId, claim.intent.grant.id); assertPublicationGrant(claim.intent, grant, claim.stage);
      const observations = [...(row.observation_json ?? []), ...(observation ? [observation] : [])]; if (observations.length > 100) throw new PublicationError("invalid_input"); check(true);
      await client.query("UPDATE automatecli.publication_operations SET stage=$4,revision=revision+1,observation_json=$5,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND id=$3", [scope.tenantId, scope.workspaceId, claim.operationId, stage, JSON.stringify(observations)]);
    });
  }
  async requireReconciliation(claim: PublicationClaim, _reason: string): Promise<void> {
    // Recording uncertainty must remain possible after approving-session expiry.
    try { await this.grants.assertServiceRole(); const client = await this.pool.connect(); try { await client.query("BEGIN"); await lockPublication(client); const row = await this.operation(client, claim.intent.scope.tenantId, claim.intent.scope.workspaceId, claim.operationId);
      if (row.lease_id !== claim.leaseId || row.worker_id !== claim.workerId || Number(row.fencing_token) !== claim.fence || !same(row.intent_json, claim.intent) || ["complete", "aborted", "reconciliation-required"].includes(row.stage)) throw new PublicationError("reconciliation_required");
      await client.query("UPDATE automatecli.publication_operations SET resume_stage=stage,stage='reconciliation-required',reason='Publication outcome requires reconciliation.',revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND id=$3", [claim.intent.scope.tenantId, claim.intent.scope.workspaceId, claim.operationId]); await client.query("COMMIT");
    } catch (cause) { await client.query("ROLLBACK").catch(() => {}); throw cause; } finally { client.release(); } } catch (cause) { return publicationError(cause); }
  }
  async reconcile(principal: AuthPrincipal, workspace: string, id: string, input: { expectedRevision: number }): Promise<PublicationOperation> {
    if (!uuid.safeParse(id).success || !z.strictObject({ expectedRevision: revision }).safeParse(input).success) throw new PublicationError("invalid_input");
    const before = await this.run(principal, workspace, async (client, scope, check) => { check(true); const row = await this.operation(client, scope.tenantId, scope.workspaceId, id); if (Number(row.revision) !== input.expectedRevision) throw new PublicationError("revision_conflict"); if (row.stage !== "reconciliation-required") throw new PublicationError("reconciliation_required"); return row; });
    await this.grants.refresh(principal, workspace, before.grant_id);
    const parsed = z.array(observationSchema).max(100).safeParse(await boundedProvider(signal => this.observe(before.intent_json, signal))); if (!parsed.success) throw new PublicationError("provider_unavailable");
    return this.run(principal, workspace, async (client, scope, check) => {
      check(true); await lockPublication(client); const row = await this.operation(client, scope.tenantId, scope.workspaceId, id); if (Number(row.revision) !== input.expectedRevision || row.stage !== "reconciliation-required") throw new PublicationError("revision_conflict");
      const intent = row.intent_json as PublicationIntent, grant = await this.grants.current(client, scope.tenantId, scope.workspaceId, row.grant_id); assertPublicationGrant(intent, grant, row.resume_stage ?? "prepared");
      // More than one matching PR is ambiguous. An empty read after PR intent is
      // also ambiguous: a delayed response may still create the original PR.
      let next: PublicationStage = "reconciliation-required"; const observation = parsed.data.length === 1 ? parsed.data[0] : undefined, target = intent.approval.target;
      if (observation && target.kind === "remote-pr" && observation.baseSha === target.baseSha && observation.headSha === grant.snapshot.headSha) {
        const recordedPulls = (row.observation_json ?? []).map((value: PublicationObservation) => value.pull?.id).filter(Boolean);
        if (["pr-intent", "pr-confirmed", "complete"].includes(row.resume_stage) && exactPull(intent, observation) && (!recordedPulls.length || recordedPulls.every((value: number) => value === observation.pull!.id))) next = "complete";
        else if (["push-intent", "branch-confirmed"].includes(row.resume_stage) && observation.headSha === intent.approval.candidate.sha && (!observation.pull || intent.pullId === observation.pull.id)) next = "branch-confirmed";
        else if (row.resume_stage === "prepared" && observation.headSha === target.expectedHeadSha && !observation.pull) next = "prepared";
      }
      check(true); const updated = (await client.query("UPDATE automatecli.publication_operations SET stage=$4,revision=revision+1,observation_json=$5,reason=CASE WHEN $4='reconciliation-required' THEN 'Publication outcome requires reconciliation.' ELSE NULL END,lease_id=CASE WHEN $4='reconciliation-required' THEN lease_id ELSE NULL END,worker_id=CASE WHEN $4='reconciliation-required' THEN worker_id ELSE NULL END,lease_expires_at=CASE WHEN $4='reconciliation-required' THEN lease_expires_at ELSE NULL END,fencing_token=CASE WHEN $4='reconciliation-required' THEN fencing_token ELSE 0 END,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND id=$3 RETURNING *", [scope.tenantId, scope.workspaceId, id, next, JSON.stringify([...(row.observation_json ?? []), ...parsed.data].slice(-100))])).rows[0];
      await client.query("INSERT INTO automatecli.publication_audit_events(tenant_id,workspace_id,id,actor_id,action,resource_id) VALUES($1,$2,$3,$4,'publication.reconciled',$5)", [scope.tenantId, scope.workspaceId, randomUUID(), scope.accountId, id]); return publicOperation(updated);
    });
  }
}

function safeFeedbackText(value: string, maximum: number) {
  let text = redact(value).replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim();
  while (Buffer.byteLength(text) > maximum) text = text.slice(0, -1);
  return text;
}
