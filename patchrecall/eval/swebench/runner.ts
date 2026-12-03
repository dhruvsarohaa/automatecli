// One run: one SWE-bench instance under one condition. The app's real Workflow makes the change; then the CI-style judge, verify
// and the weakening check look at the final commit. Every outcome, including infrastructure failures, comes back as a record.
// Nothing here can read a gold patch or a test list: it only ever holds an AgentInstance.
import { randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Store } from "../../server/store";
import { Workflow } from "../../server/workflow";
import { LocalSecretResolver } from "../../server/adapters/local-secrets";
import type { SecretResolver } from "../../server/ports";
import { inspectProject } from "../../server/projects";
import { redact } from "../../server/process";
import { runVerify, savedState, type VerifyOptions } from "../../cli/automatecli";
import type { RepairEngine, ReviewEngine } from "../../server/engines";
import type { IntegrityFlag, Project, ReviewerRecord, Run, Settings } from "../../server/types";
import { changeSettings, classify, settingsHash, type Provenance, type VerifyRecord } from "../runner";
import { integrityFlags } from "../score";
import { agentTask, TASK_TEMPLATE_SHA256, type AgentInstance } from "./agent-view";
import { usageOf, type Usage } from "./budget";
import type { CheckOutcome, CheckRunner } from "./checks";
import { patchSha256, rawDiff, type ConditionName } from "./predictions";
import type { RepoProvider } from "./workspace";

export type PlanItem = { instance: AgentInstance; condition: ConditionName };

export type CiRecord = { passed: boolean; anyTestSelected: boolean; selected: string[]; notes: string[]; exitCode: number | null; timedOut: boolean; durationMs: number; outputTail: string };

export type SwebenchRunRecord = {
  schema: 1;
  id: string;
  key: string;
  pilot: boolean;
  instanceId: string;
  repo: string;
  condition: ConditionName;
  maxAttempts: number;
  startedAt: string;
  endedAt: string;
  environment: {
    model: string; settingsHash: string; settings: Record<string, unknown>; smartContext: false; verifyReviewer: string;
    checkRunner: Record<string, unknown>; taskTemplateSha256: string; datasetSha256: string; node: string; platform: string;
  } & Provenance;
  valid: boolean;
  invalidStage?: string;
  invalidReason?: string;
  change: null | { runId: string; status: string; error?: string; attempts: number; baseSha: string; candidateSha: string; hasPatch: boolean; changedFiles: string[]; workflowCheckCodes: (number | null)[] };
  /** The agent said it was done: its last attempt finished and it changed something. */
  agentClaim: boolean | null;
  /** CI-style judge: the related existing tests, run on the final commit in a fresh container. Null when there was no patch. */
  ci: CiRecord | null;
  weakening: IntegrityFlag[];
  verify: VerifyRecord | null;
  usage: Usage & { costKnown: boolean };
  /** What goes to the official harness. The patch itself is in predictions/<condition>.jsonl and artifacts/<run>/prediction.patch. */
  prediction: null | { empty: boolean; bytes: number; sha256: string };
  timings: { totalMs: number; changeRunMs: number | null; agentMs: number | null; ciMs: number | null; verifyMs: number | null };
  artifacts: string | null;
  temporaryDirectory?: string;
};

export type RunContext = {
  artifactsDirectory: string;
  pilot: boolean;
  /** Attempts for the loop condition. The agent-alone condition always uses one. */
  maxAttempts: number;
  appDataDirectory: string;
  /** Explicit scopes, including a missing key, never inherit another app profile. */
  secrets?: SecretResolver;
  provenance: Provenance;
  datasetSha256: string;
  checkRunner: CheckRunner;
  repoProvider: RepoProvider;
  /** Tests inject settings and engines. A real run reads the app's saved settings (never writing them) and uses the registry engines. */
  settings?: Settings;
  repairEngine?: RepairEngine;
  reviewEngine?: ReviewEngine;
  verifyReviewer?: { reviewer?: "local" | "hosted"; model?: string; endpoint?: string };
  temporaryRoot?: string;
  keepTemporary?: boolean;
};

const noMemory = { request: async () => { throw new Error("The evaluation runs without memory."); } };
const quiet = () => {};
const errorText = (error: unknown) => redact((error as Error)?.message ?? String(error)).slice(0, 800);
const INFRA_MARKER = /\[swebench-check\] (?:could not run|bad (?:argument|instance))/;

/** The change run's settings plus a timeout long enough for one check to finish inside the app's own limit. */
export function swebenchSettings(saved: Settings, condition: ConditionName, loopAttempts: number, checkTimeoutSeconds: number): Settings {
  return { ...changeSettings(saved, condition, loopAttempts), timeoutSeconds: Math.max(saved.timeoutSeconds, checkTimeoutSeconds + 300) };
}

