// `npm run doctor`: checks that this machine is ready for a first verified patch. Read-only, offline and fast.
// Every check gives pass, warn or fail and a one-line fix. Credentials are only ever checked for presence; no value is read into the output.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { defaults, getDataRoot, root as appRoot } from "../server/store";
import { credentialValue, loadCredentials, type CredentialName } from "../server/credentials";
import { effectiveCodingConnection } from "../server/context-policy";
import { findExecutable, redact } from "../server/process";
import { modelEndpoint } from "../server/model-endpoint";
import { savedState } from "./automatecli";
import { codingModelIsLocal, isLoopbackUrl, probeCodingModel, type ModelProbe } from "../server/model-probe";
import { ModelReviewEngine } from "../server/engines/model-review";
import type { Project, Settings } from "../server/types";

export type DoctorStatus = "pass" | "warn" | "fail";
export type DoctorCheck = { id: string; name: string; status: DoctorStatus; detail: string; fix?: string };
export type DoctorReport = { ok: boolean; summary: Record<DoctorStatus, number>; elapsedMs: number; checks: DoctorCheck[] };

export type RunResult = { ok: boolean; output: string };
/** Everything the checks look at. Tests replace these; the defaults touch only this machine and never the network. */
export type Probes = {
  platform: NodeJS.Platform;
  nodeVersion: string;
  /** The engines.node range from package.json, for example ">=24". */
  nodeRange: string;
  appRoot: string;
  dataDirectory: string;
  port: number;
  exists(file: string): boolean;
  findExecutable(name: string): string | null;
  run(command: string, args: string[], timeoutMs?: number): Promise<RunResult>;
  dataDirectoryWritable(directory: string): Promise<boolean>;
  portFree(port: number): Promise<boolean>;
  /** The saved settings, read only. Undefined when none were saved yet; an Error when they could not be read. */
  savedSettings(directory: string): Promise<Settings | undefined | Error>;
  credentialPresent(name: CredentialName): boolean;
  /** Where the engine installer records the commands it set up, as parsed JSON, or undefined. */
  installedCommands(): { aider?: { command?: string } } | undefined;
  /** Only with --live: send one tiny request to a model that runs on this machine, the way a run would. */
  live?: boolean;
  probeCodingModel?(settings: Settings): Promise<ModelProbe>;
  probeReviewer?(settings: Settings): Promise<{ ok: boolean; detail: string }>;
};

const PROBE_TIMEOUT_MS = 3_000;

export function defaultProbes(overrides: Partial<Probes> = {}): Probes {
  const packageRoot = overrides.appRoot ?? appRoot;
  const nodeRange = (() => { try { return JSON.parse(readFileSync(path.join(packageRoot, "package.json"), "utf8")).engines?.node ?? ""; } catch { return ""; } })();
  return {
    platform: process.platform,
    nodeVersion: process.versions.node,
    nodeRange,
    appRoot: packageRoot,
    dataDirectory: getDataRoot(),
    port: Number(process.env.PORT || 3000),
    exists: file => existsSync(file),
    findExecutable: name => findExecutable(name),
    run: (command, args, timeoutMs = PROBE_TIMEOUT_MS) => new Promise<RunResult>(resolve => {
      let output = "", settled = false;
      const done = (ok: boolean) => { if (!settled) { settled = true; clearTimeout(timer); resolve({ ok, output }); } };
      let child;
      try { child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, shell: false }); }
      catch { resolve({ ok: false, output: "" }); return; }
      const timer = setTimeout(() => { child.kill(); done(false); }, timeoutMs);
      child.stdout.on("data", chunk => { output += chunk; if (output.length > 4_000) output = output.slice(0, 4_000); });
      child.stderr.on("data", chunk => { output += chunk; if (output.length > 4_000) output = output.slice(0, 4_000); });
      child.on("error", () => done(false));
      child.on("close", code => done(code === 0));
    }),
    dataDirectoryWritable: async directory => {
      // Check the directory itself, or the nearest folder that exists when the app has not created it yet.
      let target = directory;
      while (!existsSync(target) && path.dirname(target) !== target) target = path.dirname(target);
      const probe = path.join(target, `.doctor-${process.pid}-${Date.now()}`);
      try { await mkdir(target, { recursive: true }); await writeFile(probe, ""); await rm(probe, { force: true }); return true; } catch { return false; }
    },
    portFree: port => new Promise<boolean>(resolve => {
      const server = net.createServer();
      server.once("error", () => resolve(false));
      server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
    }),
    savedSettings: async directory => {
      try {
        const state = await savedState(directory);
        await loadCredentials(directory);
        return existsSync(path.join(directory, "state.json")) ? state.settings : undefined;
      } catch (error) { return error as Error; }
    },
    credentialPresent: name => Boolean(credentialValue(name)),
    installedCommands: () => { try { return JSON.parse(readFileSync(path.join(packageRoot, ".engines", "commands.json"), "utf8")); } catch { return undefined; } },
    probeCodingModel: settings => probeCodingModel(settings),
    probeReviewer: async settings => {
      const item = await new ModelReviewEngine().checkReadiness({} as Project, settings, undefined, { probeModel: true });
      return { ok: item.status === "ready", detail: item.detail };
    },
    ...overrides,
  };
}

