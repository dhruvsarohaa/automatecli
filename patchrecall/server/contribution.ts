import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { execute, findExecutable } from "./process";
import { githubRepository } from "./project-issues";
import { candidateEligibility, candidateVerified } from "./verification";
import { assessPolicy, policyFiles, type ContributionPolicy } from "./contribution-policy";
import { normalizeStatus, type ContributionStatus } from "./contribution-status";
import type { Command, Project, Run } from "./types";
import { PublicationJournal, operationDigest, type PublicationEvidence, type PublicationOperation, type PublicationStage } from "./publication-journal";
export type { PublicationOperation } from "./publication-journal";

/**
 * Publishing a verified candidate as a draft pull request.
 *
 * Preview refreshes remote identity and contributor rules. Preparation persists one final user-authored commit
 * and verifies that exact SHA; final approval binds its message, target, identity and expiry. Delivery reconciles
 * its durable journal before pushing or opening a draft. No remote write occurs during preview or preparation.
 *
 * GitHub access goes through the GitHub CLI's existing sign-in, so no token is read, stored or passed by this module.
 */
export type Contribution = {
  url: string; number: number; upstream: string; head: string; sha: string; openedAt: string; draft: true; title?: string;
  /** Last known state on GitHub. Only refreshed when the user asks. */
  status?: ContributionStatus;
  /** Commits pushed to the same pull request after it was opened, each from a verified follow-up run. */
  updates?: { sha: string; at: string; runId: string; message: string }[];
};
export type UpdatePreview = { mode: "update"; ready: boolean; blockers: string[]; parent?: Contribution; identity?: { name: string; email: string }; title: string; files: string[]; signOff?: string; policy?: ContributionPolicy; operation?: PublicationOperation };
export type ContributionPreview = {
  ready: boolean; blockers: string[];
  upstream?: string; base?: string; login?: string; head?: string; needsFork?: boolean;
  identity?: { name: string; email: string };
  title: string; body: string; files: string[]; existing?: Contribution;
  /** What the project asks of contributors, read from its current committed remote base. */
  policy?: ContributionPolicy;
  /** The trailer added to the commit when the project requires a sign-off. */
  signOff?: string;
  operation?: PublicationOperation;
};
export type CommandRunner = (spec: Command, options?: { cwd?: string; env?: Record<string, string>; timeoutMs?: number }) => Promise<{ code: number; stdout: string; output: string }>;

/** Checks passed on the candidate and a review with no findings named that exact commit. */
export const verifiedCandidate = candidateVerified;

export type PolicyApproval = { policyDigest: string; policyConfirmed?: boolean; claSigned?: boolean; operationDigest?: string };
export type PublicationOptions = { verify?: (source: Run, project: Project, sha: string) => Promise<Run>; journal?: PublicationJournal };
function policyBlockers(policy?: ContributionPolicy): string[] {
  if (!policy || policy.readStatus === "unreadable") return [`Contributor policy could not be read completely. ${policy?.readErrors.join(" ") || "The policy revision is unavailable."} Publication is blocked until it can be inspected.`];
  if (policy.ai.stance === "banned") return [`This project does not accept AI-assisted contributions (${policy.ai.evidence!.file}:${policy.ai.evidence!.line}): "${policy.ai.evidence!.quote}" AutomateCLI will not open this pull request.`];
  return [];
}
function validatePolicyApproval(policy: ContributionPolicy | undefined, approved: PolicyApproval) {
  if (!policy?.digest || approved.policyDigest !== policy.digest) throw new Error("Contributor policy changed or this approval has no policy snapshot. Reload the preview and approve the current rules.");
  if (["conditional", "unknown"].includes(policy.ai.stance) && approved.policyConfirmed !== true) throw new Error("Read the AI contribution rule and explicitly confirm that this contribution is permitted and meets its conditions.");
  if (policy.cla.required && approved.claSigned !== true) throw new Error("This project requires a contributor agreement. Sign it, then confirm that you have before opening the pull request.");
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const shellLiteral = (text: string) => `'${text.replace(/'/g, "'\\''")}'`;
export function defaultTitle(run: Run) {
  const first = oneLine(run.task.split(/\r?\n/)[0] || "").replace(/^(?:Investigate and fix|Fix the dependency vulnerability):\s*/i, "");
  const title = first.charAt(0).toUpperCase() + first.slice(1);
  return title.length > 72 ? `${title.slice(0, 69).trimEnd()}...` : title;
}
/** The issue this run was started from, only when the task links an issue in the same upstream repository. */
export function linkedIssue(run: Run, upstream: string) {
  const match = run.task.match(/https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)/i);
  return match && match[1].toLowerCase() === upstream.toLowerCase() ? Number(match[2]) : null;
}
const commandLabel = (command: Command) => [path.basename(command.command).replace(/\.exe$/i, ""), ...command.args.map(arg => path.isAbsolute(arg) ? path.basename(arg) : arg)].join(" ");
const outcome = (check?: { code: number | null; error?: string }) => !check ? "not run" : check.error ? "could not run" : check.code === 0 ? "passed" : "failed";

