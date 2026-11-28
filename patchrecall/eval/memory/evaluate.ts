// Plans the memory evaluation and runs it, writing one JSON line per task run as it finishes.
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { listSequenceIds, loadSequence, sequenceValidity, defaultSequencesDirectory, type Sequence, type SequenceValidity } from "./sequences";
import { ARMS, donorMap, type Arm } from "./arms";
import { runSequenceRun, type MemoryRunContext, type SequenceRunItem, type TaskRunRecord } from "./runner";
import { renderMemorySummary, summarizeMemory, type MemorySummary } from "./summary";
import { DEFAULT_DECISION, type DecisionConstants } from "./protocol";

export type MemoryEvaluationOptions = {
  sequenceIds?: string[];
  arms: Arm[];
  repeats: number;
  /** Attempts per task. */
  maxAttempts: number;
  /** Stop after this many invalid task runs in a row. The stopped series is kept and reported. */
  maxConsecutiveInvalid: number;
  sequencesDirectory?: string;
  outDirectory: string;
  decision?: DecisionConstants;
  log?: (line: string) => void;
} & Pick<MemoryRunContext, "pilot" | "appDataDirectory" | "secrets" | "provenance" | "settings" | "engineFor" | "reviewEngine" | "reviewerName" | "temporaryRoot" | "keepTemporary">;

/**
 * Every sequence, every arm, every repeat. A repeat is a complete pass. Inside it arm 2 runs first on every sequence, because its
 * stores are the donors of arm 3. Then, sequence by sequence, arms 1 and 3 run, and which of the two goes first alternates.
 * A sequence with no donor of the same length has no arm 3.
 */
export function buildMemoryPlan(sequences: Sequence[], arms: Arm[], repeats: number): { items: SequenceRunItem[]; withoutDonor: string[] } {
  const ordered = [...sequences].sort((a, b) => a.id.localeCompare(b.id));
  const donors = donorMap(ordered);
  const wanted = ARMS.filter(arm => arms.includes(arm));
  const items: SequenceRunItem[] = [];
  const withoutDonor = wanted.includes("other-memory") ? ordered.filter(sequence => !donors.get(sequence.id)).map(sequence => sequence.id) : [];
  for (let repeat = 1; repeat <= repeats; repeat++) {
    if (wanted.includes("own-memory")) for (const sequence of ordered) items.push({ sequence, arm: "own-memory", repeat });
    ordered.forEach((sequence, index) => {
      const pair: Arm[] = (repeat + index) % 2 === 0 ? ["no-memory", "other-memory"] : ["other-memory", "no-memory"];
      for (const arm of pair) if (wanted.includes(arm) && !(arm === "other-memory" && !donors.get(sequence.id))) items.push({ sequence, arm, repeat });
    });
  }
  return { items, withoutDonor };
}

export const plannedKeys = (items: SequenceRunItem[]) => items.flatMap(item => item.sequence.tasks.map(task => `${item.sequence.id}__${item.arm}__${item.repeat}__${task.id}`));

/** Loads sequences and drops any whose hidden checks cannot tell the convention from its absence. The drop is recorded, never silent. */
export async function prepareSequences(ids: string[] | undefined, directory: string): Promise<{ usable: Sequence[]; excluded: { id: string; reason: string }[]; validity: SequenceValidity[] }> {
  const wanted = ids?.length ? ids : await listSequenceIds(directory);
  const loaded = await Promise.all(wanted.map(id => loadSequence(id, directory)));
  const validity = await Promise.all(loaded.map(sequence => sequenceValidity(sequence)));
  const usable = loaded.filter((_, index) => validity[index].valid);
  const excluded = validity.filter(item => !item.valid).map(item => ({ id: item.id, reason: item.reason! }));
  return { usable, excluded, validity };
}

