import type { AuthPrincipal } from "../../hosted/auth/types";
import type { HostedSchedulingTransaction } from "./scheduling-types";
import type { HostedJob, HostedJobEvent } from "./scheduling-types";

export type WorkspaceRole = "owner" | "member" | "viewer";
export type WorkspaceMembership = { id: string; name: string; role: WorkspaceRole };
export type WorkspaceDirectory = { workspaces: WorkspaceMembership[]; nextCursor: string | null };
export type WorkspaceDeletion = { workspaceId: string; requestedAt: string; status: "purge_pending" | "local_purge_complete" };
export type WorkspaceDeletionRecord = { workspaceId: string; tenantId: string; requestedBy: string; requestedAt: string };
export type WorkspaceUsage = {
  tenantCapMicrounits: string; settledMicrounits: string; reservedMicrounits: string; unresolvedMaxMicrounits: string;
  unresolvedOperations: string; customerReportedOperations: string;
};
export type WorkspaceScope = Readonly<{ accountId: string; tenantId: string; workspaceId: string; role: WorkspaceRole; sessionId: string }>;
export type HostedProject = { id: string; tenantId: string; workspaceId: string; name: string; description: string; revision: number; createdAt: string; updatedAt: string };
export type HostedRun = { id: string; tenantId: string; workspaceId: string; projectId: string; task: string; status: "draft" | "cancelled"; revision: number; createdAt: string; updatedAt: string };
export type HostedArtifact = { id: string; tenantId: string; workspaceId: string; projectId: string; runId: string; objectKey: string; sha256: string; bytes: number; status: "pending" | "complete" | "expiring" | "expired"; createdAt: string };
export type HostedAuditEvent = { id: string; actorId: string; action: string; resourceType: string; resourceId: string; revision: number; createdAt: string };
export type HostedRunnerDevice = { id: string; label: string; protocolVersion: number; state: "pending" | "paired" | "expired" | "revoked";
  connection: "pending" | "online" | "offline" | "expired" | "revoked";
  createdAt: string; pairedAt: string | null; lastSeenAt: string | null; expiresAt: string; revokedAt: string | null };
export type HostedRunnerPairing = { workspaceId: string; deviceId: string; pairingCode: string; expiresAt: string };
export type ProjectInput = { id?: string; name: string; description?: string };
export type ProjectUpdate = { name?: string; description?: string };
export type RunInput = { id?: string; projectId: string; task: string };
export type RunUpdate = { task?: string; status?: "cancelled" };
export type MetadataExport = { schemaVersion: 1; scope: Omit<WorkspaceScope, "sessionId">; projects: HostedProject[]; runs: HostedRun[]; artifacts: Omit<HostedArtifact, "objectKey">[]; audit: HostedAuditEvent[]; jobs: HostedJob[]; jobEvents: HostedJobEvent[] };
export interface HostedTransaction extends HostedSchedulingTransaction {
  readonly scope: WorkspaceScope;
  getWorkspaceUsage(): Promise<WorkspaceUsage>;
  createRunnerPairing(label: string): Promise<HostedRunnerPairing>;
  listRunnerDevices(): Promise<HostedRunnerDevice[]>;
  revokeRunnerDevice(id: string): Promise<{ revoked: true }>;
  listProjects(): Promise<HostedProject[]>;
  getProject(id: string): Promise<HostedProject>;
  createProject(input: ProjectInput): Promise<HostedProject>;
  updateProject(id: string, expectedRevision: number, patch: ProjectUpdate): Promise<HostedProject>;
  listRuns(projectId?: string): Promise<HostedRun[]>;
  getRun(id: string): Promise<HostedRun>;
  createRun(input: RunInput): Promise<HostedRun>;
  updateRun(id: string, expectedRevision: number, patch: RunUpdate): Promise<HostedRun>;
  search(query: string): Promise<{ projects: HostedProject[]; runs: HostedRun[] }>;
  exportMetadata(): Promise<MetadataExport>;
  getArtifact(id: string): Promise<HostedArtifact>;
  listAudit(): Promise<HostedAuditEvent[]>;
}
export interface HostedPersistence {
  assertApplicationRole(): Promise<void>;
  listWorkspaces(principal: AuthPrincipal, after?: string): Promise<WorkspaceDirectory>;
  /** Revokes only the caller's current session. Later requests with any token for it are refused. */
  revokeCurrentSession(principal: AuthPrincipal): Promise<void>;
  transaction<T>(principal: AuthPrincipal, workspaceId: string, operation: (transaction: HostedTransaction) => Promise<T>): Promise<T>;
}
export type HostedPersistenceErrorCode = "access_denied" | "not_found" | "revision_conflict" | "invalid_input" | "persistence_unavailable" | "execution_configuration_required" | "queue_limit_exceeded" | "execution_mode_unavailable";
export class HostedPersistenceError extends Error {
  constructor(readonly code: HostedPersistenceErrorCode, message: string, options?: ErrorOptions) { super(message, options); this.name = "HostedPersistenceError"; }
}
