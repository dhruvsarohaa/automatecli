import path from "node:path";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { execute } from "../process";
import { aiderEnvironment } from "../env";
import { memoryContext } from "../memory";
import { baselineContext } from "../diagnostics";
import { dataRoot } from "../store";
import type { Project, Run, Settings } from "../types";
import type { EngineReadiness, RepairEngine, RepairOptions, RepairResult } from "./types";
import { codingModelIsLocal, probeCodingModel } from "../model-probe";
import { questionAnswer, repositoryQuestionContext } from "./question";

/** `aider --version` imports its whole Python stack; on Windows a warm start measured 28 s and a cold one 61 s. */
export const AIDER_STARTUP_TIMEOUT_MS = 120_000;

export class AiderRepairEngine implements RepairEngine {
  readonly id = "aider";
  readonly name = "Aider";

  async repair(run: Run, project: Project, options: RepairOptions = {}): Promise<RepairResult> {
    const folder = options.artifactsFolder || path.join(dataRoot, "runs", run.id);
    await mkdir(folder, { recursive: true });

    const contextFile = path.join(folder, "context.md");
    const taskFile = path.join(folder, "task.md");
    const emptyConfig = path.join(folder, "empty.aider.conf.yml");

    await writeFile(emptyConfig, "{}\n");
    await writeFile(contextFile, memoryContext(run.facts));
    const asking = run.kind === "ask";
    const taskText = [
      run.task,
      run.implementationPlan ? `Implementation plan:\n${run.implementationPlan}` : "",
      asking ? "\nAnswer this question using the provided repository source. Cite relative file paths and distinguish facts from hypotheses. This is read-only: do not edit, create, delete or commit any repository files. No tests were run for this question." : baselineContext(run),
      options.feedback ? `\nFeedback for this attempt:\n${options.feedback}` : "",
      "\nWork only on this task. Preserve unrelated code. Do not commit, push, or modify credentials.",
    ].join("\n");
    await writeFile(taskFile, taskText);
    const sourceFile = path.join(folder, "repository-source.md");
    if (asking) await writeFile(sourceFile, await repositoryQuestionContext(run.worktree, run.task, project));

    const aiderCmd = run.settings.aider?.command || "aider";
    const aiderArgs = run.settings.aider?.args || [];

    const flags = [
      ...aiderArgs,
      ...(asking ? ["--chat-mode", "ask", "--map-tokens", "0", "--read", sourceFile] : []),
      "--config", emptyConfig,
      "--no-auto-lint",
      "--no-auto-test",
      "--model", run.settings.model,
      "--weak-model", run.settings.model,
      ...(run.contextPacket ? ["--map-tokens", "0", ...run.contextPacket.files] : []),
      ...(!asking && run.settings.aiderArchitect ? ["--architect", "--editor-model", run.settings.editorModel || run.settings.model, "--auto-accept-architect"] : []),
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
      env: aiderEnvironment(run.settings.model, run.settings.codingConnection || run.settings.codingBaseUrl),
      onOutput: options.onOutput,
    });

    const logPath = path.join(folder, `aider-${run.attempt}.log`);
    await writeFile(logPath, result.output);

    if (result.code !== 0) {
      throw new Error(`Aider exited with code ${result.code}. ${result.output.slice(-1200)}`);
    }
    const answer = asking ? questionAnswer(await readFile(path.join(folder, "aider-history.md"), "utf8").catch(() => ""), taskText) : undefined;
    if (asking && (!answer || answer.startsWith(">"))) throw new Error("Aider returned no usable answer. " + result.output.slice(-1200));