/** The pull request body, built only from what the run recorded. */
export function defaultBody(run: Run, upstream: string, template?: string) {
  const issue = linkedIssue(run, upstream), title = defaultTitle(run);
  const checks = run.checks.map((check, index) => `| \`${commandLabel(check.command)}\` | ${outcome(run.baseline?.checks[index])} | ${outcome(check)} |`);
  // A project's own template comes first, unfilled, so its questions are answered by the person sending the pull request.
  return [
    ...(template?.trim() ? [template.trim(), "", "---", ""] : []),
    "## What this changes", "", `${title}.`, ...(issue ? ["", `Fixes #${issue}`] : []), "",
    "## Files", "", ...run.changedFiles.slice(0, 40).map(file => `- \`${file}\``), "",
    "## How it was checked", "", "| Check | Before | After |", "| --- | --- | --- |", ...checks, "",
    `The same commands ran before the change and on the final commit. A separate review of that commit reported no findings.`, "",
    "## Disclosure", "", "This change was prepared with AutomateCLI, an AI-assisted tool. I reviewed the diff and the results above before opening this pull request.",
  ].join("\n");
}
const branchName = (run: Run, title: string) => `automatecli/${title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "") || "change"}-${run.id.slice(0, 8)}`;

export class ContributionService {
  private journal: PublicationJournal;
  private static active = new Set<string>();
  constructor(private directory: string, private run: CommandRunner = execute, private gh: () => string | null = () => findExecutable("gh"), private wait: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms)), private options: PublicationOptions = {}) {
    this.journal = options.journal ?? new PublicationJournal(directory);
  }
  operationFor(runId: string) { return this.journal.read(runId); }
  async receiptFor(runId: string) {
    const operation = await this.operationFor(runId);
    if (operation?.stage !== "complete" || !operation.pull || !operation.sha) return undefined;
    if (!operation.digest || operation.digest !== operationDigest(operation)) throw new Error("The completed publication journal has an invalid approval digest. Its file is preserved.");
    if (operation.mode === "update") return { mode: "update" as const, parentRunId: operation.parentRunId!, receipt: { sha: operation.sha, at: operation.completedAt!, runId, message: operation.title } };
    return { mode: "publish" as const, receipt: { ...operation.pull, upstream: operation.upstream, head: `${operation.owner}:${operation.branch}`, sha: operation.sha, draft: true as const, title: operation.title } };
  }

  private async text(spec: Command, cwd?: string) {
    try { const result = await this.run(spec, { cwd, timeoutMs: 30_000 }); return result.code === 0 ? result.stdout.trim() : ""; } catch { return ""; }
  }

  /** Reads current remote contributor rules and the signed-in account for the approval screen. */
  async preview(run: Run, project: Project): Promise<ContributionPreview> {
    const blockers: string[] = [];
    const title = defaultTitle(run), files = run.changedFiles;
    const remote = project.sourceUrl || await this.text({ command: "git", args: ["remote", "get-url", "origin"] }, project.path);
    const repository = githubRepository(remote);
    const upstream = repository ? `${repository.owner}/${repository.repo}` : undefined;
    if (!upstream) blockers.push("This project has no GitHub origin, so there is nowhere to open a pull request.");
    if (run.kind && run.kind !== "change") blockers.push("Only a code change can be opened as a pull request.");
    if (!["awaiting_memory", "completed"].includes(run.status)) blockers.push("The run has not finished with a candidate yet.");
    for (const blocker of candidateEligibility(run).blockers) blockers.push(`The candidate is not verified: ${blocker.reason}`);
    if (!files.length) blockers.push("The candidate changes no files.");
    const gh = this.gh();
    if (!gh) blockers.push("The GitHub CLI (gh) is not installed. Install it and run gh auth login.");
    const login = gh ? await this.text({ command: gh, args: ["api", "user", "--jq", ".login"] }) : "";
    if (gh && !/^[\w-]+$/.test(login)) blockers.push("The GitHub CLI is not signed in. Run gh auth login in a terminal.");
    const name = await this.text({ command: "git", args: ["config", "user.name"] }, project.path), email = await this.text({ command: "git", args: ["config", "user.email"] }, project.path);
    if (!name || !email) blockers.push("Git has no user.name or user.email. Set them so the commit is yours.");
    else if (/@(?:localhost|.*\.local)$/i.test(email)) blockers.push(`The Git email ${email} cannot be linked to a GitHub account. Set an email your GitHub account knows.`);
    const policy = upstream ? await this.currentPolicy(project, upstream) : undefined;
    blockers.push(...policyBlockers(policy));
    const signOff = policy?.signOff.required && name && email ? `Signed-off-by: ${name} <${email}>` : undefined;
    const head = branchName(run, title);
    return { ready: !blockers.length, blockers, upstream, base: project.baseBranch, login: login || undefined, head, needsFork: Boolean(upstream && login) && login.toLowerCase() !== repository!.owner.toLowerCase(),
      identity: name && email ? { name, email } : undefined, title, body: upstream ? defaultBody(run, upstream, policy?.template?.text) : "", files, existing: run.contribution, policy, signOff, operation: await this.operationFor(run.id) };
  }

  /** Reads the project's contributor rules from the committed files at one commit. No network. */
  async policy(project: Project, sha: string): Promise<ContributionPolicy> {
    const files: Record<string, string> = {}, errors: string[] = [];
    const read = async (args: string[], label: string) => {
      try {
        const result = await this.run({ command: "git", args }, { cwd: project.path, timeoutMs: 30_000 });
        if (result.code !== 0) throw new Error();
        return result.stdout;
      } catch { errors.push(`${label} could not be read.`); return undefined; }
    };
    const listing = await read(["ls-tree", "-r", "--name-only", "-z", sha], "Policy file listing");
    const names = policyFiles((listing ?? "").split(/\0|\r?\n/).filter(Boolean)).sort();
    if (names.length > 24) errors.push("More than 24 policy files require inspection.");
    for (const file of names.slice(0, 24)) {
      const text = await read(["show", `${sha}:${file}`], file);
      if (text !== undefined) {
        if (text.length > 200_000) errors.push(`${file} exceeds the policy inspection limit.`);
        else files[file] = text;
      }
    }
    const policy = assessPolicy(files, errors);
    policy.sourceSha = sha;
    policy.digest = createHash("sha256").update(JSON.stringify({ sha, files, errors })).digest("hex");
    return policy;
  }
  private async currentPolicy(project: Project, upstream?: string) {
    const remote = upstream ? `https://github.com/${upstream}.git` : project.sourceUrl;
    if (!remote) return assessPolicy({}, ["The remote base branch is unavailable."]);
    try {
      const sha = await this.remoteHead(project, remote, project.baseBranch);
      if (!sha) throw new Error("The remote base branch does not exist.");
      await this.must({ command: "git", args: ["fetch", "--no-tags", "--no-write-fetch-head", remote, sha] }, "Reading the current upstream policy", { cwd: project.path, env: this.gitCredentials() });
      return this.policy(project, sha);
    } catch (error) { return assessPolicy({}, [`The current remote base policy could not be read: ${(error as Error).message}`]); }
  }

  private async must(spec: Command, what: string, options: { cwd?: string; env?: Record<string, string> } = {}) {
    const result = await this.run(spec, { ...options, timeoutMs: 120_000 });
    if (result.code !== 0) throw new Error(`${what} failed. ${result.output.trim().slice(-600)}`);
    return result.stdout.trim();
  }
  private gitCredentials(): Record<string, string> | undefined {
    const gh = this.gh();
    return gh ? { GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "credential.helper", GIT_CONFIG_VALUE_0: "", GIT_CONFIG_KEY_1: "credential.helper", GIT_CONFIG_VALUE_1: `!${shellLiteral(gh.replace(/\\/g, "/"))} auth git-credential` } : undefined;
  }
  private async remoteHead(project: Project, remote: string, branch: string): Promise<string | null> {
    await this.must({ command: "git", args: ["check-ref-format", `refs/heads/${branch}`] }, "Checking the target branch", { cwd: project.path });
    const text = await this.must({ command: "git", args: ["ls-remote", "--heads", remote, `refs/heads/${branch}`] }, "Reading the remote branch", { cwd: project.path, env: this.gitCredentials() });
    if (!text) return null;
    const rows = text.split(/\r?\n/).map(row => row.trim().split(/\s+/));
    if (rows.length !== 1 || !/^[a-f0-9]{40,64}$/.test(rows[0][0]) || rows[0][1] !== `refs/heads/${branch}`) throw new Error("The remote returned an ambiguous branch identity.");
    return rows[0][0];
  }
  private async exclusive<T>(runId: string, action: () => Promise<T>): Promise<T> {
    const key = `${path.resolve(this.directory)}:${runId}`;
    if (ContributionService.active.has(key)) throw new Error("A publication operation for this run is already executing.");
    ContributionService.active.add(key);
    try { return await action(); } finally { ContributionService.active.delete(key); }
  }
  private async stage(operation: PublicationOperation, stage: Exclude<PublicationStage, "reconciliation-required">) {
    operation.stage = stage; operation.updatedAt = new Date().toISOString();
    delete operation.error; delete operation.resumeStage;
    await this.journal.write(operation);
  }

  /** Creates and checks the exact user-authored commit before the final approval. No remote write. */
  prepare(run: Run, project: Project, input: { title: string; body: string } & PolicyApproval) {
    return this.exclusive(run.id, async () => {
      const preview = await this.preview(run, project);
      if (!preview.ready) throw new Error(preview.blockers.join(" "));
      validatePolicyApproval(preview.policy, input);
      return this.prepareOperation(run, project, {
        mode: "publish", upstream: preview.upstream!, owner: preview.login!, actor: preview.login!, branch: preview.head!, expectedHead: null,
        identity: preview.identity!, policyDigest: input.policyDigest, policyConfirmed: input.policyConfirmed, claSigned: input.claSigned,
        title: oneLine(input.title), body: input.body, needsFork: preview.needsFork!, signOff: preview.signOff, remoteBaseSha: preview.policy!.sourceSha!,
      });
    });
  }
  prepareUpdate(run: Run, parent: Run | undefined, project: Project, input: { message: string } & PolicyApproval) {
    return this.exclusive(run.id, async () => {
      const preview = await this.previewUpdate(run, parent, project);
      if (!preview.ready) throw new Error(preview.blockers.join(" "));
      validatePolicyApproval(preview.policy, input);
      const pull = preview.parent!, split = pull.head.indexOf(":"), actor = await this.text({ command: this.gh()!, args: ["api", "user", "--jq", ".login"] });
      return this.prepareOperation(run, project, {
        mode: "update", parentRunId: parent!.id, upstream: pull.upstream, owner: pull.head.slice(0, split), actor, branch: pull.head.slice(split + 1), expectedHead: run.baseSha,
        identity: preview.identity!, policyDigest: input.policyDigest, policyConfirmed: input.policyConfirmed, claSigned: input.claSigned,
        title: oneLine(input.message), body: "", needsFork: false, signOff: preview.signOff, remoteBaseSha: preview.policy!.sourceSha!,
        pull: { url: pull.url, number: pull.number, openedAt: pull.openedAt },
      });
    });
  }
  private async prepareOperation(run: Run, project: Project, fields: Pick<PublicationOperation, "mode" | "parentRunId" | "upstream" | "owner" | "actor" | "branch" | "expectedHead" | "identity" | "policyDigest" | "policyConfirmed" | "claSigned" | "title" | "body" | "needsFork" | "signOff" | "remoteBaseSha" | "pull">) {
    if (!/^[\w-]+$/.test(fields.actor) || !/^[\w-]+$/.test(fields.owner)) throw new Error("GitHub identity could not be confirmed.");
    if (!fields.title || fields.title.length > 200) throw new Error("A commit message of at most 200 characters is required.");
    await this.must({ command: "git", args: ["check-ref-format", `refs/heads/${fields.branch}`] }, "Checking the publication branch", { cwd: project.path });
    const tree = await this.must({ command: "git", args: ["rev-parse", `${run.candidateSha}^{tree}`] }, "Reading the candidate tree", { cwd: project.path });
    if (!/^[a-f0-9]{40,64}$/.test(tree)) throw new Error("The candidate tree is unavailable.");
    let operation = await this.operationFor(run.id);
    const identity = JSON.stringify({ ...fields, candidateSha: run.candidateSha, parentSha: run.baseSha, tree, base: project.baseBranch });
    if (operation) {
      const old = JSON.stringify({ ...Object.fromEntries(Object.keys(fields).map(key => [key, operation![key as keyof PublicationOperation]])), candidateSha: operation.candidateSha, parentSha: operation.parentSha, tree: operation.tree, base: operation.base });
      if (old !== identity) {
        if (operation.effectsStartedAt || !["intent", "prepared"].includes(operation.stage)) throw new Error("An earlier publication may have reached GitHub. Reconcile its original approval before changing the message, candidate or target.");
        await this.journal.archive(operation); operation = undefined;
      }
    }
    if (!operation) {
      const now = new Date().toISOString();
      operation = { version: 1, id: randomUUID(), runId: run.id, projectId: project.id, stage: "intent", createdAt: now, updatedAt: now,
        expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(), candidateSha: run.candidateSha, tree, parentSha: run.baseSha, base: project.baseBranch, ...fields };
      await this.journal.write(operation);
    }
    if (!operation.sha) {
      const env = { GIT_AUTHOR_NAME: operation.identity.name, GIT_AUTHOR_EMAIL: operation.identity.email, GIT_COMMITTER_NAME: operation.identity.name, GIT_COMMITTER_EMAIL: operation.identity.email,
        GIT_AUTHOR_DATE: operation.createdAt, GIT_COMMITTER_DATE: operation.createdAt };
      operation.sha = await this.must({ command: "git", args: ["commit-tree", operation.tree, "-p", operation.parentSha, "-m", operation.title, ...(operation.signOff ? ["-m", operation.signOff] : [])] }, "Writing the final publication commit", { cwd: project.path, env });
      if (!/^[a-f0-9]{40,64}$/.test(operation.sha)) throw new Error("Git did not return the publication commit.");
      await this.stage(operation, "prepared");
    }
    await this.must({ command: "git", args: ["update-ref", `refs/automatecli/publication/${operation.id}`, operation.sha] }, "Keeping the prepared commit", { cwd: project.path });
    if (!this.validEvidence(operation, run)) {
      if (!this.options.verify) throw new Error("The final publication commit needs its own checks and review. Configure the publication verifier before sending it.");
      try {
        const verified = await this.options.verify(run, project, operation.sha);
        const { candidateSha, baseSha, checks, baseline, reviewedSha, reviewEvidence, reviewError, integrity, findings, phases } = verified;
        operation.evidence = structuredClone({ runId: verified.id, candidateSha, baseSha, checks, baseline, reviewedSha, reviewEvidence, reviewError, integrity, findings, phases });
        if (!this.validEvidence(operation, run)) throw new Error("Checks, integrity inspection and a complete review must cover the exact final publication commit and original check plan.");
        operation.expiresAt = new Date(Date.now() + 60 * 60_000).toISOString(); operation.digest = operationDigest(operation);
        await this.stage(operation, "prepared");
      } catch (error) { operation.error = (error as Error).message; operation.updatedAt = new Date().toISOString(); await this.journal.write(operation); throw error; }
    }
    if (operation.stage !== "complete" && Date.parse(operation.expiresAt) < Date.now()) {
      operation.expiresAt = new Date(Date.now() + 60 * 60_000).toISOString(); operation.digest = operationDigest(operation); operation.updatedAt = new Date().toISOString(); await this.journal.write(operation);
    }
    return operation;
  }
  private validEvidence(operation: PublicationOperation, source: Run) {
    const evidence = operation.evidence;
    if (!evidence || evidence.candidateSha !== operation.sha || evidence.baseSha !== operation.parentSha || evidence.reviewEvidence?.commit && evidence.reviewEvidence.commit !== operation.sha) return false;
    const expected = source.baseline?.plan ?? source.checks.map(check => check.command);
    if (JSON.stringify(evidence.baseline?.plan ?? evidence.checks.map(check => check.command)) !== JSON.stringify(expected)) return false;
    return candidateEligibility({ ...source, ...evidence, kind: "verify", reviewError: evidence.reviewError } as Run).eligible;
  }
  private async approvedOperation(run: Run, project: Project, approved: PolicyApproval, message: string, body: string, mode: "publish" | "update") {
    if (!["awaiting_memory", "completed"].includes(run.status)) throw new Error("The run has not finished with a candidate yet.");
    const eligibility = candidateEligibility(run);
    if (!eligibility.eligible) throw new Error(`The candidate is not verified: ${eligibility.blockers.map(item => item.reason).join(" ")}`);
    const operation = await this.operationFor(run.id);
    const remote = project.sourceUrl || await this.text({ command: "git", args: ["remote", "get-url", "origin"] }, project.path), repository = githubRepository(remote);
    if (operation && (!repository || `${repository.owner}/${repository.repo}`.toLowerCase() !== operation.upstream.toLowerCase())) throw new Error("The project's target repository changed. The earlier operation is preserved for reconciliation.");
    if (operation?.stage === "complete" && approved.operationDigest === operation.digest && operation.digest === operationDigest(operation) && operation.mode === mode && operation.projectId === project.id && operation.candidateSha === run.candidateSha && operation.title === oneLine(message) && operation.body === body && this.validEvidence(operation, run)) return operation;
    const policy = await this.currentPolicy(project, operation?.upstream);
    const blocked = policyBlockers(policy); if (blocked.length) throw new Error(blocked.join(" "));
    validatePolicyApproval(policy, approved);
    if (!operation?.digest || approved.operationDigest !== operation.digest || operation.digest !== operationDigest(operation)) throw new Error("Prepare and verify the final publication commit, then approve its exact operation digest.");
    if (operation.mode !== mode || operation.projectId !== project.id || operation.candidateSha !== run.candidateSha || operation.parentSha !== run.baseSha || operation.title !== oneLine(message) || operation.body !== body) throw new Error("The candidate, message or target changed. Prepare it again and approve the current operation.");
    if (operation.stage !== "complete" && Date.parse(operation.expiresAt) < Date.now()) throw new Error("This publication approval expired. Prepare and approve it again.");
    if (!this.validEvidence(operation, run)) throw new Error("The prepared commit has no eligible exact-revision evidence.");
    if (policy.sourceSha !== operation.remoteBaseSha) throw new Error("The target base branch moved. Prepare and approve the refreshed target before publishing.");
    const actor = await this.text({ command: this.gh()!, args: ["api", "user", "--jq", ".login"] });
    if (actor !== operation.actor) throw new Error("The signed-in GitHub account changed. Prepare and approve this operation with the current account.");
    return operation;
  }

  /** Retries reconcile durable intent with the current remote before creating any external effect. */
  publish(run: Run, project: Project, approved: { title: string; body: string } & PolicyApproval): Promise<Contribution> {
    return this.exclusive(run.id, async () => {
      const operation = await this.approvedOperation(run, project, approved, approved.title, approved.body, "publish");
      await this.deliver(operation, project);
      return { ...operation.pull!, upstream: operation.upstream, head: `${operation.owner}:${operation.branch}`, sha: operation.sha!, draft: true, title: operation.title };
    });
  }
  private remote(operation: PublicationOperation) { return `https://github.com/${operation.owner}/${operation.upstream.split("/")[1]}.git`; }
  private async findPull(operation: PublicationOperation) {
    const json = await this.must({ command: this.gh()!, args: ["pr", "list", "--repo", operation.upstream, "--state", "all", "--head", operation.branch, "--limit", "100", "--json", "number,url,state,isDraft,headRefOid,baseRefName,headRefName,headRepositoryOwner,title,body"] }, "Reconciling the pull request");
    const rows = JSON.parse(json);
    if (!Array.isArray(rows)) throw new Error("GitHub returned an invalid pull request list; reconciliation is required.");
    const matches = rows.filter(row => row?.headRefName === operation.branch && row?.headRepositoryOwner?.login?.toLowerCase() === operation.owner.toLowerCase() && row?.baseRefName === operation.base);
    if (matches.length > 1 || rows.length >= 100) throw new Error("Multiple or truncated pull request matches require reconciliation.");
    if (!matches.length) {
      if (rows.length && rows.some(row => !row?.headRefName || !row?.headRepositoryOwner?.login || !row?.baseRefName)) throw new Error("Pull request identity could not be read completely.");
      return undefined;
    }
    const row = matches[0];
    const expectedURL = `https://github.com/${operation.upstream}/pull/${row.number}`;
    if (!Number.isInteger(row.number) || row.number <= 0 || row.url?.toLowerCase() !== expectedURL.toLowerCase() || row.headRefOid !== operation.sha || row.title !== operation.title || row.body !== operation.body || row.state !== "OPEN") throw new Error("The existing pull request differs from the approved commit, text or open state. Reconciliation is required.");
    return { url: row.url as string, number: row.number as number, openedAt: operation.pull?.openedAt ?? new Date().toISOString() };
  }
  private async push(operation: PublicationOperation, project: Project) {
    const folder = path.join(this.directory, "contributions", "hooks", operation.id);
    await mkdir(folder, { recursive: true });
    // The trusted hook checks the server's advertised old SHA, closing the ls-remote/push race.
    // Git receive-pack also rejects a changed ref after advertisement. Neither permits a forced update.
    const expected = operation.expectedHead ?? "0".repeat(operation.sha!.length);
    await writeFile(path.join(folder, "pre-push"), `#!/bin/sh\nwhile read -r local_ref local_oid remote_ref remote_oid\ndo\n  if [ "$remote_ref" != ${shellLiteral(`refs/heads/${operation.branch}`)} ] || [ "$remote_oid" != ${shellLiteral(expected)} ]; then\n    echo 'The remote branch moved after approval; publication refused.' >&2\n    exit 1\n  fi\ndone\nexit 0\n`, { mode: 0o700 });
    const gh = this.gh()!, helper = `!${shellLiteral(gh.replace(/\\/g, "/"))} auth git-credential`;
    const spec = { command: "git", args: ["-c", "credential.helper=", "-c", `credential.helper=${helper}`, "-c", `core.hooksPath=${folder.replace(/\\/g, "/")}`, "push", this.remote(operation), `${operation.sha}:refs/heads/${operation.branch}`] };
    await this.must(spec, operation.mode === "update" ? "Pushing to the pull request branch" : "Pushing the approved branch", { cwd: project.path });
  }
  private async deliver(operation: PublicationOperation, project: Project) {
    if (operation.stage === "complete") return;
    let confirmed: Exclude<PublicationStage, "reconciliation-required"> = operation.stage === "reconciliation-required" ? operation.resumeStage ?? "prepared" : operation.stage;
    try {
      if (!operation.effectsStartedAt) { operation.effectsStartedAt = new Date().toISOString(); operation.updatedAt = operation.effectsStartedAt; await this.journal.write(operation); }
      if (operation.mode === "update") {
        const status = await this.sync({ ...operation.pull!, upstream: operation.upstream, head: `${operation.owner}:${operation.branch}`, sha: operation.expectedHead!, draft: true });
        if (["closed", "merged"].includes(status.state)) throw new Error(`Pull request #${operation.pull!.number} is already ${status.state}.`);
        if (status.headBranch !== operation.branch || status.headOwner?.toLowerCase() !== operation.owner.toLowerCase()) throw new Error("The pull request head repository or branch changed after approval.");
        if (status.headSha !== operation.expectedHead && status.headSha !== operation.sha) throw new Error("The pull request head moved after approval. Start a follow-up from its refreshed revision.");
      }
      if (operation.needsFork) {
        await this.must({ command: this.gh()!, args: ["repo", "fork", operation.upstream, "--clone=false", "--default-branch-only"] }, "Ensuring the fork exists");
      }
      let remoteHead: string | null = null;
      for (let attempt = 0; ; attempt++) {
        try { remoteHead = await this.remoteHead(project, this.remote(operation), operation.branch); break; }
        catch (error) {
          if (!operation.needsFork || attempt >= 4 || !/not found|does not exist|could not read/i.test((error as Error).message)) throw error;
          await this.wait(3000);
        }
      }
      if (remoteHead !== operation.sha) {
        if (remoteHead !== operation.expectedHead) throw new Error("The remote branch moved or belongs to another publication. Nothing will overwrite it.");
        if (["branch-confirmed", "pr-confirmed"].includes(confirmed)) throw new Error("A previously confirmed branch changed. Reconciliation is required.");
        await this.push(operation, project);
        remoteHead = await this.remoteHead(project, this.remote(operation), operation.branch);
        if (remoteHead !== operation.sha) throw new Error("The push response did not establish the approved remote commit. Reconciliation is required.");
      }
      confirmed = "branch-confirmed"; await this.stage(operation, confirmed);
      if (operation.mode === "publish") {
        let pull = await this.findPull(operation);
        if (!pull) {
          const file = path.join(this.directory, "contributions", `${operation.id}.md`);
          await writeFile(file, operation.body, { mode: 0o600 });
          try {
            await this.must({ command: this.gh()!, args: ["pr", "create", "--repo", operation.upstream, "--base", operation.base, "--head", `${operation.owner}:${operation.branch}`, "--draft", "--title", operation.title, "--body-file", file] }, "Opening the draft pull request");
          } finally { await rm(file, { force: true }); }
          pull = await this.findPull(operation);
          if (!pull) throw new Error("GitHub did not confirm the intended pull request. Reconciliation is required before retrying.");
        }
        operation.pull = pull;
      } else {
        const status = await this.sync({ ...operation.pull!, upstream: operation.upstream, head: `${operation.owner}:${operation.branch}`, sha: operation.sha!, draft: true });
        if (status.headSha !== operation.sha) throw new Error("GitHub has not confirmed the updated pull request revision. Reconciliation is required.");
      }
      confirmed = "pr-confirmed"; await this.stage(operation, confirmed);
      await this.must({ command: "git", args: ["update-ref", `refs/automatecli/pr/${operation.parentRunId ?? operation.runId}`, operation.sha!] }, "Keeping the published commit", { cwd: project.path });
      operation.completedAt = new Date().toISOString(); await this.stage(operation, "complete");
    } catch (error) {
      operation.stage = "reconciliation-required"; operation.resumeStage = confirmed; operation.error = (error as Error).message; operation.updatedAt = new Date().toISOString();
      await this.journal.write(operation);
      throw new Error(`${operation.error} The durable operation is preserved; retry the same approval to reconcile remote state.`);
    }
  }

  /** Asks GitHub what happened to the pull request. Reads only; called when the user refreshes. */
  async sync(contribution: Contribution): Promise<ContributionStatus> {
    const gh = this.gh();
    if (!gh) throw new Error("The GitHub CLI (gh) is not installed.");
    const login = await this.must({ command: gh, args: ["api", "user", "--jq", ".login"] }, "Reading the signed-in GitHub account");
    if (!/^[\w-]+$/.test(login)) throw new Error("The signed-in GitHub account could not be read.");
    const view = await this.run({ command: gh, args: ["pr", "view", contribution.url, "--json", "state,isDraft,statusCheckRollup,reviewDecision,reviews,comments,headRefOid,baseRefOid,headRefName,headRepositoryOwner"] }, { timeoutMs: 60_000 });
    if (view.code !== 0) throw new Error(`GitHub could not be read for #${contribution.number}. ${view.output.trim().slice(-300)}`);
    const query = 'query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:100){pageInfo{hasNextPage} nodes{isResolved isOutdated comments(first:100){pageInfo{hasNextPage} nodes{databaseId body path line originalLine createdAt author{login} commit{oid}}}}}}}}';
    const [owner, name] = contribution.upstream.split("/");
    const data = JSON.parse(await this.must({ command: gh, args: ["api", "graphql", "-f", `query=${query}`, "-f", `owner=${owner}`, "-f", `name=${name}`, "-F", `number=${contribution.number}`] }, "Reading review thread resolution"));
    const threads = data?.data?.repository?.pullRequest?.reviewThreads;
    if (data.errors?.length || !Array.isArray(threads?.nodes) || threads.pageInfo?.hasNextPage !== false) throw new Error("Review threads are unavailable or exceed the inspection limit. Existing feedback is preserved.");
    const comments: unknown[] = [];
    for (const thread of threads.nodes) {
      if (!Array.isArray(thread?.comments?.nodes) || thread.comments.pageInfo?.hasNextPage !== false) throw new Error("Review thread comments are incomplete. Existing feedback is preserved.");
      for (const comment of thread.comments.nodes) comments.push({ id: comment.databaseId, body: comment.body, user: { login: comment.author?.login }, path: comment.path, line: comment.line,
        original_line: comment.originalLine, created_at: comment.createdAt, commit_id: comment.commit?.oid, isResolved: thread.isResolved, isOutdated: thread.isOutdated });
    }
    return normalizeStatus(JSON.parse(view.stdout), comments, login);
  }

  /** What a follow-up run would push to the pull request its parent run opened. Reads only. */
  async previewUpdate(run: Run, parent: Run | undefined, project: Project): Promise<UpdatePreview> {
    const blockers: string[] = [], operation = await this.operationFor(run.id); let pull = parent?.contribution;
    const canReconcile = Boolean(operation && operation.mode === "update" && operation.stage !== "complete" && operation.effectsStartedAt &&
      operation.parentRunId === parent?.id && operation.projectId === project.id && operation.candidateSha === run.candidateSha && operation.parentSha === run.baseSha &&
      operation.pull?.url === pull?.url && operation.upstream === pull?.upstream && `${operation.owner}:${operation.branch}` === pull?.head &&
      operation.digest && operation.digest === operationDigest(operation) && this.validEvidence(operation, run));
    let reconcilingOwnHead = false;
    if (pull && this.gh()) {
      try {
        const status = await this.sync(pull); pull = { ...pull, status };
        if (status.headBranch && status.headOwner && `${status.headOwner}:${status.headBranch}`.toLowerCase() !== pull.head.toLowerCase()) blockers.push("The pull request head repository or branch changed. Refresh its target before preparing a follow-up.");
        if (!status.headSha) blockers.push("The current pull request head could not be read. Refresh it before preparing a follow-up.");
        else if (run.baseSha !== status.headSha) {
          reconcilingOwnHead = canReconcile && status.headSha === operation?.sha;
          if (!reconcilingOwnHead) blockers.push("The pull request has moved on since this run started. Start a new follow-up from its latest commit.");
        }
      } catch (error) { blockers.push((error as Error).message); }
    }
    if (!pull) blockers.push("The run this follows has no pull request.");
    else if (pull.status && ["merged", "closed"].includes(pull.status.state)) blockers.push(`Pull request #${pull.number} is already ${pull.status.state}.`);
    if (run.contributionUpdate) blockers.push("This run's commit is already on the pull request.");
    if (!["awaiting_memory", "completed"].includes(run.status)) blockers.push("The run has not finished with a candidate yet.");
    for (const blocker of candidateEligibility(run).blockers) blockers.push(`The candidate is not verified: ${blocker.reason}`);
    if (!run.changedFiles.length) blockers.push("The candidate changes no files.");
    if (!this.gh()) blockers.push("The GitHub CLI (gh) is not installed. Install it and run gh auth login.");
    const name = await this.text({ command: "git", args: ["config", "user.name"] }, project.path), email = await this.text({ command: "git", args: ["config", "user.email"] }, project.path);
    if (!name || !email) blockers.push("Git has no user.name or user.email. Set them so the commit is yours.");
    const policy = await this.currentPolicy(project, pull?.upstream);
    blockers.push(...policyBlockers(policy));
    if (reconcilingOwnHead && operation) {
      try { validatePolicyApproval(policy, operation); if (policy.sourceSha !== operation.remoteBaseSha) throw new Error("The target base branch changed; this existing update requires reconciliation."); }
      catch (error) { blockers.push((error as Error).message); }
    }
    return { mode: "update", ready: !blockers.length, blockers, parent: pull, identity: name && email ? { name, email } : undefined, title: pull ? "Address review feedback" : "", files: run.changedFiles,
      policy, signOff: policy?.signOff.required && name && email ? `Signed-off-by: ${name} <${email}>` : undefined, operation };
  }

  /** Adds one commit to the open pull request. Outward, so it runs only with the message the user approved. */
  async update(run: Run, parent: Run | undefined, project: Project, approved: { message: string } & PolicyApproval) {
    return this.exclusive(run.id, async () => {
      const operation = await this.approvedOperation(run, project, approved, approved.message, "", "update");
      if (operation.parentRunId !== parent?.id || operation.pull?.url !== parent?.contribution?.url) throw new Error("The parent pull request changed. Prepare and approve the current target.");
      await this.deliver(operation, project);
      return { sha: operation.sha!, at: operation.completedAt!, runId: run.id, message: operation.title };
    });
  }
}
