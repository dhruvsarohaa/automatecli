// Headless AutomateCLI: `verify` judges a patch made by anyone with the same Workflow as the app, in its own private store.
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { Store, getDataRoot } from "../server/store";
import { Workflow } from "../server/workflow";
import { inspectProject } from "../server/projects";
import { loadCredentials } from "../server/credentials";
import { LocalSecretResolver } from "../server/adapters/local-secrets";
import { execute, git, redact } from "../server/process";
import { explainError } from "../server/user-errors";
import { gitEnvironment } from "../server/env";
import { loopbackModel } from "../server/context-policy";
import { openaiEndpoint } from "../server/model-endpoint";
import { hostedReviewerCredentialNames, hostedReviewerProblem, openForHostedReview } from "../server/reviewer-route";
import { resolveVerifyRefs } from "../server/verify";
import type { ReviewEngine } from "../server/engines";
import type { SecretResolver } from "../server/ports";
import type { Command, Project, ReviewerKind, Run, Settings, VerifyVerdict } from "../server/types";

export class UsageError extends Error {}
export type VerifyOptions = { repo: string; head: string; base?: string; json: boolean; out?: string; checks: Command[]; keepWorktree: boolean; reviewer?: "local" | "hosted"; reviewEndpoint?: string; reviewModel?: string };
export type VerifyDeps = {
  /** Tests inject a reviewer and settings; otherwise the saved settings are read (never written) and the saved reviewer is used. */
  reviewEngine?: ReviewEngine;
  settings?: Settings;
  secrets?: SecretResolver;
  /** Where the app keeps its settings and credentials. Defaults to the app's data directory, which is only read. */
  appDataDirectory?: string;
  /** This invocation's own store. Defaults to <app data>/cli-runs/<timestamp>-<id>, so it never writes the app's store. */
  runsDirectory?: string;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
};
export type VerifyOutcome = { exitCode: 0 | 1 | 2 | 3; verdict?: VerifyVerdict; runId?: string; directory?: string; evidenceJson?: string; evidenceMarkdown?: string; files?: { json: string; markdown: string }; error?: string };

export const USAGE = `Usage: automatecli verify --head <ref> [--base <ref>] [--repo <path>] [--check "<command> <args...>"]... [--out <dir>] [--json] [--keep-worktree]
                        [--reviewer local --review-model <name> [--review-endpoint <url>] | --reviewer hosted]

Judges the patch between --base and --head with the app's own workflow: the configured checks at the base, the same checks at the head,
test-integrity flags and a review of exactly the head commit. Writes evidence.json and evidence.md.

  --head <ref>     Branch, tag or commit to verify (required). Ranges, ":" and leading "-" are refused.
  --base <ref>     An ancestor of the head. Defaults to the merge base of the repository's HEAD and the head.
  --repo <path>    Repository root. Defaults to the current directory. Your checkout is never modified.
  --check "<cmd>"  Replaces the detected checks; repeat for several. Split on whitespace with no shell: double quotes group
                   words, and there are no escapes, single quotes, variables, pipes or && chaining.
  --out <dir>      Also copy evidence.json and evidence.md into this directory.
  --json           Print evidence.json to stdout; the summary goes to stderr.
  --keep-worktree  Keep the run's worktree and branches instead of removing them afterwards.
  --reviewer local   Review with a model on this machine. Works under a local-only project policy; the diff never leaves the machine.
  --review-model <name>     The local model, for example qwen2.5-coder:7b. Needed unless the app's saved settings already name a
                            review model on a loopback endpoint.
  --review-endpoint <url>   An OpenAI-compatible endpoint on localhost, 127.0.0.1 or [::1]. Defaults to the saved loopback reviewer
                            endpoint, or http://127.0.0.1:11434/v1 (Ollama).
  --reviewer hosted  Opt in, for this run only, to sending the diff to the hosted reviewer saved in the app's settings (using its saved
                     credentials). The project is treated as scoped to the patch's changed files for this run. Nothing is saved.
  Without --reviewer the saved settings and the project's saved context policy apply unchanged. A local-only project with no local
  review model then ends Blocked.

Exit codes: 0 verified, 1 needs attention, 2 blocked, 3 usage or runtime error.`;

