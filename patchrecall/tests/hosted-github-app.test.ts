import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, realpath, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { GitHubAppConnection, GitHubAppGrantProvider, GitHubDraftPullProvider } from "../server/hosted/publication/github-app";
import { PublicationError, type PublicationIntent } from "../server/hosted/publication/types";
import { providerFeedback } from "../server/protocol/publication-feedback";
import { startFakeGitHub, type FakeInstallation } from "./fixtures/fake-github";

const app = generateKeyPairSync("rsa", { modulusLength: 2048 }), stranger = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = (key: typeof app.privateKey) => key.export({ format: "pem", type: "pkcs8" }).toString();
const refusal = (code: string) => (error: unknown) => error instanceof PublicationError && error.code === code;
const signal = () => AbortSignal.timeout(20_000);

async function world(t: { after(fn: () => Promise<void>): void }, installationOverrides: Partial<FakeInstallation> = {}, options: { protectedHead?: boolean } = {}) {
  const root = await mkdtemp(path.join(await realpath(tmpdir()), "automatecli-github-app-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const work = path.join(root, "work"), bare = path.join(root, "repository.git");
  const git = (args: string[], cwd = work) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: path.join(root, "none"), GIT_CONFIG_NOSYSTEM: "1" } }).trim();
  await mkdir(work);
  git(["init", "-b", "main"]); git(["config", "user.name", "Fixture"]); git(["config", "user.email", "fixture@example.test"]);
  await writeFile(path.join(work, "CONTRIBUTING.md"), "AI-assisted contributions are welcome when disclosed.\n");
  await writeFile(path.join(work, "README.md"), "Fixture repository.\n");
  await mkdir(path.join(work, "src")); await writeFile(path.join(work, "src", "index.ts"), "export const value = 1;\n");
  git(["add", "."]); git(["commit", "-m", "baseline"]);
  const baseSha = git(["rev-parse", "HEAD"]);
  git(["init", "--bare", bare], root); git(["push", bare, "main:refs/heads/main"]);
  const installation: FakeInstallation = { id: 77, accountId: 9001, permissions: { metadata: "read", contents: "write", pull_requests: "write" }, repositoryIds: [424242], ...installationOverrides };
  const fake = await startFakeGitHub({ appId: "12345", publicKey: app.publicKey, installation,
    repositories: [{ id: 424242, owner: "owner", name: "repository", defaultBranch: "main", gitDir: bare, protectedBranches: options.protectedHead ? ["automatecli/fixes"] : [] }] });
  t.after(() => fake.close());
  const connection = new GitHubAppConnection({ appId: "12345", privateKeyPem: pem(app.privateKey), repositories: [{ installationId: "77", repositoryId: "424242", headRef: "automatecli/fixes" }] },
    { apiBaseUrlForTests: fake.base, gitBaseUrlForTests: fake.base });
  return { root, work, bare, git, baseSha, fake, connection };
}

test("grant refresh reads the live repository through a narrowed, cached installation token", async t => {
  const w = await world(t);
  const provider = new GitHubAppGrantProvider(w.connection);
  const snapshot = await provider.refresh("77", "424242", signal());
  assert.deepEqual({ ...snapshot, policyFiles: Object.keys(snapshot.policyFiles).sort() }, {
    installationId: "77", accountId: "9001", repositoryId: "424242", headRepositoryId: "424242", owner: "owner", name: "repository", private: false, thirdPartyFork: false,
    permissions: { contents: "write", pullRequests: "write" }, headProtected: false, baseRef: "main", baseSha: w.baseSha, headOwner: "owner", headRef: "automatecli/fixes",
    headSha: null, policyFiles: ["CONTRIBUTING.md", "README.md"], policyReadErrors: [], suspended: false, revoked: false });
  assert.match(snapshot.policyFiles["CONTRIBUTING.md"], /AI-assisted contributions are welcome/);
  await provider.refresh("77", "424242", signal());
  assert.equal(w.fake.tokens.size, 1, "the installation token is reused until near expiry");
  const [token] = [...w.fake.tokens.values()];
  assert.deepEqual(token.repositoryIds, [424242]);
  assert.deepEqual(token.permissions, { metadata: "read", contents: "read" }, "reads never request write access");
  for (const entry of w.fake.log) assert.doesNotMatch(entry.path, /ghs_|token=/);
  assert.ok(w.fake.log.filter(entry => entry.path.startsWith("/app/")).every(entry => entry.auth === "Bearer"));
});

