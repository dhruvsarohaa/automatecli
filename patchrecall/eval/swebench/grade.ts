// Grading: the official SWE-bench harness decides `resolved`. This file only builds its command line, runs it (or prints it, so it can
// run on another machine), and reads the report JSON it writes. It never interprets test logs and never edits runs.jsonl.
import { spawn } from "node:child_process";
import { copyFile, mkdir, open, readFile, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { projectEnvironment } from "../../server/env";
import type { Command } from "../../server/types";
import { CONDITION_NAMES, conditionModelName, type ConditionName, type Prediction } from "./predictions";
import { analysable, renderSummary, summarize, type Grade, type GradedRecord, type Summary } from "./summary";
import type { SwebenchRunRecord } from "./runner";

export class GradeError extends Error {}

export type ParsedReport = { resolved: Set<string>; unresolved: Set<string>; emptyPatch: Set<string>; error: Set<string>; incomplete: Set<string>; submitted: Set<string>; schemaVersion: number | null; totalInstances: number | null };

const ids = (report: Record<string, unknown>, key: string, required: boolean): Set<string> => {
  const value = report[key];
  if (value === undefined && !required) return new Set();
  if (!Array.isArray(value) || value.some(item => typeof item !== "string")) throw new GradeError(`The harness report has no list "${key}".`);
  return new Set(value as string[]);
};

/** Reads the report the harness writes (`<model>.<run_id>.json`): lists of instance ids by outcome. */
export function parseHarnessReport(json: unknown): ParsedReport {
  if (!json || typeof json !== "object" || Array.isArray(json)) throw new GradeError("The harness report is not a JSON object.");
  const report = json as Record<string, unknown>;
  const parsed: ParsedReport = {
    resolved: ids(report, "resolved_ids", true), unresolved: ids(report, "unresolved_ids", true), emptyPatch: ids(report, "empty_patch_ids", true), error: ids(report, "error_ids", true),
    incomplete: ids(report, "incomplete_ids", false), submitted: ids(report, "submitted_ids", false),
    schemaVersion: typeof report["schema_version"] === "number" ? report["schema_version"] : null, totalInstances: typeof report["total_instances"] === "number" ? report["total_instances"] : null,
  };
  const seen = new Map<string, string>();
  for (const [label, set] of [["resolved", parsed.resolved], ["unresolved", parsed.unresolved], ["empty_patch", parsed.emptyPatch], ["error", parsed.error]] as const) {
    for (const id of set) { if (seen.has(id)) throw new GradeError(`The harness report lists ${id} as both ${seen.get(id)} and ${label}.`); seen.set(id, label); }
  }
  return parsed;
}

export const reportFileName = (modelName: string, runId: string) => `${modelName.replace("/", "__")}.${runId}.json`;

export function harnessArguments(options: { datasetPath: string; predictionsPath: string; runId: string; maxWorkers: number; instanceIds?: string[]; namespace?: string; timeout?: number }): string[] {
  return ["-m", "swebench.harness.run_evaluation", "--dataset_name", options.datasetPath, "--split", "test", "--predictions_path", options.predictionsPath, "--max_workers", String(options.maxWorkers), "--run_id", options.runId,
    ...(options.instanceIds?.length ? ["--instance_ids", ...options.instanceIds] : []), ...(options.timeout ? ["--timeout", String(options.timeout)] : []), ...(options.namespace !== undefined ? ["--namespace", options.namespace] : [])];
}

const quote = (word: string) => /^[A-Za-z0-9_@%+=:,./\\-]+$/.test(word) ? word : `"${word.replaceAll('"', '\\"')}"`;
export const renderCommand = (command: Command) => [command.command, ...command.args].map(quote).join(" ");

export type HarnessExec = (spec: Command, options: { cwd: string; logFile: string }) => Promise<number | null>;
/** Runs the harness with its output going to a file (it prints far more than a pipe should hold). */
export const harnessExec: HarnessExec = async (spec, options) => {
  const log = await open(options.logFile, "a");
  const passthrough = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => /^(DOCKER_[A-Z_]+|HF_[A-Z_]+|PYTHONUTF8|WSLENV|WSL_DISTRO_NAME)$/.test(entry[0]) && entry[1] !== undefined && !/TOKEN|KEY|SECRET/i.test(entry[0])));
  try {
    return await new Promise<number | null>((resolve, reject) => {
      const child = spawn(spec.command, spec.args, { cwd: options.cwd, stdio: ["ignore", log.fd, log.fd], windowsHide: true, env: { ...projectEnvironment(), ...passthrough } as NodeJS.ProcessEnv });
      child.on("error", reject); child.on("close", code => resolve(code));
    });
  } finally { await log.close(); }
};

