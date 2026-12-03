import { lstat, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { Store, defaults } from "../server/store";
import { Workflow } from "../server/workflow";
import { ScopedPatchRepairEngine } from "../server/engines/scoped-patch";
import { ContextReviewEngine } from "../server/engines/context-review";
import { ModelBusyError, runModelCall } from "../server/model-scheduler";
import { estimateInputTokens, modelCapacity } from "../server/model-capacity";
import { readModelResponse } from "../server/model-endpoint";
import { longFetch } from "../server/long-fetch";
import { execute } from "../server/process";
import { candidateEligibility } from "../server/verification";
import { FOLDER_SNAPSHOT_GIT_ATTRIBUTES } from "../server/folder-imports";
import type { TextGenerator } from "../server/text-model";
import type { Project, Settings } from "../server/types";
import type { RunnerLeaseDelivery } from "../server/protocol/runner";
import type { RunnerFailureOutcome } from "../server/protocol/schemas";
import { fixedEnvironment, localPath, runnerCheckRuntime, runnerGit, runnerWorktreeGit, type authorizeRunnerTask } from "./runner-policy";
import { requireRunnerModel, RunnerModelUnavailable, runnerOllamaEndpoint } from "./runner-model";
import { prepareRunnerResult } from "./runner-result";
import { RUNNER_COMMIT_MESSAGE } from "../server/protocol/runner-commit";

type AuthorizedTask = Awaited<ReturnType<typeof authorizeRunnerTask>>;
const response = z.object({ model: z.string(), done: z.literal(true), done_reason: z.literal("stop"),
  message: z.object({ content: z.string().trim().min(1), tool_calls: z.array(z.unknown()).max(0).optional() }) });

function loopbackText(task: AuthorizedTask, job: RunnerLeaseDelivery["job"], signal: AbortSignal): TextGenerator {
  const config = task.entry, endpoint = runnerOllamaEndpoint(config.model.port);
  let calls = config.modelCalls, remaining = job.budget.maxModelTokens;
  return async (_settings, prompt, callerSignal, options) => {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(120_000), ...(callerSignal ? [callerSignal] : [])]);
    bounded.throwIfAborted();
    const input = estimateInputTokens([prompt]), output = Math.min(config.outputTokens, job.settings.limits.maxModelOutputTokens, options?.maxTokens ?? Infinity);
    if (calls <= 0 || input + output > remaining) {
      throw new Error("The local model call or job token budget was exhausted.");
    }
    if (Buffer.byteLength(prompt) > job.settings.limits.inputBytes || input > job.settings.limits.maxModelInputTokens ||
      input + output + 256 > config.contextTokens) {
      throw new Error(`The local prompt needs ${input} estimated input tokens within the ${config.contextTokens}-token configured context. Split the task or select a larger compatible context.`);
    }
    calls--;
    remaining -= input + output;
    return runModelCall({ endpoint, model: config.model.name, step: options?.step, signal: bounded, queueTimeoutMs: 10_000, onModelCall: options?.onModelCall }, async call => {
      const budget = await call.metadata(async () => {
        await requireRunnerModel(config.model, bounded);
        return modelCapacity(endpoint, config.model.name, [prompt], { local: true, ollama: true, direct: true, signal: bounded,
          configuration: { contextTokens: config.contextTokens, outputTokens: config.outputTokens }, maxTokens: output });
      });
      call.telemetry.capacity = budget;
      return call.request(async () => {
        const received = await longFetch(`${endpoint}/api/chat`, { direct: true, signal: bounded, method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model: config.model.name, stream: false, format: "json", messages: [{ role: "user", content: prompt }],
            options: { num_predict: budget.outputTokens, num_ctx: budget.effectiveContextTokens, temperature: 0 } }) }).catch(() => {
          bounded.throwIfAborted();
          throw new RunnerModelUnavailable("The local model service did not answer.");
        });
        if (!received.ok) {
          await received.body?.cancel();
          if (received.status === 503 || received.status === 502) throw new RunnerModelUnavailable("The local model service did not answer.");
          throw new Error("The local model did not answer.");
        }
        const parsed = response.parse(await readModelResponse(received, 96_000));
        if (parsed.model !== config.model.name) throw new Error("The local model returned a different identity.");
        if (Buffer.byteLength(parsed.message.content) > job.settings.limits.outputBytes) throw new Error("The local model response exceeded the output limit.");
        return parsed.message.content;
      });
    });
  };
}

