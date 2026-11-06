// `npm run swebench`: the SWE-bench Verified evaluation described in evaluation/swebench/PROTOCOL.md.
// Commands: select, run, grade, gold-check. (`check` is internal: the Workflow runs it as the loop's check.)
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { getDataRoot } from "../server/store";
import { loadCredentials } from "../server/credentials";
import { redact } from "../server/process";
import { effectiveCodingConnection } from "../server/context-policy";
import type { Command, Settings } from "../server/types";
import { parseCheck, savedState } from "./automatecli";
import { automatecliProvenance } from "../eval/evaluate";
import { repositoryRoot } from "../eval/fixtures";
import { assertRegistered, instancesPath, ProtocolError, protocolCommitted, readSwebenchProtocol, swebenchProtocolPath } from "../eval/swebench/protocol";
import { readAgentInstances, sha256File } from "../eval/swebench/dataset";
import { PILOT_SIZE, SELECTION_SEED, SELECTION_SIZE, selectInstances, serializeSelection, type Selection } from "../eval/swebench/select";
import { checkMain, DockerCheckRunner, type CheckRunner, type DockerSettings } from "../eval/swebench/checks";
import { GitCacheRepoProvider, type RepoProvider } from "../eval/swebench/workspace";
import { runEvaluation, buildPlan } from "../eval/swebench/evaluate";
import { CONDITION_NAMES, type ConditionName } from "../eval/swebench/predictions";
import { gradeRun, GradeError, renderCommand, runGoldHarness, type HarnessExec } from "../eval/swebench/grade";
import { GOLD_MODEL_NAME, writeGoldPredictions } from "../eval/swebench/gold";
import { instanceImage } from "../eval/swebench/repos";
import { DatasetError, type AgentInstance } from "../eval/swebench/agent-view";
import type { RepairEngine, ReviewEngine } from "../server/engines";

export class UsageError extends Error {}

export const USAGE = `Usage: npm run swebench -- <command> [options]

Commands
  select      Draw the 100 instances and the 10-instance pilot from the dataset file (seeded, stratified by repository).
  run         Run each instance under agent-alone and loop through the app's Workflow. Writes records and predictions. Needs a model.
  grade       Grade a finished run with the official SWE-bench harness and write graded.jsonl and the summary. Needs Docker and swebench.
  gold-check  Write the dataset's own gold patches for the pilot ids and (with --run) pass them through the harness. No model.

Read evaluation/swebench/PROTOCOL.md first.

select --dataset <file.jsonl> [--out <file>] [--verify <file>] [--seed <n>] [--count <n>] [--pilot-count <n>]
  --out      Write the selection (commit it as evaluation/swebench/instances.json). --verify: exit 1 if it differs from the one in <file>.

run --dataset <file.jsonl> [options]
  --pilot                 Run the 10 pilot instances. Allowed while the protocol has TBD placeholders. Every record is labelled pilot.
  --dry-run               Print the plan and exit. Runs nothing, writes nothing, starts no container.
  --instances <ids>       Comma-separated instance ids. Pilot only.
  --protocol <file>       Read another protocol file (for a small test dataset). Pilot only.
  --conditions <names>    agent-alone, loop or both. Pilot only.
  --max-attempts <n>      Attempts for the loop condition (at least 2). Default: the protocol's number (3).
  --settings <dir>        App data directory to read settings and credentials from (read-only). Default: the app's own.
  --out <dir>             Output directory. Default: evaluation/runs/swebench-<timestamp>.
  --repo-cache <dir>      Where upstream repositories are cached (bare clones). Default: evaluation/work/swebench-repos (git ignores it).
  --reviewer local|hosted How verify reviews the patch, as in \`automatecli verify\`. Default: the reviewer in the saved settings.
  --review-model <name>   Local reviewer model (with --reviewer local).
  --review-endpoint <url> Local reviewer endpoint (with --reviewer local).
  --budget-calls <n>      Stop before a run once this many agent, model and review calls were made. Pilot default 150. Registered: the protocol's.
  --budget-usd <n>        Stop once the estimated spend reaches this (a lower bound; see the protocol). Pilot only.
  --max-consecutive-invalid <n>  Stop after this many invalid runs in a row. Default 5.
  --docker-namespace <s>  Image namespace (default swebench). --docker-tag <s> (default latest). --check-timeout <seconds> (default 600).
  --skip-image-check      Do not check that every instance image is present before starting. Pilot only.
  --keep-temp             Keep each run's temporary directory.
  --allow-account-cli     Allow an account CLI as the coding agent. Refused by default: it has full shell access.

grade --run <dir> --dataset <file.jsonl> --python "<command>" [options]
  --python <cmd>      Python with swebench installed, for example "python" or "wsl -d Ubuntu -- /home/me/venv/bin/python".
  --max-workers <n>   Harness parallelism. Default 4 (8 cores, 16 GB).
  --namespace <s>     Passed to the harness as --namespace. Default: the harness's own.
  --timeout <s>       Passed to the harness as --timeout.
  --swebench-version <v>  Refuse unless the python reports this version. Required for a registered run's grading.
  --print-only        Prepare grade/<condition>/ and print the harness commands. Run them anywhere, copy the folders back, then --ingest-only.
  --ingest-only       Read existing harness reports; run nothing.

gold-check --dataset <file.jsonl> --out <dir> [--run] [--python "<command>"] [--instances <ids>] [--max-workers <n>] [--namespace <s>]
  Writes <dir>/predictions.jsonl from the gold patches (default: the pilot ids). Without --run it prints the harness command.

Exit codes: 0 ok, 1 some run invalid or some gold patch not resolved (results are still written), 2 refused or usage error, 3 unexpected error.`;