export type GradePlanItem = { condition: ConditionName; directory: string; runId: string; modelName: string; command: Command; reportFile: string; instanceIds: string[] };

async function sha256(file: string) { return createHash("sha256").update(await readFile(file)).digest("hex"); }

/** Copies the predictions and the dataset next to each other, so the harness command uses only relative paths and the folder can move to another machine. */
export async function prepareGrading(input: { runDirectory: string; datasetFile: string; python: Command; maxWorkers: number; namespace?: string; label?: string; timeout?: number }): Promise<GradePlanItem[]> {
  const gradeRoot = path.join(input.runDirectory, "grade");
  await mkdir(gradeRoot, { recursive: true });
  const datasetCopy = path.join(gradeRoot, "dataset.jsonl");
  if (await stat(datasetCopy).then(() => true, () => false)) { if (await sha256(datasetCopy) !== await sha256(input.datasetFile)) throw new GradeError(`${datasetCopy} differs from the dataset file given; grading must use the dataset the run used.`); }
  else await copyFile(input.datasetFile, datasetCopy);
  const label = (input.label ?? path.basename(path.resolve(input.runDirectory))).replace(/[^A-Za-z0-9_.-]/g, "-");
  const plan: GradePlanItem[] = [];
  for (const condition of CONDITION_NAMES) {
    const source = path.join(input.runDirectory, "predictions", `${condition}.jsonl`);
    const text = await readFile(source, "utf8").catch(() => "");
    const predictions = text.split("\n").filter(Boolean).map(line => JSON.parse(line) as Prediction);
    if (!predictions.length) continue;
    const directory = path.join(gradeRoot, condition), runId = `${label}-${condition}`, modelName = conditionModelName(condition);
    await mkdir(directory, { recursive: true });
    await copyFile(source, path.join(directory, "predictions.jsonl"));
    const instanceIds = predictions.map(item => item.instance_id);
    const args = harnessArguments({ datasetPath: "../dataset.jsonl", predictionsPath: "predictions.jsonl", runId, maxWorkers: input.maxWorkers, instanceIds, namespace: input.namespace, timeout: input.timeout });
    plan.push({ condition, directory, runId, modelName, command: { command: input.python.command, args: [...input.python.args, ...args] }, reportFile: path.join(directory, reportFileName(modelName, runId)), instanceIds });
  }
  return plan;
}

export async function probeVersion(python: Command, exec: HarnessExec, directory: string): Promise<string | null> {
  const logFile = path.join(directory, "swebench-version.txt");
  await writeFile(logFile, "");
  const code = await exec({ command: python.command, args: [...python.args, "-c", "import importlib.metadata as m; print('swebench-version=' + m.version('swebench'))"] }, { cwd: directory, logFile }).catch(() => null);
  return code === 0 ? (await readFile(logFile, "utf8")).match(/swebench-version=(\S+)/)?.[1] ?? null : null;
}

/** Per-instance reports the harness writes under logs/run_evaluation/<run_id>/<model>/<instance>/report.json. Only used to learn whether the patch applied. */
async function patchApplied(item: GradePlanItem, id: string): Promise<boolean | null> {
  const file = path.join(item.directory, "logs", "run_evaluation", item.runId, item.modelName, id, "report.json");
  try {
    const entry = (JSON.parse(await readFile(file, "utf8")) as Record<string, { patch_successfully_applied?: boolean }>)[id];
    return typeof entry?.patch_successfully_applied === "boolean" ? entry.patch_successfully_applied : null;
  } catch { return null; }
}

