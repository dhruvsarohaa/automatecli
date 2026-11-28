import type { IncomingMessage, ServerResponse } from "node:http";
import type { Pool } from "pg";
import { z } from "zod";
import { digestRunnerSecret, localRunnerTaskReference, redeemRunnerPairing, runnerArtifactUploadRequest, runnerControlEvent, runnerDeviceRequest,
  runnerDeviceStatus, runnerLeaseIdentity, runnerPairingIdentity, runnerPullRequest, runnerResultEvent, RUNNER_ARTIFACT_GRANT_HEADER, RUNNER_ARTIFACT_MAX_BYTES,
  RUNNER_OUTCOME_HEADER, RUNNER_PROTOCOL_VERSION, RUNNER_WORKSPACE_HEADER } from "../protocol/runner";
import { PROTOCOL_LIMITS, ProtocolError, runEventSchema } from "../protocol";
import { DispatcherError, PostgresDispatcher, type DispatchClaim } from "../dispatch";
import { readJson, RequestError } from "./http-input";
import { assertSensitiveRole } from "./sensitive-transaction";
import { ArtifactError, type ArtifactCoordinator } from "./artifacts/coordinator";

const route = /^\/runner\/v1\/(pairings|devices)\/([^/]+)\/(inspect|redeem|status|heartbeat)$/;
const leaseRoute = /^\/runner\/v1\/devices\/([^/]+)\/leases\/(pull|renew|events|results)$/;
const renewal = runnerDeviceRequest.extend({ lease: runnerLeaseIdentity });
const eventRequest = renewal.extend({ event: runnerControlEvent });
const resultRequest = renewal.extend({ event: runnerResultEvent });
const artifactRoute = /^\/runner\/v1\/devices\/([^/]+)\/leases\/artifacts\/(grants|body)$/;
const artifactGrantRequest = renewal.extend({ artifact: runnerArtifactUploadRequest });

export class RunnerApi {
  private constructor(private readonly pool: Pool, private readonly origin: string, private readonly dispatcher?: PostgresDispatcher, private readonly artifacts?: ArtifactCoordinator) {}

  static async connect(pool: Pool, originValue: string, dispatcher?: PostgresDispatcher, artifacts?: ArtifactCoordinator) {
    const origin = new URL(originValue);
    if (origin.protocol !== "https:" || origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash) {
      throw new Error("Runner enrollment requires an HTTPS service origin.");
    }
    await assertSensitiveRole(pool, "automatecli_runner", ["runner_devices"]);
    const privileges = await pool.query(`SELECT has_any_column_privilege(current_user,'automatecli.runner_devices','SELECT') OR
      has_any_column_privilege(current_user,'automatecli.runner_devices','INSERT') OR has_any_column_privilege(current_user,'automatecli.runner_devices','UPDATE') OR
      has_table_privilege(current_user,'automatecli.runner_devices','DELETE,TRUNCATE,TRIGGER') AS unsafe`);
    if (privileges.rows[0]?.unsafe !== false) throw new Error("Runner DB login has direct access to private state.");
    if (dispatcher) await dispatcher.assertWorkerRole();
    if (artifacts && !dispatcher) throw new Error("Runner artifact transfer requires dispatch.");
    if (artifacts) await artifacts.assertServiceRole();
    return new RunnerApi(pool, origin.origin, dispatcher, artifacts);
  }

