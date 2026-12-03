import { createPrivateKey, createSign, type KeyObject } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { policyFiles as selectPolicyFiles } from "../../contribution-policy";
import { approvalMatchesExecutionBase, protocolDigest, relativePathSchema } from "../../protocol";
import type { ProviderFeedback } from "../../protocol/publication-feedback";
import { assertVerifiedCandidate, runTrustedGit, type TrustedGitOptions, type VerifiedCandidate } from "./candidate";
import type { PublicationGitTransport, RemotePublicationTarget } from "./git-transport";
import type { DraftPullProvider } from "./publisher";
import { PublicationError, type GitHubGrantProvider, type PublicationIntent, type PublicationObservation, type RepositorySnapshot } from "./types";

/** One operator-approved repository: the App installation that covers it and the single branch AutomateCLI may push. */
export type GitHubRepositoryRegistration = Readonly<{ installationId: string; repositoryId: string; headRef: string }>;
export type GitHubAppConfiguration = Readonly<{ appId: string; privateKeyPem: string; repositories: readonly GitHubRepositoryRegistration[] }>;
type Dependencies = {
  fetch?: typeof globalThis.fetch;
  now?: () => number;
  /** Loopback fixture servers only; the hosted configuration never sets these. */
  apiBaseUrlForTests?: string;
  gitBaseUrlForTests?: string;
};
type Permissions = Partial<Record<"metadata" | "contents" | "pull_requests", "read" | "write">>;