test("missing permissions, suspension, protection and unregistered repositories are reported, never guessed", async t => {
  await t.test("no pull-request permission", async t => {
    const w = await world(t, { permissions: { metadata: "read", contents: "write" } });
    assert.equal((await new GitHubAppGrantProvider(w.connection).refresh("77", "424242", signal())).permissions.pullRequests, "none");
  });
  await t.test("suspended installation", async t => {
    const w = await world(t, { suspended: true });
    await assert.rejects(new GitHubAppGrantProvider(w.connection).refresh("77", "424242", signal()), refusal("grant_revoked"));
  });
  await t.test("protected head branch", async t => {
    const w = await world(t, {}, { protectedHead: true });
    w.git(["push", w.bare, "main:refs/heads/automatecli/fixes"]);
    const snapshot = await new GitHubAppGrantProvider(w.connection).refresh("77", "424242", signal());
    assert.equal(snapshot.headProtected, true); assert.equal(snapshot.headSha, w.baseSha);
  });
  await t.test("unregistered repository or installation", async t => {
    const w = await world(t), provider = new GitHubAppGrantProvider(w.connection);
    await assert.rejects(provider.refresh("77", "999", signal()), refusal("access_denied"));
    await assert.rejects(provider.refresh("78", "424242", signal()), refusal("access_denied"));
  });
  await t.test("an App key the server does not know", async t => {
    const w = await world(t);
    const impostor = new GitHubAppConnection({ appId: "12345", privateKeyPem: pem(stranger.privateKey), repositories: [{ installationId: "77", repositoryId: "424242", headRef: "automatecli/fixes" }] },
      { apiBaseUrlForTests: w.fake.base });
    await assert.rejects(new GitHubAppGrantProvider(impostor).refresh("77", "424242", signal()), refusal("provider_unavailable"));
  });
});

test("provider failures, redirects and oversized replies fail closed without exposing credentials", async t => {
  const w = await world(t), provider = new GitHubAppGrantProvider(w.connection);
  for (const set of [() => { w.fake.state.failNext = 1; }, () => { w.fake.state.redirectNext = true; }, () => { w.fake.state.oversizedNext = true; }]) {
    set();
    await assert.rejects(provider.refresh("77", "424242", signal()), (error: unknown) => {
      assert.ok(error instanceof PublicationError);
      assert.ok(["provider_unavailable", "grant_revoked"].includes(error.code));
      assert.doesNotMatch(String(error.stack), /ghs_|BEGIN PRIVATE KEY|Bearer/);
      return true;
    });
    w.fake.state.failNext = 0; w.fake.state.redirectNext = false; w.fake.state.oversizedNext = false;
  }
  assert.equal((await provider.refresh("77", "424242", signal())).baseSha, w.baseSha, "the next call recovers");
});

