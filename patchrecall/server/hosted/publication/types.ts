import type { AuthPrincipal } from "../auth/types";
import type { ApprovalRecord, AuthorizedArtifact, ExecutionState, JobAuthority, ProtocolScope } from "../../protocol";
import type { ContributionPolicy } from "../../contribution-policy";
import type { ProviderFeedback, PublicationFeedback } from "../../protocol/publication-feedback";

export type PublicationAction = "draft-pr" | "update-pr";
export type PublicationStage = "prepared" | "push-intent" | "branch-confirmed" | "pr-intent" | "pr-confirmed" | "complete" | "reconciliation-required" | "aborted";
export type InstallationBinding = Readonly<{ tenantId: string; workspaceId: string; installationId: string; accountId: string; repositoryIds: readonly string[]; privateRepositoriesQualified: boolean; thirdPartyForksQualified: boolean }>;
export type RepositorySnapshot = Readonly<{ installationId: string; accountId: string; repositoryId: string; headRepositoryId: string; owner: string; name: string; private: boolean; thirdPartyFork: boolean;
  permissions: { contents: "read" | "write" | "none"; pullRequests: "write" | "none" }; headProtected: boolean; baseRef: string; baseSha: string; headOwner: string; headRef: string; headSha: string | null;
  policyFiles: Readonly<Record<string, string>>; policyReadErrors: readonly string[]; suspended: boolean; revoked: boolean; pull?: PublicationObservation["pull"] }>;
/** An authoritative repository provider: a local fixture, or the live GitHub App adapter, which callers must enable explicitly. */
export type PublicationProviderQualification = "local-fixture" | "github-app";
export interface GitHubGrantProvider {
  readonly qualification: PublicationProviderQualification;
  refresh(installationId: string, repositoryId: string, signal: AbortSignal): Promise<RepositorySnapshot>;
  readFeedback?(target: Pick<ProviderFeedback, "installationId" | "repositoryId" | "pullNumber" | "headSha">, signal: AbortSignal): Promise<ProviderFeedback>;
}
export type RepositoryGrant = Readonly<{ id: string; tenantId: string; workspaceId: string; projectId: string; installationId: string; repositoryId: string; headRepositoryId: string; owner: string; name: string; private: boolean;
  revision: number; status: "active" | "revoked"; expiresAt: string; snapshotDigest: string; snapshot: RepositorySnapshot; policy: ContributionPolicy }>;
export type PreparePublicationInput = Readonly<{ jobId: string; grantId: string; action: PublicationAction; title: string; body: string; policyConfirmed?: boolean; claSigned?: boolean }>;
export type PublicationPreview = Readonly<{ id: string; jobId: string; projectId: string; action: PublicationAction; revision: number; candidateSha: string; treeSha: string; title: string; body: string; target: ApprovalRecord["target"]; repository: string; pullNumber?: number; policyDigest: string; expiresAt: string }>;
export type PublicationOperation = Readonly<{ id: string; jobId: string; projectId: string; approvalId: string; action: PublicationAction; stage: PublicationStage; revision: number; candidateSha: string; treeSha: string; title: string; body: string; target: ApprovalRecord["target"]; expiresAt: string; pull?: { number: number; url: string }; reason?: string }>;
export type PublicationIntent = Readonly<{ scope: ProtocolScope; jobId: string; state: ExecutionState; authority: JobAuthority; approval: ApprovalRecord; grant: RepositoryGrant; policy: ContributionPolicy; principal: AuthPrincipal; policyConfirmed?: boolean; claSigned?: boolean; pullId?: number }>;
export type PublicationClaim = Readonly<{ operationId: string; leaseId: string; fence: number; workerId: string; expiresAt: string; stage: PublicationStage; resumeStage?: PublicationStage; observations: readonly PublicationObservation[]; intent: PublicationIntent }>;
export type PublicationObservation = Readonly<{ baseSha: string; headSha: string | null; pull?: { id: number; state: "open" | "closed" | "merged"; draft: boolean; repositoryId: string; headOwner: string; headRef: string; baseRef: string; headSha: string; title: string; body: string; url?: string } }>;
export type ProviderObservation = PublicationObservation;
export interface PublisherLedger { assertCurrent(claim:PublicationClaim):Promise<{grant:RepositoryGrant;policy:ContributionPolicy}>; checkpoint(claim:PublicationClaim,stage:PublicationStage,observation?:PublicationObservation):Promise<void>;requireReconciliation(claim:PublicationClaim,reason:string):Promise<void>; }
export type EvidenceLoader = (state: ExecutionState, authority: JobAuthority) => Promise<readonly AuthorizedArtifact[]>;
export type ReconciliationObserver = (intent: PublicationIntent, signal: AbortSignal) => Promise<readonly PublicationObservation[]>;
export interface HostedPublicationService {
  listGrants(principal: AuthPrincipal, workspaceId: string, projectId?: string): Promise<unknown>;
  getGrant(principal: AuthPrincipal, workspaceId: string, grantId: string): Promise<unknown>;
  refreshGrant(principal: AuthPrincipal, workspaceId: string, grantId: string): Promise<unknown>;
  prepare(principal: AuthPrincipal, workspaceId: string, input: PreparePublicationInput): Promise<PublicationPreview>;
  approve(principal: AuthPrincipal, workspaceId: string, previewId: string, expectedRevision: number): Promise<PublicationOperation>;
  getOperation(principal: AuthPrincipal, workspaceId: string, operationId: string): Promise<PublicationOperation>;
  getFeedback(principal: AuthPrincipal, workspaceId: string, operationId: string): Promise<PublicationFeedback>;
  listOperations(principal: AuthPrincipal, workspaceId: string, jobId?: string): Promise<PublicationOperation[]>;
  reconcile(principal: AuthPrincipal, workspaceId: string, operationId: string, input: { expectedRevision: number }): Promise<PublicationOperation>;
}
export type PublicationErrorCode = "invalid_input" | "access_denied" | "not_found" | "revision_conflict" | "grant_revoked" | "policy_blocked" | "approval_invalid" | "reconciliation_required" | "provider_unavailable" | "persistence_unavailable";
export class PublicationError extends Error { constructor(readonly code: PublicationErrorCode) { super(`Publication operation refused: ${code}.`); this.name = "PublicationError"; } }