const numericId = /^[1-9][0-9]{0,19}$/;
// Git also refuses a path component that starts with a dot or ends in .lock (git check-ref-format).
const refPattern = /^(?!.*\.\.)(?!.*\/\/)(?!.*@\{)(?!.*\/\.)(?!.*\.lock(?:\/|$))[A-Za-z0-9][A-Za-z0-9._/-]{0,199}(?<![./])$/;
const MAX_JSON_BYTES = 1_048_576, MAX_POLICY_BYTES = 65_536, MAX_POLICY_FILES = 24;
const loopback = (value: string | undefined) => {
  if (!value) return undefined;
  const url = new URL(value);
  if (url.protocol !== "http:" || !["127.0.0.1", "[::1]"].includes(url.hostname) || url.pathname !== "/" || url.search || url.hash) throw new Error("Test GitHub endpoints must be loopback base URLs.");
  return url.origin;
};
const encodePath = (value: string) => value.split("/").map(encodeURIComponent).join("/");

/** GitHub App authentication and a bounded REST client. Credentials never appear in errors, URLs or arguments. */
export class GitHubAppConnection {
  readonly qualification = "github-app" as const;
  private readonly key: KeyObject;
  private readonly appId: string;
  private readonly registrations: ReadonlyMap<string, GitHubRepositoryRegistration>;
  private readonly fetch: typeof globalThis.fetch;
  private readonly now: () => number;
  readonly apiBase: string;
  readonly gitBase: string;
  private readonly tokens = new Map<string, { token: string; expiresAt: number }>();

  static async fromKeyFile(appId: string, keyPath: string, repositories: readonly GitHubRepositoryRegistration[], dependencies: Dependencies = {}) {
    if (!isAbsolute(keyPath)) throw new Error("The GitHub App private key path must be absolute.");
    return new GitHubAppConnection({ appId, privateKeyPem: await readFile(keyPath, "utf8"), repositories }, dependencies);
  }

  constructor(configuration: GitHubAppConfiguration, dependencies: Dependencies = {}) {
    if (!numericId.test(configuration.appId)) throw new Error("The GitHub App ID must be numeric.");
    let key: KeyObject;
    try { key = createPrivateKey(configuration.privateKeyPem); } catch { throw new Error("The GitHub App private key could not be read."); }
    if (key.asymmetricKeyType !== "rsa" || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) throw new Error("The GitHub App private key must be RSA with at least 2048 bits.");
    if (!Array.isArray(configuration.repositories) || configuration.repositories.length < 1 || configuration.repositories.length > 32) throw new Error("Register between 1 and 32 repositories.");
    const registrations = new Map<string, GitHubRepositoryRegistration>();
    for (const item of configuration.repositories) {
      if (!numericId.test(item.installationId) || !numericId.test(item.repositoryId) || !refPattern.test(item.headRef) || item.headRef.endsWith(".lock") || registrations.has(item.repositoryId)) {
        throw new Error("Each repository needs numeric installation and repository IDs, a unique repository and a plain branch name.");
      }
      registrations.set(item.repositoryId, Object.freeze({ ...item }));
    }
    this.key = key;
    this.appId = configuration.appId;
    this.registrations = registrations;
    this.fetch = dependencies.fetch ?? globalThis.fetch;
    this.now = dependencies.now ?? Date.now;
    this.apiBase = loopback(dependencies.apiBaseUrlForTests) ?? "https://api.github.com";
    this.gitBase = loopback(dependencies.gitBaseUrlForTests) ?? "https://github.com";
  }

  registration(repositoryId: string, installationId?: string): GitHubRepositoryRegistration {
    const item = this.registrations.get(repositoryId);
    if (!item || (installationId !== undefined && item.installationId !== installationId)) throw new PublicationError("access_denied");
    return item;
  }

  /** RS256 App JWT: issued 60 seconds in the past to absorb clock drift, valid for 9 minutes. */
  appJwt(): string {
    const now = Math.floor(this.now() / 1000);
    const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const body = `${part({ alg: "RS256", typ: "JWT" })}.${part({ iat: now - 60, exp: now + 540, iss: this.appId })}`;
    return `${body}.${createSign("RSA-SHA256").update(body).sign(this.key).toString("base64url")}`;
  }

  async request(method: "GET" | "POST" | "PATCH", path: string, auth: { app: true } | { token: string }, options: { body?: unknown; accept?: string; maxBytes?: number; signal?: AbortSignal } = {}) {
    if (!path.startsWith("/") || path.includes("..") || /[\r\n]/.test(path)) throw new PublicationError("invalid_input");
    const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000);
    let response: Response;
    try {
      response = await this.fetch(this.apiBase + path, {
        method, redirect: "error", cache: "no-store", signal,
        headers: {
          accept: options.accept ?? "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "AutomateCLI-hosted",
          authorization: `Bearer ${"app" in auth ? this.appJwt() : auth.token}`,
          ...(options.body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      });
    } catch { throw new PublicationError("provider_unavailable"); }
    const limit = options.maxBytes ?? MAX_JSON_BYTES, chunks: Uint8Array[] = [];
    let bytes = 0, oversized = false;
    if (response.body) {
      const reader = response.body.getReader();
      try {
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          bytes += next.value.byteLength;
          if (bytes > limit) { oversized = true; break; }
          chunks.push(next.value);
        }
      } catch { throw new PublicationError("provider_unavailable"); }
      finally { await reader.cancel().catch(() => {}); }
    }
    const text = Buffer.concat(chunks).toString("utf8");
    return { status: response.status, oversized, text, json(): Record<string, unknown> {
      try { const value: unknown = JSON.parse(text); if (value && typeof value === "object") return value as Record<string, unknown>; } catch { /* handled below */ }
      throw new PublicationError("provider_unavailable");
    } };
  }

  async installation(installationId: string, signal?: AbortSignal) {
    const response = await this.request("GET", `/app/installations/${installationId}`, { app: true }, { signal });
    if (response.status === 404) throw new PublicationError("grant_revoked");
    if (response.status !== 200 || response.oversized) throw new PublicationError("provider_unavailable");
    const body = response.json(), account = body.account as Record<string, unknown> | undefined, permissions = (body.permissions ?? {}) as Record<string, unknown>;
    if (String(body.id) !== installationId || !account || !numericId.test(String(account.id))) throw new PublicationError("provider_unavailable");
    return { accountId: String(account.id), suspended: body.suspended_at !== null && body.suspended_at !== undefined, permissions };
  }

  /** A token limited to one repository and the named permissions, cached until five minutes before it expires. */
  async token(installationId: string, repositoryId: string, permissions: Permissions, signal?: AbortSignal): Promise<string> {
    this.registration(repositoryId, installationId);
    const key = `${installationId}:${repositoryId}:${protocolDigest(permissions)}`, cached = this.tokens.get(key);
    if (cached && cached.expiresAt - 5 * 60_000 > this.now()) return cached.token;
    const response = await this.request("POST", `/app/installations/${installationId}/access_tokens`, { app: true },
      { body: { repository_ids: [Number(repositoryId)], permissions }, signal });
    if (response.status === 404 || response.status === 422) throw new PublicationError("grant_revoked");
    if (response.status !== 201 || response.oversized) throw new PublicationError("provider_unavailable");
    const body = response.json(), token = body.token, expiresAt = Date.parse(String(body.expires_at));
    if (typeof token !== "string" || !/^[A-Za-z0-9_]{20,255}$/.test(token) || !Number.isFinite(expiresAt) || expiresAt <= this.now()) throw new PublicationError("provider_unavailable");
    this.tokens.set(key, { token, expiresAt });
    return token;
  }

  forget(installationId: string, repositoryId: string) {
    for (const key of [...this.tokens.keys()]) if (key.startsWith(`${installationId}:${repositoryId}:`)) this.tokens.delete(key);
  }
}

/** Reads never carry write access; the snapshot takes the permission level from the installation record. */
const readPermissions: Permissions = { metadata: "read", contents: "read" };
const writePermissions: Permissions = { metadata: "read", contents: "write", pull_requests: "write" };

async function repository(connection: GitHubAppConnection, token: string, repositoryId: string, signal?: AbortSignal) {
  const response = await connection.request("GET", `/repositories/${repositoryId}`, { token }, { signal });
  if (response.status === 404) throw new PublicationError("grant_revoked");
  if (response.status !== 200 || response.oversized) throw new PublicationError("provider_unavailable");
  const body = response.json(), owner = (body.owner as Record<string, unknown> | undefined)?.login;
  if (String(body.id) !== repositoryId || typeof owner !== "string" || typeof body.name !== "string" || typeof body.default_branch !== "string") throw new PublicationError("provider_unavailable");
  return { owner, name: body.name, private: body.private === true, defaultBranch: body.default_branch };
}

async function branch(connection: GitHubAppConnection, token: string, owner: string, name: string, ref: string, signal?: AbortSignal) {
  const response = await connection.request("GET", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/branches/${encodePath(ref)}`, { token }, { signal });
  if (response.status === 404) return null;
  if (response.status !== 200 || response.oversized) throw new PublicationError("provider_unavailable");
  const body = response.json(), sha = (body.commit as Record<string, unknown> | undefined)?.sha;
  if (body.name !== ref || typeof sha !== "string" || !/^[a-f0-9]{40,64}$/.test(sha)) throw new PublicationError("provider_unavailable");
  return { sha, protected: body.protected === true };
}

/** Feedback reads list pull requests and their discussion; they never carry contents or write access. */
const feedbackPermissions: Permissions = { metadata: "read", pull_requests: "read" };
/** The provider feedback schema holds at most 32 items; a pull request with more is refused rather than cut short. */
const MAX_FEEDBACK_ITEMS = 32, MAX_FEEDBACK_JSON_BYTES = 4 * MAX_JSON_BYTES;
const FEEDBACK_QUERY = `query($owner: String!, $name: String!, $number: Int!, $first: Int!) {
  repository(owner: $owner, name: $name) {
    databaseId
    pullRequest(number: $number) {
      number headRefOid
      reviewThreads(first: $first) { pageInfo { hasNextPage } nodes { isResolved isOutdated
        comments(first: $first) { pageInfo { hasNextPage } nodes { databaseId author { login __typename } body path line originalLine createdAt commit { oid } } } } }
      comments(first: $first) { pageInfo { hasNextPage } nodes { databaseId author { login __typename } body createdAt } }
      reviews(first: $first) { pageInfo { hasNextPage } nodes { databaseId author { login __typename } body submittedAt createdAt commit { oid } } }
    }
  }
}`;
type FeedbackItem = ProviderFeedback["items"][number];
type Node = Record<string, any>;
const shaPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

/** Cuts text to a UTF-8 byte budget on a code-point boundary and drops NUL, so the schema never rejects it. */
function boundedText(value: unknown, maximum: number): string {
  const clean = String(value ?? "").replace(/\0/g, "").trim();
  if (Buffer.byteLength(clean) <= maximum) return clean;
  let out = "", used = 0;
  for (const point of clean) { const size = Buffer.byteLength(point); if (used + size > maximum - 3) break; out += point; used += size; }
  return `${out}…`;
}

/** One GraphQL connection page; more pages than one bounded request means the snapshot would be partial. */
function connection(value: unknown): Node[] {
  const page = value as Node | null | undefined;
  if (!page || !Array.isArray(page.nodes) || typeof page.pageInfo?.hasNextPage !== "boolean") throw new PublicationError("provider_unavailable");
  if (page.pageInfo.hasNextPage || page.nodes.length > MAX_FEEDBACK_ITEMS) throw new PublicationError("provider_unavailable");
  return (page.nodes as unknown[]).filter((node): node is Node => !!node && typeof node === "object");
}

function feedbackAuthor(author: Node | null | undefined) {
  // A deleted account appears as a null author; GitHub shows it as "ghost".
  const login = typeof author?.login === "string" && author.login ? author.login : "ghost";
  return { author: boundedText(login, 80) || "ghost", bot: author?.__typename === "Bot" || /\[bot\]$/i.test(login) };
}

function feedbackTime(value: unknown): string {
  const time = typeof value === "string" ? Date.parse(value) : Number.NaN;
  if (!Number.isFinite(time)) throw new PublicationError("provider_unavailable");
  return new Date(time).toISOString();
}

function feedbackId(prefix: string, value: unknown): string {
  if (!Number.isSafeInteger(value) || (value as number) < 1) throw new PublicationError("provider_unavailable");
  return `${prefix}-${value}`;
}

/** Builds repository snapshots from the live GitHub App installation. */
export class GitHubAppGrantProvider implements GitHubGrantProvider {
  readonly qualification = "github-app" as const;
  constructor(private readonly connection: GitHubAppConnection) {}

  async refresh(installationId: string, repositoryId: string, signal: AbortSignal): Promise<RepositorySnapshot> {
    const registration = this.connection.registration(repositoryId, installationId);
    const installation = await this.connection.installation(installationId, signal);
    if (installation.suspended) throw new PublicationError("grant_revoked");
    const granted = installation.permissions, contents = granted.contents === "write" ? "write" : granted.contents === "read" ? "read" : "none";
    if (contents === "none") throw new PublicationError("grant_revoked");
    const token = await this.connection.token(installationId, repositoryId, readPermissions, signal);
    const repo = await repository(this.connection, token, repositoryId, signal);
    const base = await branch(this.connection, token, repo.owner, repo.name, repo.defaultBranch, signal);
    if (!base) throw new PublicationError("provider_unavailable");
    const head = await branch(this.connection, token, repo.owner, repo.name, registration.headRef, signal);
    const { files, errors } = await this.policy(token, repo.owner, repo.name, base.sha, signal);
    return {
      installationId, accountId: installation.accountId, repositoryId, headRepositoryId: repositoryId, owner: repo.owner, name: repo.name, private: repo.private,
      thirdPartyFork: false, permissions: { contents, pullRequests: granted.pull_requests === "write" ? "write" : "none" },
      headProtected: registration.headRef === repo.defaultBranch || head?.protected === true, baseRef: repo.defaultBranch, baseSha: base.sha,
      headOwner: repo.owner, headRef: registration.headRef, headSha: head?.sha ?? null, policyFiles: files, policyReadErrors: errors, suspended: false, revoked: false,
    };
  }

  /** Contribution rules are read only at the exact base commit. Unreadable files are recorded, never guessed. */
  private async policy(token: string, owner: string, name: string, sha: string, signal: AbortSignal) {
    const repoPath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`, errors: string[] = [], files: Record<string, string> = {};
    const tree = await this.connection.request("GET", `${repoPath}/git/trees/${sha}?recursive=1`, { token }, { signal, maxBytes: 8 * MAX_JSON_BYTES });
    if (tree.status !== 200 || tree.oversized) return { files, errors: ["The repository file list could not be read."] };
    const body = tree.json();
    if (body.truncated === true) errors.push("The repository file list was truncated.");
    const paths = Array.isArray(body.tree) ? body.tree.flatMap(item => item && typeof item === "object" && (item as { type?: unknown }).type === "blob" && typeof (item as { path?: unknown }).path === "string" ? [(item as { path: string }).path] : []) : [];
    const wanted = selectPolicyFiles(paths);
    if (wanted.length > MAX_POLICY_FILES) errors.push(`Only the first ${MAX_POLICY_FILES} contribution files were read.`);
    for (const file of wanted.slice(0, MAX_POLICY_FILES)) {
      const response = await this.connection.request("GET", `${repoPath}/contents/${encodePath(file)}?ref=${sha}`, { token }, { signal, accept: "application/vnd.github.raw+json", maxBytes: MAX_POLICY_BYTES });
      if (response.status !== 200 || response.oversized) errors.push(`${file} could not be read.`);
      else files[file] = response.text;
    }
    return { files, errors };
  }

  /**
   * Review feedback for one pull request at one exact head commit. Inline threads (with resolution and outdated
   * state), conversation comments and review summaries come from one bounded GraphQL request; anything that
   * would need a second page is refused, because a partial snapshot could hide the comment that matters.
   */
  async readFeedback(target: Pick<ProviderFeedback, "installationId" | "repositoryId" | "pullNumber" | "headSha">, signal: AbortSignal): Promise<ProviderFeedback> {
    const { installationId, repositoryId, pullNumber, headSha } = target;
    if (!Number.isSafeInteger(pullNumber) || pullNumber < 1 || !shaPattern.test(headSha)) throw new PublicationError("invalid_input");
    this.connection.registration(repositoryId, installationId);
    const token = await this.connection.token(installationId, repositoryId, feedbackPermissions, signal);
    const repo = await repository(this.connection, token, repositoryId, signal);
    const pull = await this.connection.request("GET", `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/pulls/${pullNumber}`, { token }, { signal });
    if (pull.status === 404) throw new PublicationError("not_found");
    if (pull.status !== 200 || pull.oversized) throw new PublicationError("provider_unavailable");
    const live = pull.json() as Node;
    if (live.number !== pullNumber || String(live.base?.repo?.id) !== repositoryId || typeof live.head?.sha !== "string") throw new PublicationError("provider_unavailable");
    if (live.head.sha !== headSha) throw new PublicationError("revision_conflict");

    const response = await this.connection.request("POST", "/graphql", { token }, { signal, maxBytes: MAX_FEEDBACK_JSON_BYTES,
      body: { query: FEEDBACK_QUERY, variables: { owner: repo.owner, name: repo.name, number: pullNumber, first: MAX_FEEDBACK_ITEMS } } });
    if (response.status !== 200 || response.oversized) throw new PublicationError("provider_unavailable");
    const body = response.json() as Node;
    if (Array.isArray(body.errors) && body.errors.length) throw new PublicationError("provider_unavailable");
    const repositoryNode = body.data?.repository as Node | null | undefined, pullNode = repositoryNode?.pullRequest as Node | null | undefined;
    if (!repositoryNode || String(repositoryNode.databaseId) !== repositoryId || !pullNode || pullNode.number !== pullNumber) throw new PublicationError("provider_unavailable");
    // The head can move between the two reads; the snapshot is only valid for the exact commit that was asked for.
    if (pullNode.headRefOid !== headSha) throw new PublicationError("revision_conflict");

    const items: FeedbackItem[] = [];
    for (const thread of connection(pullNode.reviewThreads)) {
      if (typeof thread.isResolved !== "boolean" || typeof thread.isOutdated !== "boolean") throw new PublicationError("provider_unavailable");
      for (const comment of connection(thread.comments)) {
        const commit = typeof comment.commit?.oid === "string" && shaPattern.test(comment.commit.oid) ? comment.commit.oid as string : undefined;
        const path = relativePathSchema.safeParse(comment.path), line = [comment.line, comment.originalLine].find(value => Number.isSafeInteger(value) && value > 0 && value <= 10_000_000);
        items.push({ id: feedbackId("inline", comment.databaseId), kind: "inline", ...feedbackAuthor(comment.author), body: boundedText(comment.body, 800) || "[empty comment]",
          // A path the schema cannot hold is left out together with the commit, so the item reads as unbound rather than actionable.
          ...(path.success ? { file: path.data, ...(line ? { line } : {}), ...(commit ? { commitSha: commit } : {}) } : {}),
          at: feedbackTime(comment.createdAt), stale: thread.isOutdated || commit !== headSha, resolved: thread.isResolved });
      }
    }
    for (const comment of connection(pullNode.comments)) {
      items.push({ id: feedbackId("comment", comment.databaseId), kind: "comment", ...feedbackAuthor(comment.author), body: boundedText(comment.body, 800) || "[empty comment]",
        at: feedbackTime(comment.createdAt), stale: false, resolved: false });
    }
    for (const review of connection(pullNode.reviews)) {
      // Approvals without text and the wrappers GitHub creates around inline-only reviews carry no summary to act on.
      const text = boundedText(review.body, 800);
      if (!text) continue;
      const commit = typeof review.commit?.oid === "string" && shaPattern.test(review.commit.oid) ? review.commit.oid as string : undefined;
      items.push({ id: feedbackId("review", review.databaseId), kind: "review", ...feedbackAuthor(review.author), body: text,
        at: feedbackTime(review.submittedAt ?? review.createdAt), ...(commit ? { commitSha: commit } : {}), stale: commit !== undefined && commit !== headSha, resolved: false });
    }
    if (items.length > MAX_FEEDBACK_ITEMS || new Set(items.map(item => item.id)).size !== items.length) throw new PublicationError("provider_unavailable");
    items.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
    return { installationId, repositoryId, pullNumber, headSha, complete: true, items };
  }
}

function target(intent: PublicationIntent): RemotePublicationTarget {
  if (intent.approval.target.kind !== "remote-pr") throw new PublicationError("approval_invalid");
  return intent.approval.target;
}

/** Draft pull requests from the registered branch in the same repository. */
export class GitHubDraftPullProvider implements DraftPullProvider {
  readonly qualification = "github-app" as const;
  constructor(private readonly connection: GitHubAppConnection) {}

  private async context(intent: PublicationIntent, signal: AbortSignal) {
    const grant = intent.grant, goal = target(intent), registration = this.connection.registration(grant.repositoryId, grant.installationId);
    if (goal.repositoryId !== grant.repositoryId || goal.headRef !== registration.headRef || goal.headOwner !== grant.owner) throw new PublicationError("access_denied");
    const token = await this.connection.token(grant.installationId, grant.repositoryId, writePermissions, signal);
    return { token, goal, repoPath: `/repos/${encodeURIComponent(grant.owner)}/${encodeURIComponent(grant.name)}`, owner: grant.owner, name: grant.name };
  }

  private async refs(context: Awaited<ReturnType<GitHubDraftPullProvider["context"]>>, signal: AbortSignal) {
    const base = await branch(this.connection, context.token, context.owner, context.name, context.goal.baseRef, signal);
    if (!base) throw new PublicationError("provider_unavailable");
    const head = await branch(this.connection, context.token, context.owner, context.name, context.goal.headRef, signal);
    return { baseSha: base.sha, headSha: head?.sha ?? null };
  }

  private pull(value: unknown, repositoryId: string): NonNullable<PublicationObservation["pull"]> {
    const pull = value as Record<string, any>;
    const number = pull?.number, headSha = pull?.head?.sha, headOwner = pull?.head?.repo?.owner?.login ?? pull?.head?.user?.login;
    if (!Number.isSafeInteger(number) || number < 1 || typeof headSha !== "string" || typeof headOwner !== "string" || typeof pull.head?.ref !== "string" || typeof pull.base?.ref !== "string" ||
      String(pull.base?.repo?.id) !== repositoryId || !["open", "closed"].includes(pull.state) || typeof pull.html_url !== "string") throw new PublicationError("provider_unavailable");
    return { id: number, state: pull.merged_at ? "merged" : pull.state, draft: pull.draft === true, repositoryId, headOwner, headRef: pull.head.ref, baseRef: pull.base.ref,
      headSha, title: String(pull.title ?? "").slice(0, 200), body: String(pull.body ?? "").slice(0, 20_000), url: pull.html_url };
  }

  async inspect(intent: PublicationIntent, signal: AbortSignal): Promise<readonly PublicationObservation[]> {
    const context = await this.context(intent, signal), refs = await this.refs(context, signal);
    // Only open pull requests: the single registered branch is reused, so closed and merged ones from earlier
    // publications would otherwise block every later draft and eventually exceed the bounded page.
    const query = new URLSearchParams({ state: "open", head: `${context.goal.headOwner}:${context.goal.headRef}`, base: context.goal.baseRef, per_page: "20" });
    const response = await this.connection.request("GET", `${context.repoPath}/pulls?${query}`, { token: context.token }, { signal });
    if (response.status !== 200 || response.oversized) throw new PublicationError("provider_unavailable");
    let list: unknown;
    try { list = JSON.parse(response.text); } catch { throw new PublicationError("provider_unavailable"); }
    if (!Array.isArray(list) || list.length >= 20) throw new PublicationError("provider_unavailable");
    // With no pull request the branch refs alone are the observation, so reconciliation can confirm a push that never reached PR creation.
    if (!list.length) return [Object.freeze({ ...refs })];
    return list.map(item => Object.freeze({ ...refs, pull: this.pull(item, intent.grant.repositoryId) }));
  }

  async createDraft(intent: PublicationIntent, _operationId: string, signal: AbortSignal): Promise<PublicationObservation> {
    const context = await this.context(intent, signal);
    const response = await this.connection.request("POST", `${context.repoPath}/pulls`, { token: context.token }, { signal,
      body: { title: intent.approval.title, body: intent.approval.body, head: context.goal.headRef, base: context.goal.baseRef, draft: true, maintainer_can_modify: false } });
    if (response.status !== 201 || response.oversized) throw new PublicationError("provider_unavailable");
    return Object.freeze({ ...await this.refs(context, signal), pull: this.pull(response.json(), intent.grant.repositoryId) });
  }

  async updateDraft(intent: PublicationIntent, pullId: number, _operationId: string, signal: AbortSignal): Promise<PublicationObservation> {
    if (!Number.isSafeInteger(pullId) || pullId < 1) throw new PublicationError("invalid_input");
    const context = await this.context(intent, signal);
    const response = await this.connection.request("PATCH", `${context.repoPath}/pulls/${pullId}`, { token: context.token }, { signal,
      body: { title: intent.approval.title, body: intent.approval.body } });
    if (response.status !== 200 || response.oversized) throw new PublicationError("provider_unavailable");
    return Object.freeze({ ...await this.refs(context, signal), pull: this.pull(response.json(), intent.grant.repositoryId) });
  }
}

/** Pushes the exact verified candidate to the registered branch over HTTPS with a short-lived installation token. */
export class GitHubHttpsGitTransport implements PublicationGitTransport {
  constructor(private readonly connection: GitHubAppConnection, private readonly options: TrustedGitOptions & { enabled?: boolean; beforePush?: () => Promise<void> }) {}

  private async context(goal: RemotePublicationTarget, signal?: AbortSignal) {
    if (this.options.enabled !== true) throw new PublicationError("provider_unavailable");
    const registration = this.connection.registration(goal.repositoryId);
    if (goal.headRef !== registration.headRef || goal.baseRef === goal.headRef) throw new PublicationError("access_denied");
    const token = await this.connection.token(registration.installationId, goal.repositoryId, writePermissions, signal);
    const repo = await repository(this.connection, token, goal.repositoryId, signal);
    if (repo.owner !== goal.headOwner) throw new PublicationError("access_denied");
    return { token, repo };
  }

  private async refs(goal: RemotePublicationTarget, context: Awaited<ReturnType<GitHubHttpsGitTransport["context"]>>, signal?: AbortSignal): Promise<PublicationObservation> {
    const base = await branch(this.connection, context.token, context.repo.owner, context.repo.name, goal.baseRef, signal);
    if (!base) throw new PublicationError("access_denied");
    const head = await branch(this.connection, context.token, context.repo.owner, context.repo.name, goal.headRef, signal);
    if (head?.protected) throw new PublicationError("access_denied");
    return Object.freeze({ baseSha: base.sha, headSha: head?.sha ?? null });
  }

  async inspect(goal: RemotePublicationTarget, signal?: AbortSignal) { return this.refs(goal, await this.context(goal, signal), signal); }

  async pushExact(candidate: VerifiedCandidate, goal: RemotePublicationTarget, signal?: AbortSignal): Promise<PublicationObservation> {
    assertVerifiedCandidate(candidate);
    if (protocolDigest(candidate.target) !== protocolDigest(goal)) throw new PublicationError("access_denied");
    const context = await this.context(goal, signal), current = await this.refs(goal, context, signal);
    if (current.baseSha !== goal.baseSha || current.headSha !== goal.expectedHeadSha || !approvalMatchesExecutionBase(candidate.action, goal, candidate.baseSha)) throw new PublicationError("revision_conflict");
    if (goal.expectedHeadSha) {
      const ancestor = await runTrustedGit(["merge-base", "--is-ancestor", goal.expectedHeadSha, candidate.sha], candidate.gitDir, this.options, signal);
      if (ancestor.code !== 0) throw new PublicationError("revision_conflict");
    }
    await this.options.beforePush?.();
    const url = `${this.connection.gitBase}/${encodeURIComponent(context.repo.owner)}/${encodeURIComponent(context.repo.name)}.git`;
    const basic = Buffer.from(`x-access-token:${context.token}`).toString("base64");
    const ref = `refs/heads/${goal.headRef}`;
    const pushed = await runTrustedGit(["push", "--porcelain", "--no-verify", `--force-with-lease=${ref}:${goal.expectedHeadSha ?? ""}`, url, `${candidate.sha}:${ref}`], candidate.gitDir, this.options, signal, {
      config: {
        "http.extraHeader": `Authorization: Basic ${basic}`, "http.followRedirects": "false", "core.askPass": "", "push.gpgSign": "false",
      },
      // Loopback plain HTTP exists only for the test fake; the configured GitHub base is always HTTPS.
      allowProtocol: this.connection.gitBase.startsWith("https:") ? "https" : "http",
    });
    let after = await this.refs(goal, context, signal);
    for (let attempt = 0; attempt < 3 && pushed.code === 0 && after.headSha !== candidate.sha; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 500));
      after = await this.refs(goal, context, signal);
    }
    if (pushed.code !== 0) {
      if (after.headSha !== goal.expectedHeadSha) throw new PublicationError("revision_conflict");
      throw new PublicationError("provider_unavailable");
    }
    if (after.baseSha !== goal.baseSha || after.headSha !== candidate.sha) throw new PublicationError("reconciliation_required");
    return after;
  }
}