/** Splits a --check value without a shell: whitespace separates words and double quotes group them. */
export function parseCheck(text: string): Command {
  const words: string[] = []; let current = "", quoted = false, started = false;
  for (const char of text) {
    if (char === '"') { quoted = !quoted; started = true; }
    else if (!quoted && /\s/.test(char)) { if (started) words.push(current); current = ""; started = false; }
    else { current += char; started = true; }
  }
  if (quoted) throw new UsageError(`--check has an unclosed double quote: ${text}`);
  if (started) words.push(current);
  if (!words.length) throw new UsageError("--check needs a command, for example --check \"npm test\".");
  return { command: words[0], args: words.slice(1) };
}

/** A --review-endpoint must be OpenAI-compatible and on this machine, so a local review can never send a diff elsewhere. */
function loopbackEndpoint(value: string): string {
  let url: URL;
  try { url = openaiEndpoint(value); } catch (error) { throw new UsageError(`--review-endpoint: ${(error as Error).message} The endpoint must be on this machine (localhost, 127.0.0.1 or [::1]).`); }
  if (!loopbackModel({ mode: "local", provider: "compatible", baseUrl: url.href })) throw new UsageError(`--review-endpoint must be on this machine (localhost, 127.0.0.1 or [::1]), not ${url.hostname}. Use --reviewer hosted to send the diff to the hosted reviewer saved in the app.`);
  return url.href;
}

export function parseArguments(argv: string[]): VerifyOptions | "help" {
  if (argv[0] === "--help" || argv[0] === "-h" || argv[0] === "help") return "help";
  if (argv[0] !== "verify") throw new UsageError(argv[0] ? `Unknown command "${argv[0]}". The only command is verify.` : "Choose a command: verify.");
  const options: VerifyOptions = { repo: ".", head: "", json: false, checks: [], keepWorktree: false };
  const seen = new Set<string>();
  for (let i = 1; i < argv.length; i++) {
    const [flag, inline] = argv[i].startsWith("--") && argv[i].includes("=") ? [argv[i].slice(0, argv[i].indexOf("=")), argv[i].slice(argv[i].indexOf("=") + 1)] : [argv[i], undefined];
    if (flag === "--help" || flag === "-h") return "help";
    if (flag === "--json") { options.json = true; continue; }
    if (flag === "--keep-worktree") { options.keepWorktree = true; continue; }
    if (!["--repo", "--base", "--head", "--out", "--check", "--reviewer", "--review-endpoint", "--review-model"].includes(flag)) throw new UsageError(`Unknown option "${argv[i]}".`);
    const value = inline ?? argv[++i];
    if (value === undefined) throw new UsageError(`${flag} needs a value.`);
    if (flag === "--check") { options.checks.push(parseCheck(value)); continue; }
    if (seen.has(flag)) throw new UsageError(`${flag} was given more than once.`);
    seen.add(flag);
    if (flag === "--reviewer") {
      if (value !== "local" && value !== "hosted") throw new UsageError(`--reviewer must be "local" or "hosted", not "${value}".`);
      options.reviewer = value;
    } else if (flag === "--review-endpoint") options.reviewEndpoint = loopbackEndpoint(value);
    else if (flag === "--review-model") {
      if (!value.trim()) throw new UsageError("--review-model needs a model name.");
      options.reviewModel = value.trim();
    } else if (flag === "--repo") options.repo = value; else if (flag === "--base") options.base = value; else if (flag === "--head") options.head = value; else options.out = value;
  }
  if (!options.head) throw new UsageError("--head is required: the branch, tag or commit to verify.");
  for (const flag of ["reviewEndpoint", "reviewModel"] as const) if (options[flag] !== undefined && options.reviewer !== "local") throw new UsageError(`--${flag === "reviewEndpoint" ? "review-endpoint" : "review-model"} only applies with --reviewer local.`);
  if (options.checks.length > 8) throw new UsageError("Use at most 8 --check values.");
  return options;
}