    return {
      code: result.code,
      output: result.output,
      stdout: result.stdout,
      logPath,
      answer,
    };
  }

  async checkReadiness(settings: Settings, signal?: AbortSignal, options: { probeModel?: boolean } = {}): Promise<EngineReadiness> {
    if (!settings.model.trim()) return { ready: false, detail: "Choose a coding model in Engines." };
    let result: Awaited<ReturnType<typeof execute>>;
    try {
      result = await execute({
        command: settings.aider.command || "aider",
        args: [...(settings.aider.args || []), "--version"],
      }, {
        timeoutMs: AIDER_STARTUP_TIMEOUT_MS,
        signal,
        inheritEnv: false,
        env: aiderEnvironment(settings.model, settings.codingConnection || settings.codingBaseUrl),
      });
    } catch (error) {
      if (signal?.aborted || !/timed out/i.test(String((error as Error)?.message))) throw error;
      return { ready: false, detail: `Aider did not start within ${AIDER_STARTUP_TIMEOUT_MS / 1000} s. Its first start can be slow while antivirus scans its Python packages. Check again; if it keeps happening, run \`npm run doctor\`.` };
    }
    if (result.code !== 0) return { ready: false, detail: result.output.trim().slice(-700) || "The coding executable did not report a version. Install it with npm run setup:engines." };
    const version = /\d+\.\d+(?:\.\d+)?/.exec(result.output)?.[0];
    const installed = `Aider${version ? ` ${version}` : ""} is installed`;

    // A local model costs nothing to ask, so ask it the way a run does: the server must be reachable, the model installed, and one tiny request answered.
    let local = "";
    if (codingModelIsLocal(settings)) {
      const probe = await probeCodingModel(settings, { signal });
      if (!probe.ok) return { ready: false, detail: probe.detail };
      local = probe.detail;
      if (!options.probeModel) return { ready: true, verified: true, detail: `${installed}. ${local}` };
    } else if (!options.probeModel) {
      // A hosted model is not called from a status check: that would spend money unprompted. Say so instead of claiming it works.
      return { ready: true, verified: false, detail: `${installed}. The model was not called, so a wrong key, model name or exhausted quota would only show up when a run starts. A run checks it first.` };
    }

    // Use the configured Aider command and its own LiteLLM/model settings, rather
    // than assuming a direct provider REST request exercises the same route.
    await mkdir(dataRoot, { recursive: true });
    const folder = await mkdtemp(path.join(dataRoot, "aider-readiness-"));
    try {
      const config = path.join(folder, "empty.aider.conf.yml");
      const message = path.join(folder, "probe.md");
      const nonce = randomUUID();
      const expected = `PATCHRECALL_READY_${nonce}`;
      await writeFile(config, "{}\n");
      // The expected response is never present verbatim in the prompt. An echoed
      // input or a zero exit after a provider error cannot satisfy this check.
      await writeFile(message, `Reply with only the concatenation of these three strings, without quotes or spaces: "PATCHRECALL", "_READY_", "${nonce}". Do not read or write any files.`);
      const probe = await execute({
        command: settings.aider.command || "aider",
        args: [
          ...(settings.aider.args || []),
          "--config", config,
          "--model", settings.model,
          "--no-git", "--chat-mode", "ask", "--map-tokens", "0",
          "--message-file", message,
          "--chat-history-file", path.join(folder, "history.md"),
          "--input-history-file", path.join(folder, "input-history"),
          "--no-auto-lint", "--no-auto-test", "--yes-always",
          "--no-auto-commits", "--no-dirty-commits", "--no-gitignore",
          "--no-check-update", "--no-suggest-shell-commands",
          "--no-pretty", "--no-stream", "--analytics-disable", "--exit",
        ],
      }, {
        cwd: folder,
        signal,
        timeoutMs: Math.min(settings.timeoutSeconds * 1000, 60_000),
        inheritEnv: false,
        env: aiderEnvironment(settings.model, settings.codingConnection || settings.codingBaseUrl),
      });
      const ready = probe.code === 0 && probe.stdout.includes(expected);
      const providerStatus = probe.output.match(/"status"\s*:\s*"([A-Z_]+)"/)?.[1];
      return {
        ready,
        detail: ready
          ? `A live request through Aider/LiteLLM succeeded for ${settings.model}.${local ? ` ${local}` : ""} Future availability and successful file edits are not guaranteed.`
          : `Aider/LiteLLM did not return the expected coding-model response (exit ${probe.code}).${providerStatus ? ` Provider status: ${providerStatus}.` : ""} Check coding model access, credentials, and provider availability.`,
      };
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }
}
