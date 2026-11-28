import { setTimeout as delay } from "node:timers/promises";
import { createHash } from "node:crypto";
import { z } from "zod";
import { RUNNER_ARTIFACT_GRANT_HEADER, RUNNER_OUTCOME_HEADER, RUNNER_PROTOCOL_VERSION, RUNNER_WORKSPACE_HEADER, localRunnerTaskReference,
  runnerArtifactGrant, runnerArtifactUploadRequest, runnerBinding, runnerControlEvent, runnerDeviceStatus, runnerEventReceipt, runnerLeaseIdentity,
  runnerLeaseReceipt, runnerMayReceive, runnerPairingCode, runnerPairingIdentity, runnerPullResponse, runnerResultEvent, runnerSecret, type RunnerArtifactGrant,
  type RunnerArtifactUploadRequest, type RunnerBinding, type RunnerControlEvent, type RunnerLeaseIdentity, type RunnerResultEvent } from "../server/protocol/runner";
import { artifactDescriptorSchema, PROTOCOL_LIMITS } from "../server/protocol/schemas";
import { publicationFeedback } from "../server/protocol/publication-feedback";

const recognizedError = z.object({ error: z.enum(["runner_protocol_incompatible", "cancel_requested", "lease_stale", "lease-expired", "sequence-gap", "duplicate-conflict"]) });
type RunnerFailure = z.infer<typeof recognizedError>["error"];

export class RunnerRequestError extends Error {
  constructor(readonly status: number, readonly reason?: RunnerFailure) {
    super(status === 401 || status === 403 ? "Runner credentials or workspace authority were refused."
      : reason === "runner_protocol_incompatible" ? "Runner protocol version is incompatible with this service."
        : reason === "cancel_requested" ? "The service cancelled this runner lease."
          : reason === "lease_stale" || reason === "lease-expired" ? "The runner lease is no longer current."
        : status === 0 || status >= 500 ? "Unable to reach the runner service over HTTPS."
          : `The runner service refused the request (HTTP ${status}).`);
  }
  get retryable() { return this.status === 0 || this.status === 408 || this.status === 429 || this.status >= 500; }
}

function normalizeOrigin(value: string) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Provide the HTTPS service origin without credentials or a path.");
  }
  return url.origin;
}

export function parsePairingCode(value: string) {
  const [id, secret] = runnerPairingCode.parse(value).split(".");
  return { deviceId: z.uuid().parse(id), secret: runnerSecret.parse(secret) };
}

async function readResponse(response: Response, maximum = 8_192) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Runner response has no body.");
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maximum) throw new Error("Runner response exceeds its size limit.");
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))) as unknown;
  } finally { await reader.cancel().catch(() => {}); }
}

const issuedPairing = runnerBinding.extend({ pairingCode: runnerPairingCode, expiresAt: z.iso.datetime() });
const revoked = z.strictObject({ revoked: z.literal(true) });
const draft = z.object({ id: z.uuid(), projectId: z.uuid(), task: localRunnerTaskReference, revision: z.number().int().min(0) });
const submission = z.object({ duplicate: z.boolean(), job: z.object({ id: z.uuid(), workspaceId: z.uuid(), runId: z.uuid(), queueStatus: z.string() }) });

export class RunnerClient {
  readonly origin: string;
  constructor(origin: string, private readonly send: typeof fetch = fetch) { this.origin = normalizeOrigin(origin); }

