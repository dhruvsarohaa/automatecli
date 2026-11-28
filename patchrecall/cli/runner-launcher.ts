import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readdir, rename, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod";
import { claimFileLock } from "../server/store-lock";
import { localPath, readLocalRunnerFile, readLocalRunnerJson, RunnerPolicyError } from "./runner-local-files";

const header = "// AutomateCLI runner release ";
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const version = z.string().regex(/^(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})$/);
const manifest = z.strictObject({ format: z.literal(1), version, protocolVersion: z.literal(1) });
const releaseRecord = manifest.extend({ sha256: digest });
const installedRecord = z.strictObject({ format: z.literal(1), active: releaseRecord, previous: releaseRecord.optional() });
type Installed = z.infer<typeof installedRecord>;
type Release = z.infer<typeof releaseRecord>;

const usage = ["AutomateCLI runner launcher", "",
  "  node runner-launcher.mjs install --bundle <file> --sha256 <trusted-digest>",
  "  node runner-launcher.mjs update  --bundle <file> --sha256 <trusted-digest>",
  "  node runner-launcher.mjs status",
  "  node runner-launcher.mjs rollback",
  "  node runner-launcher.mjs uninstall --keep-data --keep-enrollment",
  "  node runner-launcher.mjs run <runner-arguments>", "",
  "Install and update take a SHA-256 digest obtained through your trusted distribution channel.",
  "Version changes take effect on the next invocation. Runner pairing and execution data live separately."].join("\n");

function notFound(error: NodeJS.ErrnoException) { if (error.code !== "ENOENT") throw error; }