type Parsed = { command: string; flags: Set<string>; values: Map<string, string> };
const BOOLEAN = new Set(["--pilot", "--dry-run", "--keep-temp", "--allow-account-cli", "--skip-image-check", "--print-only", "--ingest-only", "--help", "-h"]);
const VALUED = new Set(["--dataset", "--out", "--verify", "--seed", "--count", "--pilot-count", "--instances", "--conditions", "--max-attempts", "--settings", "--repo-cache", "--reviewer", "--review-model", "--review-endpoint", "--budget-calls", "--budget-usd",
  "--max-consecutive-invalid", "--docker-namespace", "--docker-tag", "--check-timeout", "--run", "--python", "--max-workers", "--namespace", "--timeout", "--swebench-version", "--protocol"]);
// `--run` is a flag for gold-check and takes a directory for grade; parseArguments handles both.

export function parseArguments(argv: string[]): Parsed | "help" {
  if (!argv.length || argv[0] === "--help" || argv[0] === "-h" || argv[0] === "help") return "help";
  const command = argv[0];
  if (!["select", "run", "grade", "gold-check", "check"].includes(command)) throw new UsageError(`Unknown command "${command}". Commands: select, run, grade, gold-check.`);
  const parsed: Parsed = { command, flags: new Set(), values: new Map() };
  for (let i = 1; i < argv.length; i++) {
    const equals = argv[i].startsWith("--") ? argv[i].indexOf("=") : -1;
    const flag = equals > 0 ? argv[i].slice(0, equals) : argv[i];
    if (flag === "--help" || flag === "-h") return "help";
    if (flag === "--run" && command === "gold-check") { parsed.flags.add(flag); continue; }
    if (BOOLEAN.has(flag)) { parsed.flags.add(flag); continue; }
    if (!VALUED.has(flag)) throw new UsageError(`Unknown option "${argv[i]}".`);
    const value = equals > 0 ? argv[i].slice(equals + 1) : argv[++i];
    if (value === undefined || value === "") throw new UsageError(`${flag} needs a value.`);
    if (parsed.values.has(flag)) throw new UsageError(`${flag} was given more than once.`);
    parsed.values.set(flag, value);
  }
  return parsed;
}

