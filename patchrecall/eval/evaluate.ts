// Plans an evaluation and runs it, writing one JSON line per run as it finishes.
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { git } from "../server/process";
import { defaultFixturesDirectory, listFixtureIds, loadFixture, repositoryRoot, type Fixture } from "./fixtures";
import { CONDITIONS, runOne, type Condition, type PlanItem, type Provenance, type RunContext, type RunRecord } from "./runner";
import { fixtureValidity } from "./score";
import { renderSummary, summarize, type Summary } from "./summary";

export type EvaluationOptions = {
  fixtureIds?: string[];
  conditions: Condition[];
  repeats: number;
  /** Attempts for the loop condition. */
  maxAttempts: number;
  /** Stop after this many invalid runs in a row. The stopped series is kept and reported. */
  maxConsecutiveInvalid: number;
  fixturesDirectory?: string;
  outDirectory: string;
  log?: (line: string) => void;
} & Pick<RunContext, "pilot" | "smartContext" | "appDataDirectory" | "secrets" | "provenance" | "settings" | "repairEngine" | "reviewEngine" | "verifyReviewer" | "temporaryRoot" | "keepTemporary">;

/**
 * Every fixture, every condition, every repeat. The order of the two conditions alternates so that neither
 * always runs first, and repeats are the outer loop so a stopped series still has complete early repeats.
 */
export function buildPlan(fixtures: Fixture[], conditions: Condition[], repeats: number): PlanItem[] {
  const plan: PlanItem[] = [];
  for (let repeat = 1; repeat <= repeats; repeat++) fixtures.forEach((fixture, index) => {
    const ordered = (repeat + index) % 2 === 0 ? [...conditions] : [...conditions].reverse();
    for (const condition of ordered) plan.push({ fixture, condition, repeat });
  });
  return plan;
}

export async function automatecliProvenance(protocolSha256: string, protocolCommitted: boolean): Promise<Provenance> {
  const sha = await git(repositoryRoot, ["rev-parse", "HEAD"]).catch(() => "unknown");
  const dirty = (await git(repositoryRoot, ["status", "--porcelain", "--untracked-files=no"]).catch(() => "unknown")) !== "";
  return { automatecliSha: sha, automatecliDirty: dirty, protocolSha256, protocolCommitted };
}

/** Loads fixtures and drops any whose hidden test already passes on the starting code. The drop is recorded, never silent. */
export async function prepareFixtures(ids: string[] | undefined, directory: string) {
  const wanted = ids?.length ? ids : await listFixtureIds(directory);
  const usable: Fixture[] = [], excluded: { id: string; reason: string }[] = [];
  const scratchRoot = await mkdtemp(path.join(tmpdir(), "automatecli-eval-validity-"));
  try {
    for (const id of wanted) {
      const fixture = await loadFixture(id, directory);
      const scratch = path.join(scratchRoot, id);
      const result = await fixtureValidity(fixture, scratch);
      if (result.valid) usable.push(fixture); else excluded.push({ id, reason: result.reason! });
    }
  } finally { await rm(scratchRoot, { recursive: true, force: true }).catch(() => {}); }
  return { usable, excluded };
}

export async function runEvaluation(options: EvaluationOptions): Promise<{ directory: string; records: RunRecord[]; summary: Summary; plan: PlanItem[] }> {
  const log = options.log ?? (() => {});
  const directory = path.resolve(options.outDirectory);
  const startedAt = new Date().toISOString();
  const { usable, excluded } = await prepareFixtures(options.fixtureIds, options.fixturesDirectory ?? defaultFixturesDirectory);
  for (const item of excluded) log(`Excluded ${item.id}: ${item.reason}`);
  if (!usable.length) throw new Error("No fixture is usable: every requested fixture has a hidden test that passes on the starting code.");
  const plan = buildPlan(usable, options.conditions, options.repeats);
  await mkdir(directory, { recursive: true });
  const runsFile = path.join(directory, "runs.jsonl");
  await writeFile(runsFile, "");
  await writeFile(path.join(directory, "plan.json"), JSON.stringify({
    pilot: options.pilot, startedAt, conditions: options.conditions, repeats: options.repeats, loopMaxAttempts: options.maxAttempts, smartContext: options.smartContext,
    provenance: options.provenance, excludedFixtures: excluded, runs: plan.map((item, index) => ({ index: index + 1, key: `${item.fixture.id}__${item.condition}__${item.repeat}` })),
  }, null, 2));

  const context: RunContext = {
    artifactsDirectory: path.join(directory, "artifacts"), pilot: options.pilot, maxAttempts: options.maxAttempts, smartContext: options.smartContext, appDataDirectory: options.appDataDirectory,
    provenance: options.provenance, settings: options.settings, secrets: options.secrets, repairEngine: options.repairEngine, reviewEngine: options.reviewEngine, verifyReviewer: options.verifyReviewer,
    temporaryRoot: options.temporaryRoot, keepTemporary: options.keepTemporary,
  };
  const records: RunRecord[] = [];
  let consecutiveInvalid = 0, stoppedEarly: string | undefined;
  for (const [index, item] of plan.entries()) {
    log(`[${index + 1}/${plan.length}] ${item.fixture.id} ${item.condition} repeat ${item.repeat}`);
    const record = await runOne(item, context);
    records.push(record);
    await appendFile(runsFile, JSON.stringify(record) + "\n");
    log(`    ${record.valid ? `valid · hidden ${record.hidden?.passed ? "pass" : "fail"} · visible ${record.visible?.passed ? "pass" : "fail"} · verify ${record.verify?.status ?? "n/a"}` : `INVALID (${record.invalidStage}): ${record.invalidReason}`} · ${(record.timings.totalMs / 1000).toFixed(1)}s`);
    consecutiveInvalid = record.valid ? 0 : consecutiveInvalid + 1;
    if (consecutiveInvalid >= options.maxConsecutiveInvalid && index < plan.length - 1) {
      stoppedEarly = `${consecutiveInvalid} invalid runs in a row after run ${index + 1} of ${plan.length}; the last was: ${record.invalidReason}`;
      log(`Stopping: ${stoppedEarly}`);
      break;
    }
  }
  const model = records.find(record => record.environment.model)?.environment.model ?? options.settings?.model ?? "";
  const summary = summarize(records, { pilot: options.pilot, planned: plan.length, excludedFixtures: excluded, stoppedEarly, model, repeats: options.repeats, maxAttempts: options.maxAttempts, startedAt, protocolSha256: options.provenance.protocolSha256, automatecliSha: options.provenance.automatecliSha });
  await writeFile(path.join(directory, "summary.json"), JSON.stringify(summary, null, 2));
  await writeFile(path.join(directory, "summary.md"), renderSummary(summary));
  return { directory, records, summary, plan };
}

export { CONDITIONS };