test("draft pull requests are created, listed and updated only on the registered branch", async t => {
  const w = await world(t);
  await writeFile(path.join(w.work, "src", "index.ts"), "export const value = 2;\n");
  w.git(["commit", "-am", "fix: candidate"]);
  const candidate = w.git(["rev-parse", "HEAD"]);
  w.git(["push", w.bare, `${candidate}:refs/heads/automatecli/fixes`]);
  const target = { kind: "remote-pr", repositoryId: "424242", grantId: "grant", baseRef: "main", baseSha: w.baseSha, headOwner: "owner", headRef: "automatecli/fixes", expectedHeadSha: null };
  const intent = { grant: { installationId: "77", repositoryId: "424242", owner: "owner", name: "repository" }, approval: { target, title: "Fix value", body: "Checked by AutomateCLI." } } as unknown as PublicationIntent;
  const pulls = new GitHubDraftPullProvider(w.connection);
  assert.deepEqual(await pulls.inspect(intent, signal()), [{ baseSha: w.baseSha, headSha: candidate }], "with no pull request the branch refs are still observed");
  const created = await pulls.createDraft(intent, "operation", signal());
  assert.deepEqual(created, { baseSha: w.baseSha, headSha: candidate, pull: { id: 1, state: "open", draft: true, repositoryId: "424242", headOwner: "owner",
    headRef: "automatecli/fixes", baseRef: "main", headSha: candidate, title: "Fix value", body: "Checked by AutomateCLI.", url: "https://github.com/owner/repository/pull/1" } });
  assert.equal((await pulls.inspect(intent, signal())).length, 1);
  const updated = await pulls.updateDraft({ ...intent, approval: { ...intent.approval, title: "Fix value (follow-up)" } } as PublicationIntent, 1, "operation-2", signal());
  assert.equal(updated.pull?.title, "Fix value (follow-up)");
  assert.deepEqual([...w.fake.tokens.values()].at(-1)?.permissions, { metadata: "read", contents: "write", pull_requests: "write" });
  const elsewhere = { ...intent, approval: { ...intent.approval, target: { ...target, headRef: "main" } } } as unknown as PublicationIntent;
  await assert.rejects(pulls.createDraft(elsewhere, "operation-3", signal()), refusal("access_denied"));
  assert.equal(w.fake.pulls.length, 1);
});

test("closed and merged pull requests from earlier publications on the reused branch do not block the next one", async t => {
  const w = await world(t);
  await writeFile(path.join(w.work, "src", "index.ts"), "export const value = 3;\n");
  w.git(["commit", "-am", "fix: next candidate"]);
  const candidate = w.git(["rev-parse", "HEAD"]);
  w.git(["push", w.bare, `${candidate}:refs/heads/automatecli/fixes`]);
  const target = { kind: "remote-pr", repositoryId: "424242", grantId: "grant", baseRef: "main", baseSha: w.baseSha, headOwner: "owner", headRef: "automatecli/fixes", expectedHeadSha: null };
  const intent = { grant: { installationId: "77", repositoryId: "424242", owner: "owner", name: "repository" }, approval: { target, title: "Fix value", body: "Checked by AutomateCLI." } } as unknown as PublicationIntent;
  const pulls = new GitHubDraftPullProvider(w.connection);
  await pulls.createDraft(intent, "earlier", signal());
  Object.assign(w.fake.pulls[0], { state: "closed", merged_at: "2026-11-29T00:00:00Z" });
  for (let number = 2; number <= 25; number++) w.fake.pulls.push({ ...w.fake.pulls[0], number, merged_at: number % 2 ? "2026-11-29T00:00:00Z" : null });
  assert.deepEqual(await pulls.inspect(intent, signal()), [{ baseSha: w.baseSha, headSha: candidate }]);
  const created = await pulls.createDraft(intent, "operation", signal());
  const observed = await pulls.inspect(intent, signal());
  assert.equal(observed.length, 1);
  assert.deepEqual(observed[0].pull, created.pull);
});

/** A world with one open draft pull request whose head is a candidate commit on the registered branch. */
async function withPull(t: { after(fn: () => Promise<void>): void }) {
  const w = await world(t);
  await writeFile(path.join(w.work, "src", "index.ts"), "export const value = 2;\n");
  w.git(["commit", "-am", "fix: candidate"]);
  const head = w.git(["rev-parse", "HEAD"]);
  w.git(["push", w.bare, `${head}:refs/heads/automatecli/fixes`]);
  const target = { kind: "remote-pr", repositoryId: "424242", grantId: "grant", baseRef: "main", baseSha: w.baseSha, headOwner: "owner", headRef: "automatecli/fixes", expectedHeadSha: null };
  const intent = { grant: { installationId: "77", repositoryId: "424242", owner: "owner", name: "repository" }, approval: { target, title: "Fix value", body: "Checked by AutomateCLI." } } as unknown as PublicationIntent;
  const pull = (await new GitHubDraftPullProvider(w.connection).createDraft(intent, "operation", signal())).pull!;
  return { ...w, head, pullNumber: pull.id, provider: new GitHubAppGrantProvider(w.connection), request: { installationId: "77", repositoryId: "424242", pullNumber: pull.id, headSha: head } };
}
const user = (login: string) => ({ login, __typename: "User" });
const at = (minute: number) => `2026-11-30T10:${String(minute).padStart(2, "0")}:00Z`;

