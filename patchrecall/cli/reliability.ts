// `npm run reliability`: runs the full chain (coding, review, memory) many times on a small built-in fixture repository, using the saved
// settings, and reports how often a run finished without an infrastructure error. It measures the plumbing, not the model:
// a candidate that fails its checks, or a review that finds a defect, is a real outcome and not an infrastructure error.
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { Store, getDataRoot, root as appRoot } from "../server/store";
import { Workflow } from "../server/workflow";
import { inspectProject } from "../server/projects";
import { loadCredentials } from "../server/credentials";
import { LocalSecretResolver } from "../server/adapters/local-secrets";
import type { SecretResolver } from "../server/ports";
import { git, redact } from "../server/process";
import { effectiveCodingConnection } from "../server/context-policy";
import { describeReviewer } from "../server/reviewer-route";
import { candidateVerified } from "../server/verification";
import { classifyFailure, FAILURE_CLASSES, type FailureClass } from "../server/failure-classifier";
import { rate, type Rate } from "../eval/summary";
import { savedState } from "./automatecli";
import type { RepairEngine, ReviewEngine } from "../server/engines";
import type { MemoryEngine } from "../server/memory";
import type { TextGenerator } from "../server/text-model";
import type { Project, Run, Settings } from "../server/types";

export const TARGET_RATE = 0.95;
export const DEFAULT_RUNS = 30;
export class UsageError extends Error {}

/** The fixture: one defect, one check, one task. Small enough that a competent model fixes it, so a failure is about the plumbing. */
export const FIXTURE = {
  task: "sum(2, 3) must return 5 but returns -1. Fix the bug in sum.mjs. Do not change check.mjs.",
  files: {
    "package.json": JSON.stringify({ name: "reliability-fixture", version: "1.0.0", type: "module", scripts: { test: "node check.mjs" } }, null, 2) + "\n",
    "sum.mjs": "export function sum(a, b) {\n  return a - b;\n}\n",
    "check.mjs": "import { sum } from './sum.mjs';\nif (sum(2, 3) !== 5 || sum(-1, 1) !== 0) {\n  console.error('sum must add its arguments');\n  process.exit(1);\n}\nconsole.log('ok');\n",
  } as Record<string, string>,
  check: { command: process.execPath, args: ["check.mjs"] },
};

export type RetryCounts = { total: number; byCause: Record<string, number> };
export type ReliabilityRecord = {
  schema: 1;
  id: string;
  index: number;
  planned: number;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  /** The headline: the chain ran from coding through review and memory with no infrastructure error. */
  finishedWithoutInfraError: boolean;
  /** What the run ended as, for a run that finished: verified, review_findings, validation_failed, no_change. */
  outcome: string;
  runStatus: string;
  failure: null | { class: FailureClass; phase: string; message: string };
  retries: RetryCounts;
  lastEvents: string[];
  environment: { model: string; repairEngine: string; reviewEngine: string; reviewModel: string | null; reviewHost: string | null; memoryMode: string; memoryPolicy: string; settingsHash: string; node: string; platform: string };
};

export type ReliabilityDeps = {
  settings?: Settings;
  appDataDirectory?: string;
  /** Tests inject stand-ins. A real run uses the registry engines named in the saved settings. */
  repairEngine?: RepairEngine;
  reviewEngine?: ReviewEngine;
  memory?: MemoryEngine;
  textGenerator?: TextGenerator;
  /** An explicit execution context overrides the selected app profile's local resolver. */
  secrets?: SecretResolver;
  temporaryRoot?: string;
  log?: (line: string) => void;
};

export async function createFixtureRepository(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true });
  for (const [file, text] of Object.entries(FIXTURE.files)) await writeFile(path.join(directory, file), text);
  await git(directory, ["init", "-b", "main"]);
  await git(directory, ["add", "."]);
  await git(directory, ["-c", "user.name=AutomateCLI Reliability", "-c", "user.email=reliability@localhost", "commit", "-m", "Fixture: sum subtracts"]);
}

const stable = (value: unknown): string => Array.isArray(value) ? `[${value.map(stable).join(",")}]` : value && typeof value === "object" ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`).join(",")}}` : JSON.stringify(value) ?? "null";

