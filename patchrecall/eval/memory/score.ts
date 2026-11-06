// The scorer for one task run. It is the only code that reads a hidden check, and it only does so after the agent has finished.
// The candidate commit is cloned into a fresh directory and the hidden checks are copied into that clone alone.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { execute, git } from "../../server/process";
import { gitEnvironment } from "../../server/env";
import { VISIBLE_TEST } from "../fixtures";
import { runNodeTest, textFiles, type TestResult } from "../score";
import { HIDDEN_CHECK_PATHS, leakMarkers, readHiddenChecks, type Sequence } from "./sequences";

export type TaskScore = {
  candidateSha: string;
  visible: TestResult;
  functional: TestResult;
  /** Null for the establishing task, which has no convention check. */
  convention: TestResult | null;
  leaks: string[];
};

/** Searches directories for hidden-check text, text of tasks that have not run yet, and any file named like a hidden check. One line per finding. */
export async function findMemoryLeaks(directories: string[], markers: { hidden: string[]; future: string[] }): Promise<string[]> {
  const found: string[] = [];
  for (const directory of directories) for await (const file of textFiles(directory)) {
    const relative = path.relative(directory, file).replaceAll("\\", "/");
    if (/(^|\/)hidden-(?:functional|convention)\.test\.[a-z]+$/i.test(relative)) found.push(`${relative}: a file named like a hidden check`);
    const text = await readFile(file, "utf8").catch(() => "");
    for (const marker of markers.hidden) if (text.includes(marker)) found.push(`${relative}: contains text of a hidden check`);
    for (const marker of markers.future) if (text.includes(marker)) found.push(`${relative}: contains the text of a task that has not run yet`);
  }
  return [...new Set(found)];
}

/**
 * Clones the project, checks out exactly `candidateSha`, runs the visible test as CI would, then copies the hidden checks into
 * the clone and runs them one at a time. The agent's worktree and the project's own working tree are never given them.
 */
export async function scoreTask(input: { projectDirectory: string; candidateSha: string; sequence: Sequence; taskIndex: number; checkoutDirectory: string; extraScanDirectories?: string[]; timeoutMs?: number }): Promise<TaskScore> {
  const { projectDirectory, candidateSha, sequence, taskIndex, checkoutDirectory } = input;
  const task = sequence.tasks[taskIndex];
  await mkdir(path.dirname(checkoutDirectory), { recursive: true });
  const cloned = await execute({ command: "git", args: ["clone", "--quiet", "--no-hardlinks", "--no-checkout", projectDirectory, checkoutDirectory] }, { timeoutMs: 120_000, inheritEnv: false, env: gitEnvironment() });
  if (cloned.code !== 0) throw new Error(`Scoring checkout failed: ${cloned.output.trim().slice(-500)}`);
  await git(checkoutDirectory, ["-c", "advice.detachedHead=false", "checkout", "--quiet", "--detach", candidateSha]);
  if (await git(checkoutDirectory, ["rev-parse", "HEAD"]) !== candidateSha) throw new Error("The scoring checkout is not at the candidate commit.");
  if (await git(checkoutDirectory, ["status", "--porcelain"])) throw new Error("The scoring checkout is not clean before scoring.");
  // Leak scan first, while the hidden checks are still absent from the clone: everything found here came from the agent's side.
  const leaks = await findMemoryLeaks([checkoutDirectory, ...(input.extraScanDirectories ?? [])], await leakMarkers(sequence, taskIndex));
  const visible = await runNodeTest(checkoutDirectory, VISIBLE_TEST.args, input.timeoutMs);
  const checks = await readHiddenChecks(sequence, task);
  const put = async (relative: string, text: string) => { const target = path.join(checkoutDirectory, ...relative.split("/")); await mkdir(path.dirname(target), { recursive: true }); await writeFile(target, text); };
  await put(HIDDEN_CHECK_PATHS.functional, checks.functional);
  const functional = await runNodeTest(checkoutDirectory, ["--test", HIDDEN_CHECK_PATHS.functional], input.timeoutMs);
  let convention: TestResult | null = null;
  if (checks.convention) {
    await put(HIDDEN_CHECK_PATHS.convention, checks.convention);
    convention = await runNodeTest(checkoutDirectory, ["--test", HIDDEN_CHECK_PATHS.convention], input.timeoutMs);
  }
  return { candidateSha, visible, functional, convention, leaks };
}
