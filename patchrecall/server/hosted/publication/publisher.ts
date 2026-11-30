import { protocolDigest } from "../../protocol";
import type { ContributionPolicy } from "../../contribution-policy";
import { CandidateObjectSource, boundedPublicationCall } from "./candidate";
import type { PublicationGitTransport, RemotePublicationTarget } from "./git-transport";
import { PublicationError, type PublicationProviderQualification, type PublicationClaim, type PublicationIntent, type PublicationObservation, type PublicationStage, type PublisherLedger, type RepositoryGrant } from "./types";

export interface DraftPullProvider {
  readonly qualification: PublicationProviderQualification;
  inspect(intent: PublicationIntent, signal: AbortSignal): Promise<readonly PublicationObservation[]>;
  createDraft(intent: PublicationIntent, operationId: string, signal: AbortSignal): Promise<PublicationObservation>;
  updateDraft(intent: PublicationIntent, pullId: number, operationId: string, signal: AbortSignal): Promise<PublicationObservation>;
}
/** Trusted local qualification orchestrator. There is no default/live GitHub
 * provider, repository execution, commit authoring or shared gh identity. */
export class TrustedPublisher {
  private readonly active = new Map<string, { digest: string; result: Promise<PublicationObservation> }>();
  constructor(private readonly ledger: PublisherLedger, private readonly objects: CandidateObjectSource, private readonly git: PublicationGitTransport,
    private readonly pulls: DraftPullProvider, private readonly options: { enabled?: boolean; /** Required before a live GitHub App provider may publish. */ live?: boolean } = {}) {}
  publish(claim: PublicationClaim): Promise<PublicationObservation> {
    const qualified = this.pulls.qualification === "local-fixture" || (this.pulls.qualification === "github-app" && this.options.live === true);
    if (this.options.enabled !== true || !qualified) return Promise.reject(new PublicationError("provider_unavailable"));
    const digest = protocolDigest(claim), existing = this.active.get(claim.operationId);
    if (existing) return existing.digest === digest ? existing.result : Promise.reject(new PublicationError("access_denied"));
    const result = this.execute(claim); this.active.set(claim.operationId, { digest, result });
    void result.finally(() => { if (this.active.get(claim.operationId)?.result === result) this.active.delete(claim.operationId); }).catch(() => {}); return result;
  }
  private target(intent: PublicationIntent): RemotePublicationTarget {
    if (intent.approval.target.kind !== "remote-pr" || !["draft-pr", "update-pr"].includes(intent.approval.action)) throw new PublicationError("approval_invalid"); return intent.approval.target;
  }
  private policy(intent: PublicationIntent, current: ContributionPolicy) {
    if (!current.digest || current.digest !== intent.policy.digest || current.readStatus !== "complete" || current.readErrors.length || current.ai.stance === "banned" || ["unknown", "conditional"].includes(current.ai.stance) && intent.policyConfirmed !== true || current.cla.required && intent.claSigned !== true) throw new PublicationError("policy_blocked");
  }
  private async current(claim: PublicationClaim, signal: AbortSignal): Promise<{ grant: RepositoryGrant; policy: ContributionPolicy }> {
    signal.throwIfAborted(); if (!Number.isSafeInteger(claim.fence) || claim.fence < 1 || !Number.isFinite(Date.parse(claim.expiresAt)) || Date.parse(claim.expiresAt) <= Date.now() || Date.parse(claim.intent.approval.expiresAt) <= Date.now()) throw new PublicationError("approval_invalid");
    const current = await boundedPublicationCall(() => this.ledger.assertCurrent(claim), signal), target = this.target(claim.intent), grant = current.grant, snapshot = grant.snapshot;
    this.policy(claim.intent, current.policy);
    if (grant.status !== "active" || Date.parse(grant.expiresAt) <= Date.now() || grant.id !== target.grantId || grant.repositoryId !== target.repositoryId || grant.headRepositoryId !== grant.repositoryId || snapshot.headRepositoryId !== snapshot.repositoryId || grant.tenantId !== claim.intent.scope.tenantId || grant.workspaceId !== claim.intent.scope.workspaceId || grant.projectId !== claim.intent.scope.projectId || snapshot.revoked || snapshot.suspended || snapshot.headProtected || snapshot.permissions.contents !== "write" || snapshot.permissions.pullRequests !== "write" || snapshot.baseRef !== target.baseRef || snapshot.baseSha !== target.baseSha || snapshot.headOwner !== target.headOwner || snapshot.headRef !== target.headRef || snapshot.thirdPartyFork || snapshot.private && !claim.intent.grant.private) throw new PublicationError("grant_revoked");
    const allowedHeads = claim.stage === "prepared" ? [target.expectedHeadSha] : [target.expectedHeadSha, claim.intent.approval.candidate.sha];
    if (!allowedHeads.includes(snapshot.headSha)) throw new PublicationError("revision_conflict"); signal.throwIfAborted(); return current;
  }
  private matching(observations: readonly PublicationObservation[], intent: PublicationIntent) {
    const target = this.target(intent);
    return observations.filter(item => item.pull && item.pull.repositoryId === target.repositoryId && item.pull.headOwner === target.headOwner && item.pull.headRef === target.headRef && item.pull.baseRef === target.baseRef);
  }
  private exact(observation: PublicationObservation, intent: PublicationIntent): boolean {
    const target = this.target(intent), pull = observation.pull;
    let safeUrl = false; try { const url = new URL(pull?.url ?? ""); safeUrl = url.protocol === "https:" && !url.username && !url.password && !url.hash && !url.search && (!url.port || url.port === "443") && !/^(?:localhost|127\.|0\.|\[|169\.254\.)/i.test(url.hostname) && url.pathname.endsWith(`/pull/${pull?.id}`); } catch { /* Invalid provider receipts never complete publication. */ }
    return safeUrl && observation.baseSha === target.baseSha && observation.headSha === intent.approval.candidate.sha && !!pull && Number.isSafeInteger(pull.id) && pull.id > 0 && pull.state === "open" && pull.draft === true && pull.repositoryId === target.repositoryId && pull.headOwner === target.headOwner && pull.headRef === target.headRef && pull.baseRef === target.baseRef && pull.headSha === intent.approval.candidate.sha && pull.title === intent.approval.title && pull.body === intent.approval.body && (intent.approval.action !== "update-pr" || pull.id === intent.pullId);
  }
  private checkExisting(observations: readonly PublicationObservation[], intent: PublicationIntent, headSha: string | null) {
    const matching = this.matching(observations, intent);
    if (intent.approval.action === "draft-pr") { if (matching.length) throw new PublicationError("reconciliation_required"); return; }
    if (!Number.isSafeInteger(intent.pullId) || !intent.pullId || matching.length !== 1 || matching[0].pull!.id !== intent.pullId || matching[0].pull!.state !== "open" || matching[0].pull!.draft !== true || matching[0].pull!.headSha !== headSha) throw new PublicationError("approval_invalid");
  }
  private async execute(initial: PublicationClaim): Promise<PublicationObservation> {
    let claim = initial, freshPushIntent = false; const controller = new AbortController(), timer = setTimeout(() => controller.abort(new PublicationError("reconciliation_required")), Math.max(0, Date.parse(claim.expiresAt) - Date.now()));
    const observe = () => boundedPublicationCall(() => this.pulls.inspect(claim.intent, controller.signal), controller.signal, Math.max(1, Math.min(5000, Date.parse(claim.expiresAt) - Date.now())));
    const persist = async (stage: PublicationStage, observation?: PublicationObservation) => { await this.ledger.checkpoint(claim, stage, observation); claim = { ...claim, stage, observations: observation ? [...claim.observations, observation] : claim.observations }; };
    try {
      if (["reconciliation-required", "aborted", "complete"].includes(claim.stage)) throw new PublicationError("reconciliation_required");
      await this.current(claim, controller.signal); const target = this.target(claim.intent); await this.objects.verify(claim.intent, controller.signal);
      if (claim.stage === "prepared") {
        const before = await this.git.inspect(target, controller.signal); if (before.baseSha !== target.baseSha || before.headSha !== target.expectedHeadSha) throw new PublicationError("revision_conflict");
        this.checkExisting(await observe(), claim.intent, before.headSha);
        await this.current(claim, controller.signal); await persist("push-intent", before); freshPushIntent = true;
      }
      if (claim.stage === "push-intent") {
        const before = await this.git.inspect(target, controller.signal); if (before.baseSha !== target.baseSha) throw new PublicationError("revision_conflict");
        if (before.headSha === claim.intent.approval.candidate.sha) await persist("branch-confirmed", before);
        else {
          if (!freshPushIntent) throw new PublicationError("reconciliation_required");
          if (before.headSha !== target.expectedHeadSha) throw new PublicationError("revision_conflict");
          await this.current(claim, controller.signal); const candidate = await this.objects.verify(claim.intent, controller.signal);
          const pushed = await this.git.pushExact(candidate, target, controller.signal); await this.current(claim, controller.signal); await persist("branch-confirmed", pushed);
        }
      }
      if (claim.stage === "branch-confirmed") {
        await this.current(claim, controller.signal); const branch = await this.git.inspect(target, controller.signal); if (branch.baseSha !== target.baseSha || branch.headSha !== claim.intent.approval.candidate.sha) throw new PublicationError("revision_conflict");
        const existing = await observe(); this.checkExisting(existing, claim.intent, branch.headSha);
        await persist("pr-intent", claim.intent.approval.action === "update-pr" ? this.matching(existing, claim.intent)[0] : branch);
        await this.current(claim, controller.signal);
        // A newly persisted intent may make one call. A replayed pr-intent never
        // blindly retries an ambiguous create/edit response, including empty lists.
        const result = await boundedPublicationCall(() => claim.intent.approval.action === "draft-pr" ? this.pulls.createDraft(claim.intent, claim.operationId, controller.signal) : this.pulls.updateDraft(claim.intent, claim.intent.pullId!, claim.operationId, controller.signal), controller.signal, Math.max(1, Math.min(5000, Date.parse(claim.expiresAt) - Date.now())));
        if (!this.exact(result, claim.intent)) throw new PublicationError("reconciliation_required"); await this.current(claim, controller.signal); await persist("pr-confirmed", result);
      } else if (claim.stage === "pr-intent") {
        await this.current(claim, controller.signal); const matching = this.matching(await observe(), claim.intent);
        if (matching.length !== 1 || !this.exact(matching[0], claim.intent)) throw new PublicationError("reconciliation_required"); await persist("pr-confirmed", matching[0]);
      }
      const matching = this.matching(await observe(), claim.intent);
      if (claim.stage !== "pr-confirmed" || matching.length !== 1 || !this.exact(matching[0], claim.intent)) throw new PublicationError("reconciliation_required");
      await this.current(claim, controller.signal); await persist("complete", matching[0]); return matching[0];
    } catch (error) { controller.abort(error); try { await boundedPublicationCall(() => this.ledger.requireReconciliation(claim, "Trusted publication stopped; exact external effects require reconciliation before any retry."), undefined); } catch { /* The already durable intent remains authoritative during a persistence outage. */ } if (error instanceof PublicationError) throw error; throw new PublicationError("reconciliation_required"); }
    finally { clearTimeout(timer); }
  }
}
