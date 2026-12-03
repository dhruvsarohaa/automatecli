import { mkdtemp, readdir, rmdir, unlink } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { runnerControlEvent, type RunnerBinding } from "../server/protocol/runner";
import { gitShaSchema, sha256Schema } from "../server/protocol/schemas";
import { claimFileLock } from "../server/store-lock";
import { Store } from "../server/store";
import { candidateEligibility } from "../server/verification";
import type { FolderImports } from "../server/folder-imports";
import type { FolderApplyHooks } from "../server/folder-apply-journal";
import type { Run } from "../server/types";
import { loadRunnerFolder, runnerFolderImports } from "./runner-folder";
import { localPath, localRepository, readLocalRunnerJson, readStagedTask, runnerAttemptDirectory, runnerGit, runnerWorktreeGit, RunnerPolicyError, stagedRepository, type RunnerPolicy } from "./runner-policy";

const selection = z.strictObject({ runId: z.uuid(), jobId: z.uuid(), attemptId: z.uuid(), candidateSha: gitShaSchema });
const resultRecord = z.object({ runId: z.uuid(), outcome: z.literal("candidate-ready"), candidateSha: gitShaSchema });
const terminalRecord = z.object({ event: runnerControlEvent });
const recoverySelection = z.object({ operationId: z.uuid(), expectedRevision: z.number().int().min(0).max(60_000), expectedDigest: sha256Schema });
type CandidateSelection = Partial<z.infer<typeof selection>>;

async function verifiedLocalCandidate(directory: string, binding: RunnerBinding, policy: RunnerPolicy, requested: CandidateSelection, mode: "apply" | "recovery") {
  const selected = selection.safeParse(requested);
  if (!selected.success) throw new RunnerPolicyError("Select the run, job, attempt and exact candidate shown in the local runner result.");
  const { runId, jobId, attemptId, candidateSha } = selected.data;
  const record = await readStagedTask(directory, binding, runId);
  const entry = stagedRepository(policy, record);
  const local = mode === "apply" ? await localRepository(entry) : { root: await localPath(entry.root, "directory"), git: entry.git };
  const { root, git } = local;
  if (mode === "apply" && (!("gitDigest" in local) || local.gitDigest !== record.gitDigest)) throw new RunnerPolicyError("The local Git executable changed after staging.");
  const attempt = runnerAttemptDirectory(directory, jobId, attemptId);
  const [{ event }, result] = await Promise.all([
    readLocalRunnerJson(path.join(attempt, "terminal.json"), terminalRecord, 8_192),
    readLocalRunnerJson(path.join(attempt, "result.json"), resultRecord, 8_192),
  ]).catch(() => { throw new RunnerPolicyError("The selected attempt has no completed local verification receipt."); });
  if (event.type !== "completed" || event.scope.attemptId !== attemptId || event.scope.runId !== runId ||
    event.scope.workspaceId !== binding.workspaceId || event.scope.projectId !== record.projectId || result.candidateSha !== candidateSha) {
    throw new RunnerPolicyError("The selected candidate differs from the locally verified attempt.");
  }

  if (mode === "apply") {
    const hooks = await localPath(path.join(attempt, ".disabled-git-hooks"), "directory");
    if ((await readdir(hooks)).length) throw new RunnerPolicyError("The runner's disabled hooks directory is no longer empty.");
  }
  const run = (cwd: string, args: string[], input?: string) => runnerGit(git, cwd, args, undefined, attempt, input);
  return { directory, root, git, record, entry, attempt, result, run, runId, candidateSha };
}

type LocalCandidate = Awaited<ReturnType<typeof verifiedLocalCandidate>>;