function environmentOf(settings: Settings): ReliabilityRecord["environment"] {
  const review = settings.engineRegistry?.review || "greptile";
  const described = describeReviewer(review, settings);
  return { model: settings.model, repairEngine: settings.engineRegistry?.repair || "aider", reviewEngine: review, reviewModel: described.model, reviewHost: described.endpointHost, memoryMode: settings.memoryMode ?? "local", memoryPolicy: settings.memoryPolicy ?? "required", settingsHash: createHash("sha256").update(stable(settings)).digest("hex").slice(0, 16), node: process.version, platform: process.platform };
}

/**
 * Did the chain run to the end? A candidate that cannot pass its checks, or a review with findings, is the model's result.
 * A crash, a provider error, a timeout, a review that could not complete, or a failed memory write is the infrastructure's.
 */
export function judgeRun(run: Run, extra: { timedOut?: boolean; finishError?: string } = {}): { infra: boolean; outcome: string; failure: ReliabilityRecord["failure"] } {
  const fail = (phase: string, message: string, forced?: FailureClass) => ({ infra: true, outcome: "infra_error", failure: { class: forced ?? classifyFailure({ error: message, phase }), phase, message: redact(message).slice(0, 600) } });
  const phaseOf = () => run.phases.find(item => item.status === "failed")?.id ?? run.phases.find(item => item.status === "running")?.id ?? "unknown";
  if (extra.timedOut) return fail(phaseOf(), `The run did not settle within the time limit (timed out) in the ${phaseOf()} phase.`, "timeout");
  if (extra.finishError) return fail("remember", extra.finishError);
  const error = run.error ?? "";
  if (run.status === "blocked" || run.status === "failed") {
    if (/^Validation still fails at the attempt limit/.test(error) && run.checks.length && run.checks.every(check => !check.error && check.code !== null)) return { infra: false, outcome: "validation_failed", failure: null };
    if (/^No code changes were produced/.test(error)) return { infra: false, outcome: "no_change", failure: null };
    return fail(phaseOf(), error || `The run ended ${run.status} without a message.`);
  }
  if (run.status === "cancelled") return fail(phaseOf(), error || "The run was cancelled.");
  if (!["awaiting_memory", "awaiting_fix", "completed"].includes(run.status)) return fail(phaseOf(), `The run ended ${run.status}.`, "unknown");
  // A review that could not complete is not a clean result even when the run was allowed to continue without it.
  if (run.reviewError) return fail("review", run.reviewError);
  if (run.status === "completed" && !run.diff && run.implementationPhases?.every(item => item.status === "no-change-needed")) return { infra: false, outcome: "no_change", failure: null };
  return { infra: false, outcome: candidateVerified(run) ? "verified" : run.findings.length ? "review_findings" : "other", failure: null };
}

function retryCounts(run: Run): RetryCounts {
  const counters = run.metrics?.counters;
  return { total: counters?.retries ?? 0, byCause: { ...(counters?.retriesByCause ?? {}) } as Record<string, number> };
}

export type RunContext = { index: number; planned: number; settings: Settings; runTimeoutMs: number; deps: ReliabilityDeps };