  private async request<T>(pathname: string, credential: string, body: object | undefined, schema: z.ZodType<T>, signal?: AbortSignal,
    options: { maximum?: number; captureHeaders?: (headers: Headers) => void; upload?: { body: ArrayBuffer; headers: Record<string, string> } } = {}) {
    if (!/^[A-Za-z0-9._~+/-]{1,4096}={0,2}$/.test(credential)) throw new Error("The supplied credential has an invalid format.");
    const deadline = AbortSignal.timeout(12_000);
    let response: Response;
    try {
      const upload = options.upload;
      response = await this.send(`${this.origin}${pathname}`, { method: upload ? "PUT" : body ? "POST" : "GET", redirect: "error", cache: "no-store",
        headers: { authorization: `Bearer ${credential}`, "content-type": upload ? "application/octet-stream" : "application/json", ...upload?.headers },
        body: upload?.body ?? (body && JSON.stringify(body)),
        signal: signal ? AbortSignal.any([signal, deadline]) : deadline });
    } catch {
      signal?.throwIfAborted();
      throw new RunnerRequestError(0);
    }
    if (!response.ok) {
      const reason = recognizedError.safeParse(await readResponse(response).catch(() => undefined)).data?.error;
      throw new RunnerRequestError(response.status, reason);
    }
    try {
      const value = schema.parse(await readResponse(response, options.maximum));
      options.captureHeaders?.(response.headers);
      return value;
    }
    catch { signal?.throwIfAborted(); throw new RunnerRequestError(502); }
  }

  async inspect(codeValue: string) {
    const code = parsePairingCode(codeValue);
    const result = await this.request(`/runner/v1/pairings/${code.deviceId}/inspect`, code.secret, {}, runnerPairingIdentity);
    if (result.deviceId !== code.deviceId) throw new Error("Pairing identity changed.");
    return result;
  }

  async redeem(codeValue: string, bindingValue: RunnerBinding, credential: string) {
    const code = parsePairingCode(codeValue), binding = runnerBinding.parse(bindingValue);
    if (code.deviceId !== binding.deviceId) throw new Error("Pairing identity changed.");
    const result = await this.request(`/runner/v1/pairings/${code.deviceId}/redeem`, code.secret,
      { workspaceId: binding.workspaceId, protocolVersion: RUNNER_PROTOCOL_VERSION, credential: runnerSecret.parse(credential) }, runnerBinding);
    if (result.workspaceId !== binding.workspaceId || result.deviceId !== binding.deviceId) throw new Error("Pairing identity changed.");
  }

  async presence(bindingValue: RunnerBinding, credential: string, mode: "status" | "heartbeat", signal?: AbortSignal) {
    const binding = runnerBinding.parse(bindingValue);
    const result = await this.request(`/runner/v1/devices/${binding.deviceId}/${mode}`, runnerSecret.parse(credential),
      { workspaceId: binding.workspaceId, protocolVersion: RUNNER_PROTOCOL_VERSION }, runnerDeviceStatus, signal);
    if (result.workspaceId !== binding.workspaceId || result.deviceId !== binding.deviceId) throw new Error("Runner identity changed.");
    return result;
  }

  async issue(workspaceValue: string, label: string, ownerCredential: string) {
    const workspaceId = z.uuid().parse(workspaceValue);
    const result = await this.request(`/hosted/v1/workspaces/${workspaceId}/runner-pairings`, ownerCredential, { label }, issuedPairing);
    if (result.workspaceId !== workspaceId || parsePairingCode(result.pairingCode).deviceId !== result.deviceId) throw new Error("Pairing identity changed.");
    return result;
  }

  async revoke(bindingValue: RunnerBinding, ownerCredential: string) {
    const binding = runnerBinding.parse(bindingValue);
    return this.request(`/hosted/v1/workspaces/${binding.workspaceId}/runner-devices/${binding.deviceId}/revoke`, ownerCredential, {}, revoked);
  }

  async feedback(bindingValue: RunnerBinding, actor: string, publicationValue: string) {
    const binding = runnerBinding.parse(bindingValue), publicationId = z.uuid().parse(publicationValue);
    const result = await this.request(`/hosted/v1/workspaces/${binding.workspaceId}/publications/${publicationId}/feedback`, actor, {}, publicationFeedback,
      undefined, { maximum: 65_536 });
    if (result.workspaceId !== binding.workspaceId || result.publicationId !== publicationId) throw new Error("The feedback belongs to another publication or workspace.");
    return result;
  }

