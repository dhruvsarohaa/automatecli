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

export async function runnerDoctor(entry?: RunnerRepositoryPolicy) {
  const runtime = { node: process.versions.node, platform: process.platform, checkProfile: runnerCheckRuntime() ? "ready" : "requires-node-26.7" };
  const [git, ollama] = await Promise.all([gitStatus(entry), ollamaStatus(entry)]);
  return {
    ok: runtime.checkProfile === "ready" && git.status === "ready" && (ollama.model === "ready" || ollama.model === "unselected"),
    runtime, git, ollama, docker: { client: toolOnPath("docker") ? "present" : "missing", required: false },
  };
}
