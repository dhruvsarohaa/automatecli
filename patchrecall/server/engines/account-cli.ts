import path from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { execute } from "../process";
import { projectEnvironment } from "../env";
import { baselineContext } from "../diagnostics";
import { memoryContext } from "../memory";
import { dataRoot } from "../store";
import { accountCommand } from "../account-tools";
import type { Command, Project, Run, Settings } from "../types";
import type { RepairEngine, RepairOptions } from "./types";

export function accountInvocation(settings: Settings, prompt: string): { spec: Command; input: string; tool: string } {
  const tool = settings.codingConnection?.tool || "codex";
  const command = accountCommand(settings);
  const model = settings.model ? ["--model", settings.model] : [];
  if (tool === "codex") return { tool, spec: { command: command.command, args: [...command.args, "exec", "--sandbox", "workspace-write", "--json", ...model, "-"] }, input: prompt };
  if (tool === "claude") return { tool, spec: { command: command.command, args: [...command.args, "--print", "--output-format", "json", "--permission-mode", "dontAsk", "--tools", "Read,Edit,Write,Glob,Grep", "--allowedTools", "Read,Edit,Write,Glob,Grep", ...model] }, input: prompt };
  return { tool, spec: { command: command.command, args: [...command.args, "--input-format", "stream-json", "--output-format", "stream-json", ...model] }, input: JSON.stringify({ event: "user", message: { content: prompt } }) + "\n" };
}

export function assertAccountResult(tool: string, stdout: string) {
  if (tool === "claude") {
    const result = JSON.parse(stdout);
    if (result.is_error || result.type !== "result" || result.subtype !== "success") throw new Error("Claude Code did not complete the coding task. Inspect the preserved output.");
    return;
  }
  const events = stdout.split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line));
  if (tool === "codex") {
    if (events.some(event => event.type === "error" || event.type === "turn.failed") || !events.some(event => event.type === "turn.completed")) throw new Error("Codex CLI did not complete the coding task. Inspect the preserved output.");
  } else {
    const result = events.findLast(event => event.event === "result")?.result;
    if (result?.status !== "SUCCESS") throw new Error("Antigravity did not complete the coding task. Inspect the preserved output.");
  }
}

export function accountEnvironment(): Record<string, string> {
  const env = { ...projectEnvironment(), CI: "true", GIT_TERMINAL_PROMPT: "0" };
  for (const name of ["CODEX_HOME", "CLAUDE_CONFIG_DIR"] as const) if (process.env[name]) Object.assign(env, { [name]: process.env[name] });
  return env;
}

export class AccountCliRepairEngine implements RepairEngine {
  readonly id = "account-cli";
  readonly name = "Connected coding tool";

  async repair(run: Run, _project: Project, options: RepairOptions = {}) {
    const folder = options.artifactsFolder || path.join(dataRoot, "runs", run.id);
    await mkdir(folder, { recursive: true });
    const prompt = [run.task, run.implementationPlan || "", baselineContext(run), memoryContext(run.facts), options.feedback || "", "Edit the working files for this task only. Do not commit, push, modify credentials, or change tests to bypass failures. Validation and review run separately after your edits."].join("\n\n");
    await writeFile(path.join(folder, "task.md"), prompt);
    const invocation = accountInvocation(run.settings, prompt);
    const result = await execute(invocation.spec, { cwd: run.worktree, input: invocation.input, signal: options.signal, timeoutMs: run.settings.timeoutSeconds * 1000, inheritEnv: false, env: accountEnvironment(), onOutput: options.onOutput });
    const logPath = path.join(folder, `${invocation.tool}-${run.attempt}.log`);
    await writeFile(logPath, result.output);
    if (result.code !== 0) throw new Error(`${invocation.tool} exited with code ${result.code}. Check sign-in and inspect the preserved output.`);
    assertAccountResult(invocation.tool, result.stdout);
    return { ...result, logPath };
  }

  async checkReadiness(settings: Settings, signal?: AbortSignal) {
    const tool = settings.codingConnection?.tool || "codex";
    const configured = accountCommand(settings);
    const args = tool === "codex" ? ["login", "status"] : tool === "claude" ? ["auth", "status"] : ["--version"];
    try {
      const result = await execute({ command: configured.command, args: [...configured.args, ...args] }, { signal, timeoutMs: 20_000, inheritEnv: false, env: accountEnvironment() });
      const ready = result.code === 0 && Boolean(result.output.trim()) && !/not logged in|not authenticated|unauthenticated|login required/i.test(result.output);
      return { ready, ...(ready && tool === "antigravity" ? { verified: false } : {}), detail: ready ? tool === "antigravity" ? "Antigravity CLI is installed. Its cached Google sign-in is checked when a task starts; sign in once in an interactive agy session." : `${tool === "codex" ? "Codex CLI" : "Claude Code"} has a local authenticated session. Model access and account limits are checked when a task starts.` : `Sign in to ${tool === "antigravity" ? "Antigravity using agy" : tool === "codex" ? "Codex CLI using codex login" : "Claude Code using claude auth login"} in your terminal, then check again.` };
    } catch {
      return { ready: false, detail: `The ${tool === "antigravity" ? "agy" : tool} executable could not be reached. Install the CLI or set its executable in Advanced settings.` };
    }
  }
}