  async registerStagedDraft(bindingValue: RunnerBinding, actor: string, runId: string, projectId: string, reference: string) {
    const binding = runnerBinding.parse(bindingValue);
    const base = `/hosted/v1/workspaces/${binding.workspaceId}`;
    const draftInput = { id: z.uuid().parse(runId), projectId: z.uuid().parse(projectId), task: localRunnerTaskReference.parse(reference) };
    const run = await this.request(`${base}/runs`, actor, draftInput, draft).catch(error => {
      if (!(error instanceof RunnerRequestError) || error.status !== 409) throw error;
      return this.request(`${base}/runs/${draftInput.id}`, actor, undefined, draft);
    });
    if (run.id !== runId || run.projectId !== projectId || run.task !== reference) throw new Error("The staged task reference differs from hosted metadata.");
    return run;
  }

  async submitLocalTask(bindingValue: RunnerBinding, actor: string, runId: string, projectId: string, reference: string, deadlineSeconds: number) {
    const binding = runnerBinding.parse(bindingValue);
    const base = `/hosted/v1/workspaces/${binding.workspaceId}`;
    const run = await this.registerStagedDraft(binding, actor, runId, projectId, reference);
    const submitted = await this.request(`${base}/jobs`, actor, { runId, expectedRunRevision: run.revision, idempotencyKey: runId,
      executionMode: "local", deadlineSeconds }, submission);
    if (submitted.job.workspaceId !== binding.workspaceId || submitted.job.runId !== runId) throw new Error("The queued task belongs to another binding.");
    return submitted;
  }

  async pullLease(bindingValue: RunnerBinding, credential: string, signal?: AbortSignal, selection?: true | "approved-source") {
    const binding = runnerBinding.parse(bindingValue);
    let reportsOutcomes = false;
    const sharing = selection === true ? "metadata-only" : selection;
    const { delivery } = await this.request(`/runner/v1/devices/${binding.deviceId}/leases/pull`, runnerSecret.parse(credential),
      { workspaceId: binding.workspaceId, protocolVersion: RUNNER_PROTOCOL_VERSION, ...(sharing === "metadata-only" ? { localTasksOnly: true } : {}),
        ...(sharing === "approved-source" ? { approvedTasksOnly: true } : {}) }, runnerPullResponse, signal,
      { maximum: PROTOCOL_LIMITS.eventBytes + 4_096, captureHeaders: headers => { reportsOutcomes = headers.get(RUNNER_OUTCOME_HEADER) === "1"; } });
    if (delivery && (delivery.lease.runnerId !== binding.deviceId || delivery.job.assignment.runnerId !== binding.deviceId ||
      delivery.job.scope.workspaceId !== binding.workspaceId || delivery.job.scope.attemptId !== delivery.attemptId || !runnerMayReceive(delivery.job) ||
      sharing && (delivery.job.policy.sourceSharing !== sharing || delivery.job.task.kind !== "change" || !localRunnerTaskReference.safeParse(delivery.job.task.text).success))) {
      throw new Error("The runner lease differs from the confirmed binding.");
    }
    return delivery && { ...delivery, ...(reportsOutcomes ? { reportsOutcomes: true as const } : {}) };
  }

  async renewLease(bindingValue: RunnerBinding, credential: string, leaseValue: RunnerLeaseIdentity, signal?: AbortSignal) {
    const binding = runnerBinding.parse(bindingValue), lease = runnerLeaseIdentity.parse(leaseValue);
    const receipt = await this.request(`/runner/v1/devices/${binding.deviceId}/leases/renew`, runnerSecret.parse(credential),
      { workspaceId: binding.workspaceId, protocolVersion: RUNNER_PROTOCOL_VERSION, lease }, runnerLeaseReceipt, signal);
    if (receipt.jobId !== lease.jobId || receipt.attemptId !== lease.attemptId || receipt.lease.id !== lease.leaseId ||
      receipt.lease.fencingToken !== lease.fence || receipt.lease.runnerId !== binding.deviceId) throw new Error("The runner lease identity changed.");
    return receipt;
  }

