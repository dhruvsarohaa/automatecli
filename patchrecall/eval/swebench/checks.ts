// The loop's checks and the CI-style judge. One interface, a Docker implementation that runs the repository's own related tests
// inside the instance's official SWE-bench image, and a stub for tests. Nothing here reads dataset tests: the tests are chosen
// from the candidate's changed paths alone (see repos.ts).
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execute, git, redact } from "../../server/process";
import { gitEnvironment, projectEnvironment } from "../../server/env";
import type { Command } from "../../server/types";
import type { AgentInstance } from "./agent-view";
import { rawDiff } from "./predictions";
import { instanceImage, layoutFor, selectTests, testCommand, type Change } from "./repos";

export type CheckOutcome = {
  passed: boolean;
  exitCode: number | null;
  /** The test targets that were run. Empty when nothing related to the change was found. */
  selected: string[];
  noTestsSelected: boolean;
  /** Set when the check itself could not run (image missing, Docker error, patch did not apply). Not a test failure. */
  infraError?: string;
  timedOut: boolean;
  notes: string[];
  outputTail: string;
  durationMs: number;
};

export type CheckRefs = { baseSha: string; /** Choose tests from base..this instead of base..HEAD. Verify's baseline phase uses it so both phases run the same tests. */ selectHeadSha?: string };

export interface CheckRunner {
  readonly id: string;
  /** What is written into every record about this runner. */
  describe(): Record<string, unknown>;
  /** The command the Workflow runs inside its worktree. Built from the agent view and git hashes only. */
  commandFor(instance: AgentInstance, refs: CheckRefs): Command;
  /** The same check on a finished candidate commit, in a fresh environment. This is the CI-style judge. */
  run(instance: AgentInstance, input: { projectDirectory: string; baseSha: string; candidateSha: string; scratchDirectory: string }): Promise<CheckOutcome>;
  /** Images or environments the runner needs and does not have. Empty means ready. */
  missing?(instances: readonly AgentInstance[]): Promise<string[]>;
}

/** Exit code the check command uses when it could not run. Test runners do not use it, and Docker uses it for its own errors. */
export const INFRA_EXIT_CODE = 125;

export type ContainerExec = (spec: Command, options: { input: string; timeoutMs: number; name?: string }) => Promise<{ code: number | null; output: string; timedOut: boolean }>;

/** The real thing: the docker CLI, with only the project environment (no API keys). A timeout also removes the container. */
export const dockerExec: ContainerExec = async (spec, options) => {
  const stop = () => { if (options.name) void execute({ command: spec.command, args: ["rm", "-f", options.name] }, { timeoutMs: 15_000, inheritEnv: false, env: projectEnvironment() }).catch(() => {}); };
  try {
    const result = await execute(spec, { input: options.input, timeoutMs: options.timeoutMs, inheritEnv: false, env: projectEnvironment() });
    return { code: result.code, output: result.output, timedOut: false };
  } catch (error) {
    stop();
    const captured = (error as { result?: { code: number | null; output: string } }).result;
    return { code: captured?.code ?? null, output: captured?.output ?? redact((error as Error).message), timedOut: /timed out/i.test((error as Error).message) };
  }
};

const shq = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/**
 * One line of shell for the container: activate the harness's environment, enter /testbed, apply the candidate diff that arrives on
 * stdin, run the tests under `timeout`. Setup failures exit 125. A pytest run that collected nothing (exit 5) counts as a pass of nothing.
 */
export function containerScript(command: string[], timeoutSeconds: number, runner: "pytest" | "django" | "sympy"): string {
  const failed = (message: string) => `{ echo ${shq(`[swebench-check] ${message}`)}; exit ${INFRA_EXIT_CODE}; }`;
  return [
    "git config --global --add safe.directory /testbed >/dev/null 2>&1",
    `source /opt/miniconda3/bin/activate && conda activate testbed && cd /testbed || ${failed("the environment could not be activated")}`,
    "cat > /tmp/candidate.patch",
    `if [ -s /tmp/candidate.patch ]; then git apply --whitespace=nowarn /tmp/candidate.patch || ${failed("the candidate diff does not apply to the base commit in the image")}; fi`,
    `timeout ${Math.max(1, Math.floor(timeoutSeconds))} ${command.map(shq).join(" ")}`,
    "rc=$?",
    ...(runner === "pytest" ? ["[ $rc -eq 5 ] && rc=0"] : []),
    `[ $rc -eq ${INFRA_EXIT_CODE} ] && rc=1`,
    "exit $rc",
  ].join("; ");
}

