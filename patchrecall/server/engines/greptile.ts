import path from "node:path";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { execute, git } from "../process";
import { scopedGreptileEnvironment } from "../env";
import { greptileAccountReady, parseReview } from "../review";
import { dataRoot } from "../store";
import type { Project, ReadinessItem, Run, Settings } from "../types";
import type { ReviewEngine, ReviewOptions, ReviewReadinessOptions, ReviewResult } from "./types";

export class GreptileReviewEngine implements ReviewEngine {
  readonly id = "greptile";
  readonly name = "Static Verification & Review Gatekeeper";

  async review(run: Run, project: Project, options: ReviewOptions = {}): Promise<ReviewResult> {
    const folder = options.artifactsFolder || path.join(dataRoot, "runs", run.id);
    await mkdir(folder, { recursive: true });

    const greptileCmd = run.settings.greptile?.command || "greptile";
    const greptileArgs = run.settings.greptile?.args || [];

    const comparisonBranch = run.comparisonBranch || project.baseBranch;
    const flags = [
      ...greptileArgs,
      "review",
      "--branch", comparisonBranch,
      "--json",
    ];

    const result = await execute({
      command: greptileCmd,
      args: flags,
    }, {
      cwd: run.worktree,
      signal: options.signal,
      timeoutMs: run.settings.timeoutSeconds * 1000,
      inheritEnv: false,
      env: await scopedGreptileEnvironment(options.secrets),
    });

    const jsonPath = path.join(folder, `greptile-${run.attempt}.json`);
    const logPath = path.join(folder, `greptile-${run.attempt}.log`);
    await writeFile(jsonPath, result.stdout);
    await writeFile(logPath, result.output);

    if (result.code !== 0) {
      throw new Error(`Greptile review failed (${result.code}): ${result.output.slice(-1200)}`);
    }

    // Verify comparison branch stability
    const currentBaseSha = await git(project.path, ["rev-parse", `${comparisonBranch}^{commit}`], options.signal);
    if (currentBaseSha !== run.baseSha) {
      throw new Error("The comparison branch moved during review. Start a new run with the updated base.");
    }

    // Verify candidate stability
    const currentHead = await git(run.worktree, ["rev-parse", "HEAD"], options.signal);
    const excludesFile = path.join(folder, "generated-excludes");
    const statusArgs = existsSync(excludesFile)
      ? ["-c", `core.excludesFile=${excludesFile}`, "status", "--porcelain"]
      : ["status", "--porcelain"];
    const porcelainStatus = await git(run.worktree, statusArgs, options.signal);
    if (currentHead !== run.candidateSha || porcelainStatus) {
      throw new Error("Code changed during review. The review cannot be attached to this candidate.");
    }

    const parsed = parseReview(result.stdout, { expectedSha: run.candidateSha });

    return {
      findings: parsed.findings,
      raw: parsed.raw,
      reviewedSha: run.candidateSha,
      contractVersion: parsed.contractVersion,
      stdout: result.stdout,
      output: result.output,
    };
  }

  async checkReadiness(project: Project, settings: Settings, signal?: AbortSignal, options: ReviewReadinessOptions = {}): Promise<ReadinessItem> {
    const account = await execute({
      command: settings.greptile.command,
      args: [...(settings.greptile.args || []), "whoami"],
    }, {
      cwd: project.path,
      timeoutMs: 20_000,
      signal,
      inheritEnv: false,
      env: await scopedGreptileEnvironment(options.secrets),
    });

    if (!greptileAccountReady(account.code, account.stdout)) {
      return {
        id: "greptile",
        name: "Review account & repository",
        status: "action_required",
        detail: "Greptile authentication failed. Sign in using the configured CLI or an organization API key.",
        action: "Open Greptile",
        url: "https://app.greptile.com/",
      };
    }

    const remotes = await git(project.path, ["remote"], signal);
    if (!remotes) {
      return {
        id: "greptile",
        name: "Review account & repository",
        status: "action_required",
        detail: "This local repository has no remote. Connect a GitHub/GitLab remote and enable it in your Greptile organization for hosted review.",
        action: "Open Greptile",
        url: "https://app.greptile.com/",
      };
    }

    const config = await execute({
      command: settings.greptile.command,
      args: [...(settings.greptile.args || []), "config", "--json"],
    }, {
      cwd: project.path,
      timeoutMs: 20_000,
      signal,
      inheritEnv: false,
      env: await scopedGreptileEnvironment(options.secrets),
    });

    if (config.code !== 0) {
      return {
        id: "greptile",
        name: "Review account & repository",
        status: "action_required",
        detail: `Signed in, but repository configuration could not be loaded. Enable repository access in the Greptile dashboard. ${config.output.slice(-700)}`,
        action: "Enable repository",
        url: "https://app.greptile.com/",
      };
    }

    return {
      id: "greptile",
      name: "Review account & repository",
      status: "warning",
      detail: "Account and repository configuration are reachable. Review credits and final review entitlement are verified only when Greptile accepts an actual review; API-key login cannot grant repository permissions.",
    };
  }
}
