import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, realpath, mkdir, readdir, readFile, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { candidateEvidenceSchema, protocolDigest, reduceExecutionEvent, validateExecutionApproval, type ArtifactDescriptor, type ExecutionState, type JobAuthority, type AuthorizedArtifact, type ProtocolScope, type ApprovalRecord } from "../../protocol";
import { runnerCommitBytes, runnerCommitHandoff, RUNNER_COMMIT_EVIDENCE_TYPE } from "../../protocol/runner-commit";
import { PublicationError, type PublicationIntent } from "./types";

export type TrustedGitOptions = Readonly<{ controlDirectory: string; executable?: string; timeoutMilliseconds?: number; maximumOutputBytes?: number }>;
const samePath = (left: string, right: string) => process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
export async function boundedPublicationCall<T>(operation: () => Promise<T>, signal?: AbortSignal, maximumMilliseconds = 5000): Promise<T> {
  signal?.throwIfAborted(); let timer: ReturnType<typeof setTimeout> | undefined, abort: (() => void) | undefined;
  const interrupted = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new PublicationError("provider_unavailable")), maximumMilliseconds); abort = () => reject(new PublicationError("provider_unavailable")); signal?.addEventListener("abort", abort, { once: true }); });
  try { return await Promise.race([Promise.resolve().then(operation), interrupted]); } finally { if (timer) clearTimeout(timer); if (abort) signal?.removeEventListener("abort", abort); }
}
type GitInput = { input?: Uint8Array; indexFile?: string; quarantine?: { objects: string; baseObjects: string }; /** Passed through GIT_CONFIG_* so values such as credentials never appear in process arguments. */ config?: Readonly<Record<string, string>>; /** Enables exactly one network protocol for this call; every other transport stays blocked. */ allowProtocol?: "https" | "http" };
export async function runTrustedGit(args: readonly string[], gitDir: string | undefined, options: TrustedGitOptions, signal?: AbortSignal, io?: GitInput): Promise<{ code: number; stdout: string; stderr: string }> {
  const control = path.resolve(options.controlDirectory), hooks = path.join(control, "empty-hooks");
  await mkdir(hooks, { recursive: true, mode: 0o700 });
  for (const directory of [control, hooks]) { const info = await lstat(directory); if (!info.isDirectory() || info.isSymbolicLink() || !samePath(await realpath(directory), directory)) throw new PublicationError("provider_unavailable"); }
  if ((await readdir(hooks)).length) throw new PublicationError("provider_unavailable");
  const nullFile = process.platform === "win32" ? "NUL" : "/dev/null", environment: NodeJS.ProcessEnv = { NODE_ENV: "production" };
  for (const name of ["PATH", "Path", "PATHEXT", "SystemRoot", "SYSTEMROOT", "WINDIR", "COMSPEC", "TEMP", "TMP"]) if (process.env[name]) environment[name] = process.env[name]!;
  Object.assign(environment, { HOME: control, LANG: "C", LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: nullFile, GIT_CONFIG_SYSTEM: nullFile, GIT_TERMINAL_PROMPT: "0", GIT_NO_REPLACE_OBJECTS: "1", GIT_OPTIONAL_LOCKS: "0", GIT_LITERAL_PATHSPECS: "1" });
  if (io?.indexFile) environment.GIT_INDEX_FILE = io.indexFile;
  if (io?.config) {
    const entries = Object.entries(io.config);
    if (entries.length > 16 || entries.some(([key, value]) => !/^[a-z][a-z0-9.-]{0,127}$/i.test(key) || /[\r\n\0]/.test(value) || value.length > 8192)) throw new PublicationError("invalid_input");
    environment.GIT_CONFIG_COUNT = String(entries.length);
    entries.forEach(([key, value], index) => { environment[`GIT_CONFIG_KEY_${index}`] = key; environment[`GIT_CONFIG_VALUE_${index}`] = value; });
  }
  if (io?.quarantine) {
    environment.GIT_OBJECT_DIRECTORY = io.quarantine.objects;
    environment.GIT_ALTERNATE_OBJECT_DIRECTORIES = JSON.stringify(io.quarantine.baseObjects.replaceAll("\\", "/"));
  }
  const settings = ["credential.helper=", `core.hooksPath=${hooks}`, "core.fsmonitor=false", "core.useReplaceRefs=false", `core.attributesFile=${nullFile}`, `fsck.skipList=${nullFile}`, "protocol.allow=never", "protocol.file.allow=always", "protocol.ext.allow=never", `protocol.http.allow=${io?.allowProtocol === "http" ? "always" : "never"}`, `protocol.https.allow=${io?.allowProtocol === "https" ? "always" : "never"}`, "protocol.ssh.allow=never", "uploadpack.packObjectsHook=", "receive.denyNonFastForwards=true", "receive.fsckObjects=true", "transfer.fsckObjects=true", "fetch.fsckObjects=true"];
  const arguments_ = settings.flatMap(setting => ["-c", setting]); if (gitDir) arguments_.push(`--git-dir=${gitDir}`); arguments_.push(...args);
  const limit = options.maximumOutputBytes ?? 262144, timeout = options.timeoutMilliseconds ?? 10000;
  if (!Number.isInteger(limit) || limit < 1024 || limit > 1048576 || !Number.isInteger(timeout) || timeout < 100 || timeout > 30000) throw new PublicationError("invalid_input");
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(options.executable ?? "git", arguments_, { env: environment, windowsHide: true, stdio: ["pipe", "pipe", "pipe"], detached: process.platform !== "win32" });
    let failed = false, bytes = 0; const stdout: Buffer[] = [], stderr: Buffer[] = [];
    const stop = () => { if (failed) return; failed = true; if (child.pid && child.exitCode === null) { if (process.platform === "win32") { const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }); killer.on("error", () => child.kill("SIGKILL")); } else { try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); } } } };
    const timer = setTimeout(stop, timeout), abort = () => stop(); signal?.addEventListener("abort", abort, { once: true });
    const collect = (destination: Buffer[]) => (chunk: Buffer) => { bytes += chunk.length; if (bytes > limit) stop(); else destination.push(chunk); };
    child.stdout.on("data", collect(stdout)); child.stderr.on("data", collect(stderr));
    child.stdin.on("error", () => {}); // Git can refuse input and close the pipe before reading all of it.
    child.stdin.end(io?.input);
    child.once("error", () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); reject(new PublicationError("provider_unavailable")); });
    child.once("close", code => { clearTimeout(timer); signal?.removeEventListener("abort", abort); if (failed || code === null) reject(new PublicationError("provider_unavailable")); else resolve({ code, stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8") }); });
  });
}
export async function assertTrustedBare(directory: string, options: TrustedGitOptions, signal?: AbortSignal): Promise<string> {
  const resolved = path.resolve(directory), info = await lstat(resolved);
  if (!info.isDirectory() || info.isSymbolicLink() || !samePath(await realpath(resolved), resolved)) throw new PublicationError("approval_invalid");
  for (const relative of ["config", "HEAD", "objects", "objects/info", "objects/pack", "refs"]) { const location = path.join(resolved, relative), value = await lstat(location); if (value.isSymbolicLink() || !samePath(await realpath(location), location) || (["config", "HEAD"].includes(relative) ? !value.isFile() || value.size > 16384 : !value.isDirectory())) throw new PublicationError("approval_invalid"); }
  for (const relative of ["objects/info/alternates", "objects/info/http-alternates", "packed-refs"]) {
    const location = path.join(resolved, relative);
    try { const value = await lstat(location); if (value.isSymbolicLink() || !value.isFile() || !samePath(await realpath(location), location) || value.size > (relative === "packed-refs" ? 1048576 : 16384) || relative !== "packed-refs" && (await readFile(location)).length) throw new PublicationError("approval_invalid"); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
  const configuration = await runTrustedGit(["config", "--no-includes", "--local", "--null", "--list"], resolved, options, signal);
  if (configuration.code !== 0 || configuration.stdout.split("\0").filter(Boolean).some(item => !/^(?:core\.(?:repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|symlinks)|extensions\.objectformat|receive\.(?:denynonfastforwards|denydeletes))\n/i.test(item))) throw new PublicationError("approval_invalid");
  const bare = await runTrustedGit(["rev-parse", "--is-bare-repository"], resolved, options, signal);
  if (bare.code !== 0 || bare.stdout.trim() !== "true") throw new PublicationError("approval_invalid");
  return resolved;
}
/** Check only the approved refs and their bounded ancestor paths, never scan the repository. */
export async function assertTrustedRefPaths(directory: string, references: readonly string[]): Promise<void> {
  if (!references.length || references.length > 2) throw new PublicationError("invalid_input");
  for (const reference of references) {
    const parts = reference.split("/");
    if (reference.length > 1024 || parts.length > 64 || parts[0] !== "refs" || parts[1] !== "heads" || parts.length < 3 || parts.some(part => !part || part === "." || part === ".." || /[\\:\0]/.test(part))) throw new PublicationError("invalid_input");
    let location = path.resolve(directory);
    for (let index = 0; index < parts.length; index++) {
      location = path.join(location, parts[index]);
      try { const value = await lstat(location); if (value.isSymbolicLink() || !samePath(await realpath(location), location) || (index === parts.length - 1 ? !value.isFile() : !value.isDirectory())) throw new PublicationError("approval_invalid"); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") break; throw error; }
    }
  }
}
export type CandidateAuthority = Readonly<{ state: ExecutionState; authority: JobAuthority; artifacts: readonly AuthorizedArtifact[] }>;
type ProjectBinding = Pick<ProtocolScope, "tenantId" | "workspaceId" | "projectId">;
export type CandidateRegistration = Readonly<{ scope: ProtocolScope; gitDir: string; qualification: "operator-local-bare" }
  | { binding: ProjectBinding; grantId: string; repositoryId: string; gitDir: string; qualification: "operator-local-base" }>;
export type VerifiedCandidate = Readonly<{ scope: ProtocolScope; target: Extract<ApprovalRecord["target"], { kind: "remote-pr" }>; action: "draft-pr" | "update-pr"; sha: string; treeHash: string; baseSha: string; gitDir: string; evidenceDigest: string; qualification: "operator-local-bare"; executionProvenance: "customer-runner-reported" | "platform-executed" }>;
const issued = new WeakSet<object>();
export function assertVerifiedCandidate(candidate: VerifiedCandidate): void { if (!issued.has(candidate)) throw new PublicationError("approval_invalid"); }
const same = (left: unknown, right: unknown) => protocolDigest(left) === protocolDigest(right);
const handoffSchema = z.strictObject({ evidence: candidateEvidenceSchema, commit: runnerCommitHandoff });
type CandidateOptions = TrustedGitOptions & { enabled?: boolean; readArtifact?: (descriptor: ArtifactDescriptor, signal?: AbortSignal) => Promise<Uint8Array> };

async function materializeRunnerCommit(directory: string, state: ExecutionState, options: CandidateOptions, signal?: AbortSignal) {
  const evidence = state.evidence, readArtifact = options.readArtifact;
  if (!evidence || !readArtifact || state.job.policy.sourceSharing !== "approved-source" || evidence.provenance !== "customer-runner-reported") throw new PublicationError("approval_invalid");
  const identity = evidence.candidate;
  const read = async (id: string, role: ArtifactDescriptor["role"], mediaType: string) => {
    const descriptor = state.artifacts.find(item => item.id === id && item.role === role && item.mediaType === mediaType);
    if (!descriptor || descriptor.bytes < 1 || descriptor.bytes > Math.min(state.job.settings.limits.maxArtifactBytes, 1_048_576)) throw new PublicationError("approval_invalid");
    const bytes = Buffer.from(await boundedPublicationCall(() => readArtifact(descriptor, signal), signal));
    if (bytes.length !== descriptor.bytes || createHash("sha256").update(bytes).digest("hex") !== descriptor.sha256) throw new PublicationError("approval_invalid");
    return bytes;
  };
  const decode = new TextDecoder("utf-8", { fatal: true });
  let patch: Buffer, commit: Buffer;
  try {
    const payload = handoffSchema.parse(JSON.parse(decode.decode(await read(evidence.evidenceArtifactId, "evidence", RUNNER_COMMIT_EVIDENCE_TYPE))));
    if (!same(payload.evidence.candidate, identity) || !same(payload.evidence.scope, state.job.scope)) throw new PublicationError("approval_invalid");
    commit = runnerCommitBytes(identity, payload.commit);
    const commitId = createHash(identity.sha.length === 40 ? "sha1" : "sha256").update(`commit ${commit.length}\0`).update(commit).digest("hex");
    if (commitId !== identity.sha) throw new PublicationError("approval_invalid");
    patch = await read(evidence.diffArtifactId, "diff", "text/plain");
    if (/^GIT binary patch\r?$|^Binary files .* differ\r?$/m.test(decode.decode(patch)) || patch.includes(0)) throw new PublicationError("approval_invalid");
  } catch (error) { if (error instanceof PublicationError) throw error; throw new PublicationError("approval_invalid"); }

  const git = (args: string[], io?: GitInput) => runTrustedGit(args, directory, options, signal, io);
  const base = await git(["rev-parse", "--verify", `${identity.baseSha}^{tree}`]);
  if (base.code !== 0 || base.stdout.trim() !== state.job.snapshot.treeHash) throw new PublicationError("approval_invalid");
  const control = await realpath(path.resolve(options.controlDirectory));
  const scratch = await mkdtemp(path.join(control, "candidate-index-"));
  const objects = path.join(scratch, "objects");
  const bound = { objects, baseObjects: path.join(directory, "objects") };
  async function reconstruct(indexFile: string, quarantine?: GitInput["quarantine"]) {
    const io = { indexFile, quarantine };
    if ((await git(["read-tree", identity.baseSha], io)).code !== 0 ||
      (await git(["apply", "--cached", "--whitespace=nowarn", "-"], { ...io, input: patch })).code !== 0) throw new PublicationError("approval_invalid");
    const changed = await git(["diff", "--cached", "--raw", "--no-renames", "-z", identity.baseSha, "--"], io);
    const fields = changed.stdout.split("\0");
    if (changed.code !== 0 || fields.pop() !== "" || fields.length < 2 || fields.length % 2) throw new PublicationError("approval_invalid");
    for (let index = 0; index < fields.length; index += 2) {
      const [header, file] = [fields[index], fields[index + 1]];
      if (!/^:(?:000000|100644|100755) (?:000000|100644|100755) [a-f0-9]+ [a-f0-9]+ [AMDT]$/.test(header) ||
        !state.job.permittedPaths.some(allowed => file === allowed || file.startsWith(`${allowed}/`))) throw new PublicationError("approval_invalid");
    }
    const tree = await git(["write-tree"], io);
    if (tree.code !== 0 || tree.stdout.trim() !== identity.treeHash) throw new PublicationError("approval_invalid");
  }
  try {
    await mkdir(objects, { mode: 0o700 });
    await reconstruct(path.join(scratch, "quarantine-index"), bound);
    // Confirm the complete patch in quarantine before adding verified objects to the operator store. No refs are written.
    const existing = await git(["cat-file", "-t", identity.sha]);
    if (existing.code !== 0) {
      await reconstruct(path.join(scratch, "verified-index"));
      const written = await git(["hash-object", "-w", "-t", "commit", "--stdin"], { input: commit });
      if (written.code !== 0 || written.stdout.trim() !== identity.sha) throw new PublicationError("approval_invalid");
    } else if (existing.stdout.trim() !== "commit") throw new PublicationError("approval_invalid");
  } finally {
    const canonical = await realpath(scratch);
    if (!samePath(path.dirname(canonical), control) || !samePath(canonical, scratch) || !path.basename(canonical).startsWith("candidate-index-")) throw new PublicationError("provider_unavailable");
    await rm(canonical, { recursive: true, force: true });
  }
}

export class CandidateObjectSource {
  constructor(private readonly registrations: readonly CandidateRegistration[], private readonly resolve: (intent: PublicationIntent) => Promise<CandidateAuthority>, private readonly options: CandidateOptions) {}
  async verify(intent: PublicationIntent, signal?: AbortSignal): Promise<VerifiedCandidate> {
    if (this.options.enabled !== true) throw new PublicationError("provider_unavailable");
    const { action, target } = intent.approval;
    if (intent.grant.headRepositoryId !== intent.grant.repositoryId || intent.grant.snapshot.thirdPartyFork || intent.grant.snapshot.headProtected || target.kind !== "remote-pr" || (action !== "draft-pr" && action !== "update-pr")) throw new PublicationError("access_denied");
    const { tenantId, workspaceId, projectId } = intent.scope;
    const registration = this.registrations.filter(item => item.qualification === "operator-local-bare" ? same(item.scope, intent.scope) :
      item.grantId === target.grantId && item.repositoryId === target.repositoryId && same(item.binding, { tenantId, workspaceId, projectId }));
    if (registration.length !== 1) throw new PublicationError("approval_invalid");
    const current = await boundedPublicationCall(() => this.resolve(intent), signal), { state, authority, artifacts } = current, approval = intent.approval;
    if (!same(state, intent.state) || !same(authority, intent.authority) || !same(state.job.scope, intent.scope) || state.lifecycle !== "completed" || state.verification.status !== "verified" || !state.evidence || !state.lastAcceptedAt || !state.lease || !same(state.evidence.candidate, approval.candidate) || protocolDigest(state.evidence) !== approval.evidenceDigest) throw new PublicationError("approval_invalid");
    for (const item of state.artifacts) { const matches = artifacts.filter(record => same(record.scope, intent.scope) && same(record.descriptor, item) && record.status === "complete"); if (matches.length !== 1) throw new PublicationError("approval_invalid"); }
    // Re-evaluate historical evidence using its authoritative accepted time. This
    // reconstructs a verdict; it does not admit a new event or revive a lease.
    const synthetic: ExecutionState = { ...state, lifecycle: "running", verification: { status: "pending", reasonCodes: ["evidence-missing"] }, receipts: [], lastSequence: 0, revision: 0, evidence: undefined };
    try {
      const verdict = reduceExecutionEvent(synthetic, { protocolVersion: 1, scope: intent.scope, runnerId: state.lease.runnerId, leaseId: state.lease.id, fencingToken: state.lease.fencingToken, sequence: 1, dedupId: "publication-independent-verification", occurredAt: state.lastAcceptedAt, type: "evidence-recorded", evidence: state.evidence }, { jobAuthority: authority, stateRevision: 0, stateDigest: protocolDigest(synthetic), currentLease: state.lease, now: state.lastAcceptedAt, artifacts });
      if (verdict.state.verification.status !== "verified") throw new PublicationError("approval_invalid");
      validateExecutionApproval(state, approval, { jobAuthority: authority, stateRevision: state.revision, stateDigest: protocolDigest(state), currentLease: state.lease, now: new Date().toISOString(), artifacts, userId: approval.userId, expectedAction: approval.action, expectedTarget: approval.target, expectedTitle: approval.title, expectedBody: approval.body });
    } catch { throw new PublicationError("approval_invalid"); }
    const directory = await assertTrustedBare(registration[0].gitDir, this.options, signal), identity = approval.candidate;
    if (registration[0].qualification === "operator-local-base") await materializeRunnerCommit(directory, state, this.options, signal);
    const integrity = await runTrustedGit(["fsck", "--strict", "--no-reflogs", "--no-progress", "--no-dangling"], directory, this.options, signal);
    const tree = await runTrustedGit(["rev-parse", "--verify", `${identity.sha}^{tree}`], directory, this.options, signal);
    const ancestor = await runTrustedGit(["merge-base", "--is-ancestor", identity.baseSha, identity.sha], directory, this.options, signal);
    if (integrity.code !== 0 || tree.code !== 0 || tree.stdout.trim() !== identity.treeHash || ancestor.code !== 0) throw new PublicationError("approval_invalid");
    const changed = await runTrustedGit(["diff-tree", "--no-commit-id", "--name-only", "--no-renames", "-r", "-z", identity.baseSha, identity.sha], directory, this.options, signal), paths = changed.stdout.split("\0").filter(Boolean);
    if (changed.code !== 0 || !paths.length || paths.some(file => !state.job.permittedPaths.some(allowed => file === allowed || file.startsWith(`${allowed}/`)))) throw new PublicationError("approval_invalid");
    const entries = await runTrustedGit(["ls-tree", "-r", "-z", identity.sha], directory, this.options, signal);
    if (entries.code !== 0) throw new PublicationError("approval_invalid");
    for (const entry of entries.stdout.split("\0").filter(Boolean)) { const tab = entry.indexOf("\t"), mode = entry.slice(0, 6), file = entry.slice(tab + 1); if (tab < 0 || paths.includes(file) && !["100644", "100755"].includes(mode)) throw new PublicationError("approval_invalid"); }
    if (intent.policy.signOff.required || intent.policy.conventionalCommits) {
      const commits = await runTrustedGit(["rev-list", `${identity.baseSha}..${identity.sha}`], directory, this.options, signal), hashes = commits.stdout.trim().split("\n").filter(Boolean);
      if (commits.code !== 0 || !hashes.length || hashes.length > 32) throw new PublicationError("policy_blocked");
      for (const sha of hashes) { const raw = await runTrustedGit(["cat-file", "-p", sha], directory, this.options, signal), [header, ...parts] = raw.stdout.split("\n\n"), message = parts.join("\n\n"), author = /^author (.+ <[^<>\n]+>) \d+ [+-]\d{4}$/m.exec(header)?.[1]; if (raw.code !== 0 || !author || intent.policy.signOff.required && !message.split("\n").some(line => line.trim().toLowerCase() === `Signed-off-by: ${author}`.toLowerCase()) || intent.policy.conventionalCommits && !/^[a-z]+(?:\([^\n)]+\))?!?: .+/.test(message)) throw new PublicationError("policy_blocked"); }
    }
    const result: VerifiedCandidate = Object.freeze({ scope: Object.freeze({ ...intent.scope }), target: Object.freeze({ ...target }), action, sha: identity.sha, treeHash: identity.treeHash, baseSha: identity.baseSha, gitDir: directory, evidenceDigest: approval.evidenceDigest, qualification: "operator-local-bare", executionProvenance: state.evidence.provenance }); issued.add(result); return result;
  }
}