export async function applyGrades(records: SwebenchRunRecord[], plan: GradePlanItem[]): Promise<{ graded: GradedRecord[]; reports: Record<string, { file: string; sha256: string; schemaVersion: number | null }> }> {
  const parsed = new Map<ConditionName, { item: GradePlanItem; report: ParsedReport }>(), reports: Record<string, { file: string; sha256: string; schemaVersion: number | null }> = {};
  for (const item of plan) {
    let text: string;
    try { text = await readFile(item.reportFile, "utf8"); } catch { throw new GradeError(`The harness report ${item.reportFile} does not exist. Run the harness command first (or pass --python and let grade run it).`); }
    const report = parseHarnessReport(JSON.parse(text));
    parsed.set(item.condition, { item, report });
    reports[item.condition] = { file: path.relative(path.dirname(path.dirname(item.directory)), item.reportFile).replaceAll("\\", "/"), sha256: createHash("sha256").update(text).digest("hex"), schemaVersion: report.schemaVersion };
  }
  const graded: GradedRecord[] = [];
  for (const record of records) {
    const entry = parsed.get(record.condition);
    if (!record.prediction || !entry || !entry.item.instanceIds.includes(record.instanceId)) { graded.push({ ...record, grade: { status: "not_submitted", resolved: null, patchApplied: null, harnessRunId: null, report: null } }); continue; }
    const { item, report } = entry, id = record.instanceId;
    const status: Grade["status"] = report.resolved.has(id) ? "resolved" : report.unresolved.has(id) ? "unresolved" : report.emptyPatch.has(id) ? "empty_patch" : report.error.has(id) ? "error" : "missing";
    const grade: Grade = { status, resolved: ["resolved", "unresolved", "empty_patch"].includes(status) ? status === "resolved" : null, patchApplied: await patchApplied(item, id), harnessRunId: item.runId, report: reports[record.condition].file };
    const copy: GradedRecord = { ...record, grade };
    if (record.valid && (status === "error" || status === "missing")) { copy.valid = false; copy.invalidStage = "grading"; copy.invalidReason = status === "error" ? "The harness reported an error for this instance (for example an image could not be built or the run failed)." : "The harness report does not list this instance."; }
    graded.push(copy);
  }
  return { graded, reports };
}

export type GradeOptions = {
  runDirectory: string; datasetFile: string; python: Command; maxWorkers: number; namespace?: string; timeout?: number;
  /** Only read existing harness reports; run nothing. */
  ingestOnly?: boolean;
  /** Only prepare the folders and print the commands; run and read nothing. */
  printOnly?: boolean;
  expectedSwebenchVersion?: string;
  exec?: HarnessExec;
  log?: (line: string) => void;
};
export type GradeResult = { plan: GradePlanItem[]; graded?: GradedRecord[]; summary?: Summary; swebenchVersion: string | null };