export type DockerSettings = { namespace: string; tag: string; arch: string; memory: string; cpus: string; timeoutSeconds: number; docker: string };
export const DEFAULT_DOCKER: DockerSettings = { namespace: "swebench", tag: "latest", arch: "x86_64", memory: "4g", cpus: "2", timeoutSeconds: 600, docker: "docker" };

export function containerSpec(instance: Pick<AgentInstance, "instanceId" | "repo">, targets: Parameters<typeof testCommand>[1], settings: DockerSettings, name: string): { spec: Command; image: string } {
  const layout = layoutFor(instance.repo), image = instanceImage(instance.instanceId, settings);
  const script = containerScript(testCommand(instance.repo, targets), settings.timeoutSeconds, layout.runner);
  return { image, spec: { command: settings.docker, args: ["run", "--rm", "-i", "--pull=never", "--name", name, "--network", "none", "--memory", settings.memory, "--cpus", settings.cpus, "--pids-limit", "1024", "--security-opt", "no-new-privileges", image, "bash", "-c", script] } };
}

const splitZ = (text: string) => text.split("\0").filter(Boolean);
async function changesBetween(repository: string, baseSha: string, headSha: string): Promise<Change[]> {
  const fields = splitZ(await git(repository, ["-c", "core.quotepath=false", "diff", "--no-renames", "--name-status", "-z", baseSha, headSha, "--"]));
  const changes: Change[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) changes.push({ status: fields[i], path: fields[i + 1] });
  return changes;
}
const filesAt = async (repository: string, sha: string) => splitZ(await git(repository, ["ls-tree", "-r", "--name-only", "-z", sha]));
const tail = (text: string) => text.slice(-6000);

/**
 * The whole check, run in a repository that holds both commits. Chooses tests from base..selectHead, keeps those that exist at `headSha`,
 * pipes base..head into a fresh container and runs them. `plan` returns the container command without running it.
 */
export async function runCheck(input: { instance: Pick<AgentInstance, "instanceId" | "repo">; repository: string; baseSha: string; headSha: string; selectHeadSha?: string; docker: DockerSettings; exec: ContainerExec; plan?: boolean }): Promise<CheckOutcome & { plan?: { image: string; spec: Command } }> {
  const started = Date.now();
  const base = { passed: false, exitCode: null as number | null, selected: [] as string[], noTestsSelected: false, timedOut: false, notes: [] as string[], outputTail: "", durationMs: 0 };
  const finish = (extra: Partial<CheckOutcome>): CheckOutcome => ({ ...base, ...extra, durationMs: Date.now() - started });
  try {
    const selectHead = input.selectHeadSha ?? input.headSha;
    const selection = selectTests(input.instance.repo, await changesBetween(input.repository, input.baseSha, selectHead), await filesAt(input.repository, selectHead));
    const present = selectHead === input.headSha ? undefined : await filesAt(input.repository, input.headSha);
    const here = (target: { path: string }) => !present ? true : target.path.endsWith("/") ? present.some(file => file.startsWith(target.path)) : present.includes(target.path);
    const targets = selection.targets.filter(here);
    const notes = [...selection.notes, ...selection.targets.filter(target => !here(target)).map(target => `${target.arg}: not present at the commit being tested`)];
    if (!targets.length) return finish({ passed: true, exitCode: 0, noTestsSelected: true, notes, outputTail: "No existing test relates to the changed files, so none was run." });
    const { spec, image } = containerSpec(input.instance, targets, input.docker, `automatecli-swebench-${randomUUID().slice(0, 8)}`);
    const selected = targets.map(target => target.arg);
    if (input.plan) return { ...finish({ passed: true, exitCode: 0, selected, notes }), plan: { image, spec } };
    const patch = await rawDiff(input.repository, input.baseSha, input.headSha);
    const result = await input.exec(spec, { input: patch, timeoutMs: (input.docker.timeoutSeconds + 120) * 1000, name: spec.args[spec.args.indexOf("--name") + 1] });
    if (result.code === null && !result.timedOut) return finish({ selected, notes, infraError: `Docker could not run the check: ${tail(result.output).slice(-400)}`, outputTail: tail(result.output) });
    if (result.timedOut) return finish({ selected, notes, timedOut: true, exitCode: null, outputTail: tail(result.output) });
    if (result.code === INFRA_EXIT_CODE) return finish({ selected, notes, exitCode: result.code, infraError: tail(result.output).slice(-600) || "The check could not run.", outputTail: tail(result.output) });
    return finish({ selected, notes, passed: result.code === 0, exitCode: result.code, outputTail: tail(result.output) });
  } catch (error) {
    return finish({ infraError: redact((error as Error).message).slice(0, 600) });
  }
}