export async function runMemoryEvaluation(options: MemoryEvaluationOptions): Promise<{ directory: string; records: TaskRunRecord[]; summary: MemorySummary; items: SequenceRunItem[] }> {
  const log = options.log ?? (() => {});
  const directory = path.resolve(options.outDirectory);
  const startedAt = new Date().toISOString();
  const { usable, excluded, validity } = await prepareSequences(options.sequenceIds, options.sequencesDirectory ?? defaultSequencesDirectory);
  for (const item of excluded) log(`Excluded ${item.id}: ${item.reason}`);
  if (!usable.length) throw new Error("No sequence is usable: every requested sequence has a hidden check that does not behave as the protocol requires.");
  const { items, withoutDonor } = buildMemoryPlan(usable, options.arms, options.repeats);
  for (const id of withoutDonor) log(`${id} has no donor sequence with the same number of tasks, so it has no arm 3.`);
  const keys = plannedKeys(items);
  await mkdir(directory, { recursive: true });
  const runsFile = path.join(directory, "runs.jsonl");
  await writeFile(runsFile, "");
  await writeFile(path.join(directory, "plan.json"), JSON.stringify({
    pilot: options.pilot, startedAt, arms: options.arms, repeats: options.repeats, maxAttempts: options.maxAttempts, provenance: options.provenance, reviewer: options.reviewerName,
    excludedSequences: excluded, sequenceChecks: validity, donors: Object.fromEntries(donorMap(usable)), withoutDonor,
    runs: keys.map((key, index) => ({ index: index + 1, key })),
  }, null, 2));

  const records: TaskRunRecord[] = [];
  let consecutiveInvalid = 0, stoppedEarly: string | undefined;
  const context: MemoryRunContext = {
    artifactsDirectory: path.join(directory, "artifacts"), donorsDirectory: path.join(directory, "donors"), pilot: options.pilot, maxAttempts: options.maxAttempts, appDataDirectory: options.appDataDirectory,
    provenance: options.provenance, allSequences: usable, donorOf: donorMap(usable), reviewerName: options.reviewerName, settings: options.settings, secrets: options.secrets, engineFor: options.engineFor, reviewEngine: options.reviewEngine,
    temporaryRoot: options.temporaryRoot, keepTemporary: options.keepTemporary, shouldStop: () => stoppedEarly !== undefined,
  };
  const onRecord = async (record: TaskRunRecord) => {
    records.push(record);
    await appendFile(runsFile, JSON.stringify(record) + "\n");
    const recalled = record.memory.recalled;
    log(`    ${record.valid ? `valid · functional ${record.functionalPassed ? "pass" : "fail"}${record.conventionPassed === null ? "" : ` · convention ${record.conventionPassed ? "pass" : "fail"}`}` : `INVALID (${record.invalidStage}): ${record.invalidReason}`} · recalled ${recalled?.chars ?? 0} chars · ${(record.timings.totalMs / 1000).toFixed(1)}s`);
    consecutiveInvalid = record.valid ? 0 : consecutiveInvalid + 1;
    if (consecutiveInvalid >= options.maxConsecutiveInvalid && records.length < keys.length) {
      stoppedEarly = `${consecutiveInvalid} invalid runs in a row after run ${records.length} of ${keys.length}; the last was: ${record.invalidReason}`;
      log(`Stopping: ${stoppedEarly}`);
    }
  };
  for (const [index, item] of items.entries()) {
    if (stoppedEarly) break;
    log(`[${index + 1}/${items.length}] ${item.sequence.id} arm ${item.arm} repeat ${item.repeat}`);
    await runSequenceRun(item, context, onRecord);
  }
  const model = records.find(record => record.environment.model)?.environment.model ?? options.settings?.model ?? "";
  const summary = summarizeMemory(records, {
    pilot: options.pilot, planned: keys.length, excludedSequences: excluded, stoppedEarly, model, reviewer: options.reviewerName, repeats: options.repeats, maxAttempts: options.maxAttempts,
    startedAt, protocolSha256: options.provenance.protocolSha256, automatecliSha: options.provenance.automatecliSha,
  }, options.decision ?? DEFAULT_DECISION);
  await writeFile(path.join(directory, "summary.json"), JSON.stringify(summary, null, 2));
  await writeFile(path.join(directory, "summary.md"), renderMemorySummary(summary));
  return { directory, records, summary, items };
}
