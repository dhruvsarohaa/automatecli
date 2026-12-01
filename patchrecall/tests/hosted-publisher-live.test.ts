import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { GitHubAppConnection, GitHubBaseStore } from "../server/hosted/publication/github-app";
import { livePublicationConfiguration, LivePublisher, type LivePublication } from "../server/hosted/publication/live";
import { runPublisher } from "../server/hosted/publisher";
import { PublicationError, type PublicationClaim } from "../server/hosted/publication/types";
import { startTestPostgres } from "./helpers/postgres";
import { startFakeGitHub } from "./fixtures/fake-github";

const refusal = (code: string) => (error: unknown) => error instanceof PublicationError && error.code === code;

test("the base store fetches the approved base once with a read-only token and refuses a vanished base", async t => {
  const root = await mkdtemp(path.join(await realpath(tmpdir()), "automatecli-base-store-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (args: string[], cwd = root) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: path.join(root, "none"), GIT_CONFIG_NOSYSTEM: "1" } }).trim();
  const work = path.join(root, "work"), remote = path.join(root, "remote.git");
  await mkdir(work); git(["init", "-b", "main"], work); git(["config", "user.name", "F"], work); git(["config", "user.email", "f@example.test"], work);
  await writeFile(path.join(work, "a.txt"), "one\n"); git(["add", "."], work); git(["commit", "-m", "base"], work);
  const baseSha = git(["rev-parse", "HEAD"], work);
  git(["init", "--bare", remote]); git(["push", remote, "main:refs/heads/main"], work);
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const fake = await startFakeGitHub({ appId: "12345", publicKey: keys.publicKey,
    installation: { id: 77, accountId: 9, permissions: { metadata: "read", contents: "write", pull_requests: "write" }, repositoryIds: [424242] },
    repositories: [{ id: 424242, owner: "owner", name: "repository", defaultBranch: "main", gitDir: remote }] });
  t.after(() => fake.close());
  const connection = new GitHubAppConnection({ appId: "12345", privateKeyPem: keys.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    repositories: [{ installationId: "77", repositoryId: "424242", headRef: "automatecli/fixes" }] }, { apiBaseUrlForTests: fake.base, gitBaseUrlForTests: fake.base });
  const store = new GitHubBaseStore(connection, { controlDirectory: path.join(root, "control") });
  const gitDir = path.join(root, "store", "repository-424242.git");
  const target = { kind: "remote-pr" as const, repositoryId: "424242", grantId: "grant", baseRef: "main", baseSha, headOwner: "owner", headRef: "automatecli/fixes", expectedHeadSha: null };
  await store.ensure(gitDir, target);
  assert.equal(git(["--git-dir", gitDir, "cat-file", "-t", baseSha]), "commit");
  assert.equal(git(["--git-dir", gitDir, "for-each-ref", "--format=%(refname)"]), "refs/heads/main");
  assert.deepEqual([...fake.tokens.values()].map(token => token.permissions), [{ metadata: "read", contents: "read" }]);
  const fetches = fake.log.filter(entry => entry.path.includes("git-upload-pack")).length;
  await store.ensure(gitDir, target);
  assert.equal(fake.log.filter(entry => entry.path.includes("git-upload-pack")).length, fetches, "a base already present is not fetched again");
  await assert.rejects(store.ensure(gitDir, { ...target, baseSha: "f".repeat(40) }), refusal("revision_conflict"));
  await assert.rejects(store.ensure(gitDir, { ...target, repositoryId: "999" }), refusal("access_denied"));
  await assert.rejects(store.ensure(gitDir, { ...target, baseRef: "../main" }), refusal("invalid_input"));
});

test("live publication is off unless explicitly enabled and refuses incomplete settings", async () => {
  const env = (value: Record<string, string>) => value as unknown as NodeJS.ProcessEnv;
  const complete = { HOSTED_PUBLICATION_LIVE: "1", HOSTED_GITHUB_APP_ID: "12345", HOSTED_GITHUB_APP_KEY_FILE: path.resolve("/keys/app.pem"),
    HOSTED_PUBLISHER_STORE_DIRECTORY: path.resolve("/srv/store"), HOSTED_GITHUB_REPOSITORIES: '[{"installationId":"77","repositoryId":"424242","headRef":"automatecli/fixes"}]' };
  assert.equal(livePublicationConfiguration(env({ ...complete, HOSTED_PUBLICATION_LIVE: "true" })), undefined);
  assert.deepEqual(livePublicationConfiguration(env(complete))?.repositories, [{ installationId: "77", repositoryId: "424242", headRef: "automatecli/fixes" }]);
  assert.throws(() => livePublicationConfiguration(env({ ...complete, HOSTED_GITHUB_APP_ID: "" })), /Missing hosted configuration: HOSTED_GITHUB_APP_ID/);
  assert.throws(() => livePublicationConfiguration(env({ ...complete, HOSTED_GITHUB_REPOSITORIES: "{not json" })), /JSON list/);
  assert.throws(() => livePublicationConfiguration(env({ ...complete, HOSTED_GITHUB_REPOSITORIES: "{}" })), /JSON list/);
  assert.throws(() => livePublicationConfiguration(env({ ...complete, HOSTED_PUBLISHER_STORE_DIRECTORY: "relative/store" })), /absolute/);
  await assert.rejects(runPublisher(env({}), new AbortController().signal, true), /HOSTED_PUBLICATION_LIVE=1/);
});

test("a sweep resumes reconciled operations, hands expired leases to the claim and survives one failing claim", async t => {
  const db = await startTestPostgres(); t.after(() => db.close());
  await db.adminPool.query("CREATE SCHEMA automatecli; CREATE TABLE automatecli.publication_operations(id uuid PRIMARY KEY, stage text NOT NULL, lease_id uuid, lease_expires_at timestamptz, created_at timestamptz NOT NULL)");
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const rows: [number, string, "none" | "live" | "expired"][] = [
    [1, "prepared", "none"],            // its claim fails; the rest of the sweep still runs
    [2, "prepared", "none"],            // newly approved
    [3, "branch-confirmed", "none"],    // reconciliation confirmed the push; the pull request is still to be created
    [4, "push-intent", "expired"],      // a worker stopped mid-publication; the claim moves it to reconciliation
    [5, "prepared", "expired"],         // failed before publication started
    [6, "prepared", "live"],            // another worker holds it
    [7, "complete", "none"], [8, "reconciliation-required", "expired"], [9, "aborted", "none"],
  ];
  for (const [n, stage, lease] of rows) {
    await db.adminPool.query(`INSERT INTO automatecli.publication_operations VALUES($1,$2,$3,${lease === "live" ? "clock_timestamp()+interval '30 seconds'" : lease === "expired" ? "clock_timestamp()-interval '1 second'" : "NULL"},timestamptz '2026-11-30T00:00:00Z'+make_interval(secs=>$4))`,
      [id(n), stage, lease === "none" ? null : id(100 + n), n]);
  }
  const claimed: string[] = [], published: string[] = [];
  const publication = { async claim(operationId: string) {
    claimed.push(operationId);
    if (operationId === id(1)) throw new PublicationError("approval_invalid");
    return [id(4), id(5)].includes(operationId) ? null : { operationId } as unknown as PublicationClaim;
  } };
  class Probe extends LivePublisher { override async publish(claim: PublicationClaim) { published.push(claim.operationId); return { baseSha: "a".repeat(40), headSha: null }; } }
  const worker = new Probe({ connection: {}, publication } as unknown as LivePublication, db.adminPool, {} as never, {} as never, path.resolve("/srv/store"), "sweep-test");
  assert.deepEqual(await worker.sweep(), { completed: 2, failed: 1 });
  assert.deepEqual(claimed, [1, 2, 3, 4, 5].map(id));
  assert.deepEqual(published, [id(2), id(3)]);
});