const whole = (flag: string, value: string | undefined, minimum: number): number | undefined => {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value) || Number(value) < minimum) throw new UsageError(`${flag} needs a whole number of at least ${minimum}.`);
  return Number(value);
};
const list = (value?: string) => value ? [...new Set(value.split(",").map(item => item.trim()).filter(Boolean))] : undefined;
function commandLine(flag: string, value: string): Command {
  try { return parseCheck(value); } catch (error) { throw new UsageError(`${flag}: ${(error as Error).message}`); }
}

export type SwebenchDeps = {
  stdout?: (text: string) => void; stderr?: (text: string) => void;
  /** Tests point at their own protocol and instance list. */
  protocolFile?: string; instancesFile?: string;
  /** Tests state whether the protocol counts as committed; a real run asks git. */
  committed?: boolean;
  checkRunner?: CheckRunner; repoProvider?: RepoProvider; settings?: Settings; repairEngine?: RepairEngine; reviewEngine?: ReviewEngine; harnessExec?: HarnessExec;
  /** Tests skip the real credential load. */
  skipCredentials?: boolean;
};

const required = (parsed: Parsed, flag: string) => { const value = parsed.values.get(flag); if (!value) throw new UsageError(`${flag} is required for ${parsed.command}.`); return value; };
const stampOf = () => new Date().toISOString().replace(/[:.]/g, "-");

async function loadSelection(datasetFile: string, protocolSeed?: number, protocolCount?: number, protocolPilot?: number) {
  const instances = await readAgentInstances(datasetFile), sha = await sha256File(datasetFile);
  const count = protocolCount ?? SELECTION_SIZE;
  if (count > instances.length) throw new UsageError(`The protocol selects ${count} instances but the dataset file has only ${instances.length}.`);
  const selection = selectInstances(instances, { seed: protocolSeed ?? SELECTION_SEED, count, pilotCount: protocolPilot ?? PILOT_SIZE, datasetSha256: sha });
  return { instances, sha, selection };
}

function describeSelection(selection: Selection): string {
  const rows = Object.entries(selection.perRepo).map(([repo, item]) => `  ${repo.padEnd(28)} ${String(item.available).padStart(4)} available  ${String(item.selected).padStart(3)} selected  ${String(item.pilot).padStart(2)} pilot`);
  return [`Seed ${selection.seed}: ${selection.instances.length} of ${selection.datasetRows} instances, pilot ${selection.pilot.length}`, ...rows].join("\n");
}

async function selectCommand(parsed: Parsed, out: (text: string) => void): Promise<number> {
  const datasetFile = path.resolve(required(parsed, "--dataset"));
  const instances = await readAgentInstances(datasetFile), sha = await sha256File(datasetFile);
  const selection = selectInstances(instances, { seed: whole("--seed", parsed.values.get("--seed"), 0), count: whole("--count", parsed.values.get("--count"), 1), pilotCount: whole("--pilot-count", parsed.values.get("--pilot-count"), 1), datasetSha256: sha });
  out(describeSelection(selection) + "\n");
  out(`\nInstances:\n${selection.instances.map(id => "  " + id).join("\n")}\n\nPilot:\n${selection.pilot.map(id => "  " + id).join("\n")}\n`);
  const target = parsed.values.get("--out");
  if (target) { await mkdir(path.dirname(path.resolve(target)), { recursive: true }); await writeFile(path.resolve(target), serializeSelection(selection)); out(`\nWritten to ${path.resolve(target)}\n`); }
  const verify = parsed.values.get("--verify");
  if (verify) {
    const committed = await readFile(path.resolve(verify), "utf8").catch(() => "");
    if (committed !== serializeSelection(selection)) { out(`\nThe selection differs from ${verify}.\n`); return 1; }
    out(`\nThe selection matches ${verify}.\n`);
  }
  return 0;
}

