import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { z } from "zod";
import { protocolDigest, type ArtifactDescriptor, type AuthorizedArtifact, type JobEnvelope } from "../../protocol";
import { runnerArtifactUploadRequest, runnerMayReceive, type RunnerArtifactGrant, type RunnerArtifactUploadRequest } from "../../protocol/runner";
import type { DispatchClaim, RunnerDispatchAccess } from "../../dispatch/dispatcher";
import type { AuthPrincipal } from "../auth/types";
import type { MetadataExport } from "../../persistence/postgres/types";
import { assertSensitiveRole, runSensitiveTransaction } from "../sensitive-transaction";
import type { ArtifactByteProvider, BlobReceipt } from "./provider";

export class ArtifactError extends Error {
  constructor(readonly code: "invalid_input" | "access_denied" | "not_found" | "artifact_expired" | "grant_stale" | "integrity_failed" | "capacity_exceeded" | "storage_unavailable" | "persistence_unavailable", message: string) { super(message); this.name = "ArtifactError"; }
}
export type ArtifactUploadRequest = RunnerArtifactUploadRequest;
export type ArtifactGrant = Readonly<RunnerArtifactGrant>;
export const WORKSPACE_ARCHIVE_MAX_BYTES = 64 * 1024 * 1024;
type ExportArtifact = MetadataExport["artifacts"][number];
type Transfer = QueryResultRow & { id: string; direction: string; tenant_id: string; workspace_id: string; project_id: string; run_id: string; job_id: string; attempt_id: string; artifact_id: string; runner_id: string; lease_id: string; fencing_token: string; token_sha256: string; object_key: string; sha256: string; bytes: string; role: ArtifactDescriptor["role"]; media_type: string; status: string; expires_at: Date; actor_id: string; request_digest: string };
type UploadAuthority = { jobId: string; attemptId: string; leaseId: string; runnerId: string; fencingToken: number };
const iso = (value: Date | string) => new Date(value).toISOString();
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const descriptor = (row: Transfer | QueryResultRow): ArtifactDescriptor => ({ id: row.artifact_id, objectKey: row.object_key, sha256: row.sha256, bytes: Number(row.bytes), role: row.role, mediaType: row.media_type });
function credential(value: string) { const match = /^([a-f0-9-]{36})\.([A-Za-z0-9_-]{43})$/.exec(value); if (!match || !z.uuid().safeParse(match[1]).success) throw new ArtifactError("grant_stale", "The artifact grant is invalid or unavailable."); return { id: match[1], hash: digest(value) }; }
function matches(actual: string, expected: string) { return /^[a-f0-9]{64}$/.test(actual) && /^[a-f0-9]{64}$/.test(expected) && timingSafeEqual(Buffer.from(actual, "hex"), Buffer.from(expected, "hex")); }
function mint(id: string) { const token = `${id}.${randomBytes(32).toString("base64url")}`; return { token, hash: digest(token) }; }