const check = (id: string, name: string, status: DoctorStatus, detail: string, fix?: string): DoctorCheck => ({ id, name, status, detail, ...(fix ? { fix } : {}) });

function majorAtLeast(version: string, range: string): boolean | undefined {
  const needed = /^\s*>=\s*v?(\d+)/.exec(range);
  if (!needed) return undefined;
  return Number(version.split(".")[0]) >= Number(needed[1]);
}

function codingProvider(settings: Settings): { provider: string; needsKey: CredentialName[] } {
  const connection = effectiveCodingConnection(settings);
  if (connection?.mode === "account") return { provider: `account CLI (${connection.tool ?? "codex"})`, needsKey: [] };
  const provider = connection?.provider || (settings.model.startsWith("gemini/") ? "gemini" : "openai");
  if (connection?.mode === "local" || provider === "ollama") return { provider: "a local model", needsKey: [] };
  if (provider === "gemini") return { provider, needsKey: ["GEMINI_API_KEY", "GOOGLE_API_KEY"] };
  if (provider === "anthropic") return { provider, needsKey: ["ANTHROPIC_API_KEY"] };
  if (provider === "openrouter") return { provider, needsKey: ["OPENROUTER_API_KEY"] };
  return { provider, needsKey: ["OPENAI_API_KEY"] };
}

const codingConfigured = (settings: Settings) => Boolean(settings.model.trim()) || effectiveCodingConnection(settings)?.mode === "account";

async function liveCoding(settings: Settings, probe: NonNullable<Probes["probeCodingModel"]>): Promise<DoctorCheck> {
  const result = await probe(settings);
  return result.ok ? check("coding", "Coding model", result.slow ? "warn" : "pass", result.detail, result.slow ? "Raise the run time limit under Advanced settings in Connections, or use a smaller model." : undefined)
    : check("coding", "Coding model", result.kind === "timeout" || result.kind === "unreachable" ? "warn" : "fail", result.detail, "Fix the model or endpoint in Connections, then run npm run doctor -- --live again.");
}
async function liveReviewer(settings: Settings, probe: NonNullable<Probes["probeReviewer"]>): Promise<DoctorCheck> {
  const result = await probe(settings);
  return check("reviewer", "Reviewer", result.ok ? "pass" : "fail", result.detail, result.ok ? undefined : "Fix the review model or endpoint in Connections, then run npm run doctor -- --live again.");
}