async function isolatedRepository(task: AuthorizedTask, attempt: string, signal: AbortSignal) {
  const { git, record } = task, root = task.folder?.snapshot.path ?? task.root;
  const destination = path.join(attempt, "repo"), template = path.join(attempt, "empty-template");
  await mkdir(template, { mode: 0o700 });
  await mkdir(path.join(attempt, ".disabled-git-hooks"), { mode: 0o700 });
  const run = (cwd: string, args: string[]) => runnerGit(git, cwd, args, signal, attempt);
  const storage = await run(root, ["count-objects", "-v"]);
  const sizes = [...storage.matchAll(/^size(?:-pack)?: (\d+)$/gm)].map(match => Number(match[1]));
  if (sizes.length !== 2 || sizes[0] + sizes[1] > 65_536 || /^(?:alternate|garbage): (?!0$)/m.test(storage)) throw new Error("The selected Git storage exceeds local runner bounds.");
  if (await run(root, ["rev-parse", "HEAD"]) !== record.baseSha) throw new Error("The selected repository's committed HEAD moved after approval.");
  await run(attempt, ["clone", "--no-local", "--no-hardlinks", "--no-checkout", "--no-tags", "--single-branch", `--template=${template}`, "--", root, destination]);
  if (await run(destination, ["rev-parse", "HEAD"]) !== record.baseSha || await run(destination, ["rev-parse", "HEAD^{tree}"]) !== record.treeHash) throw new Error("The isolated clone differs from the locally approved commit.");
  const tree = (await run(destination, ["ls-tree", "-r", "-l", "-z", "HEAD"])).split("\0").filter(Boolean);
  const entries = tree.map(line => /^100(?:644|755) blob [a-f0-9]+ +([0-9]+)\t(.+)$/s.exec(line));
  if (!entries.length || entries.length > 2_000 || entries.some(item => !item || Number(item[1]) > 4_194_304) ||
    entries.reduce((total, item) => total + Number(item?.[1]), 0) > 33_554_432) throw new Error("The committed tree contains links, submodules, special files or excess data.");
  if (task.folder) {
    const info = path.join(destination, ".git", "info");
    await mkdir(info, { recursive: true });
    await writeFile(path.join(info, "attributes"), FOLDER_SNAPSHOT_GIT_ATTRIBUTES, { flag: "wx" });
  }
  await run(destination, ["-c", "core.autocrlf=false", "checkout", "--detach", record.baseSha]);
  await run(destination, ["remote", "remove", "origin"]);
  return destination;
}

