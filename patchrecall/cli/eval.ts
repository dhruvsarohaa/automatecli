// `npm run eval`: runs the evaluation described in evaluation/PROTOCOL.md. See that file for what is measured and why.
import path from "node:path";
import { getDataRoot } from "../server/store";
import { loadCredentials } from "../server/credentials";
import { redact } from "../server/process";
import { savedState } from "./automatecli";
import { effectiveCodingConnection } from "../server/context-policy";
import { assertMayRun, protocolCommitted, protocolPath, ProtocolError, readProtocol } from "../eval/protocol";
import { automatecliProvenance, buildPlan, prepareFixtures, runEvaluation } from "../eval/evaluate";
import { defaultFixturesDirectory, listFixtureIds, loadFixture, repositoryRoot } from "../eval/fixtures";
import { CONDITIONS, type Condition } from "../eval/runner";

export class UsageError extends Error {}

export const USAGE = `Usage: npm run eval -- [options]

Runs each fixture under each condition through the app's real Workflow, scores the final commit with the hidden test in a fresh
checkout, and records one JSON line per run in evaluation/runs/<timestamp>/runs.jsonl. Read evaluation/PROTOCOL.md first.

  --pilot                 Allow a run while the protocol still has TBD placeholders. Every record and summary is labelled pilot.
  --dry-run               Print the plan and exit. Runs nothing and writes nothing.
  --fixtures <ids>        Comma-separated fixture ids. Default: every fixture whose hidden test fails on the starting code. Pilot only.
  --conditions <names>    Comma-separated: agent-alone, loop. Default: both. Pilot only.
  --repeats <n>           Runs per fixture and condition. Default: the protocol's number (pilot: 1).
  --max-attempts <n>      Attempts for the loop condition (at least 2). Default: the protocol's number (3).
  --settings <dir>        App data directory to read settings and credentials from (read-only). Default: the app's own.
  --out <dir>             Where to write runs.jsonl, summary.json, summary.md and artifacts/. Default: evaluation/runs/<timestamp>.
  --reviewer local|hosted How verify reviews the patch, as in \`automatecli verify\`. Default: the reviewer in the saved settings.
  --review-model <name>   Local reviewer model (with --reviewer local).
  --review-endpoint <url> Local reviewer endpoint (with --reviewer local).
  --smart-context on|off  Whether the app plans before editing. Default off, so the conditions differ only in attempts and feedback. Pilot only.
  --max-consecutive-invalid <n>  Stop after this many invalid runs in a row. Default 5.
  --keep-temp             Keep each run's temporary directory.
  --allow-account-cli     Allow an account CLI as the coding agent. Refused by default: it uses your subscription and has full
                          shell access, so it could find the hidden tests on disk.

Exit codes: 0 every run valid, 1 some run invalid (results are still written), 2 refused or usage error, 3 unexpected error.`;

export type EvalCliOptions = {
  pilot: boolean; dryRun: boolean; fixtures?: string[]; conditions?: Condition[]; repeats?: number; maxAttempts?: number; settings?: string; out?: string;
  reviewer?: "local" | "hosted"; reviewModel?: string; reviewEndpoint?: string; smartContext?: boolean; maxConsecutiveInvalid: number; keepTemp: boolean; allowAccountCli?: boolean;
};

const integer = (flag: string, value: string, minimum: number) => {
  if (!/^\d+$/.test(value) || Number(value) < minimum) throw new UsageError(`${flag} needs a whole number of at least ${minimum}.`);
  return Number(value);
};

