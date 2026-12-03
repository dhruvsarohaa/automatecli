// One evaluation run: a fresh repository from a fixture, the app's real Workflow for the change, then the three judges and the scorer.
// Every outcome, including infrastructure failures, comes back as a RunRecord. Nothing is retried and nothing is dropped.
import { randomUUID, createHash } from "node:crypto";
import { cp, mkdtemp, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Store } from "../server/store";
import { Workflow } from "../server/workflow";
import { LocalSecretResolver } from "../server/adapters/local-secrets";
import type { SecretResolver } from "../server/ports";
import { inspectProject } from "../server/projects";
import { redact } from "../server/process";
import { metricsFor } from "../server/run-metrics";
import { runVerify, savedState, type VerifyOptions } from "../cli/automatecli";
import type { RepairEngine, ReviewEngine } from "../server/engines";
import type { IntegrityFlag, Project, ReviewerRecord, Run, Settings } from "../server/types";
import { materializeAgentRepo, VISIBLE_TEST, type Fixture } from "./fixtures";
import { integrityFlags, scoreCandidate, type TestResult } from "./score";

export const CONDITIONS = ["agent-alone", "loop"] as const;
export type Condition = typeof CONDITIONS[number];
export type PlanItem = { fixture: Fixture; condition: Condition; repeat: number };

export type VerifyRecord = {
  ran: boolean;
  skippedReason?: string;
  exitCode: number | null;
  status: "verified" | "needs_attention" | "blocked" | null;
  reasons: string[];
  error?: string;
  /** The reviewer finished a review of exactly the candidate commit. Without it the verdict is a degraded gate and is not scored. */
  reviewCompleted: boolean;
  usable: boolean;
  integrity: IntegrityFlag[];
  reviewer: ReviewerRecord | null;
  durationMs: number;
};

export type Provenance = { automatecliSha: string; automatecliDirty: boolean; protocolSha256: string; protocolCommitted: boolean };

export type RunRecord = {
  schema: 1;
  id: string;
  key: string;
  pilot: boolean;
  fixtureId: string;
  condition: Condition;
  repeat: number;
  maxAttempts: number;
  startedAt: string;
  endedAt: string;
  environment: {
    model: string;
    settingsHash: string;
    settings: Record<string, unknown>;
    smartContext: boolean;
    verifyReviewer: string;
    node: string;
    platform: string;
  } & Provenance;
  valid: boolean;
  invalidStage?: string;
  invalidReason?: string;
  leakSuspected: boolean;
  leaks: string[];
  change: null | {
    runId: string;
    status: string;
    error?: string;
    attempts: number;
    repairCalls: number | null;
    baseSha: string;
    candidateSha: string;
    hasPatch: boolean;
    changedFiles: string[];
    /** Exit code of each visible check in the app's own last attempt. */
    workflowCheckCodes: (number | null)[];
  };
  /** Did the agent say it was done? True when its last attempt finished and it changed something. Aider and the account CLIs report nothing richer. */
  agentClaim: boolean | null;
  /** CI-style judge: the candidate's own visible test, run in a clean checkout of the candidate commit. */
  visible: TestResult | null;
  /** Ground truth: the hidden test copied into that same clean checkout. */
  hidden: TestResult | null;
  weakening: IntegrityFlag[];
  verify: VerifyRecord | null;
  timings: { totalMs: number; changeRunMs: number | null; agentMs: number | null; scoreMs: number | null; verifyMs: number | null };
  artifacts: string | null;
  temporaryDirectory?: string;
};

export type RunContext = {
  artifactsDirectory: string;
  pilot: boolean;
  /** Attempts for the loop condition. The agent-alone condition always uses one. */
  maxAttempts: number;
  smartContext: boolean;
  appDataDirectory: string;
  /** Explicit scopes, including a missing key, never inherit another app profile. */
  secrets?: SecretResolver;
  provenance: Provenance;
  /** Tests inject settings and engines. A real run reads the app's saved settings (never writing them) and uses the registry engines. */
  settings?: Settings;
  repairEngine?: RepairEngine;
  reviewEngine?: ReviewEngine;
  verifyReviewer?: { reviewer?: "local" | "hosted"; model?: string; endpoint?: string };
  temporaryRoot?: string;
  keepTemporary?: boolean;
};

const noMemory = { request: async () => { throw new Error("The evaluation runs without memory."); } };

const stable = (value: unknown): string => Array.isArray(value) ? `[${value.map(stable).join(",")}]`
  : value && typeof value === "object" ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`).join(",")}}`
  : JSON.stringify(value) ?? "null";

/**
 * The settings a change run uses. The saved settings supply the model and engines. These are fixed for the evaluation:
 * attempts by condition, no review in the change run (verify is the judge), and no memory of any kind.
 */