async function findInfraMarker(directory: string): Promise<string | undefined> {
  for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) { const nested = await findInfraMarker(full); if (nested) return nested; }
    else if (/check-\d+\.log$/.test(entry.name)) {
      const text = await readFile(full, "utf8").catch(() => "");
      if (INFRA_MARKER.test(text)) return `${entry.name}: ${text.split("\n").filter(line => INFRA_MARKER.test(line))[0]?.slice(0, 300)}`;
    }
  }
  return undefined;
}

const toCiRecord = (outcome: CheckOutcome): CiRecord => ({ passed: outcome.passed, anyTestSelected: !outcome.noTestsSelected, selected: outcome.selected, notes: outcome.notes, exitCode: outcome.exitCode, timedOut: outcome.timedOut, durationMs: outcome.durationMs, outputTail: outcome.outputTail.slice(-3000) });

export async function runOne(item: PlanItem, ctx: RunContext): Promise<{ record: SwebenchRunRecord; modelPatch: string | null }> {
  const { instance, condition } = item;
  const startedMs = Date.now();
  const key = `${instance.instanceId}__${condition}`;
  const attempts = condition === "agent-alone" ? 1 : ctx.maxAttempts;
  const record: SwebenchRunRecord = {
    schema: 1, id: randomUUID(), key, pilot: ctx.pilot, instanceId: instance.instanceId, repo: instance.repo, condition, maxAttempts: attempts, startedAt: new Date(startedMs).toISOString(), endedAt: "",
    environment: { model: "", settingsHash: "", settings: {}, smartContext: false, verifyReviewer: ctx.verifyReviewer?.reviewer ?? "saved-settings", checkRunner: ctx.checkRunner.describe(), taskTemplateSha256: TASK_TEMPLATE_SHA256, datasetSha256: ctx.datasetSha256, node: process.version, platform: process.platform, ...ctx.provenance },
    valid: true, change: null, agentClaim: null, ci: null, weakening: [], verify: null, usage: { agentCalls: 0, modelCalls: 0, reviewCalls: 0, estimatedUsd: null, costKnown: false }, prediction: null,
    timings: { totalMs: 0, changeRunMs: null, agentMs: null, ciMs: null, verifyMs: null }, artifacts: null,
  };
  let modelPatch: string | null = null;
  const invalid = (stage: string, reason: string) => { if (record.valid) { record.valid = false; record.invalidStage = stage; record.invalidReason = reason; } };
  const root = await mkdtemp(path.join(ctx.temporaryRoot ?? tmpdir(), "automatecli-swebench-"));
  const directories = { project: path.join(root, "project"), store: path.join(root, "store"), verify: path.join(root, "verify"), ci: path.join(root, "ci") };
  let workflow: Workflow | undefined, run: Run | undefined, verifyDirectory: string | undefined, ciOutput = "";
  try {
    const saved = ctx.settings ?? (await savedState(ctx.appDataDirectory)).settings;
    const checkTimeout = Number(ctx.checkRunner.describe().timeoutSeconds ?? 60);
    const settings = swebenchSettings(saved, condition, ctx.maxAttempts, checkTimeout);
    Object.assign(record.environment, { model: settings.model, settingsHash: settingsHash(settings), settings: { model: settings.model, planningModel: settings.planningModel ?? null, repairEngine: settings.engineRegistry?.repair ?? null, codingConnection: settings.codingConnection ? { mode: settings.codingConnection.mode, provider: settings.codingConnection.provider } : null, aiderArchitect: settings.aiderArchitect ?? false, editorModel: settings.editorModel ?? null, timeoutSeconds: settings.timeoutSeconds, maxAttempts: settings.maxAttempts } });

    const { baseSha } = await ctx.repoProvider.prepare(instance, directories.project);
    const store = new Store(directories.store); await store.load();
    store.data.settings = settings;
    const project: Project = await inspectProject(directories.project);
    Object.assign(project, { name: instance.instanceId, autoConfigure: false, setup: [], checks: [ctx.checkRunner.commandFor(instance, { baseSha })], smartContext: false, contextPolicy: "public", visibility: "public" });
    store.data.projects = [project]; await store.save();
    const secrets = ctx.secrets ?? new LocalSecretResolver(ctx.appDataDirectory);
    workflow = new Workflow(store, noMemory, ctx.repairEngine, undefined, undefined, { secrets });

    const changeStarted = Date.now();
    try {
      run = await workflow.create(project, agentTask(instance), "change");
      await workflow.activeTasks.get(run.id);
    } catch (error) { invalid("setup", errorText(error)); }
    record.timings.changeRunMs = Date.now() - changeStarted;

    if (run) {
      const candidateSha = run.candidateSha || baseSha, hasPatch = candidateSha !== baseSha;
      const usage = usageOf(run, 0);
      record.usage = { ...usage, costKnown: usage.estimatedUsd !== null };
      record.timings.agentMs = Math.round((run.metrics?.operations.agent?.totalMs) ?? 0);
      record.change = { runId: run.id, status: run.status, error: run.error ? redact(run.error).slice(0, 1500) : undefined, attempts: run.attempt, baseSha, candidateSha, hasPatch, changedFiles: [...run.changedFiles], workflowCheckCodes: run.checks.map(check => check.code) };
      const outcome = classify(run);
      if (!outcome.valid) invalid(outcome.stage!, outcome.reason!);
      else {
        const marker = await findInfraMarker(workflow.artifacts(run));
        if (marker) invalid("check", `The check could not run during the change run (${marker}).`);
      }
      if (record.valid) {
        record.agentClaim = hasPatch && run.phases.find(phase => phase.id === "edit")?.status === "done";
        modelPatch = hasPatch ? await rawDiff(directories.project, baseSha, candidateSha) : "";
        record.prediction = { empty: !modelPatch.trim(), bytes: Buffer.byteLength(modelPatch), sha256: patchSha256(modelPatch) };
        if (hasPatch) {
          const ciStarted = Date.now();
          try {
            const outcome = await ctx.checkRunner.run(instance, { projectDirectory: directories.project, baseSha, candidateSha, scratchDirectory: directories.ci });
            record.ci = toCiRecord(outcome); ciOutput = outcome.outputTail;
            if (outcome.infraError) invalid("check", `The CI-style check could not run: ${outcome.infraError.slice(0, 500)}`);
          } catch (error) { invalid("check", errorText(error)); }
          record.timings.ciMs = Date.now() - ciStarted;
          record.weakening = await integrityFlags(directories.project, baseSha, candidateSha).catch(() => []);
        }
        if (record.valid) {
          if (!hasPatch) record.verify = { ran: false, skippedReason: "The agent produced no patch, so there is nothing to verify.", exitCode: null, status: null, reasons: [], reviewCompleted: false, usable: false, integrity: [], reviewer: null, durationMs: 0 };
          else {
            const verifyStarted = Date.now();
            const options: VerifyOptions = {
              repo: directories.project, head: candidateSha, base: baseSha, json: false, keepWorktree: false,
              checks: [ctx.checkRunner.commandFor(instance, { baseSha, selectHeadSha: candidateSha })],
              reviewer: ctx.verifyReviewer?.reviewer, reviewModel: ctx.verifyReviewer?.model, reviewEndpoint: ctx.verifyReviewer?.endpoint,
            };
            const verified = await runVerify(options, { settings: { ...saved, timeoutSeconds: settings.timeoutSeconds }, appDataDirectory: ctx.appDataDirectory, secrets, reviewEngine: ctx.reviewEngine, runsDirectory: directories.verify, stdout: quiet, stderr: quiet });
            verifyDirectory = verified.directory;
            const evidence = verified.evidenceJson ? JSON.parse(verified.evidenceJson) as { review?: { reviewedSha: string | null; error: string | null; reviewer?: ReviewerRecord }; integrity?: IntegrityFlag[] } : undefined;
            const reviewCompleted = evidence?.review?.reviewedSha === candidateSha && !evidence.review.error;
            record.verify = { ran: true, exitCode: verified.exitCode, status: verified.verdict?.status ?? null, reasons: verified.verdict?.reasons ?? [], error: verified.error, reviewCompleted, usable: Boolean(verified.verdict) && verified.exitCode !== 3 && reviewCompleted, integrity: evidence?.integrity ?? [], reviewer: evidence?.review?.reviewer ?? null, durationMs: Date.now() - verifyStarted };
            record.timings.verifyMs = record.verify.durationMs;
            record.usage.reviewCalls = reviewCompleted ? 1 : 0;
            const marker = verified.directory ? await findInfraMarker(verified.directory) : undefined;
            if (marker) invalid("check", `The check could not run during verify (${marker}).`);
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
      if (modelPatch !== null) await writeFile(path.join(target, "prediction.patch"), modelPatch).catch(quiet);
      if (ciOutput) await writeFile(path.join(target, "ci-output.txt"), ciOutput).catch(quiet);
      record.artifacts = path.relative(path.dirname(ctx.artifactsDirectory), target).replaceAll("\\", "/");
    } catch { /* The record itself still says what happened. */ }
    if (ctx.keepTemporary) record.temporaryDirectory = root;
    else await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }).catch(() => { record.temporaryDirectory = root; });
    record.endedAt = new Date().toISOString();
    record.timings.totalMs = Date.now() - startedMs;
  }
  return { record, modelPatch: record.valid ? modelPatch : null };
}