/** Where the `check` subcommand lives, so the Workflow can run it as an ordinary command in its worktree. */
export const CLI_ENTRY = fileURLToPath(new URL("../../cli/swebench.ts", import.meta.url));
function tsxLoader(): string[] {
  try { return ["--import", import.meta.resolve("tsx")]; } catch { return ["--import", "tsx"]; }
}

export class DockerCheckRunner implements CheckRunner {
  readonly id = "docker";
  readonly settings: DockerSettings;
  constructor(settings: Partial<DockerSettings> = {}, private readonly exec: ContainerExec = dockerExec) { this.settings = { ...DEFAULT_DOCKER, ...settings }; }
  describe() { const { namespace, tag, arch, memory, cpus, timeoutSeconds } = this.settings; return { id: this.id, namespace, tag, arch, memory, cpus, timeoutSeconds, network: "none" }; }
  commandFor(instance: AgentInstance, refs: CheckRefs): Command {
    const s = this.settings;
    return { command: process.execPath, args: [...tsxLoader(), CLI_ENTRY, "check", "--instance-id", instance.instanceId, "--repo", instance.repo, "--base", refs.baseSha, ...(refs.selectHeadSha ? ["--select-head", refs.selectHeadSha] : []),
      "--timeout", String(s.timeoutSeconds), "--namespace", s.namespace, "--tag", s.tag, "--arch", s.arch, "--memory", s.memory, "--cpus", s.cpus, "--docker", s.docker] };
  }
  async run(instance: AgentInstance, input: { projectDirectory: string; baseSha: string; candidateSha: string; scratchDirectory: string }): Promise<CheckOutcome> {
    return runCheck({ instance, repository: input.projectDirectory, baseSha: input.baseSha, headSha: input.candidateSha, docker: this.settings, exec: this.exec });
  }
  async missing(instances: readonly AgentInstance[]): Promise<string[]> {
    const absent: string[] = [];
    for (const instance of instances) {
      const image = instanceImage(instance.instanceId, this.settings);
      const result = await this.exec({ command: this.settings.docker, args: ["image", "inspect", image] }, { input: "", timeoutMs: 60_000 });
      if (result.code !== 0) absent.push(image);
    }
    return absent;
  }
}

/** For tests: runs a plain command in place of the container and treats any candidate as in range. No Docker, no Python. */
export class StubCheckRunner implements CheckRunner {
  readonly id = "stub";
  constructor(private readonly command: Command, private readonly options: { infraFailure?: string; selected?: string[] } = {}) {}
  describe() { return { id: this.id, command: this.command }; }
  commandFor(): Command { return { command: this.command.command, args: [...this.command.args] }; }
  async run(_instance: AgentInstance, input: { projectDirectory: string; baseSha: string; candidateSha: string; scratchDirectory: string }): Promise<CheckOutcome> {
    const started = Date.now();
    if (this.options.infraFailure) return { passed: false, exitCode: INFRA_EXIT_CODE, selected: [], noTestsSelected: false, infraError: this.options.infraFailure, timedOut: false, notes: [], outputTail: this.options.infraFailure, durationMs: 0 };
    await mkdir(path.dirname(input.scratchDirectory), { recursive: true });
    await execute({ command: "git", args: ["clone", "--quiet", "--no-hardlinks", "--no-checkout", input.projectDirectory, input.scratchDirectory] }, { timeoutMs: 120_000, inheritEnv: false, env: gitEnvironment() });
    await git(input.scratchDirectory, ["-c", "advice.detachedHead=false", "checkout", "--quiet", "--detach", input.candidateSha]);
    let code: number | null, output: string;
    try { const result = await execute(this.command, { cwd: input.scratchDirectory, timeoutMs: 60_000, inheritEnv: false, env: { ...projectEnvironment(), CI: "true" } }); code = result.code; output = result.output; }
    catch (error) { code = (error as { result?: { code: number | null } }).result?.code ?? null; output = redact((error as Error).message); }
    return { passed: code === 0, exitCode: code, selected: this.options.selected ?? ["stub"], noTestsSelected: false, timedOut: false, notes: [], outputTail: tail(output), durationMs: Date.now() - started };
  }
}