async function installation(create: boolean) {
  let directory = await localPath(homedir(), "directory");
  for (const name of [".automatecli", "runner-installation"]) {
    const next = path.join(directory, name);
    if (create) await mkdir(next, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST") throw error; });
    const resolved = await localPath(next, "directory").catch(notFound);
    if (!resolved) return undefined;
    directory = resolved;
  }
  return directory;
}

async function verifyBundle(file: string, expected: string) {
  const bytes = await readLocalRunnerFile(file, 32 * 1024 * 1024);
  if (createHash("sha256").update(bytes).digest("hex") !== expected) throw new RunnerPolicyError("The runner bundle does not match the trusted SHA-256 digest.");
  const firstLine = bytes.subarray(0, 256).indexOf(10);
  const line = firstLine > 0 ? bytes.subarray(0, firstLine).toString("utf8") : "";
  if (!line.startsWith(header)) throw new RunnerPolicyError("The runner bundle is missing its supported release header.");
  const contents = manifest.parse(JSON.parse(line.slice(header.length)));
  return { bytes, release: { ...contents, sha256: expected } };
}

function releasePath(directory: string, release: Release) { return path.join(directory, `${release.sha256}.mjs`); }

async function checkedRelease(directory: string, release: Release) {
  const file = releasePath(directory, release);
  const verified = await verifyBundle(file, release.sha256);
  if (verified.release.version !== release.version) throw new RunnerPolicyError("The installed runner release does not match the selected version.");
  return file;
}

function readInstalled(directory: string) {
  return readLocalRunnerJson(path.join(directory, "installed.json"), installedRecord, 4_096).catch(notFound);
}

function lockInstallation(directory: string) {
  return claimFileLock(path.join(directory, "installation.lock"));
}

async function writeAtomic(file: string, content: string | Buffer) {
  const directory = path.dirname(file), temporary = path.join(directory, `${randomUUID()}.tmp`);
  const handle = await open(temporary, "wx", 0o600);
  try {
    try { await handle.writeFile(content); await handle.sync(); }
    finally { await handle.close(); }
    await rename(temporary, file);
    if (process.platform !== "win32") {
      const parent = await open(directory, "r");
      try { await parent.sync(); } finally { await parent.close(); }
    }
  } finally { await unlink(temporary).catch(notFound); }
}

function newer(candidate: string, active: string) {
  const current = active.split(".").map(Number);
  const difference = candidate.split(".").map((part, index) => Number(part) - current[index]).find(delta => delta !== 0);
  return (difference ?? 0) > 0;
}

async function activate(directory: string, command: "install" | "update" | "rollback", candidate?: Awaited<ReturnType<typeof verifyBundle>>) {
  const unlock = await lockInstallation(directory);
  try {
    const current = await readInstalled(directory);
    let next: Installed;
    if (command === "rollback") {
      if (!current?.previous) throw new RunnerPolicyError("There is no previous runner release to roll back to.");
      await checkedRelease(directory, current.previous);
      next = { format: 1, active: current.previous, previous: current.active };
    } else {
      if (!candidate) throw new RunnerPolicyError("Select a runner bundle and trusted digest.");
      const { release, bytes } = candidate;
      if (current?.active.sha256 === release.sha256) {
        await checkedRelease(directory, current.active);
        return current;
      }
      if (command === "install" && current) throw new RunnerPolicyError("A runner is already installed. Use update to select a newer release.");
      if (command === "update" && !current) throw new RunnerPolicyError("Install a runner release before updating it.");
      if (current && (!newer(release.version, current.active.version) ||
        (release.version === current.previous?.version && release.sha256 !== current.previous.sha256))) {
        throw new RunnerPolicyError("Update requires a newer runner release with a consistent version identity. Use rollback for the previous release.");
      }
      const file = releasePath(directory, release);
      if (!(await checkedRelease(directory, release).catch(notFound))) await writeAtomic(file, bytes);
      await checkedRelease(directory, release);
      next = { format: 1, active: release, ...(current ? { previous: current.active } : {}) };
    }
    await writeAtomic(path.join(directory, "installed.json"), JSON.stringify(next));
    return next;
  } finally { await unlock(); }
}

async function runInstalled(directory: string, args: string[]) {
  const unlock = await lockInstallation(directory);
  let release: Release;
  let releaseRun: () => Promise<void>;
  try {
    const installed = await readInstalled(directory);
    if (!installed) throw new RunnerPolicyError("No runner release is installed.");
    release = installed.active;
    releaseRun = await claimFileLock(path.join(directory, `running-${randomUUID()}.lock`));
  } finally { await unlock(); }
  try {
    const file = await checkedRelease(directory, release);
    const loaded = await import(pathToFileURL(file).href);
    if (typeof loaded.runRunner !== "function") throw new RunnerPolicyError("The verified bundle has no runner entry point.");
    await loaded.runRunner(args);
  } finally { await releaseRun(); }
}

async function uninstall(directory: string) {
  const unlock = await lockInstallation(directory);
  try {
    const entries = await readdir(directory);
    for (const entry of entries.filter(name => /^running-[0-9a-f-]{36}\.lock$/.test(name))) {
      const file = path.join(directory, entry);
      await localPath(file, "file").catch(notFound);
      const release = await claimFileLock(file, 500, false).catch(() => {
        throw new RunnerPolicyError("The runner installation is in use or needs lock recovery. Stop its invocations before uninstalling.");
      });
      await release();
    }
    const files = await Promise.all(entries.filter(name => /^[a-f0-9]{64}\.mjs$/.test(name)).map(name => localPath(path.join(directory, name), "file")));
    const active = await localPath(path.join(directory, "installed.json"), "file").catch(notFound);
    if (active) await unlink(active);
    for (const file of files) await unlink(file);
  } finally { await unlock(); }
}

function print(value: unknown) { process.stdout.write(`${JSON.stringify(value)}\n`); }

async function main([command, ...args]: string[]) {
  if (!command || command === "--help" || command === "-h") { process.stdout.write(`${usage}\n`); return; }
  if (![24, 26].includes(Number(process.versions.node.split(".")[0]))) throw new RunnerPolicyError("The launcher supports Node 24 and Node 26.");
  if (command === "install" || command === "update") {
    const { values } = parseArgs({ args, options: { bundle: { type: "string" }, sha256: { type: "string" } } });
    if (!values.bundle || !values.sha256 || !digest.safeParse(values.sha256).success) throw new RunnerPolicyError("Select a runner bundle and a trusted SHA-256 digest.");
    const candidate = await verifyBundle(path.resolve(values.bundle), values.sha256);
    const directory = await installation(command === "install");
    if (!directory) throw new RunnerPolicyError("Install a runner release before updating it.");
    print(await activate(directory, command, candidate));
    return;
  }
  if (command === "uninstall") {
    const { values } = parseArgs({ args, options: { "keep-data": { type: "boolean" }, "keep-enrollment": { type: "boolean" } } });
    if (!values["keep-data"] || !values["keep-enrollment"]) throw new RunnerPolicyError("Confirm retention with --keep-data and --keep-enrollment. Revoke devices before uninstalling to remove enrollment credentials.");
    const directory = await installation(false);
    if (directory) await uninstall(directory);
    print({ active: null, data: "retained", enrollment: "retained" });
    return;
  }
  if (command !== "run" && (args.length || !["status", "rollback"].includes(command))) throw new RunnerPolicyError("Run the launcher with --help for command usage.");
  const directory = await installation(false);
  if (!directory) {
    if (command === "status") { print({ active: null }); return; }
    throw new RunnerPolicyError("No runner release is installed.");
  }
  if (command === "rollback") { print(await activate(directory, command)); return; }
  if (command === "run") { await runInstalled(directory, args); return; }
  const unlock = await lockInstallation(directory);
  try {
    const installed = await readInstalled(directory);
    if (installed) await checkedRelease(directory, installed.active);
    print(installed ?? { active: null });
  } finally { await unlock(); }
}

try { await main(process.argv.slice(2)); }
catch (error) {
  process.stderr.write(`${error instanceof RunnerPolicyError ? error.message : "Runner installation command failed. Check the release bundle and local installation."}\n`);
  process.exitCode = 1;
}