/** One full chain on a fresh fixture repository. Always returns a record; nothing is retried here. */
export async function runOnce(context: RunContext): Promise<ReliabilityRecord> {
  const { settings, deps } = context;
  const started = Date.now();
  const record: ReliabilityRecord = {
    schema: 1, id: randomUUID(), index: context.index, planned: context.planned, startedAt: new Date(started).toISOString(), endedAt: "", durationMs: 0,
    finishedWithoutInfraError: false, outcome: "infra_error", runStatus: "unknown", failure: null, retries: { total: 0, byCause: {} }, lastEvents: [], environment: environmentOf(settings),
  };
  const root = await mkdtemp(path.join(deps.temporaryRoot ?? tmpdir(), "automatecli-reliability-"));
  let workflow: Workflow | undefined, run: Run | undefined, store: Store | undefined, timedOut = false, finishError: string | undefined;
  let timer: NodeJS.Timeout | undefined;
  try {
    const repository = path.join(root, "project");
    await createFixtureRepository(repository);
    store = new Store(path.join(root, "store")); await store.load();
    store.data.settings = settings;
    const project: Project = await inspectProject(repository);
    Object.assign(project, { name: "reliability-fixture", autoConfigure: false, setup: [], checks: [{ ...FIXTURE.check, args: [...FIXTURE.check.args] }], smartContext: false, contextPolicy: "public", visibility: "public" });
    store.data.projects = [project]; await store.save();
    workflow = new Workflow(store, deps.memory, deps.repairEngine, deps.reviewEngine, deps.textGenerator,
      { secrets: deps.secrets ?? new LocalSecretResolver(path.resolve(deps.appDataDirectory ?? getDataRoot())) });
    const deadline = started + context.runTimeoutMs;
    const settle = async (task: Promise<void> | undefined) => {
      if (!task) return;
      await Promise.race([task, new Promise<void>(resolve => { timer = setTimeout(() => { timedOut = true; resolve(); }, Math.max(0, deadline - Date.now())); })]);
      clearTimeout(timer);
    };
    run = await workflow.create(project, FIXTURE.task, "change");
    await settle(workflow.activeTasks.get(run.id));
    if (!timedOut && ["awaiting_memory", "awaiting_fix"].includes(run.status)) {
      // The last step of the chain: finish the run, which saves the outcome to memory.
      try { await workflow.action(run, "finish"); await settle(workflow.activeTasks.get(run.id)); }
      catch (error) { finishError = (error as Error).message; }
      if (!finishError && !timedOut && run.status !== "completed") finishError = run.error || `Finishing the run left it ${run.status}.`;
    }
    if (timedOut) { await workflow.action(run, "cancel").catch(() => {}); await Promise.race([workflow.activeTasks.get(run.id), new Promise(resolve => setTimeout(resolve, 10_000))]).catch(() => {}); }
    const judged = judgeRun(run, { timedOut, finishError });
    Object.assign(record, { finishedWithoutInfraError: !judged.infra, outcome: judged.outcome, failure: judged.failure, runStatus: run.status, retries: retryCounts(run), lastEvents: run.events.slice(-6).map(event => `${event.phase}: ${event.message.replace(/\s+/g, " ").slice(0, 240)}`) });
  } catch (error) {
    const message = redact((error as Error).message);
    Object.assign(record, { finishedWithoutInfraError: false, outcome: "infra_error", runStatus: run?.status ?? "not_started", failure: { class: classifyFailure({ error: message }), phase: "setup", message: message.slice(0, 600) }, retries: run ? retryCounts(run) : record.retries });
  } finally {
    clearTimeout(timer);
    await workflow?.shutdown().catch(() => {});
    await store?.close().catch(error => { record.finishedWithoutInfraError = false; record.outcome = "infra_error"; record.failure = { class: "unknown", phase: "shutdown", message: redact((error as Error).message).slice(0, 600) }; });
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }).catch(() => {});
    record.endedAt = new Date().toISOString(); record.durationMs = Date.now() - started;
  }
  return record;
}

export type RunOptions = {
  runs: number; outDirectory: string; allowAccountCli: boolean; localMemory: boolean; runTimeoutMs: number;
  /** Stop after this many infrastructure errors in a row, so a provider outage does not burn the whole budget. 0 never stops early. */
  stopAfter: number;
};

/** Applies the options that change what a run does to the saved settings. Nothing is written back. */
export function reliabilitySettings(saved: Settings, options: Pick<RunOptions, "localMemory">): Settings {
  const settings: Settings = { ...saved, learning: { enabled: false } };
  if (options.localMemory) Object.assign(settings, { memoryMode: "local", graphRecall: false, memoryPolicy: "local_only" });
  return settings;
}