test("review feedback is read from threads, conversation and reviews at the exact head with a read-only token", async t => {
  const w = await withPull(t);
  w.fake.feedback.set(w.pullNumber, {
    threads: [
      { isResolved: false, isOutdated: false, comments: [
        { databaseId: 101, author: user("reviewer"), body: "Explain the new value.", path: "src/index.ts", line: 1, originalLine: 1, createdAt: at(1), commit: { oid: w.head } },
        { databaseId: 102, author: { login: "linter", __typename: "Bot" }, body: "Style: prefer a named constant.", path: "src/index.ts", line: 1, originalLine: 1, createdAt: at(2), commit: { oid: w.head } }] },
      { isResolved: true, isOutdated: false, comments: [
        { databaseId: 201, author: user("reviewer"), body: "Typo here.", path: "README.md", line: 1, originalLine: 1, createdAt: at(3), commit: { oid: w.head } }] },
      { isResolved: false, isOutdated: true, comments: [
        { databaseId: 301, author: user("maintainer"), body: "This line moved.", path: "src/index.ts", line: null, originalLine: 3, createdAt: at(4), commit: { oid: w.baseSha } }] },
    ],
    comments: [
      { databaseId: 401, author: user("maintainer"), body: "é".repeat(1000), createdAt: at(5) },
      { databaseId: 402, author: { login: "dependabot[bot]", __typename: "User" }, body: "Bumped a dependency.", createdAt: at(6) },
      { databaseId: 403, author: null, body: "Comment from a deleted account.", createdAt: at(7) },
    ],
    reviews: [
      { databaseId: 501, author: user("maintainer"), body: "Close; see the inline notes.", submittedAt: at(8), createdAt: at(8), commit: { oid: w.head } },
      { databaseId: 502, author: user("reviewer"), body: "", submittedAt: at(9), createdAt: at(9), commit: { oid: w.head } },
      { databaseId: 503, author: user("reviewer"), body: "Earlier summary.", submittedAt: at(0), createdAt: at(0), commit: { oid: w.baseSha } },
    ],
  });
  const result = await w.provider.readFeedback(w.request, signal());
  const parsed = providerFeedback.safeParse(result);
  assert.ok(parsed.success, JSON.stringify(parsed.error?.issues));
  assert.deepEqual({ ...result, items: [] }, { ...w.request, complete: true, items: [] });
  assert.deepEqual(result.items.map(item => item.id), ["review-503", "inline-101", "inline-102", "inline-201", "inline-301", "comment-401", "comment-402", "comment-403", "review-501"]);
  const byId = Object.fromEntries(result.items.map(item => [item.id, item]));
  assert.deepEqual(byId["inline-101"], { id: "inline-101", kind: "inline", author: "reviewer", bot: false, body: "Explain the new value.", file: "src/index.ts", line: 1, commitSha: w.head,
    at: "2026-11-30T10:01:00.000Z", stale: false, resolved: false });
  assert.equal(byId["inline-102"].bot, true);
  assert.deepEqual([byId["inline-201"].resolved, byId["inline-201"].stale], [true, false]);
  assert.deepEqual([byId["inline-301"].stale, byId["inline-301"].line, byId["inline-301"].commitSha], [true, 3, w.baseSha]);
  assert.ok(Buffer.byteLength(byId["comment-401"].body) <= 800 && byId["comment-401"].body.endsWith("…"));
  assert.deepEqual([byId["comment-401"].kind, byId["comment-401"].commitSha, byId["comment-401"].stale], ["comment", undefined, false]);
  assert.equal(byId["comment-402"].bot, true);
  assert.equal(byId["comment-403"].author, "ghost");
  assert.deepEqual([byId["review-501"].kind, byId["review-501"].stale, byId["review-503"].stale], ["review", false, true]);
  assert.equal(w.fake.graphql.length, 1, "one bounded GraphQL request");
  assert.deepEqual(w.fake.graphql[0].permissions, { metadata: "read", pull_requests: "read" }, "feedback reads never carry contents or write access");
  assert.deepEqual(w.fake.graphql[0].variables, { owner: "owner", name: "repository", number: w.pullNumber, first: 32 });
  for (const entry of w.fake.log) assert.doesNotMatch(entry.path, /ghs_|token=/);
  assert.deepEqual(await w.provider.readFeedback(w.request, signal()), result, "an unchanged pull request reads the same");
});

