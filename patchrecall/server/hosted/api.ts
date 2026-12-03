import type { IncomingMessage, ServerResponse } from "node:http";
import { createHash } from "node:crypto";
import { finished } from "node:stream/promises";
import { z } from "zod";
import { authenticateRequest, AuthenticationError, type IdentityProvider } from "./auth";
import { HostedPersistenceError, PostgresPersistence } from "../persistence/postgres";
import type { AuthPrincipal } from "./auth/types";
import { SecretError } from "./secrets/types";
import { ArtifactError, WORKSPACE_ARCHIVE_MAX_BYTES, type ArtifactCoordinator } from "./artifacts/coordinator";
import { zip } from "../zip";
import { PublicationError, type HostedPublicationService } from "./publication/types";
import { RequestError, readJson } from "./http-input";
import { runnerLabel } from "../protocol/runner";

type SecretCreateRequest = { projectId: string; name: string; purpose: "model" | "repository" | "check"; value: string };
/** Explicitly injected private services; the default entry point enables none. */
export type HostedSensitiveFeatures = {
  runnerEnrollment?: boolean;
  secrets?: {
    list(principal: AuthPrincipal, workspaceId: string, projectId?: string): Promise<unknown>;
    create(principal: AuthPrincipal, workspaceId: string, input: SecretCreateRequest): Promise<unknown>;
    get(principal: AuthPrincipal, workspaceId: string, secretId: string): Promise<unknown>;
    rotate(principal: AuthPrincipal, workspaceId: string, secretId: string, input: { expectedRevision: number; value: string }): Promise<unknown>;
    revoke(principal: AuthPrincipal, workspaceId: string, secretId: string, expectedRevision: number): Promise<unknown>;
  };
  artifacts?: Pick<ArtifactCoordinator, "issueDownload" | "download" | "exportConfirmed">;
  publication?: HostedPublicationService;
};

const id = z.uuid();
const revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const projectInput = z.object({ id: id.optional(), name: z.string().trim().min(1).max(160).refine(value => Buffer.byteLength(value) <= 200), description: z.string().max(2_000).refine(value => Buffer.byteLength(value) <= 4_000).optional() }).strict();
const projectPatch = z.object({ name: projectInput.shape.name.optional(), description: projectInput.shape.description }).strict().refine(value => Object.keys(value).length > 0);
const runInput = z.object({ id: id.optional(), projectId: id, task: z.string().trim().min(1).max(10_000).refine(value => Buffer.byteLength(value) <= 12_000) }).strict();
const runPatch = z.object({ task: runInput.shape.task.optional(), status: z.literal("cancelled").optional() }).strict().refine(value => Object.keys(value).length > 0);
const projectUpdate = z.object({ expectedRevision: revision, patch: projectPatch }).strict();
const runUpdate = z.object({ expectedRevision: revision, patch: runPatch }).strict();
const batch = z.object({ projectUpdates: z.array(projectUpdate.extend({ id })).min(1).max(32) }).strict();
const jobSubmission = z.object({ runId: id, expectedRunRevision: revision, idempotencyKey: z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/), executionMode: z.enum(["local", "cloud"]), deadlineSeconds: z.number().int().min(1).max(2_700).optional(), expectedTemplateRevision: revision.optional() }).strict();
const jobCancellation = z.object({ expectedRevision: revision }).strict();
const cursor = z.string().regex(/^\d{1,16}$/).transform(Number).pipe(z.number().int().min(0).max(Number.MAX_SAFE_INTEGER));
const pageLimit = z.string().regex(/^\d{1,3}$/).transform(Number).pipe(z.number().int().min(1).max(100));
const secretValue = z.string().min(1).max(16_384).refine(value => !value.includes("\0") && Buffer.byteLength(value) <= 16_384);
const secretCreate = z.strictObject({ projectId: id, name: z.string().trim().min(1).max(160).refine(value => !value.includes("\0") && Buffer.byteLength(value) <= 200), purpose: z.enum(["model", "repository", "check"]), value: secretValue });
const secretRotate = z.strictObject({ expectedRevision: revision, value: secretValue });
const secretRevoke = z.strictObject({ expectedRevision: revision });
const emptyBody = z.strictObject({});
const publicationPrepare = z.strictObject({ jobId: id, grantId: id, action: z.enum(["draft-pr", "update-pr"]),
  title: z.string().min(5).max(200).refine(value => !value.includes("\0") && Buffer.byteLength(value) <= 200),
  body: z.string().max(20_000).refine(value => !value.includes("\0") && Buffer.byteLength(value) <= 20_000),
  policyConfirmed: z.boolean().optional(), claSigned: z.boolean().optional() });