/** `swebench check ...`: the command the Workflow runs in its worktree. Exit 0 pass, 125 could not run, anything else a failing test. */
export async function checkMain(argv: string[], deps: { exec?: ContainerExec; stdout?: (text: string) => void; cwd?: string } = {}): Promise<number> {
  const out = deps.stdout ?? ((text: string) => { process.stdout.write(text); });
  const values = new Map<string, string>(); let plan = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--print-plan") { plan = true; continue; }
    if (!argv[i].startsWith("--") || argv[i + 1] === undefined) { out(`[swebench-check] bad argument ${argv[i]}\n`); return INFRA_EXIT_CODE; }
    values.set(argv[i], argv[++i]);
  }
  const need = (flag: string) => values.get(flag) ?? "";
  const id = need("--instance-id"), repo = need("--repo"), base = need("--base"), selectHead = values.get("--select-head");
  if (!/^[A-Za-z0-9_.-]+__[A-Za-z0-9_.-]+-\d+$/.test(id) || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) || !/^[0-9a-f]{40}$/.test(base) || (selectHead !== undefined && !/^[0-9a-f]{40}$/.test(selectHead))) { out("[swebench-check] bad instance id, repository or commit\n"); return INFRA_EXIT_CODE; }
  const word = (flag: string, fallback: string, pattern = /^[A-Za-z0-9_.:/-]+$/) => { const value = values.get(flag) ?? fallback; if (!pattern.test(value)) throw new Error(`bad ${flag}`); return value; };
  try {
    const docker: DockerSettings = { namespace: word("--namespace", DEFAULT_DOCKER.namespace), tag: word("--tag", DEFAULT_DOCKER.tag), arch: word("--arch", DEFAULT_DOCKER.arch), memory: word("--memory", DEFAULT_DOCKER.memory, /^\d+[kmg]?$/i), cpus: word("--cpus", DEFAULT_DOCKER.cpus, /^\d+(\.\d+)?$/), docker: word("--docker", DEFAULT_DOCKER.docker), timeoutSeconds: Number(word("--timeout", String(DEFAULT_DOCKER.timeoutSeconds), /^\d+$/)) };
    const cwd = deps.cwd ?? process.cwd();
    const headSha = await git(cwd, ["rev-parse", "--verify", "HEAD^{commit}"]);
    const result = await runCheck({ instance: { instanceId: id, repo }, repository: cwd, baseSha: base, headSha, selectHeadSha: selectHead, docker, exec: deps.exec ?? dockerExec, plan });
    out(`[swebench-check] image ${instanceImage(id, docker)}; selected: ${result.selected.length ? result.selected.join(" ") : "(none)"}\n`);
    for (const note of result.notes) out(`[swebench-check] note: ${note}\n`);
    if (plan && result.plan) { out(JSON.stringify(result.plan) + "\n"); return 0; }
    out(result.outputTail.endsWith("\n") ? result.outputTail : result.outputTail + "\n");
    if (result.infraError) { out(`[swebench-check] could not run: ${result.infraError}\n`); return INFRA_EXIT_CODE; }
    if (result.timedOut) { out("[swebench-check] timed out\n"); return 124; }
    return result.exitCode === INFRA_EXIT_CODE ? 1 : result.exitCode ?? 1;
  } catch (error) {
    out(`[swebench-check] could not run: ${redact((error as Error).message)}\n`);
    return INFRA_EXIT_CODE;
  }
}