/** Read-only: AutomateCLI's saved settings and project policies, migrated the way the app loads them. */
export async function savedState(directory: string): Promise<{ settings: Settings; projects: Project[] }> {
  const snapshot = new Store(directory, { readOnly: true });
  try { await snapshot.load(); return { settings: snapshot.data.settings, projects: snapshot.data.projects }; }
  finally { await snapshot.close(); }
}
const DEFAULT_REVIEW_ENDPOINT = "http://127.0.0.1:11434/v1";
const REVIEWER_HINT = "To get a verdict, run verify with --reviewer local --review-model <name> (a model on this machine) or --reviewer hosted (sends the diff to the hosted reviewer saved in the app's settings).";

/** In-memory settings that review with a model on this machine. The project's context policy is not touched. */
function localReviewerSettings(settings: Settings, options: VerifyOptions): Settings {
  const saved = settings.modelReview;
  const savedLocal = saved?.baseUrl && loopbackModel({ mode: "local", provider: "compatible", baseUrl: saved.baseUrl }) ? saved : undefined;
  const model = options.reviewModel ?? (savedLocal?.model?.trim() || "");
  if (!model) throw new UsageError("--reviewer local needs a model: pass --review-model <name>, or choose a review model on a loopback endpoint in the app's Connections.");
  return { ...settings, engineRegistry: { ...settings.engineRegistry, review: "local-model" }, modelReview: { baseUrl: openaiEndpoint(options.reviewEndpoint ?? savedLocal?.baseUrl ?? DEFAULT_REVIEW_ENDPOINT).href, model } };
}
/**
 * The in-memory project for --reviewer hosted: opened up for this review only, as scoped to the patch's own changed files.
 * It is never written back; the app's saved state is only read.
 */
async function hostedProject(project: Project, settings: Settings, options: VerifyOptions, secrets: SecretResolver): Promise<Project> {
  const refs = await resolveVerifyRefs(project.path, { head: options.head, base: options.base });
  const changed = (await git(project.path, ["diff", "--name-only", "-z", refs.baseSha, refs.headSha, "--"])).split("\0").filter(Boolean);
  const opened = openForHostedReview(project, changed);
  const routeProblem = hostedReviewerProblem(settings, opened, () => true);
  if (routeProblem) throw new UsageError(routeProblem);
  const present = new Map(await Promise.all(hostedReviewerCredentialNames(settings, opened).map(async name => [name, Boolean(await secrets.resolve(name))] as const)));
  const problem = hostedReviewerProblem(settings, opened, name => present.get(name) === true);
  if (problem) throw new UsageError(problem);
  return opened;
}
const samePath = (a: string, b: string) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
const noMemory = { request: async () => { throw new Error("Verification does not use memory."); } };
async function removeRunGit(project: Project, run: Run) {
  const quietly = (args: string[]) => execute({ command: "git", args }, { cwd: project.path, timeoutMs: 300_000, inheritEnv: false, env: gitEnvironment() }).catch(() => undefined);
  await quietly(["worktree", "remove", "--force", run.worktree]);
  for (const branch of [run.branch, run.comparisonBranch]) if (branch) await quietly(["branch", "-D", branch]);
}