export async function runReliability(options: RunOptions, deps: ReliabilityDeps = {}): Promise<{ records: ReliabilityRecord[]; directory: string; stoppedEarly: boolean }> {
  const appData = path.resolve(deps.appDataDirectory ?? getDataRoot());
  const saved = deps.settings ?? (await savedState(appData)).settings;
  if (!deps.settings) await loadCredentials(appData);
  const settings = reliabilitySettings(saved, options);
  const connection = effectiveCodingConnection(settings);
  if (connection?.mode === "account" && !options.allowAccountCli) throw new UsageError("Refusing to run: the saved settings use an account CLI as the coding agent. It runs on your own subscription, has shell access, and thirty runs would use a real share of your limits. Pass --allow-account-cli to accept that.");
  await mkdir(options.outDirectory, { recursive: true });
  const file = path.join(options.outDirectory, "runs.jsonl");
  const records: ReliabilityRecord[] = [];
  let consecutive = 0, stoppedEarly = false;
  for (let index = 1; index <= options.runs; index++) {
    const record = await runOnce({ index, planned: options.runs, settings, runTimeoutMs: options.runTimeoutMs, deps });
    records.push(record);
    await appendFile(file, JSON.stringify(record) + "\n");
    deps.log?.(`run ${index}/${options.runs}: ${record.finishedWithoutInfraError ? `finished (${record.outcome})` : `infrastructure error (${record.failure?.class ?? "unknown"}, ${record.failure?.phase ?? "?"})`} in ${(record.durationMs / 1000).toFixed(1)} s${record.retries.total ? `, ${record.retries.total} retr${record.retries.total === 1 ? "y" : "ies"}` : ""}`);
    consecutive = record.finishedWithoutInfraError ? 0 : consecutive + 1;
    if (options.stopAfter && consecutive >= options.stopAfter && index < options.runs) { stoppedEarly = true; deps.log?.(`Stopping after ${consecutive} infrastructure errors in a row. ${options.runs - index} planned run(s) were not made.`); break; }
  }
  return { records, directory: options.outDirectory, stoppedEarly };
}

// ---------------------------------------------------------------- report

export type ReliabilityReport = {
  generatedAt: string;
  target: number;
  planned: number;
  runs: number;
  finished: number;
  rate: Rate;
  meetsTarget: boolean;
  /** The target holds even at the low end of the 95% interval. With 30 runs it only can when none failed. */
  meetsTargetConfidently: boolean;
  failures: Record<FailureClass, number>;
  failuresByPhase: Record<string, number>;
  outcomes: Record<string, number>;
  retries: { total: number; runsWithRetries: number; recoveredRuns: number; byCause: Record<string, number> };
  durationMs: { p50: number | null; p95: number | null };
  environment: ReliabilityRecord["environment"] | null;
  mixedSettings: boolean;
  firstStartedAt: string | null;
  lastEndedAt: string | null;
  stoppedEarly: boolean;
};

const percentile = (values: number[], p: number) => { const sorted = [...values].sort((a, b) => a - b); return sorted.length ? sorted[Math.ceil(sorted.length * p) - 1] : null; };

export function buildReport(records: ReliabilityRecord[], now = new Date()): ReliabilityReport {
  const finished = records.filter(record => record.finishedWithoutInfraError);
  const failures = Object.fromEntries(FAILURE_CLASSES.map(name => [name, 0])) as Record<FailureClass, number>;
  const failuresByPhase: Record<string, number> = {}, outcomes: Record<string, number> = {}, byCause: Record<string, number> = {};
  for (const record of records) {
    if (record.failure) { failures[record.failure.class]++; failuresByPhase[record.failure.phase] = (failuresByPhase[record.failure.phase] ?? 0) + 1; }
    if (record.finishedWithoutInfraError) outcomes[record.outcome] = (outcomes[record.outcome] ?? 0) + 1;
    for (const [cause, count] of Object.entries(record.retries.byCause)) byCause[cause] = (byCause[cause] ?? 0) + count;
  }
  const measured = rate(finished.length, records.length);
  const planned = records.reduce((largest, record) => Math.max(largest, record.planned), records.length);
  const hashes = new Set(records.map(record => record.environment.settingsHash));
  return {
    generatedAt: now.toISOString(), target: TARGET_RATE, planned, runs: records.length, finished: finished.length, rate: measured,
    meetsTarget: measured.rate !== null && measured.rate >= TARGET_RATE, meetsTargetConfidently: measured.low !== null && measured.low >= TARGET_RATE,
    failures, failuresByPhase, outcomes,
    retries: { total: records.reduce((sum, record) => sum + record.retries.total, 0), runsWithRetries: records.filter(record => record.retries.total > 0).length, recoveredRuns: records.filter(record => record.retries.total > 0 && record.finishedWithoutInfraError).length, byCause },
    durationMs: { p50: percentile(records.map(record => record.durationMs), .5), p95: percentile(records.map(record => record.durationMs), .95) },
    environment: records[0]?.environment ?? null, mixedSettings: hashes.size > 1,
    firstStartedAt: records[0]?.startedAt ?? null, lastEndedAt: records.at(-1)?.endedAt ?? null,
    stoppedEarly: records.length < planned,
  };
}