async function verifyCandidateCommit(candidate: LocalCandidate) {
  const { attempt, result, run, record, candidateSha, entry } = candidate;
  const worktree = await localPath(path.join(attempt, "work", "worktrees", result.runId), "directory");
  if (await run(worktree, ["rev-parse", "--verify", "HEAD^{commit}"]) !== candidateSha ||
    await run(worktree, ["rev-list", "--parents", "-n", "1", candidateSha, "--"]) !== `${candidateSha} ${record.baseSha}`) {
    throw new RunnerPolicyError("The candidate commit or its parent changed after verification.");
  }
  const changes = (await run(worktree, ["diff-tree", "--no-commit-id", "--raw", "--no-renames", "-r", "-z", record.baseSha, candidateSha, "--"])).split("\0");
  const paths = new Set(entry.files);
  if (changes.length < 3 || changes.length % 2 !== 1 || changes.at(-1) !== "" || changes.slice(0, -1).some((field, index) =>
    index % 2 === 0 ? !/^:(100(?:644|755)) \1 [a-f0-9]+ [a-f0-9]+ M$/.test(field) : !paths.has(field))) {
    throw new RunnerPolicyError("The verified candidate exceeds the approved file scope.");
  }
  return worktree;
}

async function withFolderCandidate<T>(candidate: LocalCandidate, action: (imports: FolderImports, run: Run) => Promise<T>, hooks?: FolderApplyHooks) {
  const { directory, record, root, git, entry, attempt, result, candidateSha } = candidate;
  const { snapshot, rootIdentity } = await loadRunnerFolder(directory, record, root);
  const data = await localPath(path.join(attempt, "work"), "directory");
  const key = createHash("sha256").update(rootIdentity).digest("hex");
  const store = new Store(data);
  const unlock = await claimFileLock(path.join(path.dirname(directory), `folder-${key}.lock`), 2_000);
  try {
    await store.load();
    const run = store.data.runs.find(run => run.id === result.runId && run.projectId === record.projectId);
    const project = store.data.projects.find(project => project.id === record.projectId);
    const attemptSnapshot = project?.folder?.snapshots.find(entry => entry.id === snapshot.id);
    if (!run || !attemptSnapshot || run.status !== "completed" || run.sourceSnapshotId !== snapshot.id || run.baseSha !== record.baseSha ||
      run.candidateSha !== candidateSha || !candidateEligibility(run).eligible || project?.folder?.rootIdentity !== rootIdentity ||
      attemptSnapshot.path !== path.join(attempt, "repo") || attemptSnapshot.revision !== record.baseSha || attemptSnapshot.manifestPath !== snapshot.manifestPath) {
      throw new RunnerPolicyError("The folder attempt no longer has matching local verification evidence.");
    }
    return await action(runnerFolderImports(store, entry, git, attempt, hooks), run);
  } finally { try { await store.close(); } finally { await unlock(); } }
}

export async function recoverRunnerFolder(directory: string, binding: RunnerBinding, policy: RunnerPolicy, selected: CandidateSelection,
  recovery?: { operationId?: string; expectedRevision?: number; expectedDigest?: string; confirm: (digest: string) => Promise<string> }) {
  const candidate = await verifiedLocalCandidate(directory, binding, policy, selected, "recovery");
  if (!candidate.record.folder) throw new RunnerPolicyError("Select a verified folder candidate to inspect or recover an apply.");
  return withFolderCandidate(candidate, async (imports, run) => {
    const summaries = await imports.recoveries(run);
    if (!recovery) return summaries;
    const choice = recoverySelection.safeParse({ operationId: recovery.operationId, expectedRevision: recovery.expectedRevision, expectedDigest: recovery.expectedDigest });
    if (!choice.success) throw new RunnerPolicyError("Select the operation, revision and digest from recoveries.");
    const operation = summaries.find(item => item.operationId === choice.data.operationId && item.revision === choice.data.expectedRevision && item.digest === choice.data.expectedDigest);
    if (!operation) throw new RunnerPolicyError("Folder recovery approval is stale. Inspect recoveries again.");
    if (await recovery.confirm(operation.digest) !== operation.digest) throw new RunnerPolicyError("The local approval did not match the recovery digest.");
    return imports.recover(run, { ...choice.data, candidateSha: candidate.candidateSha, snapshotId: operation.snapshotId });
  });
}

