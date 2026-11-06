// Plans a SWE-bench evaluation and runs it, writing one JSON line per run as it finishes. Predictions are written as they come.
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AgentInstance } from "./agent-view";
import { BudgetTracker } from "./budget";
import { conditionModelName, CONDITION_NAMES, type ConditionName, type Prediction } from "./predictions";
import { runOne, type PlanItem, type RunContext, type SwebenchRunRecord } from "./runner";
import { renderSummary, summarize, type GradedRecord, type Summary } from "./summary";

export type EvaluationOptions = {
  instances: AgentInstance[];
  conditions: ConditionName[];
  /** Attempts for the loop condition. */
  maxAttempts: number;
  /** Stop after this many invalid runs in a row. The stopped series is kept and reported. */
  maxConsecutiveInvalid: number;
  budget?: { usd?: number; calls?: number };
  outDirectory: string;
  log?: (line: string) => void;
} & Omit<RunContext, "artifactsDirectory">;

/** Every instance, both conditions. The order of the two conditions alternates by instance so neither always goes first. */
export function buildPlan(instances: readonly AgentInstance[], conditions: ConditionName[]): PlanItem[] {
  const plan: PlanItem[] = [];
  instances.forEach((instance, index) => {
    const ordered = index % 2 === 0 ? [...conditions] : [...conditions].reverse();
    for (const condition of ordered) plan.push({ instance, condition });
  });
  return plan;
}

export const ungraded = (records: SwebenchRunRecord[]): GradedRecord[] => records.map(record => ({ ...record, grade: null }));

export async function runEvaluation(options: EvaluationOptions): Promise<{ directory: string; records: SwebenchRunRecord[]; predictions: Record<string, Prediction[]>; summary: Summary; plan: PlanItem[]; stoppedEarly?: string }> {
  const log = options.log ?? (() => {});
  const directory = path.resolve(options.outDirectory), startedAt = new Date().toISOString();
  const plan = buildPlan(options.instances, options.conditions);
  await mkdir(path.join(directory, "predictions"), { recursive: true });
  const runsFile = path.join(directory, "runs.jsonl");
  await writeFile(runsFile, "");
  for (const condition of options.conditions) await writeFile(path.join(directory, "predictions", `${condition}.jsonl`), "");
  await writeFile(path.join(directory, "plan.json"), JSON.stringify({
    pilot: options.pilot, startedAt, conditions: options.conditions, loopMaxAttempts: options.maxAttempts, datasetSha256: options.datasetSha256, provenance: options.provenance, checkRunner: options.checkRunner.describe(),
    budget: options.budget ?? null, plannedRuns: plan.length, runs: plan.map((item, index) => ({ index: index + 1, key: `${item.instance.instanceId}__${item.condition}` })),
  }, null, 2));

  const { instances: _instances, conditions: _conditions, maxConsecutiveInvalid: _max, budget: _budget, outDirectory: _out, log: _log, ...rest } = options;
  const context: RunContext = { ...rest, artifactsDirectory: path.join(directory, "artifacts") };
  const tracker = new BudgetTracker(options.budget ?? {});
  const records: SwebenchRunRecord[] = [], predictions: Record<string, Prediction[]> = Object.fromEntries(options.conditions.map(condition => [condition, []]));
  let consecutiveInvalid = 0, stoppedEarly: string | undefined;
  for (const [index, item] of plan.entries()) {
    const reason = tracker.reached();
    if (reason) { stoppedEarly = `Budget: ${reason}, before run ${index + 1} of ${plan.length}.`; log(`Stopping: ${stoppedEarly}`); break; }
    log(`[${index + 1}/${plan.length}] ${item.instance.instanceId} ${item.condition}`);
    const { record, modelPatch } = await runOne(item, context);
    records.push(record);
    await appendFile(runsFile, JSON.stringify(record) + "\n");
    if (modelPatch !== null) {
      const prediction: Prediction = { instance_id: record.instanceId, model_name_or_path: conditionModelName(record.condition), model_patch: modelPatch };
      predictions[record.condition].push(prediction);
      await appendFile(path.join(directory, "predictions", `${record.condition}.jsonl`), JSON.stringify(prediction) + "\n");
    }
    tracker.add({ agentCalls: record.usage.agentCalls, modelCalls: record.usage.modelCalls, reviewCalls: record.usage.reviewCalls, estimatedUsd: record.usage.estimatedUsd });
    log(`    ${record.valid ? `valid · claim ${record.agentClaim ? "yes" : "no"} · CI ${record.ci ? (record.ci.passed ? "pass" : "fail") : "n/a"}${record.ci && !record.ci.anyTestSelected ? " (no test selected)" : ""} · verify ${record.verify?.status ?? "n/a"}` : `INVALID (${record.invalidStage}): ${record.invalidReason}`} · ${(record.timings.totalMs / 1000).toFixed(1)}s`);
    consecutiveInvalid = record.valid ? 0 : consecutiveInvalid + 1;
    if (consecutiveInvalid >= options.maxConsecutiveInvalid && index < plan.length - 1) {
      stoppedEarly = `${consecutiveInvalid} invalid runs in a row after run ${index + 1} of ${plan.length}; the last was: ${record.invalidReason}`;
      log(`Stopping: ${stoppedEarly}`);
      break;
    }
  }
  const model = records.find(record => record.environment.model)?.environment.model ?? options.settings?.model ?? "";
  await writeFile(path.join(directory, "run.json"), JSON.stringify({ finishedAt: new Date().toISOString(), stoppedEarly: stoppedEarly ?? null, budget: tracker.snapshot() }, null, 2));
  const summary = summarize(ungraded(records), { pilot: options.pilot, planned: plan.length, stoppedEarly, model, startedAt, protocolSha256: options.provenance.protocolSha256, automatecliSha: options.provenance.automatecliSha, datasetSha256: options.datasetSha256, maxAttempts: options.maxAttempts, budget: tracker.snapshot(), graded: false });
  await writeFile(path.join(directory, "summary.json"), JSON.stringify(summary, null, 2));
  await writeFile(path.join(directory, "summary.md"), renderSummary(summary));
  return { directory, records, predictions, summary, plan, stoppedEarly };
}

export { CONDITION_NAMES };
