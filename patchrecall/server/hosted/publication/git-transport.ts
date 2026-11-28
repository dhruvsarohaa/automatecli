import { approvalMatchesExecutionBase, protocolDigest, type ApprovalRecord } from "../../protocol";
import { PublicationError, type PublicationObservation } from "./types";
import { runTrustedGit, assertTrustedBare, assertTrustedRefPaths, assertVerifiedCandidate, type TrustedGitOptions, type VerifiedCandidate } from "./candidate";
import path from "node:path";

export type RemotePublicationTarget = Extract<ApprovalRecord["target"], { kind: "remote-pr" }>;
export type LocalRemoteRegistration = Readonly<{ repositoryId: string; headOwner: string; gitDir: string; qualification: "operator-local-bare"; protectedRefs?: readonly string[] }>;
export interface PublicationGitTransport {
  inspect(target: RemotePublicationTarget, signal?: AbortSignal): Promise<PublicationObservation>;
  pushExact(candidate: VerifiedCandidate, target: RemotePublicationTarget, signal?: AbortSignal): Promise<PublicationObservation>;
}
/** Local operator bare remotes only. There is no URL/SSH/helper/GitHub fallback. */
export class LocalBareGitTransport implements PublicationGitTransport {
  constructor(private readonly registrations: readonly LocalRemoteRegistration[], private readonly options: TrustedGitOptions & { enabled?: boolean; beforePush?: () => Promise<void> }) {}
  private async remote(target: RemotePublicationTarget, signal?: AbortSignal) {
    if (this.options.enabled !== true) throw new PublicationError("provider_unavailable");
    const matches = this.registrations.filter(item => item.repositoryId === target.repositoryId && item.headOwner === target.headOwner && item.qualification === "operator-local-bare");
    if (matches.length !== 1) throw new PublicationError("access_denied");
    if (matches[0].protectedRefs && (!Array.isArray(matches[0].protectedRefs) || matches[0].protectedRefs.length > 32 || matches[0].protectedRefs.some(ref => typeof ref !== "string" || Buffer.byteLength(ref) > 512))) throw new PublicationError("invalid_input");
    if (matches[0].protectedRefs?.includes(target.headRef)) throw new PublicationError("access_denied");
    for (const ref of [target.baseRef, target.headRef]) { const valid = await runTrustedGit(["check-ref-format", `refs/heads/${ref}`], undefined, this.options, signal); if (valid.code !== 0) throw new PublicationError("invalid_input"); }
    if (target.baseRef === target.headRef) throw new PublicationError("access_denied");
    const directory = await assertTrustedBare(matches[0].gitDir, this.options, signal);
    await assertTrustedRefPaths(directory, [target.baseRef, target.headRef].map(ref => `refs/heads/${ref}`));
    return directory;
  }
  private async refs(directory: string, target: RemotePublicationTarget, signal?: AbortSignal): Promise<PublicationObservation> {
    const result = await runTrustedGit(["show-ref", "--heads"], directory, this.options, signal); if (![0, 1].includes(result.code)) throw new PublicationError("provider_unavailable");
    const refs = new Map<string, string>(); for (const line of result.stdout.trim().split("\n").filter(Boolean)) { const match = /^([a-f0-9]{40,64}) (refs\/heads\/\S+)$/.exec(line); if (!match || refs.has(match[2])) throw new PublicationError("provider_unavailable"); refs.set(match[2], match[1]); }
    const baseSha = refs.get(`refs/heads/${target.baseRef}`); if (!baseSha) throw new PublicationError("access_denied"); return Object.freeze({ baseSha, headSha: refs.get(`refs/heads/${target.headRef}`) ?? null });
  }
  async inspect(target: RemotePublicationTarget, signal?: AbortSignal) { return this.refs(await this.remote(target, signal), target, signal); }
  async pushExact(candidate: VerifiedCandidate, target: RemotePublicationTarget, signal?: AbortSignal): Promise<PublicationObservation> {
    assertVerifiedCandidate(candidate); if (protocolDigest(candidate.target) !== protocolDigest(target)) throw new PublicationError("access_denied"); const directory = await this.remote(target, signal), current = await this.refs(directory, target, signal);
    if (current.baseSha !== target.baseSha || current.headSha !== target.expectedHeadSha || !approvalMatchesExecutionBase(candidate.action, target, candidate.baseSha)) throw new PublicationError("revision_conflict");
    // A lease is a CAS, not permission to force an unrelated history. Both the
    // client ancestry guard and receive-pack reject non-fast-forward updates.
    if (target.expectedHeadSha) { const ancestor = await runTrustedGit(["merge-base", "--is-ancestor", target.expectedHeadSha, candidate.sha], candidate.gitDir, this.options, signal); if (ancestor.code !== 0) throw new PublicationError("revision_conflict"); }
    await this.options.beforePush?.();
    await this.remote(target, signal);
    await assertTrustedBare(candidate.gitDir, this.options, signal);
    // Local receive-pack does not inherit the parent's -c settings. Supply an
    // operator-only command with POSIX quoting for Git's own shell launcher;
    // no repository command, hook, remote helper or client URL participates.
    const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
    const receiver = [quote((this.options.executable ?? "git").replaceAll("\\", "/")), "-c", quote(`core.hooksPath=${path.join(path.resolve(this.options.controlDirectory), "empty-hooks").replaceAll("\\", "/")}`), "-c", "receive.denyNonFastForwards=true", "-c", "receive.fsckObjects=true", "-c", "core.fsmonitor=false", "-c", "core.useReplaceRefs=false", "receive-pack"].join(" ");
    const ref = `refs/heads/${target.headRef}`, pushed = await runTrustedGit(["push", "--porcelain", "--no-verify", `--receive-pack=${receiver}`, `--force-with-lease=${ref}:${target.expectedHeadSha ?? ""}`, directory, `${candidate.sha}:${ref}`], candidate.gitDir, this.options, signal);
    const after = await this.refs(directory, target, signal);
    if (pushed.code !== 0) { if (after.headSha !== target.expectedHeadSha) throw new PublicationError("revision_conflict"); throw new PublicationError("provider_unavailable"); }
    if (after.baseSha !== target.baseSha || after.headSha !== candidate.sha) throw new PublicationError("reconciliation_required");
    return after;
  }
}