test("feedback reads refuse a moved head, unregistered targets, missing pulls and partial snapshots", async t => {
  const w = await withPull(t);
  const fails = async (request: typeof w.request, code: string) => assert.rejects(w.provider.readFeedback(request, signal()), (error: unknown) => {
    assert.ok(error instanceof PublicationError, String(error)); assert.equal(error.code, code);
    assert.doesNotMatch(String(error.stack), /ghs_|BEGIN PRIVATE KEY|Bearer/);
    return true;
  });
  await fails({ ...w.request, headSha: w.baseSha }, "revision_conflict");
  await fails({ ...w.request, repositoryId: "999" }, "access_denied");
  await fails({ ...w.request, installationId: "78" }, "access_denied");
  await fails({ ...w.request, pullNumber: 99 }, "not_found");
  assert.equal(w.fake.graphql.length, 0, "no discussion is read before the head is confirmed");
  const comment = (id: number) => ({ databaseId: id, author: user("reviewer"), body: `Note ${id}.`, createdAt: at(id % 60) });
  const inline = (id: number) => ({ ...comment(id), path: "src/index.ts", line: 1, originalLine: 1, commit: { oid: w.head } });
  for (const data of [
    { threads: [], comments: Array.from({ length: 33 }, (_, i) => comment(i + 1)), reviews: [] },
    { threads: [{ isResolved: false, isOutdated: false, comments: Array.from({ length: 33 }, (_, i) => inline(i + 1)) }], comments: [], reviews: [] },
    { threads: [], comments: Array.from({ length: 20 }, (_, i) => comment(i + 1)), reviews: Array.from({ length: 13 }, (_, i) => ({ ...comment(i + 100), submittedAt: at(1), commit: { oid: w.head } })) },
  ]) {
    w.fake.feedback.set(w.pullNumber, data);
    await fails(w.request, "provider_unavailable");
  }
  w.fake.feedback.set(w.pullNumber, { threads: [], comments: Array.from({ length: 32 }, (_, i) => comment(i + 1)), reviews: [] });
  assert.equal((await w.provider.readFeedback(w.request, signal())).items.length, 32, "exactly the schema limit is still complete");
});

test("App configuration refuses unsafe identifiers, branches and keys", async () => {
  const good = { appId: "12345", privateKeyPem: pem(app.privateKey), repositories: [{ installationId: "77", repositoryId: "424242", headRef: "automatecli/fixes" }] };
  for (const bad of [{ ...good, appId: "my-app" }, { ...good, privateKeyPem: "not a key" },
    { ...good, privateKeyPem: pem(generateKeyPairSync("rsa", { modulusLength: 1024 }).privateKey) },
    { ...good, repositories: [] }, { ...good, repositories: [...good.repositories, ...good.repositories] },
    ...["../main", "fix..es", "-flag", "branch.lock", "a//b", "trailing/", "refs@{0}", "fixes/.hidden", "fixes.lock/a"].map(headRef => ({ ...good, repositories: [{ ...good.repositories[0], headRef }] }))]) {
    assert.throws(() => new GitHubAppConnection(bad), /GitHub App|repositor/);
  }
  assert.throws(() => new GitHubAppConnection(good, { apiBaseUrlForTests: "http://example.com/" }), /loopback/);
  await assert.rejects(GitHubAppConnection.fromKeyFile("12345", "relative/key.pem", good.repositories), /absolute/);
  const jwt = new GitHubAppConnection(good, { now: () => Date.parse("2026-11-30T00:00:00Z") }).appJwt().split(".");
  assert.deepEqual(JSON.parse(Buffer.from(jwt[1], "base64url").toString()), { iat: 1795996740, exp: 1795997340, iss: "12345" });
});