/** Keeps an operator-owned bare store per repository with the approved base commit, fetched read-only from GitHub. */
export class GitHubBaseStore {
  constructor(private readonly connection: GitHubAppConnection, private readonly options: TrustedGitOptions) {}

  async ensure(gitDir: string, goal: RemotePublicationTarget, signal?: AbortSignal): Promise<void> {
    const registration = this.connection.registration(goal.repositoryId);
    if (!refPattern.test(goal.baseRef)) throw new PublicationError("invalid_input");
    const present = await runTrustedGit(["rev-parse", "--is-bare-repository"], gitDir, this.options, signal).catch(() => ({ code: 1, stdout: "" }));
    if (present.code !== 0 || present.stdout.trim() !== "true") {
      const created = await runTrustedGit(["init", "--bare", "--quiet", gitDir], undefined, this.options, signal);
      if (created.code !== 0) throw new PublicationError("provider_unavailable");
    }
    const has = async () => (await runTrustedGit(["cat-file", "-e", `${goal.baseSha}^{commit}`], gitDir, this.options, signal)).code === 0;
    if (await has()) return;
    const token = await this.connection.token(registration.installationId, goal.repositoryId, readPermissions, signal);
    const repo = await repository(this.connection, token, goal.repositoryId, signal);
    const url = `${this.connection.gitBase}/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}.git`;
    const fetched = await runTrustedGit(["fetch", "--no-tags", "--no-write-fetch-head", "--quiet", url, `+refs/heads/${goal.baseRef}:refs/heads/${goal.baseRef}`], gitDir, this.options, signal, {
      config: { "http.extraHeader": `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`, "http.followRedirects": "false", "core.askPass": "" },
      allowProtocol: this.connection.gitBase.startsWith("https:") ? "https" : "http",
    });
    if (fetched.code !== 0) throw new PublicationError("provider_unavailable");
    // A base that is no longer reachable from the branch was force-pushed away; the approval is stale.
    if (!await has()) throw new PublicationError("revision_conflict");
  }
}
