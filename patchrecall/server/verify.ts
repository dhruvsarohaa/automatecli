import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { execute, git } from "./process";
import { gitEnvironment } from "./env";

export type VerifyRefs = { baseSha: string; headSha: string; headRef: string; baseRef?: string };

/** Refs are validated as plain strings before any Git command sees them. Git still receives them after --end-of-options. */
export function assertSafeRef(ref: unknown, label: string): string {
  if (typeof ref !== "string" || !ref) throw new Error(`Give a ${label} as a branch, tag or commit.`);
  if (ref.length > 200) throw new Error(`The ${label} is too long. Use a branch, tag or commit.`);
  if (ref.startsWith("-")) throw new Error(`The ${label} must not start with "-"; it would be read as a Git option.`);
  if (/[\s\x00-\x1f\x7f]/.test(ref)) throw new Error(`The ${label} must not contain whitespace or control characters.`);
  if (ref.includes("..")) throw new Error(`The ${label} must be one commit, not a range containing "..". Pass the base with --base instead.`);
  if (ref.includes(":")) throw new Error(`The ${label} must not contain ":". Use a branch, tag or commit.`);
  if (!/^[A-Za-z0-9_@][A-Za-z0-9_./@^~{}+=,#%-]*$/.test(ref)) throw new Error(`The ${label} contains characters that are not allowed in a branch, tag or commit name.`);
  return ref;
}

async function commitOf(cwd: string, ref: string, label: string, signal?: AbortSignal) {
  const sha = await git(cwd, ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`], signal).catch(() => { throw new Error(`The ${label} "${ref}" does not name a commit in this repository. Fetch it first or use a commit SHA.`); });
  if (!/^[0-9a-f]{40,64}$/.test(sha)) throw new Error(`The ${label} "${ref}" did not resolve to a commit.`);
  return sha;
}
async function gitStatus(cwd: string, args: string[], signal?: AbortSignal) {
  return (await execute({ command: "git", args }, { cwd, signal, timeoutMs: 30_000, inheritEnv: false, env: gitEnvironment() })).code;
}

/** Resolves head and base to commit SHAs once. The base defaults to the merge base with the project's HEAD. */
export async function resolveVerifyRefs(cwd: string, input: { head: string; base?: string }, signal?: AbortSignal): Promise<VerifyRefs> {
  const headRef = assertSafeRef(input.head, "head");
  const baseRef = input.base === undefined ? undefined : assertSafeRef(input.base, "base");
  const headSha = await commitOf(cwd, headRef, "head", signal);
  let baseSha: string;
  if (baseRef) {
    baseSha = await commitOf(cwd, baseRef, "base", signal);
    if (await gitStatus(cwd, ["merge-base", "--is-ancestor", baseSha, headSha], signal) !== 0)
      throw new Error(`The base ${baseSha.slice(0, 8)} is not an ancestor of the head ${headSha.slice(0, 8)}. Pass a base from the head's own history, or omit it to use the merge base.`);
  } else {
    baseSha = await git(cwd, ["merge-base", "HEAD", headSha], signal).catch(() => { throw new Error("The head shares no history with this repository's HEAD. Pass --base explicitly."); });
  }
  if (baseSha === headSha) throw new Error("The head is the base commit, so there is no patch to verify.");
  if (await gitStatus(cwd, ["diff", "--quiet", "--no-ext-diff", baseSha, headSha, "--"], signal) === 0) throw new Error("The head and base contain identical files, so there is no patch to verify.");
  return { baseSha, headSha, headRef, baseRef };
}

/** SHA-256 of `git diff --binary base head`, taken over raw bytes so it can be reproduced independently. */
export function diffSha256(cwd: string, baseSha: string, headSha: string, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const args = ["-c", "core.quotepath=true", "-c", "diff.renames=true", "diff", "--binary", "--no-ext-diff", "--no-textconv", "--no-color", "--src-prefix=a/", "--dst-prefix=b/", baseSha, headSha, "--"];
    // A stopped run ends this Git process too; it can otherwise keep reading a very large diff after the run is gone.
    execFile("git", args, { cwd, encoding: "buffer", maxBuffer: 512 * 1024 * 1024, windowsHide: true, env: gitEnvironment() as NodeJS.ProcessEnv, signal }, (error, stdout) => {
      if (signal?.aborted) return reject(signal.reason ?? error);
      if (error) return reject(new Error("Git could not produce the binary diff for the evidence hash."));
      resolve(createHash("sha256").update(stdout).digest("hex"));
    });
  });
}
