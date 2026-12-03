// One sequence run: the tasks of one sequence, in order, for one arm and one repeat. Every task goes through the app's real
// Workflow.create (recall -> edit -> checks -> review -> remember). Every outcome, including infrastructure failures, comes back
// as a record. Nothing is retried and nothing is dropped.
import { createHash, randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Store } from "../../server/store";
import { Workflow } from "../../server/workflow";
import { LocalSecretResolver } from "../../server/adapters/local-secrets";
import type { SecretResolver } from "../../server/ports";
import { inspectProject } from "../../server/projects";
import { redact } from "../../server/process";
import { savedState } from "../../cli/automatecli";
import type { RepairEngine, ReviewEngine } from "../../server/engines";
import type { Project, Run, Settings } from "../../server/types";
import { VISIBLE_TEST } from "../fixtures";
import { classify, settingsHash, type Provenance } from "../runner";
import type { TestResult } from "../score";
import { ARM_NUMBER, checkIsolation, deliveredMemoryText, describeRecall, memorySettings, snapshotMemory, transplantMemory, type Arm, type RecalledMemory } from "./arms";
import { scoreTask } from "./score";
import { acceptTask, materializeSequenceRepo, type Sequence, type SequenceTask } from "./sequences";

export type EngineFactory = (sequence: Sequence, task: SequenceTask, arm: Arm) => RepairEngine | undefined;
export type SequenceRunItem = { sequence: Sequence; arm: Arm; repeat: number };

export type DonorStep = { after: number; file: string; runIds: string[]; taskIds: string[]; documents: number; complete: boolean };
export type DonorMeta = { sequenceId: string; repeat: number; steps: DonorStep[] };
export const donorDirectory = (donorsDirectory: string, sequenceId: string, repeat: number) => path.join(donorsDirectory, sequenceId, `r${repeat}`);

export type TaskRunRecord = {
  schema: 1;
  id: string;
  key: string;
  pilot: boolean;
  sequenceId: string;
  arm: Arm;
  armNumber: number;
  repeat: number;
  taskId: string;
  taskIndex: number;
  role: "establish" | "later";
  maxAttempts: number;
  startedAt: string;
  endedAt: string;
  environment: { model: string; settingsHash: string; settings: Record<string, unknown>; reviewer: string; node: string; platform: string } & Provenance;
  valid: boolean;
  invalidStage?: string;
  invalidReason?: string;
  leakSuspected: boolean;
  leaks: string[];
  memory: {
    /** Arm 3 only: where the memory came from. */
    donor: null | { sequenceId: string; repeat: number; afterTasks: number; documents: number; testRecords: number; runIds: string[]; complete: boolean };
    /** What the recall phase returned, with the exact text. Null if the run never reached recall. */
    recalled: RecalledMemory | null;
    isolation: { ok: boolean; violations: string[] } | null;
    /** Arm 2: the earlier runs of this sequence run, whose memory may be recalled. */
    ownEarlierRunIds: string[];
    /** The recalled run memory names a convention keyword. */
    conventionRecalled: boolean;
  };
  change: null | { runId: string; status: string; error?: string; attempts: number; baseSha: string; candidateSha: string; hasPatch: boolean; changedFiles: string[]; reviewedClean: boolean };
  visible: TestResult | null;
  functional: TestResult | null;
  convention: TestResult | null;
  /** The two hidden judgements, as booleans for the summary. Null when not scored, and for the convention on the establishing task. */
  functionalPassed: boolean | null;
  conventionPassed: boolean | null;
  timings: { totalMs: number; changeRunMs: number | null; scoreMs: number | null };
  artifacts: string | null;
  temporaryDirectory?: string;
};

export type MemoryRunContext = {
  artifactsDirectory: string;
  donorsDirectory: string;
  pilot: boolean;
  /** Attempts per task. */
  maxAttempts: number;
  appDataDirectory: string;
  /** Explicit scopes, including a missing key, never inherit another app profile. */
  secrets?: SecretResolver;
  provenance: Provenance;
  allSequences: Sequence[];
  donorOf: Map<string, string | undefined>;
  /** Name of the change-run reviewer, recorded in every record. */
  reviewerName: string;
  /** Tests inject settings and engines. A real run reads the app's saved settings (never writing them) and uses the registry engines. */
  settings?: Settings;
  engineFor?: EngineFactory;
  reviewEngine?: ReviewEngine;
  temporaryRoot?: string;
  keepTemporary?: boolean;
  /** Checked before each task. The evaluation sets it when the series has been stopped. */
  shouldStop?: () => boolean;
};