const publicationRevision = z.strictObject({ expectedRevision: revision });

/** Enumerated policies cover each workspace-scoped route. */
export const hostedRoutePolicies = Object.freeze([
  { method: "GET", path: "health", policy: "current_membership" },
  { method: "GET", path: "runner-devices", policy: "workspace_owner" },
  { method: "POST", path: "runner-pairings", policy: "workspace_owner" },
  { method: "POST", path: "runner-devices/:id/revoke", policy: "workspace_owner" },
  { method: "GET", path: "projects", policy: "current_membership" },
  { method: "GET", path: "projects/:id", policy: "current_membership" },
  { method: "POST", path: "projects", policy: "workspace_writer" },
  { method: "PATCH", path: "projects/:id", policy: "workspace_writer_and_revision" },
  { method: "GET", path: "runs", policy: "current_membership" },
  { method: "GET", path: "runs/:id", policy: "current_membership" },
  { method: "GET", path: "runs/:id/runner-preview", policy: "workspace_writer_and_exact_staged_template" },
  { method: "POST", path: "runs", policy: "workspace_writer" },
  { method: "PATCH", path: "runs/:id", policy: "workspace_writer_and_revision" },
  { method: "GET", path: "jobs", policy: "current_membership" },
  { method: "GET", path: "jobs/:id", policy: "current_membership" },
  { method: "GET", path: "jobs/:id/events", policy: "current_membership_and_job_ownership" },
  { method: "GET", path: "jobs/:id/support", policy: "current_membership_and_job_ownership" },
  { method: "POST", path: "jobs", policy: "workspace_writer_and_current_run_revision" },
  { method: "POST", path: "jobs/:id/cancel", policy: "workspace_writer_and_revision" },
  { method: "POST", path: "transactions", policy: "workspace_writer_and_all_revisions" },
  { method: "GET", path: "search", policy: "current_membership" },
  { method: "GET", path: "export", policy: "current_membership" },
  { method: "GET", path: "export-archive", policy: "workspace_owner_and_confirmed_artifacts" },
  { method: "GET", path: "deletion", policy: "deletion_requester" },
  { method: "POST", path: "deletion", policy: "workspace_owner_and_typed_confirmation" },
  { method: "GET", path: "usage", policy: "workspace_writer_usage_summary" },
  { method: "GET", path: "artifacts/:id", policy: "current_membership_and_artifact_ownership" },
  { method: "GET", path: "artifacts/:id/download", policy: "current_membership_and_confirmed_artifact_grant" },
  { method: "POST", path: "artifacts/:id/download-grants", policy: "current_membership_and_confirmed_artifact_ownership" },
  { method: "GET", path: "secrets", policy: "current_membership_and_metadata_only" },
  { method: "POST", path: "secrets", policy: "workspace_writer_and_project_ownership" },
  { method: "GET", path: "secrets/:id", policy: "current_membership_and_secret_ownership" },
  { method: "POST", path: "secrets/:id/rotate", policy: "workspace_writer_and_secret_revision" },
  { method: "POST", path: "secrets/:id/revoke", policy: "workspace_writer_and_secret_revision" },
  { method: "GET", path: "repository-grants", policy: "current_membership_and_project_ownership" },
  { method: "GET", path: "repository-grants/:id", policy: "current_membership_and_grant_ownership" },
  { method: "POST", path: "repository-grants/:id/refresh", policy: "workspace_writer_and_authoritative_permission_refresh" },
  { method: "POST", path: "publication-previews", policy: "workspace_writer_and_confirmed_candidate_and_current_grant" },
  { method: "POST", path: "publication-previews/:id/approve", policy: "preview_owner_and_current_authority_and_revision" },
  { method: "GET", path: "publications", policy: "current_membership_and_job_ownership" },
  { method: "GET", path: "publications/:id", policy: "current_membership_and_publication_ownership" },
  { method: "POST", path: "publications/:id/feedback", policy: "workspace_writer_and_confirmed_current_draft" },
  { method: "POST", path: "publications/:id/reconcile", policy: "workspace_writer_and_revision_and_trusted_observation" },
] as const);