export function parseArguments(argv: string[]): EvalCliOptions | "help" {
  const options: EvalCliOptions = { pilot: false, dryRun: false, maxConsecutiveInvalid: 5, keepTemp: false };
  const seen = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const equals = argv[i].startsWith("--") ? argv[i].indexOf("=") : -1;
    const flag = equals > 0 ? argv[i].slice(0, equals) : argv[i];
    if (flag === "--help" || flag === "-h") return "help";
    if (flag === "--pilot") { options.pilot = true; continue; }
    if (flag === "--dry-run") { options.dryRun = true; continue; }
    if (flag === "--keep-temp") { options.keepTemp = true; continue; }
    if (flag === "--allow-account-cli") { options.allowAccountCli = true; continue; }
    if (!["--fixtures", "--conditions", "--repeats", "--max-attempts", "--settings", "--out", "--reviewer", "--review-model", "--review-endpoint", "--smart-context", "--max-consecutive-invalid"].includes(flag)) throw new UsageError(`Unknown option "${argv[i]}".`);
    const value = equals > 0 ? argv[i].slice(equals + 1) : argv[++i];
    if (value === undefined || value === "") throw new UsageError(`${flag} needs a value.`);
    if (seen.has(flag)) throw new UsageError(`${flag} was given more than once.`);
    seen.add(flag);
    switch (flag) {
      case "--fixtures": options.fixtures = [...new Set(value.split(",").map(item => item.trim()).filter(Boolean))]; break;
      case "--conditions": {
        const names = [...new Set(value.split(",").map(item => item.trim()).filter(Boolean))];
        const unknown = names.filter(name => !(CONDITIONS as readonly string[]).includes(name));
        if (unknown.length || !names.length) throw new UsageError(`--conditions takes ${CONDITIONS.join(" and/or ")}, not "${unknown.join(", ") || value}".`);
        options.conditions = names as Condition[]; break;
      }
      case "--repeats": options.repeats = integer(flag, value, 1); break;
      case "--max-attempts": options.maxAttempts = integer(flag, value, 2); break;
      case "--max-consecutive-invalid": options.maxConsecutiveInvalid = integer(flag, value, 1); break;
      case "--settings": options.settings = value; break;
      case "--out": options.out = value; break;
      case "--reviewer": if (value !== "local" && value !== "hosted") throw new UsageError(`--reviewer must be "local" or "hosted", not "${value}".`); options.reviewer = value; break;
      case "--review-model": options.reviewModel = value; break;
      case "--review-endpoint": options.reviewEndpoint = value; break;
      case "--smart-context": if (value !== "on" && value !== "off") throw new UsageError(`--smart-context must be "on" or "off", not "${value}".`); options.smartContext = value === "on"; break;
    }
  }
  if ((options.reviewModel || options.reviewEndpoint) && options.reviewer !== "local") throw new UsageError("--review-model and --review-endpoint only apply with --reviewer local.");
  return options;
}

export type EvalDeps = { stdout?: (text: string) => void; stderr?: (text: string) => void; /** Tests point at their own protocol file. */ protocolFile?: string };

