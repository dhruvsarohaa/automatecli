import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { execute } from "../server/process";
import { ContributionService, defaultBody, defaultTitle, linkedIssue, verifiedCandidate, type CommandRunner } from "../server/contribution";
import type { Command, Project, Run } from "../server/types";
import { publicationFixture, syntheticPublicationReview } from "./fixtures/publication";

const check = (code: number) => ({ command: { command: "node", args: ["--test"] }, code, output: "", at: "2026-11-10T10:00:00Z", commitSha: "c".repeat(40) });
const policyDigest = createHash("sha256").update(JSON.stringify({ sha: "b".repeat(40), files: {}, errors: [] })).digest("hex");
function fixtureRun(overrides: Partial<Run> = {}): Run {
  return { id: "1234abcd-0000-4000-8000-000000000000", kind: "change", projectId: "p", projectName: "octo/widgets", task: "Investigate and fix: slugify drops accented letters\nhttps://github.com/octo/widgets/issues/12\nDetails", createdAt: "", updatedAt: "",
    status: "awaiting_memory", phases: [{ id: "review", status: "done", detail: "" }], attempt: 1, branch: "patchrecall/1234abcd", worktree: "", baseSha: "b".repeat(40), candidateSha: "c".repeat(40), reviewedSha: "c".repeat(40),
    settings: {} as Run["settings"], facts: [], findings: [], checks: [{ ...check(0), commitSha: overrides.candidateSha ?? "c".repeat(40) }], diff: "", changedFiles: ["src/slug.mjs"], events: [], baseline: { startedAt: "", plan: [check(0).command], checks: [check(1)] }, integrity: { baseSha: overrides.baseSha ?? "b".repeat(40), candidateSha: overrides.candidateSha ?? "c".repeat(40), flags: [] }, ...overrides } as Run;
}
const project = (root = "."): Project => ({ id: "p", name: "octo/widgets", namespace: "p", path: root, sourceUrl: "https://github.com/octo/widgets.git", createdAt: "", baseBranch: "main", language: "JavaScript", setup: [], checks: [] });

/** A stand-in for git and gh that records every command and never touches the network. */
function fakeRunner(options: { login?: string; email?: string; pushFailures?: number; prOutput?: string } = {}) {
  const calls: Command[] = []; let pushes = 0, remoteHead = "", pull: any;
  const run: CommandRunner = async spec => {
    calls.push(spec);
    const args = spec.args.join(" "), ok = (stdout: string) => ({ code: 0, stdout, output: stdout });
    if (args.startsWith("rev-parse")) return ok("b".repeat(40));
    if (args.startsWith("ls-tree")) return ok("");
    if (args.startsWith("check-ref-format") || args.startsWith("fetch") || args.startsWith("update-ref")) return ok("");
    if (args.startsWith("ls-remote")) { const ref = spec.args.at(-1)!; const sha = ref === "refs/heads/main" ? "b".repeat(40) : remoteHead; return ok(sha ? `${sha}\t${ref}` : ""); }
    if (args.startsWith("api user")) return ok(options.login ?? "dhruv");
    if (args === "config user.name") return ok("Dhruv");
    if (args === "config user.email") return ok(options.email ?? "dhruv@example.com");
    if (args.startsWith("repo fork")) return ok("");
    if (args.startsWith("commit-tree")) return ok("d".repeat(40));
    if (spec.args.includes("push")) { pushes++; remoteHead = "d".repeat(40); return ok(""); }
    if (args.startsWith("pr list")) return ok(JSON.stringify(pull ? [pull] : []));
    if (args.startsWith("pr create")) {
      const at = (flag: string) => spec.args[spec.args.indexOf(flag) + 1];
      pull = { number: 77, url: "https://github.com/octo/widgets/pull/77", state: "OPEN", headRefOid: remoteHead, baseRefName: at("--base"), headRefName: at("--head").split(":")[1], headRepositoryOwner: { login: at("--head").split(":")[0] }, title: at("--title"), body: await readFile(at("--body-file"), "utf8") };
      return ok(options.prOutput ?? pull.url);
    }
    return { code: 1, stdout: "", output: `unexpected: ${args}` };
  };
  return { run, calls };
}
const service = (directory: string, runner: CommandRunner, gh: string | null = "C:\\Program Files\\GitHub CLI\\gh.exe") => new ContributionService(directory, runner, () => gh, async () => {}, { verify: syntheticPublicationReview });

