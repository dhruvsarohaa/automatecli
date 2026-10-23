import path from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { execute } from "../process";
import { aiderEnvironment } from "../env";
import { memoryContext } from "../memory";
import { baselineContext } from "../diagnostics";
import { dataRoot } from "../store";
import type { Project, Run, Settings } from "../types";
import type { RepairEngine, RepairOptions, RepairResult } from "./types";

export class AiderRepairEngine implements RepairEngine {
  readonly id = "aider";
  readonly name = "Autonomous Repair Subsystem (HF/Open-Weights Engine)";

  async repair(run: Run, project: Project, options: RepairOptions = {}): Promise<RepairResult> {
    const folder = options.artifactsFolder || path.join(dataRoot, "runs", run.id);
    await mkdir(folder, { recursive: true });

    const contextFile = path.join(folder, "context.md");
    const taskFile = path.join(folder, "task.md");
    const emptyConfig = path.join(folder, "empty.aider.conf.yml");

    await writeFile(emptyConfig, "{}\n");
    await writeFile(contextFile, memoryContext(run.facts));
    await writeFile(taskFile, [
      run.task,
      baselineContext(run),
      options.feedback ? `\nFeedback for this attempt:\n${options.feedback}` : "",
      "\nWork only on this task. Preserve unrelated code. Do not commit, push, or modify credentials.",
    ].join("\n"));

    const aiderCmd = run.settings.aider?.command || "aider";
    const aiderArgs = run.settings.aider?.args || [];

    const flags = [
      ...aiderArgs,
      "--config", emptyConfig,
      "--no-auto-lint",
      "--no-auto-test",
      "--model", run.settings.model,
      "--message-file", taskFile,
      "--read", contextFile,
      "--chat-history-file", path.join(folder, "aider-history.md"),
      "--input-history-file", path.join(folder, "aider-input-history"),
      "--yes-always",
      "--no-auto-commits",
      "--no-dirty-commits",
      "--no-gitignore",
      "--no-check-update",
      "--no-suggest-shell-commands",
      "--no-pretty",
      "--no-stream",
      "--analytics-disable",
      "--exit",
    ];

    const result = await execute({
      command: aiderCmd,
      args: flags,
    }, {
      cwd: run.worktree,
      signal: options.signal,
      timeoutMs: run.settings.timeoutSeconds * 1000,
      inheritEnv: false,
      env: aiderEnvironment(run.settings.model),
      onOutput: options.onOutput,
    });

    const logPath = path.join(folder, `aider-${run.attempt}.log`);
    await writeFile(logPath, result.output);

    if (result.code !== 0) {
      throw new Error(`Aider exited with code ${result.code}. ${result.output.slice(-1200)}`);
    }

    return {
      code: result.code,
      output: result.output,
      stdout: result.stdout,
      logPath,
    };
  }

  async checkReadiness(settings: Settings, signal?: AbortSignal): Promise<{ ready: boolean; detail: string }> {
    const result = await execute({
      command: settings.aider.command,
      args: [...(settings.aider.args || []), "--version"],
    }, {
      timeoutMs: 20_000,
      signal,
    });
    return {
      ready: result.code === 0,
      detail: result.output.trim().slice(-700) || "The coding executable did not report a version.",
    };
  }
}
