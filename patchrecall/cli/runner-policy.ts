import { createHash, randomBytes, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { lstat, mkdir, open, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { runnerBinding, runnerTaskReference, type RunnerBinding, type RunnerLeaseDelivery } from "../server/protocol/runner";
import { stagedFeedbackSource, type StagedFeedbackSource } from "../server/protocol/publication-feedback";
import { commandSchema, gitShaSchema, identitySchema, jobEnvelopeSchema, sha256Schema } from "../server/protocol/schemas";
import { parseJobEnvelope, protocolDigest, type JobAuthority } from "../server/protocol/reducer";
import { runnerVaultKey } from "./runner-vault";
import { execute } from "../server/process";
import { localPath, readLocalRunnerJson, RunnerPolicyError } from "./runner-local-files";
export { localPath, readLocalRunnerJson, RunnerPolicyError } from "./runner-local-files";

const positive = (limit: number) => z.number().int().min(1).max(limit);
const sourcePath = z.string().regex(/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/).max(240).refine(file => file.split("/").every(part =>
  part !== "." && part !== ".." && !part.endsWith(".") && !/^(?:\.git|\.env|\.patchrecall|\.engines)|\.(?:pem|key|p12)$/i.test(part) &&
  !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)));
const checks = z.array(commandSchema).min(1).max(6).refine(items => new Set(items.map(item => item.id)).size === items.length && items.every(command =>
  command.toolRef === "node" && command.args.length === 1 && sourcePath.safeParse(command.args[0]).success &&
  /\.[cm]?js$/i.test(command.args[0]) && command.cwd === "." && command.timeoutSeconds <= 60 && !command.secretRefs.length));
const repository = z.strictObject({ alias: identitySchema, projectId: z.uuid(), root: z.string().min(1).max(600), git: z.string().min(1).max(600), source: z.enum(["git", "folder"]).optional(),
  files: z.array(sourcePath).min(1).max(16).refine(files => new Set(files.map(file => file.toLowerCase())).size === files.length),
  model: z.strictObject({ id: identitySchema, name: z.string().min(1).max(120).regex(/^[\w.-]+(?::[\w.-]+)$/), digest: sha256Schema, port: positive(65_535) }),
  checks, deadlineSeconds: positive(900), contextTokens: positive(32_768).min(1_024), outputTokens: positive(4_096), modelCalls: positive(30) })
  .refine(entry => entry.outputTokens + 256 < entry.contextTokens);
const policy = z.strictObject({ version: z.literal(1), repositories: z.array(repository).min(1).max(16).refine(items => new Set(items.map(item => item.alias)).size === items.length) });
const stagedTask = runnerBinding.extend({ runId: z.uuid(), alias: identitySchema, projectId: z.uuid(), policyDigest: sha256Schema,
  baseSha: gitShaSchema, treeHash: gitShaSchema, gitDigest: sha256Schema, nonce: sha256Schema,
  shareCandidate: z.literal(true).optional(),
  feedback: stagedFeedbackSource.optional(),
  folder: z.strictObject({ snapshotId: z.uuid(), manifestDigest: sha256Schema, rootDevice: z.string().regex(/^\d+$/), rootInode: z.string().regex(/^\d+$/) }).optional(),
  task: z.string().trim().min(3).max(4_000).refine(task => !task.includes("\0") && Buffer.byteLength(task) <= 4_000) });
export type RunnerRepositoryPolicy = z.infer<typeof repository>;
export type RunnerPolicy = z.infer<typeof policy>;
export type StagedRunnerTask = z.infer<typeof stagedTask>;

export function runnerCheckRuntime() {
  const [major, minor] = process.versions.node.split(".").map(Number);
  return major > 26 || (major === 26 && minor >= 7);
}
export function readRunnerPolicy(file: string): Promise<RunnerPolicy> {
  return readLocalRunnerJson(path.resolve(file), policy, 65_536);
}

export async function runnerDataDirectory(origin: string, binding: RunnerBinding) {
  const root = await localPath(homedir(), "directory");
  let cursor = root;
  for (const folder of [".automatecli", "execution", runnerVaultKey(origin, binding).slice(0, 32)]) {
    cursor = path.join(cursor, folder);
    await mkdir(cursor, { mode: 0o700 }).catch(error => { if (error.code !== "EEXIST") throw error; });
    cursor = await localPath(cursor, "directory");
  }
  return cursor;
}

export function runnerAttemptDirectory(directory: string, jobId: string, attemptId: string) {
  const key = createHash("sha256").update(`${jobId}:${attemptId}`).digest("hex").slice(0, 32);
  return path.join(directory, `attempt-${key}`);
}

export function fixedEnvironment(directory: string) {
  const native = /^(SYSTEMROOT|WINDIR|COMSPEC|LANG|LC_ALL)$/i;
  return { ...Object.fromEntries(Object.entries(process.env).filter(([name, value]) => native.test(name) && value !== undefined) as [string, string][]),
    HOME: directory, USERPROFILE: directory, TEMP: directory, TMP: directory, TMPDIR: directory, GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", GIT_ATTR_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", GIT_NO_REPLACE_OBJECTS: "1" };
}

function gitArguments(args: string[], environmentDirectory: string) {
  const hooksDir = path.join(environmentDirectory, ".disabled-git-hooks");
  return ["-c", `core.hooksPath=${hooksDir}`, "-c", "core.longpaths=true", "-c", "core.fsmonitor=false", "-c", "core.sshCommand=false", "-c", "protocol.allow=never", "-c", "protocol.file.allow=always", ...args];
}

export async function runnerGit(git: string, cwd: string, args: string[], signal?: AbortSignal, environmentDirectory = cwd, input?: string) {
  const result = await execute({ command: git, args: gitArguments(args, environmentDirectory) },
    { cwd, inheritEnv: false, env: fixedEnvironment(environmentDirectory), timeoutMs: 30_000, signal, input });
  if (result.code !== 0) throw new RunnerPolicyError("The runner's fixed Git operation failed.");
  return result.stdout.trim();
}

export async function runnerWorktreeGit(git: string, cwd: string, args: string[], signal: AbortSignal | undefined, attempt: string) {
  if (process.platform !== "win32") return runnerGit(git, cwd, args, signal, attempt);
  const expected = await localPath(path.join(attempt, "repo", ".git", "worktrees"), "directory");
  const admin = await localPath(await runnerGit(git, cwd, ["rev-parse", "--absolute-git-dir"], signal, attempt), "directory");
  if (path.dirname(admin) !== expected) throw new RunnerPolicyError("The candidate worktree's Git directory is outside the owned repository.");
  // Git carries its directory to child commands such as pack-objects. Keep that path relative on Windows.
  return runnerGit(git, cwd, [`--git-dir=${path.relative(cwd, admin)}`, "--work-tree=.", ...args], signal, attempt);
}

const execGit = promisify(execFile);
export async function runnerGitBytes(git: string, cwd: string, args: string[], directory: string, signal?: AbortSignal) {
  try {
    return (await execGit(git, gitArguments(["--literal-pathspecs", "-c", "core.quotePath=false", ...args], directory), {
      cwd, env: { ...fixedEnvironment(directory), NODE_ENV: "production" }, windowsHide: true, timeout: 30_000, maxBuffer: 8 * 1024 * 1024, signal, encoding: "buffer",
    })).stdout;
  } catch { throw new RunnerPolicyError("The runner's fixed Git operation failed."); }
}

export async function localRepository(entry: RunnerRepositoryPolicy) {
  const root = await localPath(entry.root, "directory"), git = await localPath(entry.git, "file", true);
  if (process.platform === "win32" && !/\.exe$/i.test(git)) throw new Error("Select a native Git executable.");
  const relative = path.relative(root, git);
  if (!path.isAbsolute(relative) && !relative.startsWith(`..${path.sep}`) && relative !== "..") throw new Error("The Git executable must be outside the repository.");
  if (entry.source === "folder") {
    const metadata = await lstat(path.join(root, ".git")).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
    if (metadata) throw new RunnerPolicyError("Select the Git source type for a Git checkout.");
  } else {
    await localPath(path.join(root, ".git"), "directory");
    await localPath(path.join(root, ".git", "config"), "file");
    await localPath(path.join(root, ".git", "objects"), "directory");
  }
  if ((await lstat(git)).size > 64 * 1024 * 1024) throw new RunnerPolicyError("The selected Git executable exceeds local bounds.");
  return { root, git, gitDigest: createHash("sha256").update(await readFile(git)).digest("hex") };
}

export async function stageRunnerTask(directory: string, bindingValue: RunnerBinding, entry: RunnerRepositoryPolicy, task: string, shareCandidate = false, feedback?: StagedFeedbackSource) {
  if (shareCandidate && entry.source === "folder") throw new RunnerPolicyError("Candidate sharing requires a Git repository.");
  if (feedback && entry.source === "folder") throw new RunnerPolicyError("A draft follow-up requires a Git checkout at the confirmed draft head.");
  const binding = runnerBinding.parse(bindingValue), { git, root, gitDigest } = await localRepository(entry);
  if (entry.checks.some(check => entry.files.some(file => file.toLowerCase() === check.args[0].toLowerCase()))) throw new RunnerPolicyError("A model cannot edit its own check entry point.");
  const runId = randomUUID();
  const folder = entry.source === "folder" ? await (await import("./runner-folder")).stageRunnerFolder(directory, runId, entry, root, git) : undefined;
  const source = folder?.path ?? root;
  const baseSha = await runnerGit(git, source, ["rev-parse", "--verify", "HEAD^{commit}"], undefined, directory);
  if (feedback && feedback.headSha !== baseSha) throw new RunnerPolicyError("The selected checkout is not at the confirmed draft head.");
  const treeHash = await runnerGit(git, source, ["rev-parse", "--verify", `${baseSha}^{tree}`], undefined, directory);
  for (const file of [...entry.files, ...entry.checks.map(check => check.args[0])]) {
    const tree = await runnerGit(git, source, ["--literal-pathspecs", "ls-tree", baseSha, "--", file], undefined, directory);
    if (!/^100(?:644|755) blob [0-9a-f]+\t/.test(tree) || tree.slice(tree.indexOf("\t") + 1) !== file) throw new RunnerPolicyError("The approved files must be committed regular files.");
  }
  const record = stagedTask.parse({ ...binding, runId, alias: entry.alias, projectId: entry.projectId,
    ...(shareCandidate ? { shareCandidate: true } : {}),
    ...(feedback ? { feedback } : {}),
    ...(folder ? { folder: { snapshotId: folder.id, manifestDigest: folder.manifestDigest, rootDevice: folder.rootDevice, rootInode: folder.rootInode } } : {}),
    policyDigest: protocolDigest(entry), baseSha, treeHash, gitDigest, nonce: randomBytes(32).toString("hex"), task });
  const handle = await open(path.join(directory, `${record.runId}.task.json`), "wx", 0o600);
  try { await handle.writeFile(JSON.stringify(record)); await handle.sync(); }
  finally { await handle.close(); }
  return record;
}

export async function readStagedTask(directory: string, binding: RunnerBinding, runId: string) {
  const record = await readLocalRunnerJson(path.join(directory, `${z.uuid().parse(runId)}.task.json`), stagedTask, 12_288);
  if (record.runId !== runId || record.workspaceId !== binding.workspaceId || record.deviceId !== binding.deviceId) throw new Error("The local task belongs to another runner binding.");
  return record;
}

export function stagedRepository(configured: RunnerPolicy, record: StagedRunnerTask) {
  const entry = configured.repositories.find(candidate => candidate.alias === record.alias && candidate.projectId === record.projectId);
  if (!entry || record.policyDigest !== protocolDigest(entry) || Boolean(record.folder) !== (entry.source === "folder")) throw new RunnerPolicyError("The locally approved policy changed after staging.");
  return entry;
}

/** A template for operator provisioning. The local task and machine paths stay outside it. */
export function runnerExecutionTemplate(tenantIdValue: string, record: StagedRunnerTask, entry: RunnerRepositoryPolicy) {
  const scope = { tenantId: z.uuid().parse(tenantIdValue), workspaceId: record.workspaceId, projectId: record.projectId, runId: record.runId, attemptId: randomUUID() };
  const reservationId = randomUUID();
  const created = Date.now();
  const input = entry.contextTokens - entry.outputTokens - 256;
  const fields = { version: 1 as const, review: "required" as const, integrity: "required" as const, sourceSharing: record.shareCandidate ? "approved-source" as const : "metadata-only" as const };
  const settings = { version: 1 as const, maxAttempts: 1, modelRoute: { id: entry.model.id, provider: "ollama" as const, model: entry.model.name, modelVersion: entry.model.digest },
    reviewer: { id: "local-context-review", engine: "selected-model", model: entry.model.name, modelVersion: entry.model.digest }, setupPlan: [],
    checkPlan: { version: 1 as const, commands: entry.checks }, limits: { inputBytes: input, outputBytes: 1_048_576, maxArtifactBytes: 65_536,
      maxArtifacts: record.shareCandidate ? entry.checks.length + 4 : 8, maxEvents: 30, maxModelInputTokens: input, maxModelOutputTokens: entry.outputTokens, maxRuntimeSeconds: entry.deadlineSeconds } };
  const job = jobEnvelopeSchema.parse({ protocolVersion: 1, scope, assignment: { mode: "local", runnerId: record.deviceId, runnerVersion: "1.0.0" },
    snapshot: { id: record.folder?.snapshotId ?? randomUUID(), baseSha: record.baseSha, treeHash: record.treeHash, source: { kind: "local", alias: entry.alias } },
    task: { kind: "change", text: runnerTaskReference(record) }, permittedPaths: entry.files, settings, settingsDigest: protocolDigest(settings),
    policy: { ...fields, digest: protocolDigest(fields) }, checkPlanDigest: protocolDigest(settings.checkPlan), verificationVersion: 1,
    secretReferences: [], inputArtifacts: [], budget: { reservationId, currency: "USD", maxCostMicrounits: 0, maxModelTokens: (input + entry.outputTokens) * entry.modelCalls },
    createdAt: new Date(created).toISOString(), deadlineAt: new Date(created + entry.deadlineSeconds * 1_000).toISOString() });
  const binding = { tenantId: scope.tenantId, workspaceId: scope.workspaceId, projectId: scope.projectId };
  const authority: JobAuthority = { scope, jobDigest: protocolDigest(job), reservationId, secretReferences: [], artifacts: [],
    repositoryGrants: record.feedback && record.shareCandidate ? [{ id: record.feedback.grantId, repositoryId: record.feedback.repositoryId, binding }] : [],
    localAliases: [{ alias: entry.alias, runnerId: record.deviceId, binding }], toolGrants: [{ id: "node", runnerId: record.deviceId, binding }] };
  parseJobEnvelope(job, authority);
  return { job, authority };
}

export async function authorizeRunnerTask(directory: string, binding: RunnerBinding, configured: RunnerPolicy, delivery: RunnerLeaseDelivery) {
  const { job, lease } = delivery;
  if (lease.runnerId !== binding.deviceId || job.assignment.runnerId !== binding.deviceId || job.scope.workspaceId !== binding.workspaceId || job.scope.attemptId !== delivery.attemptId ||
    job.assignment.mode !== "local" || job.policy.review !== "required" || job.task.kind !== "change" ||
    job.snapshot.source.kind !== "local" || job.settings.setupPlan.length || job.settings.maxAttempts !== 1 || job.budget.maxCostMicrounits ||
    job.secretReferences.length || job.inputArtifacts.length || job.settings.modelRoute.secretRef) throw new Error("The job is outside local runner permissions.");
  const record = await readStagedTask(directory, binding, job.scope.runId);
  const entry = stagedRepository(configured, record);
  const sourceSharing = record.shareCandidate && !record.folder ? "approved-source" : "metadata-only";
  if (job.policy.sourceSharing !== sourceSharing || job.snapshot.source.alias !== record.alias || job.scope.projectId !== record.projectId || (record.folder && job.snapshot.id !== record.folder.snapshotId) ||
    runnerTaskReference(record) !== job.task.text || job.snapshot.baseSha !== record.baseSha || job.snapshot.treeHash !== record.treeHash ||
    protocolDigest(entry.files) !== protocolDigest(job.permittedPaths) || protocolDigest(entry.checks) !== protocolDigest(job.settings.checkPlan.commands) ||
    job.settings.modelRoute.id !== entry.model.id || job.settings.modelRoute.provider !== "ollama" || job.settings.modelRoute.model !== entry.model.name ||
    job.settings.modelRoute.modelVersion !== entry.model.digest || job.settings.reviewer.engine !== "selected-model" ||
    job.settings.reviewer.model !== entry.model.name || job.settings.reviewer.modelVersion !== entry.model.digest ||
    Date.parse(job.deadlineAt) - Date.parse(job.createdAt) > entry.deadlineSeconds * 1_000 ||
    Math.min(Date.parse(lease.expiresAt), Date.parse(job.deadlineAt)) <= Date.now()) throw new Error("The lease differs from this device's staged task and policy.");
  const local = await localRepository(entry);
  if (local.gitDigest !== record.gitDigest) throw new RunnerPolicyError("The local Git executable changed after staging.");
  const folder = record.folder ? await (await import("./runner-folder")).loadRunnerFolder(directory, record, local.root) : undefined;
  return { entry, record, ...local, folder };
}