async function runCommand(parsed: Parsed, deps: SwebenchDeps, out: (text: string) => void, err: (text: string) => void): Promise<number> {
  const pilot = parsed.flags.has("--pilot"), dryRun = parsed.flags.has("--dry-run"), registered = !pilot;
  const datasetFile = path.resolve(required(parsed, "--dataset"));
  const alternative = parsed.values.get("--protocol");
  if (alternative && registered) throw new ProtocolError("Refusing to run: --protocol is pilot-only. A registered run uses the committed evaluation/swebench/PROTOCOL.md.");
  const protocolFile = deps.protocolFile ?? (alternative ? path.resolve(alternative) : swebenchProtocolPath);
  const protocol = await readSwebenchProtocol(protocolFile);
  const committed = deps.committed ?? await protocolCommitted(protocolFile);
  const { instances, sha, selection } = await loadSelection(datasetFile, protocol.seed, protocol.instances, protocol.pilotInstances);

  const requestedIds = list(parsed.values.get("--instances"));
  const conditionNames = list(parsed.values.get("--conditions"));
  if (conditionNames) { const unknown = conditionNames.filter(name => !(CONDITION_NAMES as readonly string[]).includes(name)); if (unknown.length) throw new UsageError(`--conditions takes ${CONDITION_NAMES.join(" and/or ")}, not "${unknown.join(", ")}".`); }
  const conditions = (conditionNames ?? [...CONDITION_NAMES]) as ConditionName[];
  const maxAttempts = whole("--max-attempts", parsed.values.get("--max-attempts"), 2) ?? protocol.loopMaxAttempts ?? 3;
  const reviewer = parsed.values.get("--reviewer") as "local" | "hosted" | undefined, reviewModel = parsed.values.get("--review-model"), reviewEndpoint = parsed.values.get("--review-endpoint");
  if (reviewer !== undefined && reviewer !== "local" && reviewer !== "hosted") throw new UsageError(`--reviewer must be "local" or "hosted", not "${reviewer}".`);
  if ((reviewModel || reviewEndpoint) && reviewer !== "local") throw new UsageError("--review-model and --review-endpoint only apply with --reviewer local.");
  const budgetCalls = whole("--budget-calls", parsed.values.get("--budget-calls"), 1), budgetUsd = parsed.values.get("--budget-usd") ? Number(parsed.values.get("--budget-usd")) : undefined;
  if (budgetUsd !== undefined && !(budgetUsd > 0)) throw new UsageError("--budget-usd needs a positive number.");
  const checkTimeout = whole("--check-timeout", parsed.values.get("--check-timeout"), 60) ?? 600;
  const docker: Partial<DockerSettings> = { namespace: parsed.values.get("--docker-namespace") ?? "swebench", tag: parsed.values.get("--docker-tag") ?? "latest", timeoutSeconds: checkTimeout };

  if (registered && !dryRun) {
    assertRegistered(protocol, { committed });
    const narrowed = [["--instances", requestedIds], ["--conditions", conditionNames], ["--budget-usd", budgetUsd], ["--budget-calls", budgetCalls], ["--skip-image-check", parsed.flags.has("--skip-image-check") || undefined]].filter(([, value]) => value !== undefined).map(([name]) => name);
    if (narrowed.length) throw new ProtocolError(`Refusing to run: a registered run uses every selected instance, both conditions and the protocol's budget, so ${narrowed.join(", ")} is pilot-only. Pass --pilot.`);
    if (maxAttempts !== protocol.loopMaxAttempts) throw new ProtocolError(`Refusing to run: the protocol registers ${protocol.loopMaxAttempts} loop attempts; the options give ${maxAttempts}.`);
    if (sha !== protocol.datasetSha256) throw new ProtocolError(`Refusing to run: the dataset file's SHA-256 is ${sha} but the protocol registers ${protocol.datasetSha256}.`);
    const committedList = deps.instancesFile ?? instancesPath;
    if (!(await stat(committedList).then(() => true, () => false))) throw new ProtocolError(`Refusing to run: ${committedList} does not exist. Run \`select --out\` and commit it.`);
    if (await sha256File(committedList) !== protocol.instanceListSha256) throw new ProtocolError(`Refusing to run: ${committedList} does not match the "Instance list SHA-256" in the protocol.`);
    if (await readFile(committedList, "utf8") !== serializeSelection(selection)) throw new ProtocolError(`Refusing to run: selecting from this dataset with the registered seed does not reproduce ${committedList}.`);
    const wanted = protocol.verifyReviewer!;
    const given = reviewer === "local" ? `local:${reviewModel ?? ""}` : reviewer;
    if (given !== wanted) throw new ProtocolError(`Refusing to run: the protocol registers the verify reviewer "${wanted}"; the options give "${given ?? "the saved settings"}". Pass --reviewer ${wanted.startsWith("local:") ? `local --review-model ${wanted.slice(6)}` : wanted}.`);
  }

  const chosenIds = pilot ? (requestedIds ?? selection.pilot) : selection.instances;
  const known = new Map(instances.map(instance => [instance.instanceId, instance]));
  const unknownIds = chosenIds.filter(id => !known.has(id));
  if (unknownIds.length) throw new UsageError(`These instances are not in the dataset file: ${unknownIds.join(", ")}`);
  const chosen: AgentInstance[] = chosenIds.map(id => known.get(id)!);

  const appData = path.resolve(parsed.values.get("--settings") ?? getDataRoot());
  let settings = deps.settings, model = settings?.model ?? "(settings not readable)", engine = settings?.engineRegistry?.repair ?? "", accountCli = settings ? effectiveCodingConnection(settings)?.mode === "account" : false;
  if (!settings) { try { settings = (await savedState(appData)).settings; model = settings.model || "none configured"; engine = settings.engineRegistry?.repair ?? ""; accountCli = effectiveCodingConnection(settings)?.mode === "account"; } catch { /* the plan still prints; a real run reports this as an invalid run */ } }
  if (accountCli && !parsed.flags.has("--allow-account-cli") && !dryRun) throw new ProtocolError(`Refusing to run: the saved settings in ${appData} use an account CLI as the coding agent. It runs on your own subscription with full shell access and could look anywhere on disk or on the web for the fix. Choose an API or local model, point --settings at other settings, or pass --allow-account-cli to accept that.`);
  if (registered && !dryRun && protocol.model && model !== protocol.model) throw new ProtocolError(`Refusing to run: the protocol registers the model "${protocol.model}" but the saved settings use "${model}".`);

  const outDirectory = path.resolve(parsed.values.get("--out") ?? path.join(repositoryRoot, "evaluation", "runs", `swebench-${pilot ? "pilot-" : ""}${stampOf()}`));
  const cache = path.resolve(parsed.values.get("--repo-cache") ?? path.join(repositoryRoot, "evaluation", "work", "swebench-repos"));
  const checkRunner = deps.checkRunner ?? new DockerCheckRunner(docker);
  const caps = { calls: registered ? protocol.budgetCalls : budgetCalls ?? 150, usd: registered ? protocol.budgetUsd : budgetUsd };

  if (dryRun) {
    const plan = buildPlan(chosen, conditions);
    out([
      "AutomateCLI SWE-bench evaluation plan (dry run: nothing was run, nothing was written, no container started)",
      `Mode: ${pilot ? "PILOT (records are labelled pilot)" : "registered"}`,
      `Protocol: ${protocol.path}`, `  sha256 ${protocol.sha256}, ${committed ? "committed" : "not committed or modified"}`,
      protocol.placeholders.length ? `  ${protocol.placeholders.length} TBD placeholder(s) remain, so a registered run would be refused:\n${protocol.placeholders.map(item => `    line ${item.line}: ${item.text}`).join("\n")}` : "  no placeholders",
      `Dataset: ${datasetFile}\n  sha256 ${sha}${protocol.datasetSha256 ? (sha === protocol.datasetSha256 ? " (matches the protocol)" : " (DIFFERS from the protocol)") : ""}; ${instances.length} instances`,
      describeSelection(selection),
      `Settings: read-only from ${appData}; model ${model}${engine ? `, repair engine ${engine}` : ""}`,
      ...(accountCli ? ["  The coding agent is an account CLI. A real run is refused unless --allow-account-cli is passed."] : []),
      `Conditions: ${conditions.map(name => name === "agent-alone" ? "agent-alone (1 attempt, no feedback)" : `loop (up to ${maxAttempts} attempts, check output fed back)`).join("; ")}`,
      `Verify reviewer: ${reviewer ?? "saved settings"}${reviewModel ? ` ${reviewModel}` : ""}; checks: ${checkRunner.id} ${JSON.stringify(checkRunner.describe())}`,
      `Budget: ${caps.calls ?? "no"} calls, ${caps.usd !== undefined ? `$${caps.usd} estimated` : "no spend cap"}`,
      `Repository cache: ${cache}\nOutput: ${outDirectory}`,
      `Instances: ${chosen.length}; planned runs: ${plan.length}`, "",
      ...plan.map((item, index) => `  ${String(index + 1).padStart(3)}. ${item.instance.instanceId.padEnd(34)} ${item.condition.padEnd(11)} ${instanceImage(item.instance.instanceId, docker)}`), "",
    ].join("\n") + "\n");
    return 0;
  }

  if (!deps.skipCredentials) await loadCredentials(appData);
  if (!parsed.flags.has("--skip-image-check") && checkRunner.missing) {
    const missing = await checkRunner.missing(chosen);
    if (missing.length) throw new ProtocolError(`Refusing to run: ${missing.length} instance image(s) are not present locally, for example ${missing[0]}. Run gold-check (or the harness once) so they are pulled, or pass --skip-image-check in a pilot.`);
  }
  const provenance = await automatecliProvenance(protocol.sha256, committed);
  err(`${pilot ? "PILOT run. " : ""}Writing to ${outDirectory}\n`);
  const result = await runEvaluation({
    instances: chosen, conditions, maxAttempts, maxConsecutiveInvalid: whole("--max-consecutive-invalid", parsed.values.get("--max-consecutive-invalid"), 1) ?? 5, budget: caps, outDirectory, pilot,
    appDataDirectory: appData, provenance, datasetSha256: sha, checkRunner, repoProvider: deps.repoProvider ?? new GitCacheRepoProvider(cache), settings: deps.settings, repairEngine: deps.repairEngine, reviewEngine: deps.reviewEngine,
    verifyReviewer: reviewer ? { reviewer, model: reviewModel, endpoint: reviewEndpoint } : undefined, keepTemporary: parsed.flags.has("--keep-temp"), log: line => err(line + "\n"),
  });
  const invalid = result.records.filter(record => !record.valid).length;
  out(`${result.records.length} of ${result.plan.length} planned run(s) recorded; ${invalid} invalid.${result.stoppedEarly ? `\nStopped early: ${result.stoppedEarly}` : ""}\nrecords: ${path.join(result.directory, "runs.jsonl")}\npredictions: ${path.join(result.directory, "predictions")}\nNext: npm run swebench -- grade --run ${result.directory} --dataset ${datasetFile} --python "<python with swebench>"\n`);
  return invalid ? 1 : 0;
}