const pct = (value: number | null, digits = 1) => value === null ? "n/a" : `${(value * 100).toFixed(digits)}%`;
const seconds = (ms: number | null) => ms === null ? "n/a" : `${(ms / 1000).toFixed(1)} s`;
const table = (rows: string[][]) => rows.map((row, index) => `| ${row.join(" | ")} |${index === 0 ? `\n| ${row.map(() => "---").join(" | ")} |` : ""}`).join("\n");

/** The report body, written to report.md and, under a heading, into ENGINE_STATUS.md. */
export function reportBody(report: ReliabilityReport): string {
  if (!report.runs) return "No runs were recorded.\n";
  const env = report.environment!;
  const verdict = report.meetsTarget
    ? report.meetsTargetConfidently ? `Target met: ${pct(report.rate.rate)} finished, and the whole 95% interval is at or above ${pct(report.target, 0)}.`
      : `Target met on the measured rate (${pct(report.rate.rate)}), but the 95% interval reaches down to ${pct(report.rate.low)}, so a sample of ${report.runs} run${report.runs === 1 ? "" : "s"} cannot show it holds.`
    : `Target not met: ${pct(report.rate.rate)} finished against a target of ${pct(report.target, 0)}.`;
  const lines = [
    verdict, "",
    table([
      ["Measure", "Result"],
      ["Runs", report.stoppedEarly ? `${report.runs} of ${report.planned} planned (stopped early)` : String(report.runs)],
      ["Finished without an infrastructure error", `${report.finished} of ${report.runs} (${pct(report.rate.rate)})`],
      ["95% interval (Wilson)", `${pct(report.rate.low)} to ${pct(report.rate.high)}`],
      ["Target", `${pct(report.target, 0)}`],
      ["Median and 95th percentile run time", `${seconds(report.durationMs.p50)} and ${seconds(report.durationMs.p95)}`],
    ]), "",
    `Settings: coding model ${env.model || "none"} through ${env.repairEngine}; reviewer ${env.reviewEngine}${env.reviewModel ? ` (${env.reviewModel}${env.reviewHost ? ` at ${env.reviewHost}` : ""})` : ""}; memory ${env.memoryMode}, policy ${env.memoryPolicy}. ${report.mixedSettings ? "The records come from more than one settings profile." : ""}`.trim(), "",
    "A finished run went from coding through review to the memory write with no crash, provider error, timeout or incomplete review. A candidate that failed its checks, or a review that found a defect, still counts as finished: those are the model's results, listed below.", "",
    "### Infrastructure failures", "",
  ];
  const failed = report.runs - report.finished;
  if (!failed) lines.push("None.");
  else {
    lines.push(table([["Class", "Runs", "Share of failures"], ...FAILURE_CLASSES.filter(name => report.failures[name]).map(name => [name, String(report.failures[name]), pct(report.failures[name] / failed, 0)])]), "");
    lines.push(`By phase: ${Object.entries(report.failuresByPhase).map(([phase, count]) => `${phase} ${count}`).join(", ")}.`);
  }
  lines.push("", "### Retries", "");
  lines.push(report.retries.total ? `${report.retries.total} model request retr${report.retries.total === 1 ? "y" : "ies"} in ${report.retries.runsWithRetries} run${report.retries.runsWithRetries === 1 ? "" : "s"}; ${report.retries.recoveredRuns} of those finished. By cause: ${Object.entries(report.retries.byCause).map(([cause, count]) => `${cause} ${count}`).join(", ")}.` : "No model request needed a retry.");
  lines.push("", "### Results of the runs that finished", "");
  lines.push(Object.keys(report.outcomes).length ? Object.entries(report.outcomes).map(([name, count]) => `${name.replace(/_/g, " ")} ${count}`).join(", ") + "." : "None finished.");
  lines.push("", `Recorded ${report.firstStartedAt?.slice(0, 10)}${report.lastEndedAt && report.lastEndedAt.slice(0, 10) !== report.firstStartedAt?.slice(0, 10) ? ` to ${report.lastEndedAt.slice(0, 10)}` : ""}. Aider and account CLI edit processes are never retried; model requests are retried up to three attempts.`, "");
  return lines.join("\n");
}

