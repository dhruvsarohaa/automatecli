import { randomUUID } from "node:crypto";
import { execute } from "./process";
import type { Command, Project } from "./types";

export function projectEnvironment(): Record<string, string> {
  const allowed = /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES(?:\(X86\))?|COMMONPROGRAMFILES|LANG|LC_ALL|JAVA_HOME|JDK_HOME|CARGO_HOME|RUSTUP_HOME|GOPATH|GOROOT|UV_CACHE_DIR|SSL_CERT_FILE|SSL_CERT_DIR)$/i;
  return Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => allowed.test(entry[0]) && entry[1] !== undefined));
}

export async function executeProject(command: Command, project: Project, worktree: string, options: { signal?: AbortSignal; timeoutMs?: number } = {}) {
  const container = project.runtime?.mode === "container";
  const target = container ? "/workspace" : worktree.replaceAll("\\", "/");
  const expand = (text: string) => text.replaceAll("{worktree}", target);
  const spec = { command: expand(command.command), args: command.args.map(expand) };
  if (!container) return execute(spec, { ...options, cwd: worktree, inheritEnv: false, env: { ...projectEnvironment(), CI: "true", GIT_TERMINAL_PROMPT: "0" } });
  const image = project.runtime?.image;
  if (!image || !/^[a-zA-Z0-9][a-zA-Z0-9_./:@-]*$/.test(image)) throw new Error("Configure a valid container image in Repository settings.");
  const name = `automatecli-check-${randomUUID().slice(0, 8)}`;
  const stop = () => { void execute({ command: "docker", args: ["rm", "-f", name] }, { timeoutMs: 10_000 }).catch(() => {}); };
  options.signal?.addEventListener("abort", stop, { once: true });
  try {
    return await execute({ command: "docker", args: ["run", "--rm", "--name", name, "--init", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--pids-limit=256", "--memory=2g", "--cpus=2", "--mount", `type=bind,source=${worktree},target=/workspace`, "--workdir", "/workspace", "--env", "CI=true", image, spec.command, ...spec.args] }, { ...options, cwd: worktree, inheritEnv: false, env: projectEnvironment() });
  } catch (error) { stop(); throw error; }
  finally { options.signal?.removeEventListener("abort", stop); }
}
