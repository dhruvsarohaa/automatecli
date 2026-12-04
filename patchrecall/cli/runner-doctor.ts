import { homedir } from "node:os";
import { findExecutable } from "../server/process";
import { localPath, localRepository, runnerCheckRuntime, runnerGit, type RunnerRepositoryPolicy } from "./runner-policy";
import { runnerModelStatus, runnerModelTags } from "./runner-model";

function toolOnPath(name: string) {
  return findExecutable(process.platform === "win32" ? `${name}.exe` : name);
}

async function gitStatus(entry?: RunnerRepositoryPolicy) {
  const discovered = entry?.git ?? toolOnPath("git");
  if (!discovered) return { status: "missing" as const };
  try {
    const local = entry ? await localRepository(entry) : { root: await localPath(homedir(), "directory"), git: await localPath(discovered, "file", true) };
    if (process.platform === "win32" && !/\.exe$/i.test(local.git)) return { status: "unusable" as const };
    const answer = await runnerGit(local.git, local.root, ["--version"], AbortSignal.timeout(3_000));
    const version = /^git version (\d+\.\d+\.\d+(?:[.a-z0-9-]+)?)$/i.exec(answer)?.[1];
    return version ? { status: "ready" as const, version } : { status: "unusable" as const };
  } catch { return { status: "unusable" as const }; }
}

async function ollamaStatus(entry?: RunnerRepositoryPolicy) {
  const client = toolOnPath("ollama") ? "present" : "missing";
  const tags = await runnerModelTags(entry?.model.port ?? 11434, AbortSignal.timeout(3_000)).catch(() => undefined);
  if (!tags) return { client, service: "unavailable" as const, model: "unknown" as const };
  const model = entry ? runnerModelStatus(tags, entry.model) : tags.length ? "unselected" as const : "no-models" as const;
  return { client, service: "reachable" as const, model };
}

export type RunnerProblem = { id: "node" | "git" | "ollama" | "model"; problem: string; fix: string };
type RunnerFacts = { runtime: { node: string; checkProfile: string }; git: { status: string }; ollama: { client: string; service: string; model: string } };

/** Turns the raw facts into what is missing and the exact step that fixes it. Pure, so it can be tested without this machine. */
export function runnerProblems(facts: RunnerFacts, entry?: Pick<RunnerRepositoryPolicy, "model">): RunnerProblem[] {
  const problems: RunnerProblem[] = [];
  const port = entry?.model.port ?? 11434, tag = entry?.model.name;
  if (facts.runtime.checkProfile !== "ready") problems.push({ id: "node", problem: `Node ${facts.runtime.node} is older than the 26.7 that the permission-restricted checks need.`,
    fix: "Install Node 26.7 or newer from https://nodejs.org and start the runner with that version." });
  if (facts.git.status === "missing") problems.push({ id: "git", problem: entry ? "The Git executable in the policy was not found." : "Git was not found on PATH.",
    fix: "Install Git from https://git-scm.com, then set \"git\" in the runner policy to the absolute path of the native executable (git.exe on Windows)." });
  else if (facts.git.status === "unusable") problems.push({ id: "git", problem: "The selected Git did not report a version.",
    fix: "Set \"git\" in the runner policy to the absolute path of a native Git executable that lives outside the repository, then run the doctor again." });
  if (facts.ollama.service === "unavailable") problems.push({ id: "ollama", problem: `No Ollama service answered on 127.0.0.1:${port}.`,
    fix: `${facts.ollama.client === "missing" ? "Install Ollama from https://ollama.com, then start" : "Start"} it (ollama serve) and make sure the model port in the policy is ${port}.` });
  else if (facts.ollama.model === "no-models") problems.push({ id: "model", problem: `Ollama is running on 127.0.0.1:${port} but has no models installed.`, fix: "Run ollama pull <model>, then select it in the runner policy." });
  else if (facts.ollama.model === "missing") problems.push({ id: "model", problem: `The policy model ${tag} is not installed in Ollama.`, fix: `Run ollama pull ${tag}.` });
  else if (facts.ollama.model === "digest-mismatch") problems.push({ id: "model", problem: `The installed ${tag} has a different digest than the policy approved.`,
    fix: "Run ollama list to read the installed digest. If you trust it, update model.digest in the runner policy; otherwise pull the approved build again." });
  return problems;
}

export async function runnerDoctor(entry?: RunnerRepositoryPolicy) {
  const runtime = { node: process.versions.node, platform: process.platform, checkProfile: runnerCheckRuntime() ? "ready" : "requires-node-26.7" };
  const [git, ollama] = await Promise.all([gitStatus(entry), ollamaStatus(entry)]);
  return {
    ok: runtime.checkProfile === "ready" && git.status === "ready" && (ollama.model === "ready" || ollama.model === "unselected"),
    runtime, git, ollama, docker: { client: toolOnPath("docker") ? "present" : "missing", required: false },
    problems: runnerProblems({ runtime, git, ollama }, entry),
  };
}