/** The service owns the pool and verifies device and lease authority before accepting bytes. */
export class ArtifactCoordinator {
  private readonly ttl: number;
  constructor(private readonly pool: Pool, private readonly provider: ArtifactByteProvider, options: { grantTtlSeconds?: number } = {}) {
    this.ttl = options.grantTtlSeconds ?? 60;
    if (!Number.isInteger(this.ttl) || this.ttl < 1 || this.ttl > 60 || !Number.isInteger(provider.maxBytes) || provider.maxBytes < 1) throw new ArtifactError("invalid_input", "Artifact qualification limits are invalid.");
  }
  assertServiceRole() { return assertSensitiveRole(this.pool, "automatecli_artifacts", ["artifact_storage_budget", "artifact_transfers", "artifact_confirmations"]); }
  private async transaction<T>(operation: (client: PoolClient) => Promise<T>): Promise<T> {
    await this.assertServiceRole();
    let client: PoolClient;
    try { client = await this.pool.connect(); } catch { throw new ArtifactError("persistence_unavailable", "Artifact persistence is unavailable."); }
    try {
      await client.query("BEGIN"); await client.query("SET LOCAL statement_timeout='10s'"); await client.query("SET LOCAL lock_timeout='5s'"); await client.query("SET LOCAL idle_in_transaction_session_timeout='15s'");
      // Match dispatcher/admission ordering; no transaction spans an upload body.
      await client.query("SELECT id FROM automatecli.scheduling_settings WHERE id=1 FOR UPDATE");
      const result = await operation(client); await client.query("COMMIT"); return result;
    } catch (error) { await client.query("ROLLBACK").catch(() => {}); if (error instanceof ArtifactError) throw error; if ((error as { code?: string })?.code === "AG001") throw new ArtifactError("grant_stale", "Artifact authority expired before confirmation committed."); if ((error as { code?: string })?.code === "42501") throw new ArtifactError("access_denied", "Artifact service authority was refused."); throw new ArtifactError("persistence_unavailable", "Artifact persistence is unavailable."); }
    finally { client.release(); }
  }
  private async active(client: PoolClient, expected: UploadAuthority, access?: RunnerDispatchAccess) {
    if (![expected.jobId, expected.attemptId, expected.leaseId].every(value => z.uuid().safeParse(value).success)) throw new ArtifactError("access_denied", "Artifact execution authority is invalid.");
    const row = (await client.query("SELECT j.*,a.lease_id,a.worker_id,a.expires_at,w.version AS worker_version,w.protocol_version AS worker_protocol FROM automatecli.jobs j JOIN automatecli.job_attempts a ON a.id=j.current_attempt_id JOIN automatecli.dispatcher_workers w ON w.id=a.worker_id WHERE j.id=$1", [expected.jobId])).rows[0];
    if (!row || row.current_attempt_id !== expected.attemptId || row.lease_id !== expected.leaseId || row.worker_id !== expected.runnerId || Number(row.fencing_token) !== expected.fencingToken || row.cancellation_requested || !["leased", "running"].includes(row.queue_status)) throw new ArtifactError("access_denied", "Artifact execution authority is stale or cancelled.");
    const job = row.job_json as JobEnvelope;
    const live = (await client.query("SELECT automatecli.job_authority_current($1) AND automatecli.worker_authority_current($2) AND $3::timestamptz>clock_timestamp() AND $4::timestamptz>clock_timestamp() AS allowed", [row.id, row.worker_id, row.expires_at, row.deadline_at])).rows[0]?.allowed;
    if (!live || row.worker_version !== job.assignment.runnerVersion || row.worker_protocol !== job.protocolVersion || job.policy.sourceSharing !== "approved-source" || job.assignment.mode !== "local" || job.settings.modelRoute.provider !== "ollama" || job.budget.maxCostMicrounits !== 0 || job.secretReferences.length || job.inputArtifacts.length) throw new ArtifactError("access_denied", "A live approved-source local execution is required for artifact bytes.");
    if (access) {
      if (row.workspace_id !== access.workspaceId || row.worker_id !== access.deviceId || job.protocolVersion !== access.protocolVersion || !runnerMayReceive(job)) throw new ArtifactError("access_denied", "The upload is outside this runner's scope.");
      const authorized = await client.query("SELECT automatecli.authorize_runner_dispatch($1,$2,$3,$4) AS expires_at", [access.deviceId, access.workspaceId, access.credentialDigest, access.protocolVersion]);
      if (!authorized.rows[0]?.expires_at) throw new ArtifactError("access_denied", "The runner device is unavailable or revoked.");
    }
    return { row, job };
  }
  private expectedClaim(claim: DispatchClaim) { return { jobId: claim.jobId, attemptId: claim.attemptId, leaseId: claim.lease.id, runnerId: claim.lease.runnerId, fencingToken: claim.lease.fencingToken }; }
  private expectedTransfer(row: Transfer) { return { jobId: row.job_id, attemptId: row.attempt_id, leaseId: row.lease_id, runnerId: row.runner_id, fencingToken: Number(row.fencing_token) }; }
  private async transfer(client: PoolClient, value: string, direction: "upload" | "download", now = true): Promise<Transfer> {
    const key = credential(value), row = (await client.query<Transfer>("SELECT *,expires_at>clock_timestamp() AS grant_live FROM automatecli.artifact_transfers WHERE id=$1", [key.id])).rows[0];
    if (!row || row.direction !== direction || ["revoked", "cleaned"].includes(row.status) || !matches(row.token_sha256, key.hash) || (now && !row.grant_live)) throw new ArtifactError("grant_stale", "The artifact grant is expired, invalid or unavailable.");
    return row;
  }
  async issueUpload(claim: DispatchClaim, value: ArtifactUploadRequest): Promise<ArtifactGrant> {
    return this.issue(this.expectedClaim(claim), value, protocolDigest(claim.job));
  }
  issueRunnerUpload(expected: UploadAuthority, value: ArtifactUploadRequest, access: RunnerDispatchAccess): Promise<ArtifactGrant> {
    return this.issue(expected, value, undefined, access);
  }
  private async issue(expected: UploadAuthority, value: ArtifactUploadRequest, claimDigest?: string, access?: RunnerDispatchAccess): Promise<ArtifactGrant> {
    const parsed = runnerArtifactUploadRequest.safeParse(value); if (!parsed.success || parsed.data.bytes > this.provider.maxBytes) throw new ArtifactError("invalid_input", "The artifact request exceeds its supported schema or byte limit.");
    const request = parsed.data;
    return this.transaction(async client => {
      const { row, job } = await this.active(client, expected, access);
      if ((claimDigest !== undefined && claimDigest !== protocolDigest(job)) || request.bytes > job.settings.limits.maxArtifactBytes) throw new ArtifactError("access_denied", "Artifact request differs from its immutable execution limits.");
      const requestDigest = protocolDigest(request), existing = (await client.query<Transfer>("SELECT * FROM automatecli.artifact_transfers WHERE attempt_id=$1 AND idempotency_key=$2", [expected.attemptId, request.idempotencyKey])).rows[0];
      if (existing && existing.request_digest !== requestDigest) throw new ArtifactError("invalid_input", "Artifact idempotency identity was reused with different content.");
      if (existing && ["revoked", "cleaned"].includes(existing.status)) throw new ArtifactError("grant_stale", "This artifact issuance is terminally revoked; use a new request identity.");
      const id = existing?.id ?? randomUUID(), token = mint(id), expiresAt = new Date(Math.min(Date.now() + this.ttl * 1000, new Date(row.expires_at).getTime(), new Date(row.deadline_at).getTime())).toISOString();
      if (existing) {
        await client.query("UPDATE automatecli.artifact_transfers SET token_sha256=$2,expires_at=$3 WHERE id=$1", [id, token.hash, expiresAt]);
        await this.active(client, expected, access);
        return Object.freeze({ id, credential: token.token, artifactId: existing.artifact_id, expiresAt });
      }
      const used = (await client.query("SELECT count(*)::int AS files,coalesce(sum(bytes),0)::bigint AS bytes FROM automatecli.artifact_transfers WHERE attempt_id=$1 AND direction='upload' AND status<>'cleaned'", [expected.attemptId])).rows[0];
      if (used.files >= job.settings.limits.maxArtifacts || Number(used.bytes) + request.bytes > job.settings.limits.outputBytes) throw new ArtifactError("capacity_exceeded", "Immutable artifact count or output byte capacity is exhausted.");
      const reserved = await client.query("UPDATE automatecli.artifact_storage_budget SET reserved_bytes=reserved_bytes+$1,reserved_files=reserved_files+1 WHERE id=1 AND reserved_bytes+$1<=maximum_bytes AND reserved_files<maximum_files RETURNING id", [request.bytes]);
      if (!reserved.rowCount) throw new ArtifactError("capacity_exceeded", "The bounded private artifact store is full.");
      const artifactId = randomUUID(), key = `blob/${randomUUID()}`;
      await client.query("INSERT INTO automatecli.artifact_transfers(id,direction,tenant_id,workspace_id,project_id,run_id,job_id,attempt_id,artifact_id,runner_id,lease_id,fencing_token,token_sha256,object_key,sha256,bytes,role,media_type,idempotency_key,request_digest,expires_at) VALUES($1,'upload',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)", [id, row.tenant_id, row.workspace_id, row.project_id, row.run_id, row.id, expected.attemptId, artifactId, row.worker_id, row.lease_id, row.fencing_token, token.hash, key, request.sha256, request.bytes, request.role, request.mediaType, request.idempotencyKey, requestDigest, expiresAt]);
      await this.active(client, expected, access);
      return Object.freeze({ id, credential: token.token, artifactId, expiresAt });
    });
  }
  async upload(value: string, input: AsyncIterable<Uint8Array>, signal?: AbortSignal, runner?: { access: RunnerDispatchAccess; contentLength: number }): Promise<ArtifactDescriptor> {
    const access = runner?.access;
    const issued = await this.transaction(async client => {
      const row = await this.transfer(client, value, "upload");
      await this.active(client, this.expectedTransfer(row), access);
      if (runner && runner.contentLength !== Number(row.bytes)) throw new ArtifactError("invalid_input", "Content-Length differs from the issued byte count.");
      return row;
    });
    const controller = new AbortController(), abort = () => controller.abort(signal?.reason); signal?.addEventListener("abort", abort, { once: true }); if (signal?.aborted) abort();
    const timer = setTimeout(() => controller.abort(new ArtifactError("grant_stale", "Artifact transfer exceeded its grant deadline.")), Math.max(0, new Date(issued.expires_at).getTime() - Date.now()));
    let receipt: BlobReceipt;
    try { receipt = await this.provider.put(issued.object_key, input, { sha256: issued.sha256, bytes: Number(issued.bytes) }, controller.signal); }
    catch (error) { if (error instanceof ArtifactError) throw error; throw new ArtifactError(controller.signal.aborted ? "grant_stale" : "integrity_failed", "Artifact upload did not produce its exact issued bytes."); }
    finally { clearTimeout(timer); signal?.removeEventListener("abort", abort); }
    return this.transaction(async client => {
      signal?.throwIfAborted();
      const row = await this.transfer(client, value, "upload"); await this.active(client, this.expectedTransfer(row), access);
      if (receipt.objectKey !== row.object_key || receipt.sha256 !== row.sha256 || receipt.bytes !== Number(row.bytes)) throw new ArtifactError("integrity_failed", "Artifact provider confirmation does not match its grant.");
      const existing = (await client.query("SELECT * FROM automatecli.artifact_confirmations WHERE artifact_id=$1", [row.artifact_id])).rows[0];
      if (existing) { if (existing.transfer_id !== row.id || existing.object_key !== receipt.objectKey || existing.sha256 !== receipt.sha256 || Number(existing.bytes) !== receipt.bytes) throw new ArtifactError("integrity_failed", "Artifact confirmation identity changed."); await this.transfer(client, value, "upload"); return descriptor(row); }
      await client.query("INSERT INTO automatecli.artifacts(tenant_id,workspace_id,project_id,run_id,id,object_key,sha256,bytes,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'complete')", [row.tenant_id, row.workspace_id, row.project_id, row.run_id, row.artifact_id, row.object_key, row.sha256, row.bytes]);
      await client.query("INSERT INTO automatecli.artifact_confirmations(artifact_id,transfer_id,tenant_id,workspace_id,project_id,run_id,job_id,attempt_id,runner_id,lease_id,fencing_token,object_key,sha256,bytes,role,media_type) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)", [row.artifact_id, row.id, row.tenant_id, row.workspace_id, row.project_id, row.run_id, row.job_id, row.attempt_id, row.runner_id, row.lease_id, row.fencing_token, row.object_key, row.sha256, row.bytes, row.role, row.media_type]);
      await client.query("UPDATE automatecli.artifact_transfers SET status='complete' WHERE id=$1", [row.id]);
      await this.active(client, this.expectedTransfer(row), access);
      signal?.throwIfAborted();
      await this.transfer(client, value, "upload");
      return Object.freeze(descriptor(row));
    });
  }
  private async ownedConfirmation(client: PoolClient, tenantId: string, workspaceId: string, artifactId: string) {
    if (!z.uuid().safeParse(artifactId).success) throw new ArtifactError("invalid_input", "Invalid artifact identity.");
    const row = (await client.query("SELECT c.*,a.status FROM automatecli.artifact_confirmations c JOIN automatecli.artifacts a ON a.tenant_id=c.tenant_id AND a.workspace_id=c.workspace_id AND a.project_id=c.project_id AND a.run_id=c.run_id AND a.id=c.artifact_id WHERE c.tenant_id=$1 AND c.workspace_id=$2 AND c.artifact_id=$3 AND a.object_key=c.object_key AND a.sha256=c.sha256 AND a.bytes=c.bytes", [tenantId, workspaceId, artifactId])).rows[0];
    if (row?.status === "expired" || row?.status === "expiring") throw new ArtifactError("artifact_expired", "The artifact exceeded its hosted retention window.");
    if (row?.status !== "complete") throw new ArtifactError("not_found", "A confirmed artifact is unavailable in this workspace.");
    return row;
  }
  async exportConfirmed(principal: AuthPrincipal, workspaceId: string, artifacts: readonly ExportArtifact[], signal: AbortSignal): Promise<Uint8Array[]> {
    await this.assertServiceRole();
    const ids = artifacts.map(artifact => artifact.id);
    if (artifacts.length > 1000 || artifacts.reduce((sum, artifact) => sum + artifact.bytes, 0) > WORKSPACE_ARCHIVE_MAX_BYTES) {
      throw new ArtifactError("capacity_exceeded", "The workspace archive exceeds the artifact limit.");
    }
    const confirmations = () => runSensitiveTransaction(this.pool, principal, workspaceId, async (client, scope) => {
      signal.throwIfAborted();
      if (scope.role !== "owner") throw new ArtifactError("access_denied", "Workspace owner authority is required.");
      const { rows } = await client.query(`SELECT c.artifact_id,c.project_id,c.run_id,c.object_key,c.sha256,c.bytes
        FROM automatecli.artifact_confirmations c
        JOIN automatecli.artifacts a ON (a.tenant_id,a.workspace_id,a.project_id,a.run_id,a.id) =
          (c.tenant_id,c.workspace_id,c.project_id,c.run_id,c.artifact_id)
        WHERE c.tenant_id=$1 AND c.workspace_id=$2 AND c.artifact_id=ANY($3::uuid[])
          AND a.status='complete' AND a.object_key=c.object_key AND a.sha256=c.sha256 AND a.bytes=c.bytes`, [scope.tenantId, scope.workspaceId, ids]);
      const byId = new Map(rows.map(row => [row.artifact_id, row]));
      return artifacts.map(artifact => {
        const row = byId.get(artifact.id);
        if (!row || artifact.tenantId !== scope.tenantId || artifact.workspaceId !== scope.workspaceId ||
          artifact.projectId !== row.project_id || artifact.runId !== row.run_id || artifact.sha256 !== row.sha256 || artifact.bytes !== Number(row.bytes)) {
          throw new ArtifactError("integrity_failed", "An exported artifact no longer has a matching confirmation.");
        }
        return { objectKey: String(row.object_key), sha256: artifact.sha256, bytes: artifact.bytes } satisfies BlobReceipt;
      });
    });
    const receipts = await confirmations();
    const files: Uint8Array[] = [];
    for (const receipt of receipts) {
      signal.throwIfAborted();
      let bytes: Uint8Array;
      try { bytes = await this.provider.read(receipt, signal); }
      catch { throw new ArtifactError("storage_unavailable", "The confirmed artifact bytes are missing or corrupt."); }
      if (bytes.byteLength !== receipt.bytes || createHash("sha256").update(bytes).digest("hex") !== receipt.sha256) {
        throw new ArtifactError("integrity_failed", "An exported file differs from its confirmation.");
      }
      files.push(bytes);
    }
    const current = await confirmations();
    if (current.some((receipt, index) => receipt.objectKey !== receipts[index].objectKey)) {
      throw new ArtifactError("integrity_failed", "An artifact's storage identity changed during export.");
    }
    return files;
  }
  async issueDownload(principal: AuthPrincipal, workspaceId: string, artifactId: string): Promise<ArtifactGrant> {
    await this.assertServiceRole();
    return runSensitiveTransaction(this.pool, principal, workspaceId, async (client, scope, check) => {
      check(); const row = await this.ownedConfirmation(client, scope.tenantId, scope.workspaceId, artifactId), id = randomUUID(), token = mint(id), expiresAt = new Date(Date.now() + this.ttl * 1000).toISOString();
      await client.query("SELECT id FROM automatecli.artifact_storage_budget WHERE id=1 FOR UPDATE");
      await client.query("DELETE FROM automatecli.artifact_transfers WHERE direction='download' AND expires_at<=clock_timestamp()");
      const grants = (await client.query("SELECT count(*)::int AS total,count(*) FILTER(WHERE actor_id=$1)::int AS actor FROM automatecli.artifact_transfers WHERE direction='download'", [scope.accountId])).rows[0];
      if (grants.total >= 1024 || grants.actor >= 32) throw new ArtifactError("capacity_exceeded", "Short-lived download grant capacity is exhausted.");
      await client.query("INSERT INTO automatecli.artifact_transfers(id,direction,tenant_id,workspace_id,project_id,run_id,job_id,attempt_id,artifact_id,runner_id,lease_id,fencing_token,actor_id,token_sha256,object_key,sha256,bytes,role,media_type,request_digest,expires_at) VALUES($1,'download',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)", [id, row.tenant_id, row.workspace_id, row.project_id, row.run_id, row.job_id, row.attempt_id, artifactId, row.runner_id, row.lease_id, row.fencing_token, scope.accountId, token.hash, row.object_key, row.sha256, row.bytes, row.role, row.media_type, protocolDigest({ artifactId, actor: scope.accountId }), expiresAt]);
      return Object.freeze({ id, credential: token.token, artifactId, expiresAt });
    });
  }
  async download(principal: AuthPrincipal, workspaceId: string, artifactId: string, value: string, signal?: AbortSignal): Promise<Uint8Array> {
    await this.assertServiceRole();
    const get = async (client: PoolClient, scope: { tenantId: string; workspaceId: string; accountId: string }) => {
      const row = await this.transfer(client, value, "download");
      if (row.status !== "issued" || row.tenant_id !== scope.tenantId || row.workspace_id !== scope.workspaceId || row.actor_id !== scope.accountId || row.artifact_id !== artifactId) throw new ArtifactError("grant_stale", "Download grant does not match the current account, workspace and artifact, or was already consumed.");
      await this.ownedConfirmation(client, scope.tenantId, scope.workspaceId, artifactId); return row;
    };
    const row = await runSensitiveTransaction(this.pool, principal, workspaceId, (client, scope, check) => { check(); return get(client, scope); });
    let bytes: Uint8Array;
    try { bytes = await this.provider.read({ objectKey: row.object_key, sha256: row.sha256, bytes: Number(row.bytes) }, signal); }
    catch { throw new ArtifactError("storage_unavailable", "The confirmed artifact bytes are missing or corrupt."); }
    await this.assertServiceRole();
    await runSensitiveTransaction(this.pool, principal, workspaceId, async (client, scope, check) => { check(); await get(client, scope); const consumed = await client.query("UPDATE automatecli.artifact_transfers SET status='consumed' WHERE id=$1 AND status='issued' AND expires_at>clock_timestamp()", [row.id]); if (consumed.rowCount !== 1) throw new ArtifactError("grant_stale", "The one-use artifact grant was consumed or expired concurrently."); });
    return bytes;
  }
  async resolveCompleted(claim: DispatchClaim): Promise<readonly AuthorizedArtifact[]> {
    await this.assertServiceRole();
    // No settings/row lock here: dispatcher may already hold those locks on its
    // own connection. Confirmations are immutable, and bytes are verified anew.
    const rows = (await this.pool.query("SELECT c.* FROM automatecli.artifact_confirmations c JOIN automatecli.artifacts a ON a.tenant_id=c.tenant_id AND a.workspace_id=c.workspace_id AND a.project_id=c.project_id AND a.run_id=c.run_id AND a.id=c.artifact_id JOIN automatecli.jobs j ON j.id=c.job_id WHERE c.job_id=$1 AND c.attempt_id=$2 AND c.runner_id=$3 AND c.lease_id=$4 AND c.fencing_token=$5 AND j.current_attempt_id=c.attempt_id AND j.fencing_token=c.fencing_token AND a.status='complete' AND a.object_key=c.object_key AND a.sha256=c.sha256 AND a.bytes=c.bytes ORDER BY c.artifact_id LIMIT 65", [claim.jobId, claim.attemptId, claim.lease.runnerId, claim.lease.id, claim.lease.fencingToken])).rows;
    if (rows.length > 64) throw new ArtifactError("integrity_failed", "Artifact confirmation count exceeds the protocol limit.");
    const results: AuthorizedArtifact[] = [];
    for (const row of rows) {
      const item = descriptor(row); try { await this.provider.read(item); } catch { throw new ArtifactError("storage_unavailable", "Candidate evidence references missing or corrupt artifact bytes."); }
      results.push(Object.freeze({ descriptor: item, scope: { tenantId: row.tenant_id, workspaceId: row.workspace_id, projectId: row.project_id, runId: row.run_id, attemptId: row.attempt_id }, status: "complete", origin: "runner", confirmedAt: iso(row.confirmed_at), runnerId: row.runner_id, leaseId: row.lease_id, fencingToken: Number(row.fencing_token) }));
    }
    return Object.freeze(results);
  }
  /** Internal operator/owned-upload recovery. Producer stop is required before
   * removing an orphan: expiry alone does not prove another process stopped. */
  async reconcileExpiredUpload(id: string, input: { confirmedStopped: boolean }): Promise<void> {
    if (!z.uuid().safeParse(id).success || input.confirmedStopped !== true || !this.provider.remove) throw new ArtifactError("access_denied", "Orphan reconciliation requires a supported provider and independent producer-stop confirmation.");
    const row = await this.transaction(async client => {
      const found = (await client.query<Transfer>("SELECT *,expires_at<=clock_timestamp() AS expired FROM automatecli.artifact_transfers WHERE id=$1", [id])).rows[0];
      if (!found || found.direction !== "upload" || (!found.expired && found.status !== "cleaned") || found.status === "complete" || (await client.query("SELECT 1 FROM automatecli.artifact_confirmations WHERE transfer_id=$1", [id])).rowCount) throw new ArtifactError("access_denied", "Only expired, unconfirmed upload orphans can be reconciled.");
      if (found.status !== "cleaned") await client.query("UPDATE automatecli.artifact_transfers SET status='revoked' WHERE id=$1", [id]); return found;
    });
    if (row.status === "cleaned") return;
    try { await this.provider.remove!(row.object_key); } catch { throw new ArtifactError("storage_unavailable", "Orphan removal failed; its storage reservation remains held."); }
    await this.transaction(async client => {
      const current = (await client.query<Transfer>("SELECT * FROM automatecli.artifact_transfers WHERE id=$1", [id])).rows[0];
      if (current.status === "cleaned") return;
      if (current.status !== "revoked" || (await client.query("SELECT 1 FROM automatecli.artifact_confirmations WHERE transfer_id=$1", [id])).rowCount) throw new ArtifactError("access_denied", "The orphan changed during storage reconciliation.");
      await client.query("UPDATE automatecli.artifact_storage_budget SET reserved_bytes=reserved_bytes-$1,reserved_files=reserved_files-1 WHERE id=1", [current.bytes]);
      await client.query("UPDATE automatecli.artifact_transfers SET status='cleaned' WHERE id=$1", [id]);
    });
  }
}
