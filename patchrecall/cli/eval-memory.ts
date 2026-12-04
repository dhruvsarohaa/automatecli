// `npm run eval:memory`: runs the memory evaluation described in evaluation/memory/PROTOCOL.md. See that file for what is measured and why.
import path from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { renderRecallBench, runRecallBench } from "../eval/memory/recall-bench";
import { getDataRoot } from "../server/store";
import { loadCredentials } from "../server/credentials";
import { redact } from "../server/process";
import { savedState } from "./automatecli";
import { effectiveCodingConnection } from "../server/context-policy";
import { assertMayRunMemory, memoryProtocolPath, ProtocolError, protocolCommitted, readMemoryProtocol } from "../eval/memory/protocol";
import { buildMemoryPlan, prepareSequences, runMemoryEvaluation } from "../eval/memory/evaluate";
import { ARMS, ARM_NUMBER, donorMap, type Arm } from "../eval/memory/arms";
import { defaultSequencesDirectory, listSequenceIds, loadSequence } from "../eval/memory/sequences";
import { automatecliProvenance } from "../eval/evaluate";
import { repositoryRoot } from "../eval/fixtures";

export class UsageError extends Error {}

export const USAGE = `Usage: npm run eval:memory -- [options]

Runs each task sequence under each memory arm through the app's real Workflow, scores every task with hidden checks in a fresh
checkout, and records one JSON line per task run in evaluation/memory/runs/<timestamp>/runs.jsonl. Read evaluation/memory/PROTOCOL.md first.

  --pilot                 Allow a run while the protocol still has TBD placeholders. Every record and summary is labelled pilot.
  --dry-run               Print the plan and exit. Runs nothing and writes nothing.
  --check-sequences       Check that the hidden checks of every sequence behave as the protocol requires (needs no model), and exit.
  --recall-bench          Run the retrieval-only recall benchmark (fixed corpus and queries, needs no model, deterministic), print it, and exit.
                          With --out <dir> the numbers are also written to <dir>/recall-bench.json.
  --sequences <ids>       Comma-separated sequence ids. Default: every sequence whose checks are valid. Pilot only.
  --arms <names>          Comma-separated: no-memory, own-memory, other-memory. Default: all three. Pilot only. other-memory needs own-memory.
  --repeats <n>           Passes over every sequence and arm. Default: the protocol's number (pilot: 1).
  --max-attempts <n>      Attempts per task. Default: the protocol's number (3).
  --settings <dir>        App data directory to read settings and credentials from (read-only). Default: the app's own.
  --out <dir>             Where to write runs.jsonl, summary.json, summary.md, artifacts/ and donors/. Default: evaluation/memory/runs/<timestamp>.
  --max-consecutive-invalid <n>  Stop after this many invalid runs in a row. Default 5.
  --keep-temp             Keep each sequence run's temporary directory.
  --allow-account-cli     Allow an account CLI as the coding agent. Refused by default: it uses your subscription and has full
                          shell access, so it could find the hidden checks on disk.

The coding model and the change-run reviewer come from the saved settings. The reviewer must not be "none": the app saves a run as a
checked outcome only after a clean review, so without one there is no memory to test.

Exit codes: 0 every run valid, 1 some run invalid (results are still written), 2 refused or usage error, 3 unexpected error.`;

export type MemoryCliOptions = {
  pilot: boolean; dryRun: boolean; checkSequences: boolean; recallBench?: boolean; sequences?: string[]; arms?: Arm[]; repeats?: number; maxAttempts?: number; settings?: string; out?: string;
  maxConsecutiveInvalid: number; keepTemp: boolean; allowAccountCli?: boolean;
};

const integer = (flag: string, value: string, minimum: number) => {
  if (!/^\d+$/.test(value) || Number(value) < minimum) throw new UsageError(`${flag} needs a whole number of at least ${minimum}.`);
  return Number(value);
};

export function parseArguments(argv: string[]): MemoryCliOptions | "help" {
  const options: MemoryCliOptions = { pilot: false, dryRun: false, checkSequences: false, maxConsecutiveInvalid: 5, keepTemp: false };
  const seen = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const equals = argv[i].startsWith("--") ? argv[i].indexOf("=") : -1;
    const flag = equals > 0 ? argv[i].slice(0, equals) : argv[i];
    if (flag === "--help" || flag === "-h") return "help";
    if (flag === "--pilot") { options.pilot = true; continue; }
    if (flag === "--dry-run") { options.dryRun = true; continue; }
    if (flag === "--check-sequences") { options.checkSequences = true; continue; }
    if (flag === "--recall-bench") { options.recallBench = true; continue; }
    if (flag === "--keep-temp") { options.keepTemp = true; continue; }
    if (flag === "--allow-account-cli") { options.allowAccountCli = true; continue; }
    if (!["--sequences", "--arms", "--repeats", "--max-attempts", "--settings", "--out", "--max-consecutive-invalid"].includes(flag)) throw new UsageError(`Unknown option "${argv[i]}".`);
    const value = equals > 0 ? argv[i].slice(equals + 1) : argv[++i];
    if (value === undefined || value === "") throw new UsageError(`${flag} needs a value.`);
    if (seen.has(flag)) throw new UsageError(`${flag} was given more than once.`);
    seen.add(flag);
    switch (flag) {
      case "--sequences": options.sequences = [...new Set(value.split(",").map(item => item.trim()).filter(Boolean))]; break;
      case "--arms": {
        const names = [...new Set(value.split(",").map(item => item.trim()).filter(Boolean))];
        const unknown = names.filter(name => !(ARMS as readonly string[]).includes(name));
        if (unknown.length || !names.length) throw new UsageError(`--arms takes ${ARMS.join(", ")}, not "${unknown.join(", ") || value}".`);
        if (names.includes("other-memory") && !names.includes("own-memory")) throw new UsageError("--arms: other-memory takes its memory from own-memory runs, so own-memory has to be included.");
        options.arms = names as Arm[]; break;
      }
      case "--repeats": options.repeats = integer(flag, value, 1); break;
      case "--max-attempts": options.maxAttempts = integer(flag, value, 1); break;
      case "--max-consecutive-invalid": options.maxConsecutiveInvalid = integer(flag, value, 1); break;
      case "--settings": options.settings = value; break;
      case "--out": options.out = value; break;
    }
  }
  return options;
}