test("the default title and body come only from what the run recorded", () => {
  const run = fixtureRun();
  assert.equal(defaultTitle(run), "Slugify drops accented letters");
  assert.equal(linkedIssue(run, "octo/widgets"), 12);
  assert.equal(linkedIssue(run, "someone/else"), null, "an issue in another repository is never claimed as fixed");
  const body = defaultBody(run, "octo/widgets");
  assert.match(body, /Fixes #12/);
  assert.match(body, /\| `node --test` \| failed \| passed \|/);
  assert.match(body, /prepared with AutomateCLI, an AI-assisted tool/);
  assert.doesNotMatch(defaultBody(run, "someone/else"), /Fixes #/);
  assert.equal(defaultTitle(fixtureRun({ task: "x".repeat(200) })).length, 72);
});

test("only a verified candidate can be published, and each missing requirement is named", async () => {
  assert.equal(verifiedCandidate(fixtureRun()), true);
  assert.equal(verifiedCandidate(fixtureRun({ reviewedSha: "e".repeat(40) })), false, "a review of another commit does not count");
  assert.equal(verifiedCandidate(fixtureRun({ checks: [check(1)] })), false);
  const directory = await mkdtemp(path.join(tmpdir(), "contrib-"));
  try {
    const ready = await service(directory, fakeRunner().run).preview(fixtureRun(), project());
    assert.deepEqual([ready.ready, ready.upstream, ready.base, ready.login, ready.needsFork], [true, "octo/widgets", "main", "dhruv", true]);
    assert.equal(ready.head, "automatecli/slugify-drops-accented-letters-1234abcd");
    assert.equal((await service(directory, fakeRunner({ login: "octo" }).run).preview(fixtureRun(), project())).needsFork, false, "the owner pushes without a fork");

    const unverified = await service(directory, fakeRunner().run).preview(fixtureRun({ findings: [{ id: "f", file: "a", line: 1, severity: "high", body: "x" }] as Run["findings"] }), project());
    assert.equal(unverified.ready, false);
    assert.match(unverified.blockers.join(" "), /not verified/);
    assert.match((await service(directory, fakeRunner().run, null).preview(fixtureRun(), project())).blockers.join(" "), /GitHub CLI \(gh\) is not installed/);
    assert.match((await service(directory, fakeRunner({ login: "" }).run).preview(fixtureRun(), project())).blockers.join(" "), /not signed in/);
    assert.match((await service(directory, fakeRunner({ email: "automatecli@localhost" }).run).preview(fixtureRun(), project())).blockers.join(" "), /cannot be linked to a GitHub account/);
    assert.match((await service(directory, fakeRunner().run).preview(fixtureRun(), { ...project(), sourceUrl: "https://gitlab.com/octo/widgets.git" })).blockers.join(" "), /no GitHub origin/);
    const weak = { ...check(0), command: { command: "git", args: ["status"] } };
    assert.match((await service(directory, fakeRunner().run).preview(fixtureRun({ checks: [weak] }), project())).blockers.join(" "), /do not test the code/);
    await assert.rejects(service(directory, fakeRunner().run).publish(fixtureRun({ checks: [check(1)] }), project(), { policyDigest, title: "A title", body: "A body that is long enough." }), /not verified/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("publishing forks, commits as the user, pushes through the CLI's credentials and opens a draft with the approved text", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "contrib-"));
  try {
    const fake = fakeRunner({ pushFailures: 2 });
    let approvedBody = "";
    const runner: CommandRunner = async (spec, options) => {
      if (spec.args[0] === "pr" && spec.args[1] === "create") approvedBody = await readFile(spec.args[spec.args.indexOf("--body-file") + 1], "utf8");
      if (spec.args[0] === "commit-tree") assert.deepEqual([options?.env?.GIT_AUTHOR_NAME, options?.env?.GIT_AUTHOR_EMAIL, options?.env?.GIT_COMMITTER_EMAIL], ["Dhruv", "dhruv@example.com", "dhruv@example.com"]);
      return fake.run(spec, options);
    };
    const approved = { policyDigest, title: "  Keep accented letters\nin slugs ", body: "Approved body text for the pull request." };
    const operation = await service(directory, runner).prepare(fixtureRun(), project(), approved);
    const result = await service(directory, runner).publish(fixtureRun(), project(), { ...approved, operationDigest: operation.digest });
    assert.deepEqual(result, { url: "https://github.com/octo/widgets/pull/77", number: 77, upstream: "octo/widgets", head: "dhruv:automatecli/slugify-drops-accented-letters-1234abcd", sha: "d".repeat(40), openedAt: result.openedAt, draft: true, title: "Keep accented letters in slugs" });
    assert.equal(approvedBody, "Approved body text for the pull request.");

    const lines = fake.calls.map(call => call.args.join(" "));
    assert.ok(lines.includes("repo fork octo/widgets --clone=false --default-branch-only"));
    assert.ok(lines.some(line => line === `commit-tree ${"b".repeat(40)} -p ${"b".repeat(40)} -m Keep accented letters in slugs`), "one commit: resolved candidate tree on the base, titled as approved");
    const pushes = fake.calls.filter(call => call.args.includes("push"));
    assert.equal(pushes.length, 1);
    assert.deepEqual(pushes[0].args.slice(-2), ["https://github.com/dhruv/widgets.git", `${"d".repeat(40)}:refs/heads/automatecli/slugify-drops-accented-letters-1234abcd`]);
    assert.ok(pushes[0].args.includes("credential.helper=!'C:/Program Files/GitHub CLI/gh.exe' auth git-credential"));
    assert.ok(!JSON.stringify(fake.calls).match(/gh[pous]_|Bearer|x-access-token/), "no token appears in any command");
    const create = fake.calls.find(call => call.args[0] === "pr" && call.args[1] === "create")!.args;
    assert.deepEqual(create.slice(0, 11), ["pr", "create", "--repo", "octo/widgets", "--base", "main", "--head", "dhruv:automatecli/slugify-drops-accented-letters-1234abcd", "--draft", "--title", "Keep accented letters in slugs"]);

    assert.deepEqual(await service(directory, runner).publish(fixtureRun({ contribution: result }), project(), { ...approved, operationDigest: operation.digest }), result, "a completed retry returns the same receipt");
    await assert.rejects(service(directory, runner).publish(fixtureRun(), project(), { ...approved, title: "Changed title", operationDigest: operation.digest }), /changed/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("real Git publication preserves the checkout and verifies the final user-authored commit", async () => {
  const fixture = await publicationFixture();
  try {
    const original = structuredClone(fixture.run), { operation, approved } = await fixture.prepare();
    assert.equal(fixture.verifications, 1);
    assert.notEqual(operation.sha, fixture.run.candidateSha);
    assert.equal(operation.evidence!.candidateSha, operation.sha);
    const published = await fixture.service().publish(fixture.run, fixture.project, approved);
    assert.equal(await fixture.head(operation.branch), published.sha);
    assert.equal(await fixture.git("log", "-1", "--format=%an <%ae> | %s | %P", published.sha), `Dhruv <dhruv@example.com> | Fix value | ${fixture.run.baseSha}`);
    assert.equal(await fixture.git("rev-parse", `${published.sha}^{tree}`), await fixture.git("rev-parse", `${fixture.run.candidateSha}^{tree}`));
    assert.equal(await fixture.git("rev-parse", "HEAD"), fixture.run.candidateSha);
    assert.deepEqual(fixture.run, original, "source verification evidence remains attached to its original revision");
    assert.equal((await fixture.service().operationFor(fixture.run.id))!.stage, "complete");
  } finally { await fixture.cleanup(); }
});

