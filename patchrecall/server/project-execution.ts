import { randomUUID } from "node:crypto";
import { execute } from "./process";
import { projectEnvironment } from "./env";
import { prepareFindingCapability } from "./security-runtime";
import type { Command, Project } from "./types";

export { projectEnvironment };

/**
 * A `docker --mount` value is a comma-separated list, so a comma in the host path (a folder named "a,b" under the data
 * directory) would end the source early and let the rest read as extra options such as another target. CSV quoting keeps the path whole.
 */
export function bindMount(source: string, target: string, readonly = false) {
  const field = (name: string, value: string) => /[",\r\n]/.test(value) ? `"${name}=${value.replaceAll('"', '""')}"` : `${name}=${value}`;
  return ["type=bind", field("source", source), field("target", target), ...(readonly ? ["readonly"] : [])].join(",");
}

export async function executeProject(command: Command, project: Project, worktree: string, options: { signal?: AbortSignal; timeoutMs?: number } = {}) {
  const capability = command.runnerCapability ? await prepareFindingCapability(command) : undefined;
  try {
  const container = project.runtime?.mode === "container";
  const target = container ? "/workspace" : worktree.replaceAll("\\", "/");
  const expand = (text: string) => text.replaceAll("{worktree}", target);
  const resolved = capability?.command || command;
  const spec = { command: expand(container && capability ? "node" : resolved.command), args: resolved.args.map(arg => expand(container && capability ? arg.replace(capability.directory, "/automatecli-capabilities").replaceAll("\\", "/") : arg)) };
  if (!container) return await execute(spec, { ...options, cwd: worktree, inheritEnv: false, env: { ...projectEnvironment(), CI: "true", GIT_TERMINAL_PROMPT: "0" } });
  const image = project.runtime?.image;
  if (!image || !/^[a-zA-Z0-9][a-zA-Z0-9_./:@-]*$/.test(image)) throw new Error("Configure a valid container image in Repository settings.");
  const name = `automatecli-check-${randomUUID().slice(0, 8)}`;
  const stop = () => { void execute({ command: "docker", args: ["rm", "-f", name] }, { timeoutMs: 10_000, inheritEnv: false, env: projectEnvironment() }).catch(() => {}); };
  options.signal?.addEventListener("abort", stop, { once: true });
  try {
    return await execute({ command: "docker", args: ["run", "--rm", "--name", name, "--init", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--pids-limit=256", "--memory=2g", "--cpus=2", "--mount", bindMount(worktree, "/workspace"), ...(capability ? ["--mount", bindMount(capability.directory, "/automatecli-capabilities", true)] : []), "--workdir", "/workspace", "--env", "CI=true", image, spec.command, ...spec.args] }, { ...options, cwd: worktree, inheritEnv: false, env: projectEnvironment() });
  } catch (error) { stop(); throw error; }
  finally { options.signal?.removeEventListener("abort", stop); }
  } finally { await capability?.cleanup(); }
}