export async function main(argv: string[], deps: EvalDeps = {}): Promise<number> {
  const out = deps.stdout ?? ((text: string) => { process.stdout.write(text); });
  const err = deps.stderr ?? ((text: string) => { process.stderr.write(text); });
  let options: EvalCliOptions | "help";
  try { options = parseArguments(argv); } catch (error) { err(`${(error as Error).message}\n\n${USAGE}\n`); return 2; }
  if (options === "help") { out(USAGE + "\n"); return 0; }
  try {
    const protocol = await readProtocol(deps.protocolFile);
    const committed = await protocolCommitted(deps.protocolFile);
    const registered = !options.pilot;
    if (registered && !options.dryRun) {
      assertMayRun(protocol, { pilot: false, committed });
      const narrowed = (["fixtures", "conditions", "smartContext"] as const).filter(name => options[name] !== undefined);
      if (narrowed.length) throw new ProtocolError(`Refusing to run: a registered run uses every valid fixture, both conditions and the protocol's settings, so --${narrowed.join(", --").replace("smartContext", "smart-context")} is pilot-only. Pass --pilot.`);
    }
    const repeats = options.repeats ?? (registered ? protocol.repeats : undefined) ?? 1;
    const maxAttempts = options.maxAttempts ?? protocol.loopMaxAttempts ?? 3;
    if (registered && !options.dryRun && (repeats !== protocol.repeats || maxAttempts !== (protocol.loopMaxAttempts ?? 3))) throw new ProtocolError(`Refusing to run: the protocol registers ${protocol.repeats} repeat(s) and ${protocol.loopMaxAttempts ?? 3} loop attempts; the options give ${repeats} and ${maxAttempts}.`);
    const appData = path.resolve(options.settings ?? getDataRoot());
    const conditions = options.conditions ?? [...CONDITIONS];
    const smartContext = options.smartContext ?? false;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const outDirectory = path.resolve(options.out ?? path.join(repositoryRoot, "evaluation", "runs", `${options.pilot ? "pilot-" : ""}${stamp}`));

    let model = "(settings not readable)", engine = "", accountCli = false;
    try { const settings = (await savedState(appData)).settings; model = settings.model || "none configured"; engine = settings.engineRegistry?.repair ?? ""; accountCli = effectiveCodingConnection(settings)?.mode === "account"; } catch { /* the plan still prints; a real run reports this as an invalid run */ }
    // An account CLI runs on the user's subscription with full shell access, so it could read the hidden tests anywhere on disk.
    if (accountCli && !options.allowAccountCli && !options.dryRun) throw new ProtocolError(`Refusing to run: the saved settings in ${appData} use an account CLI as the coding agent. It runs on your own subscription and can search the whole disk, including the hidden tests. Choose an API or local model, point --settings at other settings, or pass --allow-account-cli to accept both.`);
    if (registered && !options.dryRun && protocol.model && model !== protocol.model) throw new ProtocolError(`Refusing to run: the protocol registers the model "${protocol.model}" but the saved settings use "${model}".`);

    if (options.dryRun) {
      const ids = options.fixtures ?? await listFixtureIds(defaultFixturesDirectory);
      const fixtures = await Promise.all(ids.map(id => loadFixture(id)));
      const plan = buildPlan(fixtures, conditions, repeats);
      const lines = [
        `AutomateCLI evaluation plan (dry run: nothing was run, nothing was written)`,
        `Mode: ${options.pilot ? "PILOT (records are labelled pilot)" : "registered"}`,
        `Protocol: ${protocol.path}`, `  sha256 ${protocol.sha256}, ${committed ? "committed" : "not committed or modified"}`,
        protocol.placeholders.length ? `  ${protocol.placeholders.length} TBD placeholder(s) remain, so a registered run would be refused:\n${protocol.placeholders.map(item => `    line ${item.line}: ${item.text}`).join("\n")}` : `  no placeholders; registered model ${protocol.model ?? "(none)"}, repeats ${protocol.repeats ?? "(none)"}`,
        `Settings: read-only from ${appData}; model ${model}${engine ? `, repair engine ${engine}` : ""}`,
        ...(accountCli ? [`  The coding agent is an account CLI. A real run is refused unless --allow-account-cli is passed.`] : []),
        `Conditions: ${conditions.map(name => name === "agent-alone" ? "agent-alone (1 attempt, no feedback)" : `loop (up to ${maxAttempts} attempts, check output fed back)`).join("; ")}`,
        `Repeats: ${repeats}; smart context: ${smartContext ? "on" : "off"}; verify reviewer: ${options.reviewer ?? "saved settings"}`,
        `Fixtures: ${fixtures.length}${options.fixtures ? "" : " (all; a real run drops any whose hidden test already passes on the starting code)"}`,
        `Output: ${outDirectory}`, `Planned runs: ${plan.length}`, "",
        ...plan.map((item, index) => `  ${String(index + 1).padStart(3)}. ${item.fixture.id}  ${item.condition.padEnd(11)} repeat ${item.repeat}`), "",
      ];
      out(lines.join("\n") + "\n");
      return 0;
    }

    await loadCredentials(appData);
    const provenance = await automatecliProvenance(protocol.sha256, committed);
    err(`${options.pilot ? "PILOT run. " : ""}Writing to ${outDirectory}\n`);
    const result = await runEvaluation({
      fixtureIds: options.fixtures, conditions, repeats, maxAttempts, maxConsecutiveInvalid: options.maxConsecutiveInvalid, outDirectory, pilot: options.pilot, smartContext,
      appDataDirectory: appData, provenance, keepTemporary: options.keepTemp,
      verifyReviewer: options.reviewer ? { reviewer: options.reviewer, model: options.reviewModel, endpoint: options.reviewEndpoint } : undefined,
      log: line => err(line + "\n"),
    });
    const invalid = result.records.filter(record => !record.valid).length;
    out(`${result.records.length} of ${result.plan.length} planned run(s) recorded; ${invalid} invalid.\nsummary: ${path.join(result.directory, "summary.md")}\nrecords: ${path.join(result.directory, "runs.jsonl")}\n`);
    return invalid ? 1 : 0;
  } catch (error) {
    if (error instanceof ProtocolError || error instanceof UsageError) { err(`${error.message}\n`); return 2; }
    err(`Evaluation failed: ${redact((error as Error).message)}\n`);
    return 3;
  }
}

if (/^eval\.(?:ts|js|mjs)$/.test(path.basename(process.argv[1] ?? ""))) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; setTimeout(() => process.exit(code), 5000).unref(); },
    error => { console.error(redact((error as Error).message)); process.exit(3); });
}

export { protocolPath };