async function gradeCommand(parsed: Parsed, deps: SwebenchDeps, out: (text: string) => void, err: (text: string) => void): Promise<number> {
  const printOnly = parsed.flags.has("--print-only"), ingestOnly = parsed.flags.has("--ingest-only");
  const runDirectory = path.resolve(required(parsed, "--run")), datasetFile = path.resolve(required(parsed, "--dataset"));
  const python = commandLine("--python", parsed.values.get("--python") ?? (ingestOnly || printOnly ? "python" : required(parsed, "--python")));
  const result = await gradeRun({
    runDirectory, datasetFile, python, maxWorkers: whole("--max-workers", parsed.values.get("--max-workers"), 1) ?? 4,
    namespace: parsed.values.get("--namespace"), timeout: whole("--timeout", parsed.values.get("--timeout"), 1), ingestOnly, printOnly, expectedSwebenchVersion: parsed.values.get("--swebench-version"), exec: deps.harnessExec, log: line => err(line + "\n"),
  });
  if (printOnly) { out(`Prepared ${result.plan.length} folder(s). Run each command in its folder (any machine with Docker and swebench), copy the folders back, then run grade with --ingest-only.\n${result.plan.map(item => `\n# ${item.condition}\ncd ${item.directory}\n${renderCommand(item.command)}`).join("\n")}\n`); return 0; }
  out(`Graded ${result.graded!.length} record(s). summary: ${path.join(path.resolve(parsed.values.get("--run")!), "summary.md")}\n`);
  return 0;
}

async function goldCommand(parsed: Parsed, deps: SwebenchDeps, out: (text: string) => void): Promise<number> {
  const datasetFile = path.resolve(required(parsed, "--dataset"));
  const protocol = await readSwebenchProtocol(deps.protocolFile ?? swebenchProtocolPath);
  const { selection } = await loadSelection(datasetFile, protocol.seed, protocol.instances, protocol.pilotInstances);
  const ids = list(parsed.values.get("--instances")) ?? selection.pilot;
  const directory = path.resolve(required(parsed, "--out")), run = parsed.flags.has("--run");
  await mkdir(directory, { recursive: true });
  const written = await writeGoldPredictions(datasetFile, ids, path.join(directory, "predictions.jsonl"));
  out(`Wrote ${written} gold prediction(s) to ${path.join(directory, "predictions.jsonl")}\n`);
  const python = commandLine("--python", parsed.values.get("--python") ?? "python");
  const result = await runGoldHarness({ directory, datasetFile, python, maxWorkers: whole("--max-workers", parsed.values.get("--max-workers"), 1) ?? 4, instanceIds: ids, namespace: parsed.values.get("--namespace"), run, exec: deps.harnessExec, modelName: GOLD_MODEL_NAME });
  if (!result.report) { out(`Run this in ${directory} (Docker and swebench needed). It also pulls the instance images the run command needs:\n  ${renderCommand(result.command)}\nThen check that every id is in resolved_ids of ${path.basename(result.reportFile)}.\n`); return 0; }
  const bad = ids.filter(id => !result.report!.resolved.has(id));
  out(`${ids.length - bad.length} of ${ids.length} gold patches resolved.${bad.length ? ` Not resolved: ${bad.join(", ")}. Fix the setup before any model run.` : " The harness setup works."}\n`);
  return bad.length ? 1 : 0;
}

export async function main(argv: string[], deps: SwebenchDeps = {}): Promise<number> {
  const out = deps.stdout ?? ((text: string) => { process.stdout.write(text); });
  const err = deps.stderr ?? ((text: string) => { process.stderr.write(text); });
  if (argv[0] === "check") return checkMain(argv.slice(1), { stdout: out });
  let parsed: Parsed | "help";
  try { parsed = parseArguments(argv); } catch (error) { err(`${(error as Error).message}\n\n${USAGE}\n`); return 2; }
  if (parsed === "help") { out(USAGE + "\n"); return 0; }
  try {
    if (parsed.command === "select") return await selectCommand(parsed, out);
    if (parsed.command === "run") return await runCommand(parsed, deps, out, err);
    if (parsed.command === "grade") return await gradeCommand(parsed, deps, out, err);
    return await goldCommand(parsed, deps, out);
  } catch (error) {
    if (error instanceof ProtocolError || error instanceof UsageError || error instanceof DatasetError || error instanceof GradeError) { err(`${error.message}\n`); return 2; }
    err(`SWE-bench evaluation failed: ${redact((error as Error).message)}\n`);
    return 3;
  }
}

if (/^swebench\.(?:ts|js|mjs)$/.test(path.basename(process.argv[1] ?? ""))) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; setTimeout(() => process.exit(code), 5000).unref(); },
    error => { console.error(redact((error as Error).message)); process.exit(3); });
}
