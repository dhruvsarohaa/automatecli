import path from "node:path";
import type { Pool } from "pg";
import type { ArtifactCoordinator } from "../artifacts/coordinator";
import type { LocalPrivateArtifactProvider } from "../artifacts/provider";
import type { ExecutionState } from "../../protocol";
import { CandidateObjectSource, type CandidateAuthority } from "./candidate";
import { GitHubAppConnection, GitHubAppGrantProvider, GitHubBaseStore, GitHubDraftPullProvider, GitHubHttpsGitTransport, type GitHubRepositoryRegistration } from "./github-app";
import { PublicationGrantService } from "./grants";
import { PostgresPublicationService } from "./ledger";
import { TrustedPublisher } from "./publisher";
import { PublicationError, type PublicationClaim, type PublicationIntent } from "./types";

export type LivePublicationConfiguration = Readonly<{
  appId: string; keyFile: string; repositories: readonly GitHubRepositoryRegistration[]; storeDirectory: string;
}>;

/** Reads the live publication settings. Publication stays off unless HOSTED_PUBLICATION_LIVE=1 is set explicitly. */
export function livePublicationConfiguration(environment: NodeJS.ProcessEnv): LivePublicationConfiguration | undefined {
  if (environment.HOSTED_PUBLICATION_LIVE !== "1") return undefined;
  const need = (key: string) => { const value = environment[key]?.trim(); if (!value) throw Error(`Missing hosted configuration: ${key}`); return value; };
  let repositories: unknown;
  try { repositories = JSON.parse(need("HOSTED_GITHUB_REPOSITORIES")); } catch (error) { if ((error as Error).message.startsWith("Missing")) throw error; throw Error("HOSTED_GITHUB_REPOSITORIES must be a JSON list."); }
  if (!Array.isArray(repositories)) throw Error("HOSTED_GITHUB_REPOSITORIES must be a JSON list.");
  const storeDirectory = need("HOSTED_PUBLISHER_STORE_DIRECTORY"), keyFile = need("HOSTED_GITHUB_APP_KEY_FILE");
  if (!path.isAbsolute(storeDirectory) || !path.isAbsolute(keyFile)) throw Error("The publisher store and GitHub App key paths must be absolute.");
  return { appId: need("HOSTED_GITHUB_APP_ID"), keyFile, storeDirectory,
    repositories: repositories.map(item => ({ installationId: String(item?.installationId ?? ""), repositoryId: String(item?.repositoryId ?? ""), headRef: String(item?.headRef ?? "") })) };
}

/** Finds the job for a completed execution attempt so confirmed evidence can be resolved independently. */
async function claimFor(pool: Pool, state: ExecutionState) {
  const { rows: [row] } = await pool.query("SELECT job_id FROM automatecli.job_attempts WHERE tenant_id=$1 AND workspace_id=$2 AND id=$3", [state.job.scope.tenantId, state.job.scope.workspaceId, state.job.scope.attemptId]);
  if (!row || !state.lease) throw new PublicationError("approval_invalid");
  return { jobId: row.job_id as string, attemptId: state.job.scope.attemptId, job: state.job, state, lease: state.lease, heartbeatSeconds: 15 };
}

export async function createLivePublication(configuration: LivePublicationConfiguration, pool: Pool, artifacts: ArtifactCoordinator, dependencies: { apiBaseUrlForTests?: string; gitBaseUrlForTests?: string } = {}) {
  const connection = await GitHubAppConnection.fromKeyFile(configuration.appId, configuration.keyFile, configuration.repositories, dependencies);
  const pulls = new GitHubDraftPullProvider(connection);
  const grants = new PublicationGrantService(pool, new GitHubAppGrantProvider(connection), { live: true });
  const evidence = async (state: ExecutionState) => artifacts.resolveCompleted(await claimFor(pool, state));
  const publication = new PostgresPublicationService(pool, grants, evidence, (intent, signal) => pulls.inspect(intent, signal));
  return { connection, grants, publication, pulls };
}

export type LivePublication = Awaited<ReturnType<typeof createLivePublication>>;

/** Publishes each newly approved operation once, through the exact-candidate publisher. */
export class LivePublisher {
  private readonly gitOptions;
  private readonly transport: GitHubHttpsGitTransport;
  private readonly bases: GitHubBaseStore;
  constructor(private readonly live: LivePublication, private readonly pool: Pool, private readonly artifacts: ArtifactCoordinator,
    private readonly bytes: LocalPrivateArtifactProvider, private readonly storeDirectory: string, private readonly workerId: string) {
    this.gitOptions = { controlDirectory: path.join(storeDirectory, "control"), enabled: true, timeoutMilliseconds: 30_000 } as const;
    this.transport = new GitHubHttpsGitTransport(live.connection, this.gitOptions);
    this.bases = new GitHubBaseStore(live.connection, this.gitOptions);
  }

  /** The job's current state and authority, with confirmed evidence resolved again from the artifact store. */
  private async candidate(intent: PublicationIntent): Promise<CandidateAuthority> {
    const { rows: [job] } = await this.pool.query("SELECT state_json, authority_json FROM automatecli.jobs WHERE tenant_id=$1 AND workspace_id=$2 AND id=$3",
      [intent.scope.tenantId, intent.scope.workspaceId, intent.jobId]);
    if (!job) throw new PublicationError("approval_invalid");
    return { state: job.state_json, authority: job.authority_json, artifacts: await this.artifacts.resolveCompleted(await claimFor(this.pool, job.state_json)) };
  }

  async publish(claim: PublicationClaim, signal?: AbortSignal) {
    const grant = claim.intent.grant, target = claim.intent.approval.target;
    if (target.kind !== "remote-pr") throw new PublicationError("approval_invalid");
    const gitDir = path.join(this.storeDirectory, `repository-${grant.repositoryId}.git`);
    await this.bases.ensure(gitDir, target, signal);
    const objects = new CandidateObjectSource([{ binding: { tenantId: grant.tenantId, workspaceId: grant.workspaceId, projectId: grant.projectId }, grantId: grant.id,
      repositoryId: grant.repositoryId, gitDir, qualification: "operator-local-base" }], intent => this.candidate(intent),
      { ...this.gitOptions, readArtifact: (descriptor, abort) => this.bytes.read(descriptor, abort) });
    return new TrustedPublisher(this.live.publication, objects, this.transport, this.live.pulls, { enabled: true, live: true }).publish(claim);
  }

  /**
   * One sweep: claims each unfinished operation that has no live lease and publishes it. Operations that
   * reconciliation returned to `prepared` or `branch-confirmed` resume; an expired lease (a crashed worker or a
   * failure before publication started) is handed to the claim, which moves it to reconciliation-required.
   */
  async sweep(signal?: AbortSignal) {
    const { rows } = await this.pool.query<{ id: string }>("SELECT id FROM automatecli.publication_operations WHERE stage IN ('prepared','push-intent','branch-confirmed','pr-intent','pr-confirmed') AND (lease_id IS NULL OR lease_expires_at<=clock_timestamp()) ORDER BY created_at, id LIMIT 10");
    let completed = 0, failed = 0;
    for (const { id } of rows) {
      if (signal?.aborted) break;
      // One operation that cannot be claimed must not stop the rest of the sweep.
      try { const claim = await this.live.publication.claim(id, this.workerId); if (!claim) continue; await this.publish(claim, signal); completed++; } catch { failed++; }
    }
    return { completed, failed };
  }
}
