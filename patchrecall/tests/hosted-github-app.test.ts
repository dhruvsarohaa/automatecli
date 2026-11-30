import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, realpath, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { GitHubAppConnection, GitHubAppGrantProvider, GitHubDraftPullProvider } from "../server/hosted/publication/github-app";
import { PublicationError, type PublicationIntent } from "../server/hosted/publication/types";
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
  assert.deepEqual(await pulls.inspect(intent, signal()), []);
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

test("App configuration refuses unsafe identifiers, branches and keys", async () => {
  const good = { appId: "12345", privateKeyPem: pem(app.privateKey), repositories: [{ installationId: "77", repositoryId: "424242", headRef: "automatecli/fixes" }] };
  for (const bad of [{ ...good, appId: "my-app" }, { ...good, privateKeyPem: "not a key" },
    { ...good, privateKeyPem: pem(generateKeyPairSync("rsa", { modulusLength: 1024 }).privateKey) },
    { ...good, repositories: [] }, { ...good, repositories: [...good.repositories, ...good.repositories] },
    ...["../main", "fix..es", "-flag", "branch.lock", "a//b", "trailing/", "refs@{0}"].map(headRef => ({ ...good, repositories: [{ ...good.repositories[0], headRef }] }))]) {
    assert.throws(() => new GitHubAppConnection(bad), /GitHub App|repositor/);
  }
  assert.throws(() => new GitHubAppConnection(good, { apiBaseUrlForTests: "http://example.com/" }), /loopback/);
  await assert.rejects(GitHubAppConnection.fromKeyFile("12345", "relative/key.pem", good.repositories), /absolute/);
  const jwt = new GitHubAppConnection(good, { now: () => Date.parse("2026-11-30T00:00:00Z") }).appJwt().split(".");
  assert.deepEqual(JSON.parse(Buffer.from(jwt[1], "base64url").toString()), { iat: 1795996740, exp: 1795997340, iss: "12345" });
});