export type MemoryDeps = { stdout?: (text: string) => void; stderr?: (text: string) => void; /** Tests point at their own protocol file and sequences. */ protocolFile?: string; sequencesDirectory?: string };

export async function main(argv: string[], deps: MemoryDeps = {}): Promise<number> {
  const out = deps.stdout ?? ((text: string) => { process.stdout.write(text); });
  const err = deps.stderr ?? ((text: string) => { process.stderr.write(text); });
  const sequencesDirectory = deps.sequencesDirectory ?? defaultSequencesDirectory;
  let options: MemoryCliOptions | "help";
  try { options = parseArguments(argv); } catch (error) { err(`${(error as Error).message}\n\n${USAGE}\n`); return 2; }
  if (options === "help") { out(USAGE + "\n"); return 0; }
  try {
    if (options.recallBench) {
      // Retrieval only: a fixed corpus and fixed queries through the recall entry point. No model, no network, deterministic.
      const report = await runRecallBench();
      out(renderRecallBench(report) + "\n");
      if (options.out) { await mkdir(path.resolve(options.out), { recursive: true }); await writeFile(path.join(path.resolve(options.out), "recall-bench.json"), JSON.stringify(report, null, 2)); }
      return report.forbiddenRecalled ? 1 : 0;
    }
    if (options.checkSequences) {
      const { validity } = await prepareSequences(options.sequences, sequencesDirectory);
      for (const item of validity) out(`${item.valid ? "ok     " : "INVALID"} ${item.id}${item.reason ? `: ${item.reason}` : ` (${item.tasks.length} tasks: each hidden functional check fails at its starting state; the reference solution passes; the naive solution fails the convention check)`}\n`);
      return validity.every(item => item.valid) ? 0 : 1;
    }
    const protocol = await readMemoryProtocol(deps.protocolFile);
    const committed = await protocolCommitted(deps.protocolFile ?? memoryProtocolPath);
    const registered = !options.pilot;
    if (registered && !options.dryRun) {
      assertMayRunMemory(protocol, { pilot: false, committed });
      const narrowed = (["sequences", "arms"] as const).filter(name => options[name] !== undefined);
      if (narrowed.length) throw new ProtocolError(`Refusing to run: a registered run uses every valid sequence and all three arms, so --${narrowed.join(", --")} is pilot-only. Pass --pilot.`);
    }
    const repeats = options.repeats ?? (registered ? protocol.repeats : undefined) ?? 1;
    const maxAttempts = options.maxAttempts ?? protocol.maxAttempts ?? 3;
    if (registered && !options.dryRun && (repeats !== protocol.repeats || maxAttempts !== (protocol.maxAttempts ?? 3))) throw new ProtocolError(`Refusing to run: the protocol registers ${protocol.repeats} repeat(s) and ${protocol.maxAttempts ?? 3} attempt(s) per task; the options give ${repeats} and ${maxAttempts}.`);
    const appData = path.resolve(options.settings ?? getDataRoot());
    const arms = options.arms ?? [...ARMS];
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const outDirectory = path.resolve(options.out ?? path.join(repositoryRoot, "evaluation", "memory", "runs", `${options.pilot ? "pilot-" : ""}${stamp}`));

    let model = "(settings not readable)", engine = "", reviewer = "", accountCli = false;
    try { const settings = (await savedState(appData)).settings; model = settings.model || "none configured"; engine = settings.engineRegistry?.repair ?? ""; reviewer = settings.engineRegistry?.review || "greptile"; accountCli = effectiveCodingConnection(settings)?.mode === "account"; } catch { /* the plan still prints; a real run reports this as an invalid run */ }
    // An account CLI runs on the user's subscription with full shell access, so it could read the hidden checks anywhere on disk.
    if (accountCli && !options.allowAccountCli && !options.dryRun) throw new ProtocolError(`Refusing to run: the saved settings in ${appData} use an account CLI as the coding agent. It runs on your own subscription and can search the whole disk, including the hidden checks. Choose an API or local model, point --settings at other settings, or pass --allow-account-cli to accept both.`);
    if (reviewer === "none" && !options.dryRun) throw new ProtocolError(`Refusing to run: the saved settings in ${appData} use no review engine. The app saves a run as a checked outcome only after a clean review of the candidate, so arm 2 would have nothing to recall. Choose a reviewer in the app's settings.`);
    if (registered && !options.dryRun && protocol.model && model !== protocol.model) throw new ProtocolError(`Refusing to run: the protocol registers the model "${protocol.model}" but the saved settings use "${model}".`);
    if (registered && !options.dryRun && protocol.reviewer && reviewer !== protocol.reviewer) throw new ProtocolError(`Refusing to run: the protocol registers the change-run reviewer "${protocol.reviewer}" but the saved settings use "${reviewer}".`);

    if (options.dryRun) {
      const ids = options.sequences ?? await listSequenceIds(sequencesDirectory);
      const sequences = await Promise.all(ids.map(id => loadSequence(id, sequencesDirectory)));
      const { items, withoutDonor } = buildMemoryPlan(sequences, arms, repeats);
      const donors = donorMap(sequences);
      const lines = [
        `AutomateCLI memory evaluation plan (dry run: nothing was run, nothing was written)`,
        `Mode: ${options.pilot ? "PILOT (records are labelled pilot)" : "registered"}`,
        `Protocol: ${protocol.path}`, `  sha256 ${protocol.sha256}, ${committed ? "committed" : "not committed or modified"}`,
        protocol.placeholders.length ? `  ${protocol.placeholders.length} TBD placeholder(s) remain, so a registered run would be refused:\n${protocol.placeholders.map(item => `    line ${item.line}: ${item.text}`).join("\n")}` : `  no placeholders; registered model ${protocol.model ?? "(none)"}, repeats ${protocol.repeats ?? "(none)"}, reviewer ${protocol.reviewer ?? "(none)"}`,
        `Settings: read-only from ${appData}; model ${model}${engine ? `, repair engine ${engine}` : ""}${reviewer ? `, reviewer ${reviewer}` : ""}`,
        ...(accountCli ? [`  The coding agent is an account CLI. A real run is refused unless --allow-account-cli is passed.`] : []),
        ...(reviewer === "none" ? [`  The saved settings use no review engine. A real run is refused: without a clean review the app saves no outcome to recall.`] : []),
        `Arms: ${arms.map(arm => `${ARM_NUMBER[arm]} ${arm}`).join("; ")}`,
        `Repeats: ${repeats}; attempts per task: ${maxAttempts}`,
        `Sequences: ${sequences.length}${options.sequences ? "" : " (all; a real run drops any whose hidden checks do not behave as required)"}`,
        ...sequences.map(sequence => `  ${sequence.id}: ${sequence.tasks.length} tasks; donor for arm 3: ${donors.get(sequence.id) ?? "none (no arm 3)"}`),
        ...(withoutDonor.length ? [`  Without a donor, so without arm 3: ${withoutDonor.join(", ")}`] : []),
        `Output: ${outDirectory}`, `Planned sequence runs: ${items.length}; task runs: ${items.reduce((sum, item) => sum + item.sequence.tasks.length, 0)}`, "",
        ...items.map((item, index) => `  ${String(index + 1).padStart(3)}. ${item.sequence.id}  arm ${ARM_NUMBER[item.arm]} ${item.arm.padEnd(12)} repeat ${item.repeat}  (${item.sequence.tasks.length} tasks)`), "",
      ];
      out(lines.join("\n") + "\n");
      return 0;
    }

    await loadCredentials(appData);
    const provenance = await automatecliProvenance(protocol.sha256, committed);
    err(`${options.pilot ? "PILOT run. " : ""}Writing to ${outDirectory}\n`);
    const result = await runMemoryEvaluation({
      sequenceIds: options.sequences, sequencesDirectory, arms, repeats, maxAttempts, maxConsecutiveInvalid: options.maxConsecutiveInvalid, outDirectory, pilot: options.pilot,
      appDataDirectory: appData, provenance, keepTemporary: options.keepTemp, reviewerName: reviewer, decision: protocol.decision, log: line => err(line + "\n"),
    });
    const invalid = result.records.filter(record => !record.valid).length;
    out(`${result.records.length} task run(s) recorded; ${invalid} invalid.\ndecision: ${result.summary.decision.outcome}\nsummary: ${path.join(result.directory, "summary.md")}\nrecords: ${path.join(result.directory, "runs.jsonl")}\n`);
    return invalid ? 1 : 0;
  } catch (error) {
    if (error instanceof ProtocolError || error instanceof UsageError) { err(`${error.message}\n`); return 2; }
    err(`Memory evaluation failed: ${redact((error as Error).message)}\n`);
    return 3;
  }
}

if (/^eval-memory\.(?:ts|js|mjs)$/.test(path.basename(process.argv[1] ?? ""))) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; setTimeout(() => process.exit(code), 5000).unref(); },
    error => { console.error(redact((error as Error).message)); process.exit(3); });
}