/** Runs one verification through Workflow.createVerify and reports its outcome. Never throws; failures are exit code 3. */
export async function runVerify(options: VerifyOptions, deps: VerifyDeps = {}): Promise<VerifyOutcome> {
  const appData = deps.appDataDirectory ?? getDataRoot();
  const secrets = deps.secrets ?? new LocalSecretResolver(appData);
  let workflow: Workflow | undefined, project: Project | undefined, run: Run | undefined, store: Store | undefined;
  try {
    const saved = deps.settings ? { settings: deps.settings, projects: [] as Project[] } : await savedState(appData);
    if (!deps.settings && !deps.secrets) await loadCredentials(appData);
    store = new Store(deps.runsDirectory ?? path.join(appData, "cli-runs", `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`));
    await store.load();
    const settings = options.reviewer === "local" ? localReviewerSettings(saved.settings, options) : saved.settings;
    store.data.settings = settings;
    project = await inspectProject(path.resolve(options.repo));
    // Inherit what the app already knows about who may see this repository's code; never loosen it.
    const known = saved.projects.find(item => item?.path && samePath(item.path, project!.path));
    if (known) for (const key of ["contextPolicy", "visibility", "contextPaths", "allowHostedReview"] as const) if (known[key] !== undefined) Object.assign(project, { [key]: known[key] });
    if (options.checks.length) Object.assign(project, { checks: options.checks, autoConfigure: false });
    if (options.reviewer === "hosted") project = await hostedProject(project, settings, options, secrets);
    store.data.projects = [project]; await store.save();
    // Results belong to this invocation's Store; credentials belong to the selected app profile.
    workflow = new Workflow(store, noMemory, undefined, deps.reviewEngine, undefined, { secrets });
    const reviewer: { kind: ReviewerKind; hint?: string } = options.reviewer ? { kind: options.reviewer } : { kind: "saved-settings", hint: REVIEWER_HINT };
    run = await workflow.createVerify(project, { head: options.head, base: options.base, reviewer });
    await workflow.activeTasks.get(run.id);
    const directory = workflow.artifacts(run);
    const verdict = run.verify?.verdict;
    const evidenceJson = await readFile(path.join(directory, "evidence.json"), "utf8").catch(() => undefined);
    const evidenceMarkdown = await readFile(path.join(directory, "evidence.md"), "utf8").catch(() => undefined);
    if (!verdict || evidenceJson === undefined || evidenceMarkdown === undefined) return { exitCode: 3, runId: run.id, directory, verdict, error: redact(run.error || "Verification finished without writing its evidence.") };
    let files = { json: path.join(directory, "evidence.json"), markdown: path.join(directory, "evidence.md") };
    if (options.out) {
      const out = path.resolve(options.out);
      await mkdir(out, { recursive: true });
      await copyFile(files.json, path.join(out, "evidence.json")); await copyFile(files.markdown, path.join(out, "evidence.md"));
      files = { json: path.join(out, "evidence.json"), markdown: path.join(out, "evidence.md") };
    }
    return { exitCode: ({ verified: 0, needs_attention: 1, blocked: 2 } as const)[verdict.status], verdict, runId: run.id, directory, evidenceJson, evidenceMarkdown, files };
  } catch (error) {
    return { exitCode: 3, runId: run?.id, error: redact(explainError(error, { step: "verifying" })) };
  } finally {
    await workflow?.shutdown().catch(() => {});
    if (project && run && !options.keepWorktree) await removeRunGit(project, run);
    try { await store?.close(); }
    catch (error) { return { exitCode: 3, runId: run?.id, error: redact(`Verification state could not be saved: ${(error as Error).message}`) }; }
  }
}

export async function main(argv: string[], deps: VerifyDeps = {}): Promise<number> {
  const out = deps.stdout ?? ((text: string) => { process.stdout.write(text); });
  const err = deps.stderr ?? ((text: string) => { process.stderr.write(text); });
  let options: VerifyOptions | "help";
  try { options = parseArguments(argv); }
  catch (error) { err(`${(error as Error).message}\n\n${USAGE}\n`); return 3; }
  if (options === "help") { out(USAGE + "\n"); return 0; }
  const outcome = await runVerify(options, deps);
  if (outcome.exitCode === 3 || !outcome.verdict) { err(`Verification could not run: ${outcome.error ?? "unknown error"}\n`); return 3; }
  const { verdict } = outcome;
  const summary = [`Verdict: ${verdict.status.replace("_", " ")}`, ...verdict.reasons.map(reason => `  - ${reason}`), `Evidence: ${outcome.files!.markdown}`, `          ${outcome.files!.json}`, ""].join("\n");
  if (options.json) { out(outcome.evidenceJson!); err(summary); } else out(summary);
  return outcome.exitCode;
}

if (/^automatecli\.(?:ts|js|mjs)$/.test(path.basename(process.argv[1] ?? ""))) {
  // Let output drain instead of exiting abruptly, but never hang on a stray handle.
  main(process.argv.slice(2)).then(code => { process.exitCode = code; setTimeout(() => process.exit(code), 5000).unref(); },
    error => { console.error(redact(explainError(error, { step: "verifying" }))); process.exit(3); });
}