  async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const reply = (status: number, value: unknown) => {
      if (res.destroyed) return;
      res.writeHead(status, { "cache-control": "no-store", "content-type": "application/json; charset=utf-8", "x-content-type-options": "nosniff" });
      res.end(JSON.stringify(value));
    };
    try {
      if (req.headers.origin && req.headers.origin !== this.origin) throw new RequestError(403, "origin_denied");
      const artifact = artifactRoute.exec(req.url ?? "");
      if (artifact && this.artifacts) {
        const result = await this.transferArtifact(this.artifacts, req, res, z.uuid().parse(artifact[1]), artifact[2]);
        reply(200, result);
        return;
      }
      const leases = leaseRoute.exec(req.url ?? "");
      if (req.method === "POST" && leases && this.dispatcher) {
        if (leases[2] === "results" && !this.artifacts) throw new RequestError(404, "route_not_found");
        const limit = leases[2] === "results" ? PROTOCOL_LIMITS.eventBytes + 2_048 : 2_048;
        const result = await this.dispatch(this.dispatcher, z.uuid().parse(leases[1]), leases[2], bearerFrom(req), await readJson(req, limit));
        if (leases[2] === "pull") res.setHeader(RUNNER_OUTCOME_HEADER, "1");
        reply(200, result);
        return;
      }
      const match = route.exec(req.url ?? "");
      if (req.method !== "POST" || !match || (match[1] === "pairings") !== ["inspect", "redeem"].includes(match[3])) throw new RequestError(404, "route_not_found");
      const deviceId = z.uuid().parse(match[2]);
      const proof = digestRunnerSecret(match[1] === "pairings" ? "pairing" : "device", bearerFrom(req));
      const body = await readJson(req, 1_024);

      if (match[3] === "inspect") {
        z.strictObject({}).parse(body);
        const result = await this.pool.query("SELECT * FROM automatecli.inspect_runner_pairing($1,$2)", [deviceId, proof]);
        const row = result.rows[0];
        if (!row) throw new RequestError(401, "pairing_unavailable");
        reply(200, runnerPairingIdentity.parse({ workspaceId: row.workspace_id, deviceId, workspaceName: row.workspace_name, expiresAt: row.pairing_expires_at.toISOString() }));
        return;
      }

      if (match[3] === "redeem") {
        const input = redeemRunnerPairing.parse(body);
        checkProtocol(input.protocolVersion);
        const result = await this.pool.query("SELECT automatecli.consume_runner_pairing($1,$2,$3,$4,$5) AS accepted",
          [deviceId, input.workspaceId, proof, digestRunnerSecret("device", input.credential), input.protocolVersion]);
        if (!result.rows[0]?.accepted) throw new RequestError(401, "pairing_unavailable");
        reply(201, { workspaceId: input.workspaceId, deviceId });
        return;
      }

      const input = runnerDeviceRequest.parse(body);
      checkProtocol(input.protocolVersion);
      const result = await this.pool.query("SELECT * FROM automatecli.runner_device_status($1,$2,$3,$4,$5)",
        [deviceId, input.workspaceId, proof, input.protocolVersion, match[3] === "heartbeat"]);
      const row = result.rows[0];
      if (!row) throw new RequestError(401, "runner_unauthenticated");
      reply(200, runnerDeviceStatus.parse({ deviceId: row.id, workspaceId: row.workspace_id, label: row.label, protocolVersion: row.protocol_version,
        expiresAt: row.credential_expires_at.toISOString(), lastSeenAt: row.last_seen_at.toISOString() }));
    } catch (error) {
      req.resume();
      if (error instanceof RequestError) reply(error.status, { error: error.code });
      else if (error instanceof z.ZodError) reply(400, { error: "invalid_input" });
      else if (error instanceof DispatcherError) {
        const status = { invalid_input: 400, worker_denied: 401, lease_stale: 409, cancel_requested: 409, reconciliation_invalid: 409, job_not_found: 404, persistence_unavailable: 503 };
        reply(status[error.code], { error: error.code });
      }
      else if (error instanceof ProtocolError) reply(409, { error: error.code });
      else if (error instanceof ArtifactError) {
        const status = { invalid_input: 400, access_denied: 403, not_found: 404, artifact_expired: 410, grant_stale: 409, integrity_failed: 422, capacity_exceeded: 429, storage_unavailable: 503, persistence_unavailable: 503 };
        reply(status[error.code], { error: error.code });
      }
      else reply(503, { error: "runner_service_unavailable" });
    }
  }

  private async transferArtifact(coordinator: ArtifactCoordinator, req: IncomingMessage, res: ServerResponse, deviceId: string, action: string) {
    const credentialDigest = digestRunnerSecret("device", bearerFrom(req));
    if (action === "grants" && req.method === "POST") {
      const input = artifactGrantRequest.parse(await readJson(req, 2_048));
      checkProtocol(input.protocolVersion);
      const { jobId, attemptId, leaseId, fence } = input.lease;
      return coordinator.issueRunnerUpload({ jobId, attemptId, leaseId, runnerId: deviceId, fencingToken: fence }, input.artifact,
        { deviceId, workspaceId: input.workspaceId, protocolVersion: input.protocolVersion, credentialDigest });
    }
    if (action !== "body" || req.method !== "PUT") throw new RequestError(404, "route_not_found");
    if (singleHeader(req, "content-type") !== "application/octet-stream") throw new RequestError(415, "artifact_bytes_required");
    if (req.headers["content-encoding"] && singleHeader(req, "content-encoding") !== "identity") throw new RequestError(415, "encoding_not_supported");
    const length = singleHeader(req, "content-length");
    if (length === undefined) throw new RequestError(411, "content_length_required");
    const contentLength = Number(length);
    if (!Number.isSafeInteger(contentLength) || contentLength < 0 || contentLength > RUNNER_ARTIFACT_MAX_BYTES) throw new RequestError(413, "request_too_large");
    const workspaceId = z.uuid().parse(singleHeader(req, RUNNER_WORKSPACE_HEADER));
    const grant = singleHeader(req, RUNNER_ARTIFACT_GRANT_HEADER);
    if (!grant) throw new RequestError(401, "artifact_grant_required");
    const disconnect = new AbortController();
    const abort = () => disconnect.abort();
    res.once("close", abort);
    try {
      const access = { deviceId, workspaceId, protocolVersion: RUNNER_PROTOCOL_VERSION, credentialDigest };
      return await coordinator.upload(grant, req.iterator({ destroyOnReturn: false }), AbortSignal.any([disconnect.signal, AbortSignal.timeout(15_000)]), { access, contentLength });
    } finally { res.off("close", abort); }
  }

  private async dispatch(dispatcher: PostgresDispatcher, deviceId: string, action: string, credential: string, body: unknown) {
    const credentialDigest = digestRunnerSecret("device", credential);
    if (action === "pull") {
      const input = runnerPullRequest.parse(body);
      checkProtocol(input.protocolVersion);
      if (input.approvedTasksOnly && !this.artifacts) throw new RequestError(409, "runner_artifacts_unavailable");
      const sharing = input.approvedTasksOnly ? "approved-source" : input.localTasksOnly ? "metadata-only" : undefined;
      const supports = sharing ? (job: DispatchClaim["job"]) => job.policy.sourceSharing === sharing && job.task.kind === "change" && localRunnerTaskReference.safeParse(job.task.text).success : undefined;
      const result = await dispatcher.claim(deviceId, supports, { workspaceId: input.workspaceId, protocolVersion: input.protocolVersion, credentialDigest, deviceId });
      return { delivery: result && { ...projectLease(result), job: result.job } };
    }
    const report = action === "events" ? eventRequest.parse(body) : action === "results" ? resultRequest.parse(body) : undefined;
    const input = report ?? renewal.parse(body);
    checkProtocol(input.protocolVersion);
    const { jobId, attemptId, leaseId, fence } = input.lease;
    const claim = { jobId, attemptId, lease: { id: leaseId, runnerId: deviceId, fencingToken: fence } };
    const access = { workspaceId: input.workspaceId, protocolVersion: input.protocolVersion, credentialDigest, deviceId };
    if (!report) return projectLease(await dispatcher.heartbeat(claim, access));
    const event = runEventSchema.parse({ ...report.event, protocolVersion: input.protocolVersion, runnerId: deviceId, leaseId, fencingToken: fence,
      ...(report.event.type === "progress" ? { message: "" } : {}) });
    const result = await dispatcher.appendEvent(claim, event, access);
    return { duplicate: result.duplicate, lastSequence: result.state.lastSequence, eventCursor: result.eventCursor };
  }
}

function projectLease(result: DispatchClaim & { eventCursor: number }) {
  return { jobId: result.jobId, attemptId: result.attemptId, lease: result.lease, heartbeatSeconds: result.heartbeatSeconds,
    lastSequence: result.state.lastSequence, eventCursor: result.eventCursor };
}

function bearerFrom(req: IncomingMessage) {
  const header = singleHeader(req, "authorization");
  const bearer = header && /^Bearer ([a-f0-9]{64})$/.exec(header);
  if (!bearer) throw new RequestError(401, "runner_unauthenticated");
  return bearer[1];
}

function singleHeader(req: IncomingMessage, name: string) {
  const headers = req.headersDistinct[name];
  return headers?.length === 1 ? headers[0] : undefined;
}

function checkProtocol(version: number) {
  if (version !== RUNNER_PROTOCOL_VERSION) throw new RequestError(409, "runner_protocol_incompatible");
}