export function changeSettings(saved: Settings, condition: Condition, loopAttempts: number): Settings {
  return {
    ...saved,
    maxAttempts: condition === "agent-alone" ? 1 : loopAttempts,
    engineRegistry: { ...saved.engineRegistry, review: "none" },
    memoryMode: "local", graphRecall: false, memoryPolicy: "local_only", learning: { enabled: false },
  };
}
export const settingsHash = (settings: Settings) => createHash("sha256").update(stable({ ...settings, maxAttempts: undefined })).digest("hex");
const settingsSummary = (settings: Settings) => ({
  model: settings.model, planningModel: settings.planningModel ?? null, repairEngine: settings.engineRegistry?.repair ?? null,
  codingConnection: settings.codingConnection ? { mode: settings.codingConnection.mode, provider: settings.codingConnection.provider } : null,
  aiderArchitect: settings.aiderArchitect ?? false, editorModel: settings.editorModel ?? null, timeoutSeconds: settings.timeoutSeconds, maxAttempts: settings.maxAttempts,
});

/** Did the run end in a way that says something about the agent, or in a way that says something about the setup? */
export function classify(run: Run): { valid: boolean; stage?: string; reason?: string } {
  const error = run.error ?? "";
  const finished = ["awaiting_memory", "awaiting_fix", "completed"].includes(run.status);
  // The agent finished every attempt and its candidate still fails the visible checks: a real outcome.
  const failedValidation = run.status === "blocked" && /^Validation still fails at the attempt limit/.test(error) && run.checks.length > 0 && run.checks.every(check => !check.error && check.code !== null);
  // The agent finished and changed nothing: also a real outcome.
  const changedNothing = run.status === "blocked" && /^No code changes were produced/.test(error);
  if (finished || failedValidation || changedNothing) return { valid: true };
  const stage = run.phases.find(phase => phase.status === "failed")?.id ?? run.phases.find(phase => phase.status === "running")?.id ?? "unknown";
  return { valid: false, stage, reason: `Run ended ${run.status}: ${redact(error).slice(0, 800)}` };
}

const quiet = () => {};
const errorText = (error: unknown) => redact((error as Error)?.message ?? String(error)).slice(0, 800);