const noMemory = { request: async () => { throw new Error("The memory evaluation uses local memory only."); } };
const quiet = () => {};
const errorText = (error: unknown) => redact((error as Error)?.message ?? String(error)).slice(0, 800);
const settingsSummary = (settings: Settings) => ({
  model: settings.model, repairEngine: settings.engineRegistry?.repair ?? null, reviewEngine: settings.engineRegistry?.review ?? null,
  codingConnection: settings.codingConnection ? { mode: settings.codingConnection.mode, provider: settings.codingConnection.provider } : null,
  timeoutSeconds: settings.timeoutSeconds, maxAttempts: settings.maxAttempts,
});

const readDonorMeta = async (ctx: MemoryRunContext, sequenceId: string, repeat: number): Promise<DonorMeta | undefined> =>
  readFile(path.join(donorDirectory(ctx.donorsDirectory, sequenceId, repeat), "meta.json"), "utf8").then(text => JSON.parse(text) as DonorMeta, () => undefined);

export async function runSequenceRun(item: SequenceRunItem, ctx: MemoryRunContext, onRecord: (record: TaskRunRecord) => Promise<void> | void = quiet): Promise<TaskRunRecord[]> {
  const { sequence, arm, repeat } = item;
  const records: TaskRunRecord[] = [];
  const root = await mkdtemp(path.join(ctx.temporaryRoot ?? tmpdir(), "automatecli-memory-"));
  const projectDirectory = path.join(root, "project");
  // Scoring clones hold the hidden checks, so they live in a folder of their own, never beside the agent's repository or stores.
  const scoreRoot = await mkdtemp(path.join(ctx.temporaryRoot ?? tmpdir(), "automatecli-memory-score-"));
  const ownRuns: { taskId: string; runId: string }[] = [];
  const donorSequenceId = arm === "other-memory" ? ctx.donorOf.get(sequence.id) : undefined;
  const donorMeta = donorSequenceId ? await readDonorMeta(ctx, donorSequenceId, repeat) : undefined;
  const ownMeta: DonorMeta = { sequenceId: sequence.id, repeat, steps: [] };
  let chainValid = true, harnessFailure: string | undefined;
  let sharedStore: Store | undefined, sharedProject: Project | undefined;
  try {
    const saved = ctx.settings ?? (await savedState(ctx.appDataDirectory)).settings;
    const settings = memorySettings(saved, ctx.maxAttempts);
    await materializeSequenceRepo(sequence, projectDirectory);

    for (const [index, task] of sequence.tasks.entries()) {
      if (ctx.shouldStop?.()) break;
      const startedMs = Date.now();
      const key = `${sequence.id}__${arm}__${repeat}__${task.id}`;
      const record: TaskRunRecord = {
        schema: 1, id: randomUUID(), key, pilot: ctx.pilot, sequenceId: sequence.id, arm, armNumber: ARM_NUMBER[arm], repeat, taskId: task.id, taskIndex: index, role: task.role, maxAttempts: ctx.maxAttempts,
        startedAt: new Date(startedMs).toISOString(), endedAt: "",
        environment: { model: settings.model, settingsHash: settingsHash(settings), settings: settingsSummary(settings), reviewer: ctx.reviewerName, node: process.version, platform: process.platform, ...ctx.provenance },
        valid: true, leakSuspected: false, leaks: [],
        memory: { donor: null, recalled: null, isolation: null, ownEarlierRunIds: arm === "own-memory" ? ownRuns.map(item => item.runId) : [], conventionRecalled: false },
        change: null, visible: null, functional: null, convention: null, functionalPassed: null, conventionPassed: null,
        timings: { totalMs: 0, changeRunMs: null, scoreMs: null }, artifacts: null, ...(ctx.keepTemporary ? { temporaryDirectory: root } : {}),
      };
      const invalid = (stage: string, reason: string) => { if (record.valid) { record.valid = false; record.invalidStage = stage; record.invalidReason = reason; } };
      const storeDirectory = path.join(root, arm === "own-memory" ? "store" : `store-${task.id}`);
      let workflow: Workflow | undefined, run: Run | undefined, allowedRunIds = new Set<string>();
      try {
        if (harnessFailure) throw new Error(harnessFailure);
        // Arm 2 keeps one store (and one project identity) for the whole sequence run. Arms 1 and 3 start every task from an empty store.
        let store = sharedStore, project = sharedProject;
        if (!store || !project) {
          store = new Store(storeDirectory); await store.load();
          store.data.settings = settings;
          project = await inspectProject(projectDirectory);
          Object.assign(project, { name: sequence.id, autoConfigure: false, setup: [], checks: [{ command: VISIBLE_TEST.command, args: [...VISIBLE_TEST.args] }], smartContext: false, contextPolicy: "public", visibility: "public" });
          store.data.projects = [project]; await store.save();
          if (arm === "own-memory") { sharedStore = store; sharedProject = project; }
        }
        if (arm === "own-memory") allowedRunIds = new Set(ownRuns.map(item => item.runId));
        if (arm === "other-memory") {
          if (!donorSequenceId) throw Object.assign(new Error(`${sequence.id} has no donor sequence with the same number of tasks.`), { stage: "donor" });
          if (index > 0) {
            const step = donorMeta?.steps.find(candidate => candidate.after === index);
            if (!step) throw Object.assign(new Error(`The donor memory of ${donorSequenceId} (repeat ${repeat}) after ${index} task(s) does not exist.`), { stage: "donor" });
            if (!step.complete) throw Object.assign(new Error(`The donor memory of ${donorSequenceId} (repeat ${repeat}) after ${index} task(s) depends on an invalid run.`), { stage: "donor" });
            const copied = await transplantMemory(path.join(donorDirectory(ctx.donorsDirectory, donorSequenceId, repeat), step.file), store.directory, project.id);
            allowedRunIds = new Set(copied.runIds);
            record.memory.donor = { sequenceId: donorSequenceId, repeat, afterTasks: index, documents: copied.documents, testRecords: copied.testRecords, runIds: copied.runIds, complete: true };
          } else record.memory.donor = { sequenceId: donorSequenceId, repeat, afterTasks: 0, documents: 0, testRecords: 0, runIds: [], complete: true };
        }

        workflow = new Workflow(store, noMemory, ctx.engineFor?.(sequence, task, arm), ctx.reviewEngine, undefined,
          { secrets: ctx.secrets ?? new LocalSecretResolver(ctx.appDataDirectory) });
        const changeStarted = Date.now();
        try {
          run = await workflow.create(project, task.task, "change");
          await workflow.activeTasks.get(run.id);
        } catch (error) { invalid("setup", errorText(error)); }
        record.timings.changeRunMs = Date.now() - changeStarted;

        if (run) {
          if (arm === "own-memory") ownRuns.push({ taskId: task.id, runId: run.id });
          const recalled = describeRecall(run, sequence.keywords);
          record.memory.recalled = recalled;
          record.memory.conventionRecalled = recalled.keywordsFound.length > 0;
          const allowedSequences = new Set([arm === "own-memory" ? sequence.id : arm === "other-memory" ? donorSequenceId : undefined]);
          const foreignTexts = ctx.allSequences.filter(other => !allowedSequences.has(other.id)).flatMap(other => other.tasks.map(item => item.task));
          record.memory.isolation = checkIsolation({ arm, recalled, allowedRunIds, foreignTexts });
          const candidateSha = run.candidateSha || run.baseSha;
          const hasPatch = candidateSha !== run.baseSha;
          record.change = {
            runId: run.id, status: run.status, error: run.error ? redact(run.error).slice(0, 1500) : undefined, attempts: run.attempt, baseSha: run.baseSha, candidateSha, hasPatch,
            changedFiles: [...run.changedFiles], reviewedClean: Boolean(run.reviewedSha) && run.reviewedSha === run.candidateSha && !run.findings.length && !run.reviewError,
          };
          const outcome = classify(run);
          if (!outcome.valid) invalid(outcome.stage!, outcome.reason!);
          else {
            const scoreStarted = Date.now();
            try {
              const score = await scoreTask({ projectDirectory, candidateSha, sequence, taskIndex: index, checkoutDirectory: path.join(scoreRoot, `score-${task.id}`), extraScanDirectories: [workflow.artifacts(run), run.worktree, store.directory] });
              record.visible = score.visible; record.functional = score.functional; record.convention = score.convention;
              record.functionalPassed = score.functional.passed; record.conventionPassed = score.convention ? score.convention.passed : null;
              record.leaks = score.leaks; record.leakSuspected = score.leaks.length > 0;
              if (record.leakSuspected) invalid("leak", `A hidden check or the text of a later task was found where the agent could have seen it: ${score.leaks.slice(0, 3).join("; ")}`);
            } catch (error) { invalid("scoring", errorText(error)); }
            record.timings.scoreMs = Date.now() - scoreStarted;
            if (!ctx.keepTemporary) await rm(path.join(scoreRoot, `score-${task.id}`), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
          }
          if (!record.memory.isolation.ok) invalid("memory-isolation", record.memory.isolation.violations.slice(0, 3).join("; "));
          // Arm 2: a run that depends on an invalid earlier run did not get the memory it should have. It stays on record, but it is not analysed.
          if (arm === "own-memory" && !chainValid) invalid("upstream", "An earlier run of this sequence run was invalid, so the memory this run recalled is incomplete.");
        }
      } catch (error) {
        const stage = (error as { stage?: string }).stage;
        invalid(stage ?? "harness", errorText(error));
      } finally {
        if (!record.valid) chainValid = false;
        // Arm 2 leaves a copy of its store after every task. Arm 3 of the sequence that has this one as donor reads these copies.
        if (arm === "own-memory") {
          const step: DonorStep = { after: index + 1, file: `after-${index + 1}.sqlite`, runIds: [], taskIds: ownRuns.map(item => item.taskId), documents: 0, complete: chainValid };
          try {
            const folder = donorDirectory(ctx.donorsDirectory, sequence.id, repeat);
            await mkdir(folder, { recursive: true });
            const copy = snapshotMemory(storeDirectory, path.join(folder, step.file));
            step.runIds = copy.runIds; step.documents = copy.documents;
          } catch { step.complete = false; }
          ownMeta.steps.push(step);
          const folder = donorDirectory(ctx.donorsDirectory, sequence.id, repeat);
          await writeFile(path.join(folder, "meta.json"), JSON.stringify(ownMeta, null, 2)).catch(quiet);
        }
        await workflow?.shutdown().catch(quiet);
        try {
          const target = path.join(ctx.artifactsDirectory, key);
          await mkdir(target, { recursive: true });
          if (workflow && run) await cp(workflow.artifacts(run), path.join(target, "change"), { recursive: true }).catch(quiet);
          if (run) {
            await writeFile(path.join(target, "delivered-memory.txt"), deliveredMemoryText(run.facts)).catch(quiet);
            await writeFile(path.join(target, "recalled-run-memory.txt"), record.memory.recalled?.text ?? "").catch(quiet);
          }
          await cp(path.join(storeDirectory, "state.json"), path.join(target, "change-state.json")).catch(quiet);
          record.artifacts = path.relative(path.dirname(ctx.artifactsDirectory), target).replaceAll("\\", "/");
        } catch { /* The record itself still says what happened. */ }
        record.endedAt = new Date().toISOString();
        record.timings.totalMs = Date.now() - startedMs;
      }
      records.push(record);
      await onRecord(record);
      // The accepted result of this task becomes part of the repository for the next one, whatever the agent produced.
      try { await acceptTask(sequence, index, projectDirectory); }
      catch (error) { harnessFailure = `Could not commit the accepted result of ${task.id}: ${errorText(error)}`; }
    }
  } finally {
    if (!ctx.keepTemporary) for (const folder of [root, scoreRoot]) await rm(folder, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }).catch(() => {});
  }
  return records;
}