export function reportMarkdown(report: ReliabilityReport): string {
  return `## Reliability report\n\n${reportBody(report)}`;
}

export async function readRecords(file: string): Promise<{ records: ReliabilityRecord[]; skipped: number }> {
  const records: ReliabilityRecord[] = []; let skipped = 0;
  for (const line of (await readFile(file, "utf8")).split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const value = JSON.parse(line) as ReliabilityRecord;
      if (value?.schema === 1 && typeof value.finishedWithoutInfraError === "boolean" && value.environment && value.retries) records.push(value); else skipped++;
    } catch { skipped++; }
  }
  return { records, skipped };
}

// ---------------------------------------------------------------- ENGINE_STATUS.md

export const STATUS_START = "<!-- reliability:start -->", STATUS_END = "<!-- reliability:end -->";
export const PLACEHOLDER_SECTION = `## Reliability

${STATUS_START}
The full chain (coding, review, memory) has not been run through \`npm run reliability\` yet, so no reliability figure is claimed. The target is 95% of runs finishing without an infrastructure error. Run it with your own saved settings and it rewrites this section:

\`\`\`text
npm run reliability -- --dry-run
npm run reliability -- --update-status
\`\`\`
${STATUS_END}
`;

export function statusSection(report: ReliabilityReport): string {
  return `## Reliability\n\n${STATUS_START}\n${reportBody(report).trimEnd()}\n${STATUS_END}\n`;
}

/** Replaces the Reliability section (between its markers, else from its heading to the next top-level heading) or appends one. */
export function rewriteEngineStatus(text: string, report: ReliabilityReport): string {
  // Keep the file's own line endings, so a CRLF checkout does not end up with mixed ones.
  const section = statusSection(report).replace(/\r?\n/g, text.includes("\r\n") ? "\r\n" : "\n");
  const start = text.indexOf(STATUS_START), end = text.indexOf(STATUS_END);
  if (start >= 0 && end > start) {
    const headingAt = text.lastIndexOf("## Reliability", start);
    const from = headingAt >= 0 && text.slice(headingAt, start).split("\n").length <= 3 ? headingAt : start;
    return text.slice(0, from) + section + text.slice(end + STATUS_END.length).replace(/^\r?\n/, "");
  }
  const heading = /^## Reliability\s*$/m.exec(text);
  if (heading) {
    const rest = text.slice(heading.index + heading[0].length);
    const next = /^## /m.exec(rest);
    return text.slice(0, heading.index) + section + (next ? "\n" + rest.slice(next.index) : "");
  }
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  return text.replace(/\s*$/, eol + eol) + section;
}

export async function updateEngineStatus(file: string, report: ReliabilityReport): Promise<void> {
  await writeFile(file, rewriteEngineStatus(await readFile(file, "utf8"), report));
}

// ---------------------------------------------------------------- CLI

export const USAGE = `Usage: npm run reliability -- [options]

Runs the full chain (coding, review, memory) on a small built-in fixture repository, again and again, with the saved settings, and
reports the share of runs that finished without an infrastructure error against the 95% target. It uses your model and review
provider for real. Start with --dry-run.

  --runs <n>               Number of runs. Default ${DEFAULT_RUNS}, at most 200.
  --dry-run                Print the plan and exit. Runs nothing and writes nothing.
  --settings <dir>         App data directory to read settings and credentials from (read-only). Default: the app's own.
  --out <dir>              Where to write runs.jsonl, report.md and report.json. Default: <app data>/reliability/<timestamp>.
  --local-memory           Keep memory local for these runs even when the saved settings sync to a graph.
  --run-timeout <seconds>  Give up on one run after this long. Default 900.
  --stop-after <n>         Stop after n infrastructure errors in a row. Default 5; 0 never stops early.
  --allow-account-cli      Allow an account CLI as the coding agent. Refused by default: it uses your subscription.
  --report-only <runs.jsonl>  Write report.md and report.json from an existing records file. Runs nothing.
  --update-status [file]   Also rewrite the Reliability section of ENGINE_STATUS.md (or the file given) from the report.

Exit codes: 0 target met (or dry run, or report only with the target met), 1 target not met, 2 refused or usage error, 3 unexpected error.`;

