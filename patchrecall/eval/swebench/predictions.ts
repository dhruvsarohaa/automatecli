// Predictions in the official SWE-bench format: one JSON object per line.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { gitEnvironment } from "../../server/env";

export type Prediction = { instance_id: string; model_name_or_path: string; model_patch: string };

export const CONDITION_NAMES = ["agent-alone", "loop"] as const;
export type ConditionName = typeof CONDITION_NAMES[number];
export const conditionModelName = (condition: ConditionName) => `automatecli-${condition}`;

/** The whole final diff, byte for byte. The git helper trims its output, which would damage a patch, so this reads it raw. */
export function rawDiff(repository: string, baseSha: string, headSha: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("git", ["-c", "core.quotepath=false", "diff", "--binary", "--no-color", "--no-ext-diff", "--no-textconv", baseSha, headSha, "--"], { cwd: repository, env: gitEnvironment() as NodeJS.ProcessEnv, maxBuffer: 256 * 1024 * 1024, encoding: "utf8", windowsHide: true }, (error, stdout) => {
      if (error) reject(new Error(`git diff failed: ${error.message}`)); else resolve(stdout);
    });
  });
}

export const patchSha256 = (patch: string) => createHash("sha256").update(patch).digest("hex");

export async function writePredictions(file: string, predictions: Prediction[]): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, predictions.map(item => JSON.stringify(item)).join("\n") + (predictions.length ? "\n" : ""));
}