export class HostedApi {
  private readonly origin: string;
  private archivePending = false;
  constructor(private readonly persistence: PostgresPersistence, private readonly identity: IdentityProvider, publicOrigin: string, private readonly features: HostedSensitiveFeatures = {}) {
    const parsed = new URL(publicOrigin);
    if (parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) throw Error("Hosted origin must contain only a scheme, hostname and port.");
    this.origin = parsed.origin;
  }

  private async exportArchive(principal: AuthPrincipal, workspaceId: string, res: ServerResponse) {
    const connection = new AbortController();
    const closed = () => connection.abort();
    res.once("close", closed);
    const signal = AbortSignal.any([connection.signal, AbortSignal.timeout(20_000)]);
    let ownsSlot = false;
    try {
      const { service, data } = await this.persistence.transaction(principal, workspaceId, async tx => {
        if (tx.scope.role !== "owner") throw new RequestError(403, "access_denied");
        const service = this.features.artifacts;
        if (!service) throw new RequestError(501, "artifact_storage_not_enabled");
        if (this.archivePending) throw new RequestError(429, "archive_busy");
        this.archivePending = ownsSlot = true;
        return { service, data: await tx.exportMetadata() };
      });
      signal.throwIfAborted();
      const workspace = Buffer.from(JSON.stringify(data));
      const artifacts = data.artifacts.filter(artifact => artifact.status === "complete");
      const entries = artifacts.map(artifact => ({ path: `artifacts/${artifact.id}`, bytes: artifact.bytes, sha256: artifact.sha256 }));
      const manifest = Buffer.from(JSON.stringify({ schemaVersion: 1, workspaceId, workspace: {
        path: "workspace.json", bytes: workspace.length, sha256: createHash("sha256").update(workspace).digest("hex"),
      }, artifacts: entries }));
      if (entries.reduce((sum, entry) => sum + entry.bytes, workspace.length + manifest.length) > WORKSPACE_ARCHIVE_MAX_BYTES) {
        throw new RequestError(400, "archive_limit_exceeded");
      }
      const files = await service.exportConfirmed(principal, workspaceId, artifacts, signal);
      const bytes = zip([{ name: "manifest.json", bytes: manifest }, { name: "workspace.json", bytes: workspace },
        ...entries.map((entry, index) => ({ name: entry.path, bytes: files[index] }))]);
      await this.persistence.transaction(principal, workspaceId, async tx => {
        if (tx.scope.role !== "owner") throw new RequestError(403, "access_denied");
      });
      signal.throwIfAborted();
      res.setHeader("content-type", "application/zip");
      res.setHeader("content-disposition", `attachment; filename="automatecli-workspace-${workspaceId}.zip"`);
      res.setHeader("content-length", bytes.length);
      const delivery = finished(res, { signal: AbortSignal.any([connection.signal, AbortSignal.timeout(120_000)]), cleanup: true });
      res.end(bytes);
      await delivery.catch(() => res.destroy());
    } finally {
      if (ownsSlot) this.archivePending = false;
      res.removeListener("close", closed);
    }
  }