export type CliOptions = RunOptions & { dryRun: boolean; settings?: string; reportOnly?: string; updateStatus?: string | true };

const whole = (flag: string, value: string, min: number, max: number) => {
  if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max) throw new UsageError(`${flag} needs a whole number from ${min} to ${max}.`);
  return Number(value);
};

export function parseArguments(argv: string[]): CliOptions | "help" {
  const options: CliOptions = { runs: DEFAULT_RUNS, outDirectory: "", dryRun: false, allowAccountCli: false, localMemory: false, runTimeoutMs: 900_000, stopAfter: 5 };
  const seen = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const equals = argv[i].startsWith("--") ? argv[i].indexOf("=") : -1;
    const flag = equals > 0 ? argv[i].slice(0, equals) : argv[i];
    if (flag === "--help" || flag === "-h") return "help";
    if (!["--runs", "--dry-run", "--settings", "--out", "--local-memory", "--run-timeout", "--stop-after", "--allow-account-cli", "--report-only", "--update-status"].includes(flag)) throw new UsageError(`Unknown option "${argv[i]}".`);
    if (seen.has(flag)) throw new UsageError(`${flag} was given more than once.`);
    seen.add(flag);
    if (flag === "--dry-run") { options.dryRun = true; continue; }
    if (flag === "--local-memory") { options.localMemory = true; continue; }
    if (flag === "--allow-account-cli") { options.allowAccountCli = true; continue; }
    if (flag === "--update-status") {
      const next = equals > 0 ? argv[i].slice(equals + 1) : argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) { options.updateStatus = next; if (equals < 0) i++; } else options.updateStatus = true;
      continue;
    }
    const value = equals > 0 ? argv[i].slice(equals + 1) : argv[++i];
    if (value === undefined || value === "") throw new UsageError(`${flag} needs a value.`);
    if (flag === "--runs") options.runs = whole(flag, value, 1, 200);
    else if (flag === "--run-timeout") options.runTimeoutMs = whole(flag, value, 10, 7_200) * 1000;
    else if (flag === "--stop-after") options.stopAfter = whole(flag, value, 0, 200);
    else if (flag === "--settings") options.settings = value;
    else if (flag === "--out") options.outDirectory = value;
    else options.reportOnly = value;
  }
  if (options.reportOnly && (seen.has("--runs") || seen.has("--dry-run") || seen.has("--settings") || seen.has("--allow-account-cli") || seen.has("--local-memory"))) throw new UsageError("--report-only only reads a records file; it takes no run options.");
  return options;
}

export type CliDeps = ReliabilityDeps & { stdout?: (text: string) => void; stderr?: (text: string) => void; statusFile?: string };

export function planText(settings: Settings | undefined, options: CliOptions, appData: string, outDirectory: string, problem?: string): string {
  const env = settings ? environmentOf(settings) : undefined;
  const connection = settings ? effectiveCodingConnection(settings) : undefined;
  return [
    "AutomateCLI reliability plan (dry run: nothing was run, nothing was written)",
    `Runs: ${options.runs}, one after another, each in a fresh copy of the built-in fixture (a one-line sum bug with one check), through coding, review and a memory write.`,
    `Settings: read-only from ${appData}${env ? `; coding model ${env.model || "none configured"} through ${env.repairEngine}${connection?.mode === "account" ? " (an account CLI)" : ""}` : "; could not be read"}`,
    ...(env ? [`Review: ${env.reviewEngine}${env.reviewModel ? `, model ${env.reviewModel}` : ""}${env.reviewHost ? `, at ${env.reviewHost}` : ""}`,
      `Memory: ${options.localMemory ? "local only (forced by --local-memory)" : `${env.memoryMode}, policy ${env.memoryPolicy}${env.memoryMode === "hybrid" ? " (the fixture's outcomes are synchronized to the graph, as in a normal run)" : ""}`}`] : []),
    `Each run may call the coding model up to ${settings?.maxAttempts ?? 3} time(s) and the reviewer once or more; model requests retry up to 3 attempts, edit processes never retry.`,
    `Limits: ${options.runTimeoutMs / 1000} s per run; stop after ${options.stopAfter || "no"} infrastructure error(s) in a row.`,
    `Output: ${outDirectory}${options.updateStatus ? `; ENGINE_STATUS.md Reliability section is rewritten afterwards` : ""}`,
    ...(problem ? ["", `A real run would be refused: ${problem}`] : []), "",
  ].join("\n");
}