export async function runChecks(probes: Probes): Promise<DoctorCheck[]> {
  // Slow probes run together so the whole report stays well under the five second budget.
  const [git, gitName, gitEmail, uv, python, docker, wsl, writable, portFree, saved] = await Promise.all([
    probes.run("git", ["--version"]),
    probes.run("git", ["config", "user.name"]),
    probes.run("git", ["config", "user.email"]),
    probes.run("uv", ["--version"]),
    probes.platform === "win32" ? probes.run("python", ["--version"]) : probes.run("python3", ["--version"]),
    probes.run("docker", ["version", "--format", "{{.Server.Version}}"]),
    probes.platform === "win32" ? probes.run("wsl.exe", ["--status"]) : Promise.resolve({ ok: true, output: "" }),
    probes.dataDirectoryWritable(probes.dataDirectory),
    probes.portFree(probes.port),
    probes.savedSettings(probes.dataDirectory),
  ]);
  const checks: DoctorCheck[] = [];
  const settings = saved instanceof Error ? undefined : saved;
  const effective = settings ?? defaults();

  // Node
  const nodeOk = majorAtLeast(probes.nodeVersion, probes.nodeRange);
  checks.push(nodeOk === false
    ? check("node", "Node.js", "fail", `v${probes.nodeVersion} is older than required (${probes.nodeRange}).`, `Install Node.js ${probes.nodeRange.replace(">=", "")} or newer from https://nodejs.org, then run npm ci again.`)
    : check("node", "Node.js", "pass", `v${probes.nodeVersion}${probes.nodeRange ? ` (needs ${probes.nodeRange})` : ""}.`));

  // Git
  if (!git.ok) checks.push(check("git", "Git", "fail", "git was not found on PATH.", "Install Git (https://git-scm.com) and open a new terminal."));
  else {
    const version = git.output.trim().replace(/^git version /, "");
    const missing = [!gitName.ok || !gitName.output.trim() ? "user.name" : "", !gitEmail.ok || !gitEmail.output.trim() ? "user.email" : ""].filter(Boolean);
    checks.push(missing.length
      ? check("git", "Git", "warn", `Git ${version} is installed but ${missing.join(" and ")} is not set.`, `Run: git config --global user.name "Your Name" and git config --global user.email you@example.com`)
      : check("git", "Git", "pass", `Git ${version}, identity set.`));
  }

  // Dependencies and build
  const modules = path.join(probes.appRoot, "node_modules");
  const installed = ["tsx", "next", "zod"].every(name => probes.exists(path.join(modules, name)));
  checks.push(installed ? check("dependencies", "npm dependencies", "pass", "node_modules is installed.")
    : check("dependencies", "npm dependencies", "fail", probes.exists(modules) ? "node_modules is incomplete." : "node_modules is missing.", "In the patchrecall folder, run: npm ci"));
  checks.push(probes.exists(path.join(probes.appRoot, ".next", "BUILD_ID"))
    ? check("build", "Production build", "pass", "A build is present (.next).")
    : check("build", "Production build", "warn", "No build yet. npm run dev works without one; npm start needs it.", "Run npm run build before npm start."));

  // Data directory and port
  checks.push(writable ? check("data-dir", "Data directory", "pass", `${probes.dataDirectory} is writable.`)
    : check("data-dir", "Data directory", "fail", `${probes.dataDirectory} is not writable.`, "Fix its permissions, or set PATCHRECALL_DATA_DIR to a folder you can write to."));
  checks.push(portFree ? check("port", `Port ${probes.port}`, "pass", `127.0.0.1:${probes.port} is free.`)
    : check("port", `Port ${probes.port}`, "warn", `127.0.0.1:${probes.port} is already in use. If AutomateCLI is already running, ignore this.`, "Stop what is using it, or set PORT to another number in .env.local."));

  // Python and Aider
  const commands = probes.installedCommands();
  const aiderCommand = commands?.aider?.command || effective.aider.command;
  // Judge paths by the platform the probes describe, not the one running this code, so a Windows path is absolute on Windows.
  const absolute = (file: string) => (probes.platform === "win32" ? path.win32 : path.posix).isAbsolute(file);
  const aiderInstalled = (absolute(aiderCommand) && probes.exists(aiderCommand)) || (!absolute(aiderCommand) && Boolean(probes.findExecutable(aiderCommand)));
  const pythonVersion = /Python (\d+\.\d+)/.exec(python.output)?.[1];
  checks.push(uv.ok || aiderInstalled
    ? check("python", "Python", "pass", aiderInstalled && !uv.ok ? "Aider already has its own Python." : `uv ${uv.output.trim().replace(/^uv /, "").split(" ")[0]} provisions Python 3.12 for Aider${pythonVersion ? `; system Python ${pythonVersion} found` : ""}.`)
    : check("python", "Python", "warn", `uv was not found${pythonVersion ? ` (system Python ${pythonVersion} is not used by the installer)` : ", and no Python was found either"}.`, "Install uv (https://docs.astral.sh/uv/); npm run setup:engines uses it to provision Python 3.12."));
  const usesAider = !(effective.engineRegistry?.repair === "account-cli" || effective.codingConnection?.mode === "account" || effective.engineRegistry?.repair === "automatecli-fixer");
  checks.push(aiderInstalled ? check("aider", "Aider", "pass", `Found ${absolute(aiderCommand) ? "the installed copy in .engines" : aiderCommand}.`)
    : check("aider", "Aider", usesAider && settings && codingConfigured(settings) ? "fail" : "warn", "Aider is not installed.", usesAider ? "In the patchrecall folder, run: npm run setup:engines" : "Only needed for the Aider engine. To use it: npm run setup:engines"));

  // Saved settings: coding model, reviewer, credentials
  if (saved instanceof Error) {
    for (const [id, name] of [["coding", "Coding model"], ["reviewer", "Reviewer"], ["credentials", "Credentials"]] as const) checks.push(check(id, name, "warn", "Saved settings could not be read.", "Open the app to restore a valid backup. Preserve state.json and the backups directory for recovery."));
  } else {
    const codingReady = settings && codingConfigured(settings);
    const connection = settings && effectiveCodingConnection(settings);
    checks.push(!settings || !codingReady
      ? check("coding", "Coding model", "warn", settings ? "No coding model or account CLI is configured." : "No saved settings yet.", "Run npm run dev, open Connections, and choose a model or sign in with an account CLI. npm run verify does not need one.")
      : connection?.mode === "account"
        ? check("coding", "Coding model", probes.findExecutable(connection.executable?.command || (connection.tool === "antigravity" ? "agy" : connection.tool ?? "codex")) || connection.executable ? "pass" : "warn", `Account CLI ${connection.tool ?? "codex"} is configured.`, "Install it and sign in once in your terminal, then check the connection in Connections.")
        : connection?.mode === "local" && probes.live && probes.probeCodingModel ? await liveCoding(settings, probes.probeCodingModel)
          : check("coding", "Coding model", "pass", `${settings.model} is configured.${codingModelIsLocal(settings) ? " It was not asked anything; run npm run doctor -- --live to send it a test request." : ""}`));

    const review = settings?.engineRegistry?.review || "greptile";
    let reviewer: DoctorCheck;
    if (!settings) reviewer = check("reviewer", "Reviewer", "warn", "No saved settings yet.", "Run npm run dev and choose a reviewer in Connections, or pass --reviewer local --review-model <name> to npm run verify.");
    else if (review === "none") reviewer = check("reviewer", "Reviewer", "warn", "Review is turned off, so a verdict cannot be Verified.", "Choose a reviewer in Connections.");
    else if (review === "local-model" || review === "automatecli-reviewer") {
      let endpoint = "";
      try { endpoint = modelEndpoint(settings.modelReview?.baseUrl || "").host; } catch { /* reported below */ }
      const loopback = isLoopbackUrl(settings.modelReview?.baseUrl);
      reviewer = settings.modelReview?.model?.trim() && endpoint && probes.live && loopback && probes.probeReviewer ? await liveReviewer(settings, probes.probeReviewer)
        : settings.modelReview?.model?.trim() && endpoint ? check("reviewer", "Reviewer", "pass", `${settings.modelReview.model} at ${endpoint}.${loopback ? " It was not asked anything; run npm run doctor -- --live to send it a test request." : ""}`)
        : check("reviewer", "Reviewer", "warn", "A model reviewer is selected but its model or endpoint is not set.", "Set the review model and endpoint in Connections, or pass --reviewer local --review-model <name> to npm run verify.");
    } else if (review === "greptile") {
      const ready = probes.credentialPresent("GREPTILE_API_KEY") || Boolean(settings.greptile.command && (absolute(settings.greptile.command) ? probes.exists(settings.greptile.command) : probes.findExecutable(settings.greptile.command)));
      reviewer = check("reviewer", "Reviewer", ready ? "pass" : "warn", ready ? "Greptile is selected and its CLI or key is present." : "Greptile is selected but its CLI or API key was not found.", "Run npm run setup:engines, or choose a model reviewer in Connections.");
    } else reviewer = check("reviewer", "Reviewer", "pass", `${review} is selected.`);
    checks.push(reviewer);

    if (!settings || !codingReady) checks.push(check("credentials", "Credentials", "warn", "No provider is configured yet, so there is nothing to check.", "Configure a model in Connections first."));
    else {
      const { provider, needsKey } = codingProvider(settings);
      if (!needsKey.length) checks.push(check("credentials", "Credentials", "pass", `No key needed for ${provider}.`));
      else {
        const present = needsKey.filter(name => probes.credentialPresent(name));
        checks.push(present.length ? check("credentials", "Credentials", "pass", `${present[0]} is present for ${provider}.`)
          : check("credentials", "Credentials", "fail", `${needsKey.join(" or ")} is missing for ${provider}.`, `Add ${needsKey[needsKey.length - 1]} to .env.local, or save it in Connections. It is never printed.`));
      }
    }
  }

  // Optional pieces
  checks.push(docker.ok ? check("docker", "Docker", "pass", `Docker ${docker.output.trim() || "daemon"} is reachable.`)
    : check("docker", "Docker", "warn", "Docker is not reachable. Needed for container checks and the SWE-bench evaluation.", "Start Docker Desktop, or ignore this unless you need containers."));
  checks.push(probes.platform !== "win32" ? check("wsl", "WSL", "pass", "Not needed on this platform.")
    : wsl.ok ? check("wsl", "WSL", "pass", "WSL is available.")
      : check("wsl", "WSL", "warn", "WSL was not found. Some projects and the SWE-bench Docker harness work best through it.", "Run wsl --install from an administrator terminal if you need it."));
  return checks;
}