  async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // No identity, entity or export cache: revocation is checked on each request and delivery.
    res.setHeader("cache-control", "private, no-store, max-age=0");
    res.setHeader("pragma", "no-cache");
    res.setHeader("vary", "Authorization, Origin");
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("content-security-policy", "default-src 'none'; frame-ancestors 'none'");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader("content-type", "application/json; charset=utf-8");
    const reply = (status: number, value: unknown) => { res.statusCode = status; res.end(JSON.stringify(value)); };
    try {
      const principal = await authenticateRequest(req, this.identity);
      if (req.headers.origin && req.headers.origin !== this.origin) throw new RequestError(403, "origin_denied");
      const url = new URL(req.url || "/", this.origin);
      if (url.origin !== this.origin || url.pathname.length > 1_024) throw new RequestError(400, "invalid_path");
      if (req.method === "GET" && url.pathname === "/hosted/v1/workspaces") {
        const after = url.searchParams.get("after") ?? undefined;
        reply(200, await this.persistence.listWorkspaces(principal, after));
        return;
      }
      if (req.method === "POST" && url.pathname === "/hosted/v1/session/revoke") {
        await this.persistence.revokeCurrentSession(principal);
        reply(200, { revoked: true });
        return;
      }
      const match = /^\/hosted\/v1\/workspaces\/([^/]+)\/(.+)$/.exec(url.pathname);
      if (!match) throw new RequestError(404, "route_not_found");
      const workspaceId = id.parse(match[1]);
      const path = match[2];
      const method = req.method || "";
      const pieces = path.split("/");
      const shape = pieces.map((piece, index) => index === 1 && ["projects", "runs", "artifacts", "jobs", "secrets", "repository-grants", "publication-previews", "publications", "runner-devices"].includes(pieces[0]) ? ":id" : piece).join("/");
      if (!hostedRoutePolicies.some(route => route.method === method && route.path === shape)) throw new RequestError(404, "route_not_found");
      if (pieces.length > 1) id.parse(pieces[1]);
      const body = ["POST", "PATCH"].includes(method) ? await readJson(req) : undefined;
      if (path === "export-archive") { await this.exportArchive(principal, workspaceId, res); return; }
      if (path === "deletion") {
        const confirmation = method === "POST" ? z.strictObject({ confirmation: z.string().min(1).max(2048) }).parse(body).confirmation : undefined;
        reply(method === "POST" ? 202 : 200, await this.persistence.workspaceDeletion(principal, workspaceId, confirmation));
        return;
      }
      if (pieces[0] === "runner-devices" || path === "runner-pairings") {
        const pairing = path === "runner-pairings" ? z.strictObject({ label: runnerLabel }).parse(body) : undefined;
        if (pieces[2] === "revoke") emptyBody.parse(body);
        const result = await this.persistence.transaction(principal, workspaceId, async tx => {
          if (tx.scope.role !== "owner") throw new HostedPersistenceError("access_denied", "Workspace owner authority is required.");
          if (!this.features.runnerEnrollment) throw new RequestError(501, "runner_enrollment_not_enabled");
          if (pairing) return tx.createRunnerPairing(pairing.label);
          if (pieces[2] === "revoke") return tx.revokeRunnerDevice(pieces[1]);
          return tx.listRunnerDevices();
        });
        reply(pairing ? 201 : 200, result);
        return;
      }
      if (["repository-grants", "publication-previews", "publications"].includes(pieces[0])) {
        const prepared = path === "publication-previews" ? publicationPrepare.parse(body) : undefined;
        const approved = pieces[0] === "publication-previews" && pieces[2] === "approve" ? publicationRevision.parse(body) : undefined;
        const reconciled = pieces[0] === "publications" && pieces[2] === "reconcile" ? publicationRevision.parse(body) : undefined;
        const feedback = pieces[0] === "publications" && pieces[2] === "feedback";
        if (feedback) emptyBody.parse(body);
        if (pieces[0] === "repository-grants" && method === "POST") emptyBody.parse(body);
        const projectId = path === "repository-grants" && url.searchParams.has("projectId") ? id.parse(url.searchParams.get("projectId")) : undefined;
        const jobId = path === "publications" && url.searchParams.has("jobId") ? id.parse(url.searchParams.get("jobId")) : undefined;
        const service = this.features.publication;
        if (!service) {
          await this.persistence.transaction(principal, workspaceId, async tx => {
            if (method === "POST" && tx.scope.role === "viewer") throw new HostedPersistenceError("access_denied", "This membership is read-only.");
          });
          reply(501, { error: "publication_service_not_enabled" }); return;
        }
        if (prepared) { reply(201, await service.prepare(principal, workspaceId, prepared)); return; }
        if (approved) { reply(201, await service.approve(principal, workspaceId, pieces[1], approved.expectedRevision)); return; }
        if (reconciled) { reply(200, await service.reconcile(principal, workspaceId, pieces[1], reconciled)); return; }
        if (feedback) { reply(200, await service.getFeedback(principal, workspaceId, pieces[1])); return; }
        if (pieces[0] === "repository-grants") {
          reply(200, method === "POST" ? await service.refreshGrant(principal, workspaceId, pieces[1]) : pieces.length === 1 ? await service.listGrants(principal, workspaceId, projectId) : await service.getGrant(principal, workspaceId, pieces[1])); return;
        }
        reply(200, pieces.length === 1 ? await service.listOperations(principal, workspaceId, jobId) : await service.getOperation(principal, workspaceId, pieces[1])); return;
      }
      if (pieces[0] === "secrets") {
        const created = path === "secrets" && method === "POST" ? secretCreate.parse(body) : undefined;
        const rotated = pieces[2] === "rotate" ? secretRotate.parse(body) : undefined;
        const revoked = pieces[2] === "revoke" ? secretRevoke.parse(body) : undefined;
        const projectId = path === "secrets" && method === "GET" && url.searchParams.has("projectId") ? id.parse(url.searchParams.get("projectId")) : undefined;
        const service = this.features.secrets;
        if (!service) {
          await this.persistence.transaction(principal, workspaceId, async tx => { if (method === "POST" && tx.scope.role === "viewer") throw new HostedPersistenceError("access_denied", "This membership is read-only."); });
          reply(501, { error: "secret_service_not_enabled" }); return;
        }
        if (created) { reply(201, await service.create(principal, workspaceId, created)); return; }
        if (rotated) { reply(200, await service.rotate(principal, workspaceId, pieces[1], rotated)); return; }
        if (revoked) { reply(200, await service.revoke(principal, workspaceId, pieces[1], revoked.expectedRevision)); return; }
        reply(200, path === "secrets" ? await service.list(principal, workspaceId, projectId) : await service.get(principal, workspaceId, pieces[1])); return;
      }
      if (pieces[0] === "artifacts" && ["download", "download-grants"].includes(pieces[2])) {
        if (method === "POST") emptyBody.parse(body);
        const service = this.features.artifacts;
        if (!service) {
          await this.persistence.transaction(principal, workspaceId, tx => tx.getArtifact(pieces[1]));
          reply(501, { error: "artifact_storage_not_enabled" }); return;
        }
        if (pieces[2] === "download-grants") { reply(201, await service.issueDownload(principal, workspaceId, pieces[1])); return; }
        const values = req.headersDistinct["x-artifact-grant"];
        if (!values || values.length !== 1 || typeof values[0] !== "string" || !/^[A-Za-z0-9._-]{32,2048}$/.test(values[0])) throw new RequestError(400, "artifact_grant_required");
        const controller = new AbortController(), aborted = () => controller.abort(new Error("Artifact delivery disconnected."));
        req.once("aborted", aborted); res.once("close", aborted);
        try {
          const bytes = await service.download(principal, workspaceId, pieces[1], values[0], controller.signal);
          controller.signal.throwIfAborted();
          res.statusCode = 200; res.setHeader("content-type", "application/octet-stream");
          res.setHeader("content-disposition", `attachment; filename="${pieces[1]}"`);
          res.setHeader("content-length", bytes.byteLength); res.end(bytes); return;
        } finally { req.removeListener("aborted", aborted); res.removeListener("close", aborted); }
      }
      // Validate HTTP input before entering the SQL callback so validation failures
      // remain client errors and never become generic database failures.
      const newProject = path === "projects" && method === "POST" ? projectInput.parse(body) : undefined;
      const changedProject = pieces[0] === "projects" && method === "PATCH" ? projectUpdate.parse(body) : undefined;
      const newRun = path === "runs" && method === "POST" ? runInput.parse(body) : undefined;
      const changedRun = pieces[0] === "runs" && method === "PATCH" ? runUpdate.parse(body) : undefined;
      const changes = path === "transactions" ? batch.parse(body) : undefined;
      const searchQuery = path === "search" ? z.string().trim().min(1).max(200).refine(value => Buffer.byteLength(value) <= 200).parse(url.searchParams.get("q")) : undefined;
      const filteredProjectId = path === "runs" && method === "GET" && url.searchParams.has("projectId") ? id.parse(url.searchParams.get("projectId")) : undefined;
      const submittedJob = path === "jobs" && method === "POST" ? jobSubmission.parse(body) : undefined;
      const cancelledJob = pieces[0] === "jobs" && pieces[2] === "cancel" ? jobCancellation.parse(body) : undefined;
      const filteredRunId = path === "jobs" && method === "GET" && url.searchParams.has("runId") ? id.parse(url.searchParams.get("runId")) : undefined;
      const eventCursor = pieces[0] === "jobs" && pieces[2] === "events" ? cursor.parse(url.searchParams.get("afterCursor") ?? "0") : undefined;
      const eventLimit = pieces[0] === "jobs" && pieces[2] === "events" ? pageLimit.parse(url.searchParams.get("limit") ?? "100") : undefined;
      const result = await this.persistence.transaction(principal, workspaceId, async tx => {
        if (path === "health") return { status: 200, data: { ready: true, mode: "durable_dispatch_foundation", workspaceId: tx.scope.workspaceId } };
        if (path === "projects" && method === "GET") return { status: 200, data: await tx.listProjects() };
        if (newProject) return { status: 201, data: await tx.createProject(newProject) };
        if (pieces[0] === "projects" && method === "GET") return { status: 200, data: await tx.getProject(pieces[1]) };
        if (pieces[0] === "projects" && method === "PATCH") {
          const update = changedProject!;
          return { status: 200, data: await tx.updateProject(pieces[1], update.expectedRevision, update.patch) };
        }
        if (path === "runs" && method === "GET") {
          return { status: 200, data: await tx.listRuns(filteredProjectId) };
        }
        if (newRun) return { status: 201, data: await tx.createRun(newRun) };
        if (pieces[0] === "runs" && pieces[2] === "runner-preview") return { status: 200, data: await tx.previewStagedRun(pieces[1]) };
        if (pieces[0] === "runs" && method === "GET") return { status: 200, data: await tx.getRun(pieces[1]) };
        if (pieces[0] === "runs" && method === "PATCH") {
          const update = changedRun!;
          return { status: 200, data: await tx.updateRun(pieces[1], update.expectedRevision, update.patch) };
        }
        if (submittedJob) {
          const submission = await tx.submitJob(submittedJob);
          return { status: submission.duplicate ? 200 : 201, data: submission };
        }
        if (path === "jobs" && method === "GET") return { status: 200, data: await tx.listJobs(filteredRunId) };
        if (pieces[0] === "jobs" && pieces.length === 2 && method === "GET") return { status: 200, data: await tx.getJob(pieces[1]) };
        if (pieces[0] === "jobs" && pieces[2] === "events") return { status: 200, data: await tx.listJobEvents(pieces[1], eventCursor!, eventLimit!) };
        if (shape === "jobs/:id/support") return { status: 200, data: await tx.supportDetails(pieces[1]) };
        if (cancelledJob) return { status: 200, data: await tx.cancelJob(pieces[1], cancelledJob.expectedRevision) };
        if (path === "transactions") {
          const updates = [];
          for (const update of changes!.projectUpdates) updates.push(await tx.updateProject(update.id, update.expectedRevision, update.patch));
          return { status: 200, data: updates };
        }
        if (path === "search") {
          return { status: 200, data: await tx.search(searchQuery!) };
        }
        if (path === "export") return { status: 200, data: await tx.exportMetadata() };
        if (path === "usage") return { status: 200, data: await tx.getWorkspaceUsage() };
        if (pieces[0] === "artifacts") {
          const artifact = await tx.getArtifact(pieces[1]);
          if (pieces[2] === "download") return { status: 501, data: { error: "artifact_storage_not_enabled" } };
          const { objectKey: _privateObjectKey, ...metadata } = artifact;
          return { status: 200, data: metadata };
        }
        throw new RequestError(404, "route_not_found");
      });
      if (path === "export") res.setHeader("content-disposition", `attachment; filename="automatecli-workspace-${workspaceId}.json"`);
      if (shape === "jobs/:id/support") res.setHeader("content-disposition", `attachment; filename="automatecli-support-${pieces[1]}.json"`);
      reply(result.status, result.data);
    } catch (error) {
      if (error instanceof AuthenticationError) reply(error.code === "identity_unavailable" ? 503 : 401, { error: error.code });
      else if (error instanceof RequestError) reply(error.status, { error: error.code });
      else if (error instanceof z.ZodError) reply(400, { error: "invalid_input" });
      else if (error instanceof SecretError) {
        const statuses = { invalid_input: 400, access_denied: 403, not_found: 404, revision_conflict: 409, secret_revoked: 403, secret_unavailable: 503 };
        reply(statuses[error.code], { error: error.code });
      }
      else if (error instanceof ArtifactError) {
        const statuses = { invalid_input: 400, access_denied: 403, not_found: 404, artifact_expired: 410, grant_stale: 403, integrity_failed: 409, capacity_exceeded: 429, storage_unavailable: 503, persistence_unavailable: 503 };
        reply(statuses[error.code], { error: error.code });
      }
      else if (error instanceof PublicationError) {
        const statuses = { invalid_input: 400, access_denied: 403, not_found: 404, revision_conflict: 409, grant_revoked: 403, policy_blocked: 409, approval_invalid: 409, reconciliation_required: 409, provider_unavailable: 503, persistence_unavailable: 503 };
        reply(statuses[error.code], { error: error.code });
      }
      else if (error instanceof HostedPersistenceError) {
        const statuses = { access_denied: 403, not_found: 404, revision_conflict: 409, invalid_input: 400, persistence_unavailable: 503, execution_configuration_required: 409, queue_limit_exceeded: 429, execution_mode_unavailable: 403 };
        reply(statuses[error.code], { error: error.code });
      } else reply(503, { error: "service_unavailable" });
    }
  }
}