export async function applyRunnerCandidate(directory: string, binding: RunnerBinding, policy: RunnerPolicy, requested: CandidateSelection,
  confirm: (target: { root: string; branch?: string; candidateSha: string }) => Promise<string>, folderHooks?: FolderApplyHooks) {
  const candidate = await verifiedLocalCandidate(directory, binding, policy, requested, "apply");
  const { root, candidateSha, runId, run, attempt, record } = candidate;
  const branch = record.folder ? undefined : `automatecli-${runId}`;
  if (await confirm({ root, branch, candidateSha }) !== candidateSha) throw new RunnerPolicyError("The local approval did not match the candidate SHA.");
  if (!branch) return withFolderCandidate(candidate, async (imports, folderRun) => {
    await verifyCandidateCommit(candidate);
    return imports.apply(folderRun, { candidateSha, snapshotId: record.folder!.snapshotId });
  }, folderHooks);

  const ref = `refs/heads/${branch}`, gitRoot = path.join(root, ".git");
  const absolutePath = async (flag: string) => localPath(await run(root, ["rev-parse", "--path-format=absolute", flag]), "directory");
  if (await absolutePath("--show-toplevel") !== root || await absolutePath("--absolute-git-dir") !== gitRoot ||
    await absolutePath("--git-common-dir") !== gitRoot) throw new RunnerPolicyError("The selected repository's Git directories changed after staging.");
  await Promise.all([localPath(path.join(gitRoot, "refs", "heads"), "directory"), localPath(path.join(gitRoot, "objects", "pack"), "directory")]);

  const currentRef = async () => (await run(root, ["for-each-ref", "--format=%(refname)\t%(objectname)\t%(symref)", "--", ref]))
    .split("\n").find(line => line.startsWith(`${ref}\t`))?.trimEnd();
  const applied = { branch, candidateSha };
  const expectedRef = `${ref}\t${candidateSha}`;
  const existing = await currentRef();
  if (existing === expectedRef) return { state: "already-applied", ...applied };
  if (existing) throw new RunnerPolicyError("The intended local branch already exists at a different reference.");
  // A missing reflog is normal. Existing paths must be ordinary through every ancestor.
  await localPath(path.join(gitRoot, "logs", ref), "file").catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
  if (await run(root, ["rev-parse", "--verify", "HEAD^{commit}"]) !== record.baseSha ||
    await run(root, ["rev-parse", "--verify", "HEAD^{tree}"]) !== record.treeHash) {
    throw new RunnerPolicyError("The repository HEAD moved since this task was staged. Stage a new repair for the current commit.");
  }
  const worktrees = await run(root, ["worktree", "list", "--porcelain"]);
  if (worktrees.split(/\r?\n/).includes(`branch ${ref}`)) throw new RunnerPolicyError("The intended branch is already selected by a worktree.");
  const candidateWorktree = await verifyCandidateCommit(candidate);

  const scratch = await mkdtemp(path.join(attempt, "apply-"));
  const bundle = path.join(scratch, "candidate.bundle");
  try {
    await runnerWorktreeGit(candidate.git, candidateWorktree, ["bundle", "create", bundle, "HEAD", `^${record.baseSha}`], undefined, attempt);
    if (await run(candidateWorktree, ["bundle", "list-heads", bundle]) !== `${candidateSha} HEAD`) {
      throw new RunnerPolicyError("The transfer bundle differs from the approved candidate.");
    }
    await run(root, ["bundle", "unbundle", bundle]);
    // Verify the live base and create only a previously absent ref in one Git transaction.
    const transaction = `start\nverify HEAD ${record.baseSha}\noption no-deref\ncreate ${ref} ${candidateSha}\nprepare\ncommit\n`;
    try {
      await run(root, ["-c", "user.name=AutomateCLI", "-c", "user.email=automatecli@localhost", "update-ref", "--create-reflog",
        "-m", "AutomateCLI: locally approved candidate", "--stdin"], transaction);
    } catch {
      if (await currentRef() === expectedRef) return { state: "already-applied", ...applied };
      throw new RunnerPolicyError("Git could not create the approved branch. The repository HEAD or branch may have changed.");
    }
    return { state: "applied", ...applied };
  } finally {
    // Scratch cleanup cannot change the outcome of a committed ref transaction.
    await unlink(bundle).catch(() => {});
    await rmdir(scratch).catch(() => {});
  }
}