export async function executeRunnerWorkflow(task: AuthorizedTask, delivery: RunnerLeaseDelivery, directory: string, signal: AbortSignal) {
  const { job } = delivery;
  if (!runnerCheckRuntime()) throw new Error("This check profile requires Node 26.7 or newer.");
  await requireRunnerModel(task.entry.model, signal);
  const root = await isolatedRepository(task, directory, signal), data = path.join(directory, "work");
  const store = new Store(data);
  const entry = task.entry;
  const project: Project = { id: task.record.projectId, name: entry.alias, path: root, namespace: task.record.projectId, baseBranch: "HEAD", language: "JavaScript",
    setup: [], checks: entry.checks.map(check => ({ command: process.execPath, args: [...check.args] })), contextPolicy: "scoped", contextPaths: [...entry.files],
    allowHostedReview: false, autoConfigure: false, smartContext: true, visibility: "private", createdAt: new Date().toISOString() };
  if (task.folder) {
    project.folder = { rootIdentity: task.folder.rootIdentity, snapshotId: task.folder.snapshot.id, snapshots: [{ ...task.folder.snapshot, path: root }] };
  }
  const settings: Settings = { ...defaults(), model: `ollama_chat/${entry.model.name}`, codingConnection: { mode: "local", provider: "ollama", baseUrl: runnerOllamaEndpoint(entry.model.port) },
    maxAttempts: 1, timeoutSeconds: entry.deadlineSeconds, memoryMode: "local", memoryPolicy: "local_only", graphRecall: false, learning: { enabled: false },
    aiderArchitect: false, planningModel: "", reviewMode: "selected-model", reviewPolicy: "required", engineRegistry: { repair: "scoped-patch", review: "context-review" } };
  const inference = loopbackText(task, job, signal);
  let runnerOutcome: RunnerFailureOutcome | undefined;
  const model: TextGenerator = async (...args) => {
    runnerOutcome = undefined;
    try { return await inference(...args); }
    catch (error) {
      if (error instanceof ModelBusyError) runnerOutcome = "model-busy";
      else if (error instanceof RunnerModelUnavailable) runnerOutcome = "model-unavailable";
      throw error;
    }
  };
  const files = new Set(entry.files);
  const verifyScope = async (cwd: string, underSignal?: AbortSignal) => {
    const names = await runnerGit(task.git, cwd, ["diff", "--name-only", "-z", task.record.baseSha, "--"], underSignal, directory);
    const untracked = await runnerGit(task.git, cwd, ["ls-files", "--others", "-z"], underSignal, directory);
    if ([...names.split("\0"), ...untracked.split("\0")].some(file => file && !files.has(file))) throw new Error("The candidate modified a path outside local consent.");
  };
  await store.load();
  let workflow: Workflow | undefined;
  const stop = () => { for (const running of workflow?.controllers.values() ?? []) running.abort(signal.reason); };
  signal.addEventListener("abort", stop, { once: true });
  try {
    store.data.projects = [project]; store.data.settings = settings;
    await store.save();
    workflow = new Workflow(store, undefined, new ScopedPatchRepairEngine(model), new ContextReviewEngine(model), model, {
      secrets: { async resolve() { return undefined; } },
      git: { async run(cwd, args, requestSignal) {
        const operation = requestSignal ? AbortSignal.any([signal, requestSignal]) : signal;
        const safe = await localPath(cwd, "directory"), relative = path.relative(directory, safe);
        if (path.isAbsolute(relative) || relative.startsWith(`..${path.sep}`) || relative === "..") throw new Error("Git was called outside the owned workspace.");
        if (args.includes("commit")) {
          await verifyScope(cwd, operation);
          return runnerWorktreeGit(task.git, safe, args, operation, directory);
        }
        if (process.platform === "win32" && args.length === 6 && args[0] === "worktree" && args[1] === "add" && args[2] === "-b") {
          // Git for Windows can reject a deep absolute worktree argument even with core.longpaths enabled.
          const [, , , branch, worktree, base] = args;
          return runnerGit(task.git, safe, ["worktree", "add", "-b", branch, path.relative(safe, worktree), base], operation, directory);
        }
        return runnerGit(task.git, safe, args, operation, directory);
      } },
      checks: { async execute(command, selected, cwd, opts) {
        const operation = opts?.signal ? AbortSignal.any([signal, opts.signal]) : signal;
        const approved = entry.checks.find(check => command.args.length === 1 && check.args[0] === command.args[0]);
        if (!approved || selected.id !== project.id || command.command !== process.execPath || command.runnerCapability) throw new Error("The check was not locally approved.");
        const worktree = await localPath(cwd, "directory"), relative = path.relative(data, worktree);
        if (!/^worktrees[\\/][0-9a-f-]{36}$/i.test(relative)) throw new Error("The check directory is outside the owned candidate.");
        const script = await localPath(path.join(worktree, approved.args[0]), "file");
        if ((await lstat(script)).size > 262_144) throw new Error("The approved check file exceeds local bounds.");
        await verifyScope(worktree, operation);
        return execute({ command: process.execPath, args: ["--max-old-space-size=128", "--permission", `--allow-fs-read=${worktree}`, script] },
          { cwd: worktree, inheritEnv: false, env: fixedEnvironment(directory), signal: operation, timeoutMs: approved.timeoutSeconds * 1_000 });
      } },
    }, task.record.shareCandidate ? RUNNER_COMMIT_MESSAGE : undefined);
    signal.throwIfAborted();
    const run = await workflow.create(project, task.record.task, "change", [], task.record.baseSha);
    if (signal.aborted) stop();
    await workflow.activeTasks.get(run.id);
    signal.throwIfAborted();
    const eligible = candidateEligibility(run).eligible;
    if (eligible) {
      await verifyScope(run.worktree, signal);
      if (Buffer.byteLength(run.diff) > job.settings.limits.outputBytes) throw new Error("The local candidate exceeds its output size limit.");
      if (task.folder) {
        await workflow.action(run, "finish");
        await workflow.activeTasks.get(run.id);
      }
    }
    const outcome = eligible ? "candidate-ready" : run.status === "completed" && !run.diff ? "no-change" : "needs-attention";
    const prepared = eligible && task.record.shareCandidate ? await prepareRunnerResult(run, job, { jobId: delivery.jobId, attemptId: delivery.attemptId,
      leaseId: delivery.lease.id, fence: delivery.lease.fencingToken }, task.git, directory, signal) : undefined;
    return { runId: run.id, evidenceDirectory: workflow.artifacts(run), ...(run.candidateSha ? { candidateSha: run.candidateSha } : {}), outcome,
      ...(outcome === "needs-attention" && runnerOutcome ? { runnerOutcome } : {}), prepared };
  } finally {
    signal.removeEventListener("abort", stop);
    try { await workflow?.shutdown(); }
    finally { await store.close(); }
  }
}