export async function main(argv: string[], deps: CliDeps = {}): Promise<number> {
  const out = deps.stdout ?? ((text: string) => { process.stdout.write(text); });
  const err = deps.stderr ?? ((text: string) => { process.stderr.write(text); });
  let options: CliOptions | "help";
  try { options = parseArguments(argv); } catch (error) { err(`${(error as Error).message}\n\n${USAGE}\n`); return 2; }
  if (options === "help") { out(USAGE + "\n"); return 0; }
  const statusFile = typeof options.updateStatus === "string" ? path.resolve(options.updateStatus) : deps.statusFile ?? path.join(appRoot, "ENGINE_STATUS.md");
  try {
    if (options.reportOnly) {
      const { records, skipped } = await readRecords(path.resolve(options.reportOnly));
      if (!records.length) throw new UsageError(`${options.reportOnly} holds no usable records${skipped ? ` (${skipped} unreadable line${skipped === 1 ? "" : "s"})` : ""}.`);
      const report = buildReport(records);
      const directory = options.outDirectory ? path.resolve(options.outDirectory) : path.dirname(path.resolve(options.reportOnly));
      await mkdir(directory, { recursive: true });
      await writeFile(path.join(directory, "report.json"), JSON.stringify(report, null, 2) + "\n");
      await writeFile(path.join(directory, "report.md"), reportMarkdown(report));
      if (options.updateStatus) await updateEngineStatus(statusFile, report);
      out(`${reportBody(report)}\nreport: ${path.join(directory, "report.md")}${skipped ? `\n${skipped} unreadable line(s) were skipped.` : ""}\n`);
      return report.meetsTarget ? 0 : 1;
    }
    const appData = path.resolve(options.settings ?? deps.appDataDirectory ?? getDataRoot());
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const outDirectory = path.resolve(options.outDirectory || path.join(appData, "reliability", stamp));
    if (options.dryRun) {
      let settings: Settings | undefined = deps.settings, problem: string | undefined;
      try { settings ??= (await savedState(appData)).settings; } catch { /* The plan still prints. */ }
      if (settings && effectiveCodingConnection(settings)?.mode === "account" && !options.allowAccountCli) problem = "the saved settings use an account CLI as the coding agent. Pass --allow-account-cli to accept that.";
      if (settings && !settings.model.trim() && effectiveCodingConnection(settings)?.mode !== "account") problem = "no coding model is configured. Choose one in Connections first.";
      out(planText(settings && reliabilitySettings(settings, options), options, appData, outDirectory, problem));
      return 0;
    }
    err(`Writing to ${outDirectory}\n`);
    const result = await runReliability({ ...options, outDirectory }, { ...deps, appDataDirectory: appData, log: line => err(line + "\n") });
    const report = buildReport(result.records);
    await writeFile(path.join(outDirectory, "report.json"), JSON.stringify(report, null, 2) + "\n");
    await writeFile(path.join(outDirectory, "report.md"), reportMarkdown(report));
    if (options.updateStatus) await updateEngineStatus(statusFile, report);
    out(`${reportBody(report)}\nreport: ${path.join(outDirectory, "report.md")}\nrecords: ${path.join(outDirectory, "runs.jsonl")}\n`);
    return report.meetsTarget ? 0 : 1;
  } catch (error) {
    if (error instanceof UsageError) { err(`${error.message}\n`); return 2; }
    err(`Reliability run failed: ${redact((error as Error).message)}\n`);
    return 3;
  }
}

if (/^reliability\.(?:ts|js|mjs)$/.test(path.basename(process.argv[1] ?? ""))) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; setTimeout(() => process.exit(code), 5000).unref(); },
    error => { console.error(redact((error as Error).message)); process.exit(3); });
}
