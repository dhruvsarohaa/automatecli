import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execute } from "../../server/process";
import { ContributionService, type CommandRunner } from "../../server/contribution";
import { PublicationJournal, type PublicationOperation } from "../../server/publication-journal";
import type { Command, Project, Run } from "../../server/types";

export const syntheticPublicationReview = async (source: Run, _project: Project, sha: string): Promise<Run> => ({
  ...structuredClone(source), id: `verification-${source.id}`, candidateSha: sha, reviewedSha: sha,
  checks: source.checks.map(check => ({ ...check, commitSha: sha })), integrity: { baseSha: source.baseSha, candidateSha: sha, flags: [] },
  reviewEvidence: { engine: "test-reviewer", commit: sha, coverage: "complete", files: source.changedFiles },
  findings: [], phases: [{ id: "review", status: "done", detail: "Synthetic reviewer for unit tests" }], reviewError: undefined,
});

export async function publicationFixture() {
  const folder = await mkdtemp(path.join(tmpdir(), "publication-recovery-"));
  const repo = path.join(folder, "repo"), remote = path.join(folder, "remote.git"), data = path.join(folder, "data");
  await mkdir(repo); await mkdir(data);
  const git = async (...args: string[]) => {
    const result = await execute({ command: "git", args }, { cwd: repo, timeoutMs: 30_000 });
    assert.equal(result.code, 0, result.output); return result.stdout.trim();
  };
  await git("init", "-q", "-b", "main"); await git("config", "user.name", "Dhruv"); await git("config", "user.email", "dhruv@example.com");
  await writeFile(path.join(repo, "value.mjs"), "export const value = 1;\n");
  await writeFile(path.join(repo, "value.test.mjs"), "import {value} from './value.mjs'; import assert from 'node:assert/strict'; assert.ok(value > 0);\n");
  await git("add", "."); await git("commit", "-q", "-m", "base"); const baseSha = await git("rev-parse", "HEAD");
  await git("init", "--bare", "-q", remote); await git("push", remote, "HEAD:refs/heads/main");
  await writeFile(path.join(repo, "value.mjs"), "export const value = 2;\n"); await git("add", ".");
  await git("-c", "user.name=AutomateCLI", "-c", "user.email=automatecli@localhost", "commit", "-q", "-m", "generated candidate");
  const candidateSha = await git("rev-parse", "HEAD"), command = { command: process.execPath, args: ["--test", "value.test.mjs"] };
  const project: Project = { id: "project", name: "octo/widgets", namespace: "project", path: repo, sourceUrl: "https://github.com/octo/widgets.git", createdAt: new Date().toISOString(), baseBranch: "main", language: "JavaScript", setup: [], checks: [command] };
  const run: Run = { id: "source-run", projectId: project.id, projectName: project.name, kind: "change", task: "Fix value", createdAt: "", updatedAt: "", status: "completed", phases: [{ id: "review", status: "done", detail: "" }], attempt: 1,
    branch: "main", worktree: repo, baseSha, candidateSha, reviewedSha: candidateSha, settings: {} as Run["settings"], facts: [], findings: [], checks: [{ command, code: 0, output: "", at: "", commitSha: candidateSha }], baseline: { startedAt: "", plan: [command], checks: [] },
    integrity: { baseSha, candidateSha, flags: [] }, diff: "", changedFiles: ["value.mjs"], events: [] };
  const calls: Command[] = [], faults = new Set<string>(); let pull: any, created = 0, verifications = 0, login = "dhruv";
  const fault = (name: string) => { if (faults.delete(name)) throw new Error(`Injected ${name} response loss`); };
  const head = async (branch: string) => {
    const result = await execute({ command: "git", args: ["--git-dir", remote, "rev-parse", "--verify", `refs/heads/${branch}`] });
    return result.code === 0 ? result.stdout.trim() : null;
  };
  const runner: CommandRunner = async (spec, options) => {
    calls.push(structuredClone(spec));
    if (spec.command === "git") {
      const point = spec.args.includes("push") ? "push" : spec.args[0] === "commit-tree" ? "commit" : spec.args[0] === "update-ref" && spec.args[1].startsWith("refs/automatecli/pr/") ? "ref" : "read";
      fault(`${point}-before`);
      const local = { ...spec, args: spec.args.map(arg => /^https:\/\/github.com\/(?:octo|dhruv)\/widgets.git$/.test(arg) ? remote : arg) };
      const result = await execute(local, options); fault(`${point}-after`); return result;
    }
    const ok = (stdout: string) => ({ code: 0, stdout, output: stdout });
    if (spec.args[0] === "api" && spec.args[1] === "user") return ok(login);
    if (spec.args[0] === "api" && spec.args[1] === "graphql") return ok(JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { nodes: [], pageInfo: { hasNextPage: false } } } } } }));
    if (spec.args[0] === "repo") return ok("");
    if (spec.args[0] === "api") return ok("[]");
    if (spec.args[0] === "pr" && spec.args[1] === "list") {
      // Verified against gh pr list --help: owner:branch is unsupported for --head.
      assert.ok(!spec.args[spec.args.indexOf("--head") + 1].includes(":"), "gh list expects a branch-only head filter; owner is validated in returned metadata");
      fault("list-before"); const result = ok(JSON.stringify(pull ? [{ ...pull, headRefOid: await head(pull.headRefName) }] : [])); fault("list-after"); return result;
    }
    if (spec.args[0] === "pr" && spec.args[1] === "view") return ok(JSON.stringify({ state: pull?.state ?? "OPEN", isDraft: true, headRefOid: await head(pull?.headRefName ?? "follow-up"), headRefName: pull?.headRefName, headRepositoryOwner: { login: pull?.headRepositoryOwner?.login }, reviews: [], comments: [] }));
    if (spec.args[0] === "pr" && spec.args[1] === "create") {
      fault("pr-before");
      const value = (flag: string) => spec.args[spec.args.indexOf(flag) + 1], branch = value("--head").split(":")[1];
      if (pull) return { code: 1, stdout: "", output: "A pull request already exists" };
      pull = { number: 77, url: "https://github.com/octo/widgets/pull/77", state: "OPEN", isDraft: true, headRefName: branch,
        headRepositoryOwner: { login: value("--head").split(":")[0] }, baseRefName: value("--base"), title: value("--title"), body: await readFile(value("--body-file"), "utf8") };
      created++; fault("pr-after"); return ok(pull.url);
    }
    throw new Error(`Unexpected command ${spec.args.join(" ")}`);
  };
  class Journal extends PublicationJournal {
    override async write(operation: PublicationOperation) { fault(`save-${operation.stage}`); await super.write(operation); }
  }
  const journal = new Journal(data);
  const verify = async (source: Run, target: Project, sha: string): Promise<Run> => {
    verifications++;
    const worktree = path.join(folder, `verify-${verifications}`); await git("worktree", "add", "--detach", worktree, sha);
    const checked = await execute(command, { cwd: worktree }); assert.equal(checked.code, 0, checked.output);
    const evidence = await syntheticPublicationReview(source, target, sha);
    evidence.checks = [{ command, code: checked.code, output: checked.output, at: new Date().toISOString(), commitSha: sha }];
    await git("worktree", "remove", worktree); return evidence;
  };
  const service = () => new ContributionService(data, runner, () => "gh", async () => {}, { verify, journal });
  const prepare = async (title = "Fix value", body = "Approved patch description") => {
    const preview = await service().preview(run, project), input = { title, body, policyDigest: preview.policy!.digest! };
    const operation = await service().prepare(run, project, input); return { operation, approved: { ...input, operationDigest: operation.digest! } };
  };
  return { folder, repo, remote, data, project, run, git, head, calls, faults, journal, runner, service, prepare, get pull() { return pull; }, set pull(value: any) { pull = value; },
    get created() { return created; }, get verifications() { return verifications; }, set login(value: string) { login = value; }, cleanup: () => rm(folder, { recursive: true, force: true }) };
}