export async function runDoctor(probes: Probes = defaultProbes()): Promise<DoctorReport> {
  const started = Date.now();
  const checks = await runChecks(probes);
  const summary = { pass: 0, warn: 0, fail: 0 };
  for (const item of checks) summary[item.status]++;
  return { ok: summary.fail === 0, summary, elapsedMs: Date.now() - started, checks };
}

export function formatReport(report: DoctorReport): string {
  const width = Math.max(...report.checks.map(item => item.name.length));
  const lines = ["AutomateCLI doctor", ""];
  for (const item of report.checks) {
    lines.push(`  ${item.status.padEnd(4)}  ${item.name.padEnd(width)}  ${item.detail}`);
    if (item.status !== "pass" && item.fix) lines.push(`        ${" ".repeat(width)}  Fix: ${item.fix}`);
  }
  const { pass, warn, fail } = report.summary;
  lines.push("", `${pass} passed, ${warn} warning${warn === 1 ? "" : "s"}, ${fail} failure${fail === 1 ? "" : "s"} (${(report.elapsedMs / 1000).toFixed(1)} s).`);
  lines.push(report.ok ? (warn ? "Nothing blocks you. Warnings are things to set up when you reach them." : "Ready.") : "Fix the failures above, then run npm run doctor again.", "");
  return lines.join("\n");
}