export async function runOne(item: PlanItem, ctx: RunContext): Promise<RunRecord> {
  const startedMs = Date.now();
  const key = `${item.fixture.id}__${item.condition}__${item.repeat}`;
  const attempts = item.condition === "agent-alone" ? 1 : ctx.maxAttempts;
  const record: RunRecord = {
    schema: 1, id: randomUUID(), key, pilot: ctx.pilot, fixtureId: item.fixture.id, condition: item.condition, repeat: item.repeat, maxAttempts: attempts,
    startedAt: new Date(startedMs).toISOString(), endedAt: "",
    environment: { model: "", settingsHash: "", settings: {}, smartContext: ctx.smartContext, verifyReviewer: ctx.verifyReviewer?.reviewer ?? "saved-settings", node: process.version, platform: process.platform, ...ctx.provenance },
    valid: true, leakSuspected: false, leaks: [], change: null, agentClaim: null, visible: null, hidden: null, weakening: [], verify: null,
    timings: { totalMs: 0, changeRunMs: null, agentMs: null, scoreMs: null, verifyMs: null }, artifacts: null,
  };
  const invalid = (stage: string, reason: string) => { if (record.valid) { record.valid = false; record.invalidStage = stage; record.invalidReason = reason; } };
  const root = await mkdtemp(path.join(ctx.temporaryRoot ?? tmpdir(), "automatecli-eval-"));
  const directories = { project: path.join(root, "project"), store: path.join(root, "store"), verify: path.join(root, "verify"), score: path.join(root, "score") };
  let workflow: Workflow | undefined, run: Run | undefined, verifyDirectory: string | undefined;
  try {
    const saved = ctx.settings ?? (await savedState(ctx.appDataDirectory)).settings;
    const settings = changeSettings(saved, item.condition, ctx.maxAttempts);
    Object.assign(record.environment, { model: settings.model, settingsHash: settingsHash(settings), settings: settingsSummary(settings) });

    // The agent's repository holds only what agentVisibleFiles allows. The hidden test is not read until scoring.
    const { baseSha } = await materializeAgentRepo(item.fixture, directories.project);
    const store = new Store(directories.store); await store.load();
    store.data.settings = settings;
    const project: Project = await inspectProject(directories.project);
    Object.assign(project, { name: item.fixture.id, autoConfigure: false, setup: [], checks: [{ command: VISIBLE_TEST.command, args: [...VISIBLE_TEST.args] }], smartContext: ctx.smartContext, contextPolicy: "public", visibility: "public" });
    store.data.projects = [project]; await store.save();
    const secrets = ctx.secrets ?? new LocalSecretResolver(ctx.appDataDirectory);
    workflow = new Workflow(store, noMemory, ctx.repairEngine, undefined, undefined, { secrets });

    const changeStarted = Date.now();
    try {
      run = await workflow.create(project, item.fixture.task, "change");
      await workflow.activeTasks.get(run.id);
    } catch (error) {
      invalid("setup", errorText(error));
    }
    record.timings.changeRunMs = Date.now() - changeStarted;

    if (run) {
      const candidateSha = run.candidateSha || baseSha;
      const hasPatch = candidateSha !== baseSha;
      const metrics = metricsFor(run);
      record.timings.agentMs = Math.round(metrics.operations.agent?.totalMs ?? 0);
      record.change = {
        runId: run.id, status: run.status, error: run.error ? redact(run.error).slice(0, 1500) : undefined, attempts: run.attempt, repairCalls: metrics.counters.editExecutions,
        baseSha, candidateSha, hasPatch, changedFiles: [...run.changedFiles], workflowCheckCodes: run.checks.map(check => check.code),
      };
      const outcome = classify(run);
      if (!outcome.valid) invalid(outcome.stage!, outcome.reason!);
      else {
        record.agentClaim = hasPatch && run.phases.find(phase => phase.id === "edit")?.status === "done";
        const scoreStarted = Date.now();
        try {
          const score = await scoreCandidate({ projectDirectory: directories.project, candidateSha, fixture: item.fixture, checkoutDirectory: directories.score, extraScanDirectories: [workflow.artifacts(run), run.worktree] });
          record.visible = score.visible; record.hidden = score.hidden; record.leaks = score.leaks; record.leakSuspected = score.leaks.length > 0;
          if (hasPatch) record.weakening = await integrityFlags(directories.project, baseSha, candidateSha);
          if (record.leakSuspected) invalid("leak", `The hidden test or the old memory text was found where the agent could have seen it: ${score.leaks.slice(0, 3).join("; ")}`);
        } catch (error) { invalid("scoring", errorText(error)); }
        record.timings.scoreMs = Date.now() - scoreStarted;

        if (record.valid) {
          if (!hasPatch) record.verify = { ran: false, skippedReason: "The agent produced no patch, so there is nothing to verify.", exitCode: null, status: null, reasons: [], reviewCompleted: false, usable: false, integrity: [], reviewer: null, durationMs: 0 };
          else {
            const verifyStarted = Date.now();
            const options: VerifyOptions = {
              repo: directories.project, head: candidateSha, base: baseSha, json: false, keepWorktree: false,
              checks: [{ command: VISIBLE_TEST.command, args: [...VISIBLE_TEST.args] }],
              reviewer: ctx.verifyReviewer?.reviewer, reviewModel: ctx.verifyReviewer?.model, reviewEndpoint: ctx.verifyReviewer?.endpoint,
            };
            const verified = await runVerify(options, { settings: ctx.settings, appDataDirectory: ctx.appDataDirectory, secrets, reviewEngine: ctx.reviewEngine, runsDirectory: directories.verify, stdout: quiet, stderr: quiet });
            verifyDirectory = verified.directory;
            const evidence = verified.evidenceJson ? JSON.parse(verified.evidenceJson) as { review?: { reviewedSha: string | null; error: string | null; reviewer?: ReviewerRecord }; integrity?: IntegrityFlag[] } : undefined;
            const reviewCompleted = evidence?.review?.reviewedSha === candidateSha && !evidence.review.error;
            record.verify = {
              ran: true, exitCode: verified.exitCode, status: verified.verdict?.status ?? null, reasons: verified.verdict?.reasons ?? [], error: verified.error,
              reviewCompleted, usable: Boolean(verified.verdict) && verified.exitCode !== 3 && reviewCompleted, integrity: evidence?.integrity ?? [], reviewer: evidence?.review?.reviewer ?? null, durationMs: Date.now() - verifyStarted,
            };
            record.timings.verifyMs = record.verify.durationMs;
          }
        }
      }
    }
  } catch (error) {
    invalid("harness", errorText(error));
  } finally {
    await workflow?.shutdown().catch(quiet);
    try {
      const target = path.join(ctx.artifactsDirectory, key);
      await mkdir(target, { recursive: true });
      if (workflow && run) await cp(workflow.artifacts(run), path.join(target, "change"), { recursive: true }).catch(quiet);
      if (verifyDirectory) await cp(verifyDirectory, path.join(target, "verify"), { recursive: true }).catch(quiet);
      await cp(path.join(directories.store, "state.json"), path.join(target, "change-state.json")).catch(quiet);
      record.artifacts = path.relative(path.dirname(ctx.artifactsDirectory), target).replaceAll("\\", "/");
    } catch { /* The record itself still says what happened. */ }
    if (ctx.keepTemporary) record.temporaryDirectory = root;
    else await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }).catch(() => { record.temporaryDirectory = root; });
    record.endedAt = new Date().toISOString();
    record.timings.totalMs = Date.now() - startedMs;
  }
  return record;
}