export async function gradeRun(options: GradeOptions): Promise<GradeResult> {
  const log = options.log ?? (() => {}), exec = options.exec ?? harnessExec;
  const runsFile = path.join(options.runDirectory, "runs.jsonl");
  const records = (await readFile(runsFile, "utf8").catch(() => { throw new GradeError(`${runsFile} does not exist.`); })).split("\n").filter(Boolean).map(line => JSON.parse(line) as SwebenchRunRecord);
  type PlanFile = { pilot: boolean; startedAt: string; datasetSha256: string; loopMaxAttempts: number; plannedRuns: number; stoppedEarly?: string; budget?: unknown };
  const readJson = <T,>(name: string) => readFile(path.join(options.runDirectory, name), "utf8").then(text => JSON.parse(text) as T).catch(() => undefined);
  const planned = await readJson<PlanFile>("plan.json"), ended = await readJson<{ stoppedEarly?: string; budget?: unknown }>("run.json");
  const planFile = planned ? { ...planned, ...ended } : undefined;
  if (planFile && await sha256(options.datasetFile) !== planFile.datasetSha256) throw new GradeError("The dataset file is not the one this run used (its SHA-256 differs from plan.json).");
  const plan = await prepareGrading({ runDirectory: options.runDirectory, datasetFile: options.datasetFile, python: options.python, maxWorkers: options.maxWorkers, namespace: options.namespace, timeout: options.timeout });
  if (!plan.length) throw new GradeError("No condition has any submitted prediction, so there is nothing to grade.");
  for (const item of plan) log(`${item.condition}: ${renderCommand(item.command)}\n    run in ${item.directory}`);
  if (options.printOnly) return { plan, swebenchVersion: null };
  let version: string | null = null;
  if (!options.ingestOnly) {
    version = await probeVersion(options.python, exec, options.runDirectory);
    if (options.expectedSwebenchVersion && version !== options.expectedSwebenchVersion) throw new GradeError(`The protocol registers swebench ${options.expectedSwebenchVersion} but the python given reports ${version ?? "no swebench package"}.`);
    for (const item of plan) {
      log(`Running the official harness for ${item.condition} (output in ${path.join(item.directory, "grade.log")})`);
      const code = await exec(item.command, { cwd: item.directory, logFile: path.join(item.directory, "grade.log") });
      if (code !== 0) throw new GradeError(`The harness exited with ${code} for ${item.condition}. See ${path.join(item.directory, "grade.log")}.`);
    }
  }
  const { graded, reports } = await applyGrades(records, plan);
  const meta = {
    pilot: planFile?.pilot ?? records.some(record => record.pilot), planned: planFile?.plannedRuns ?? records.length, stoppedEarly: planFile?.stoppedEarly, model: records.find(record => record.environment.model)?.environment.model ?? "",
    startedAt: planFile?.startedAt ?? records[0]?.startedAt ?? "", protocolSha256: records[0]?.environment.protocolSha256 ?? "", automatecliSha: records[0]?.environment.automatecliSha ?? "", datasetSha256: planFile?.datasetSha256 ?? records[0]?.environment.datasetSha256 ?? "",
    maxAttempts: planFile?.loopMaxAttempts ?? 3, swebenchVersion: version, budget: planFile?.budget, graded: true,
  };
  const summary = summarize(graded, meta);
  await writeFile(path.join(options.runDirectory, "graded.jsonl"), graded.map(record => JSON.stringify(record)).join("\n") + "\n");
  await writeFile(path.join(options.runDirectory, "grade.json"), JSON.stringify({ gradedAt: new Date().toISOString(), swebenchVersion: version, reports, commands: plan.map(item => ({ condition: item.condition, runId: item.runId, command: renderCommand(item.command), cwd: path.relative(options.runDirectory, item.directory).replaceAll("\\", "/") })) }, null, 2));
  await writeFile(path.join(options.runDirectory, "summary.json"), JSON.stringify(summary, null, 2));
  await writeFile(path.join(options.runDirectory, "summary.md"), renderSummary(summary));
  return { plan, graded, summary, swebenchVersion: version };
}

/**
 * gold-check support: runs the same harness command on a folder that already holds predictions.jsonl (the dataset's own patches),
 * so the setup can be validated with no model. This function never sees a patch; it only builds and runs the command.
 */
export async function runGoldHarness(options: { directory: string; datasetFile: string; python: Command; maxWorkers: number; instanceIds: string[]; namespace?: string; timeout?: number; run: boolean; exec?: HarnessExec; runId?: string; modelName: string }) {
  await mkdir(options.directory, { recursive: true });
  await copyFile(options.datasetFile, path.join(options.directory, "dataset.jsonl"));
  const runId = options.runId ?? "gold-check";
  const command: Command = { command: options.python.command, args: [...options.python.args, ...harnessArguments({ datasetPath: "dataset.jsonl", predictionsPath: "predictions.jsonl", runId, maxWorkers: options.maxWorkers, instanceIds: options.instanceIds, namespace: options.namespace, timeout: options.timeout })] };
  const reportFile = path.join(options.directory, reportFileName(options.modelName, runId));
  if (!options.run) return { command, reportFile, report: undefined as ParsedReport | undefined };
  const code = await (options.exec ?? harnessExec)(command, { cwd: options.directory, logFile: path.join(options.directory, "grade.log") });
  if (code !== 0) throw new GradeError(`The harness exited with ${code}. See ${path.join(options.directory, "grade.log")}.`);
  const report = parseHarnessReport(JSON.parse(await readFile(reportFile, "utf8").catch(() => { throw new GradeError(`The harness did not write ${reportFile}.`); })));
  return { command, reportFile, report };
}

export { analysable };