export const USAGE = `Usage: npm run doctor [-- --live] [-- --json]

Checks this machine for a first verified patch: Node, Git, dependencies, build, data directory, port, Python and Aider, the coding model,
the reviewer, credentials (presence only), Docker and WSL. Offline, read-only and fast unless you pass --live.

  --live    Also send one tiny request to a coding or review model that runs on this machine (nothing hosted is ever called).
  --json    Print the report as JSON. Never contains a credential value.
  --help    Show this text.

Exit codes: 0 no failures (warnings are fine), 1 at least one failure, 2 usage error.`;

export async function main(argv: string[], deps: { probes?: Probes; stdout?: (text: string) => void; stderr?: (text: string) => void } = {}): Promise<number> {
  const out = deps.stdout ?? ((text: string) => { process.stdout.write(text); });
  const err = deps.stderr ?? ((text: string) => { process.stderr.write(text); });
  if (argv.includes("--help") || argv.includes("-h")) { out(USAGE + "\n"); return 0; }
  const unknown = argv.filter(arg => arg !== "--json" && arg !== "--live");
  if (unknown.length) { err(`Unknown option "${unknown[0]}".\n\n${USAGE}\n`); return 2; }
  try {
    const report = await runDoctor(deps.probes ?? defaultProbes({ live: argv.includes("--live") }));
    out(argv.includes("--json") ? JSON.stringify(report, null, 2) + "\n" : formatReport(report));
    return report.ok ? 0 : 1;
  } catch (error) {
    err(`The doctor could not finish: ${redact((error as Error).message)}\n`);
    return 1;
  }
}

if (/^doctor\.(?:ts|js|mjs)$/.test(path.basename(process.argv[1] ?? ""))) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; setTimeout(() => process.exit(code), 2000).unref(); },
    error => { console.error(redact((error as Error).message)); process.exit(1); });
}