  async reportLeaseEvent(bindingValue: RunnerBinding, credential: string, lease: RunnerLeaseIdentity, event: RunnerControlEvent, signal?: AbortSignal) {
    const binding = runnerBinding.parse(bindingValue);
    return this.request(`/runner/v1/devices/${binding.deviceId}/leases/events`, runnerSecret.parse(credential),
      { workspaceId: binding.workspaceId, protocolVersion: RUNNER_PROTOCOL_VERSION, lease: runnerLeaseIdentity.parse(lease), event: runnerControlEvent.parse(event) }, runnerEventReceipt, signal);
  }

  reportLeaseResult(bindingValue: RunnerBinding, credential: string, lease: RunnerLeaseIdentity, event: RunnerResultEvent, signal?: AbortSignal) {
    const binding = runnerBinding.parse(bindingValue);
    return this.request(`/runner/v1/devices/${binding.deviceId}/leases/results`, runnerSecret.parse(credential),
      { workspaceId: binding.workspaceId, protocolVersion: RUNNER_PROTOCOL_VERSION, lease: runnerLeaseIdentity.parse(lease), event: runnerResultEvent.parse(event) }, runnerEventReceipt, signal);
  }

  issueArtifactUpload(bindingValue: RunnerBinding, credential: string, lease: RunnerLeaseIdentity, artifact: RunnerArtifactUploadRequest, signal?: AbortSignal) {
    const binding = runnerBinding.parse(bindingValue);
    return this.request(`/runner/v1/devices/${binding.deviceId}/leases/artifacts/grants`, runnerSecret.parse(credential),
      { workspaceId: binding.workspaceId, protocolVersion: RUNNER_PROTOCOL_VERSION, lease: runnerLeaseIdentity.parse(lease), artifact: runnerArtifactUploadRequest.parse(artifact) }, runnerArtifactGrant, signal);
  }

  async uploadArtifact(bindingValue: RunnerBinding, credential: string, grantValue: RunnerArtifactGrant, artifactValue: RunnerArtifactUploadRequest, content: Uint8Array, signal?: AbortSignal) {
    const binding = runnerBinding.parse(bindingValue), grant = runnerArtifactGrant.parse(grantValue), artifact = runnerArtifactUploadRequest.parse(artifactValue);
    if (content.byteLength !== artifact.bytes) throw new Error("The local artifact differs from the upload request.");
    const bytes = Uint8Array.from(content);
    if (createHash("sha256").update(bytes).digest("hex") !== artifact.sha256) throw new Error("The local artifact differs from the upload request.");
    const result = await this.request(`/runner/v1/devices/${binding.deviceId}/leases/artifacts/body`, runnerSecret.parse(credential), undefined, artifactDescriptorSchema, signal,
      { upload: { body: bytes.buffer, headers: { [RUNNER_WORKSPACE_HEADER]: binding.workspaceId, [RUNNER_ARTIFACT_GRANT_HEADER]: grant.credential, "content-length": String(bytes.byteLength) } } });
    if (result.id !== grant.artifactId || result.sha256 !== artifact.sha256 || result.bytes !== artifact.bytes || result.role !== artifact.role || result.mediaType !== artifact.mediaType) {
      throw new Error("The service returned a different artifact descriptor.");
    }
    return result;
  }
}

type PresenceState = "connected" | "disconnected";
export async function maintainRunnerPresence(client: RunnerClient, binding: RunnerBinding, credential: string, signal: AbortSignal,
  onState: (state: PresenceState) => void, sleep: (ms: number, value: undefined, options: { signal: AbortSignal }) => Promise<unknown> = delay) {
  let interval = 1_000;
  let lastState: PresenceState | undefined;
  const notify = (state: PresenceState) => { if (lastState !== state) { lastState = state; onState(state); } };
  while (!signal.aborted) {
    let wait = 15_000;
    try {
      await client.presence(binding, credential, "heartbeat", signal);
      notify("connected");
      interval = 1_000;
    } catch (error) {
      if (signal.aborted) break;
      if (!(error instanceof RunnerRequestError) || !error.retryable) throw error;
      notify("disconnected");
      wait = interval;
      interval = Math.min(interval * 2, 30_000);
    }
    try { await sleep(wait, undefined, { signal }); }
    catch (error) { if (!signal.aborted) throw error; }
  }
}
