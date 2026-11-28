import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";
import type { Command } from "./types";
import { isFindingCheck } from "./security-evidence";
import { snapshotHash } from "../scripts/audit-check.mjs";

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../scripts/audit-check.mjs");
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
/** Portable trusted files for a runner artifact manifest. A future cloud runner must verify these hashes when provisioning. */
export async function findingCapabilityFiles(command: Command) {
  const capability = command.runnerCapability;
  if (command.command !== "node" || JSON.stringify(command.args) !== JSON.stringify(["{capabilities}/audit-check.mjs", "{capabilities}/evidence.json"]))
    throw new Error("The dependency runner capability requires its canonical checker command.");
  if (!isFindingCheck(command) || !capability || capability.version !== 1 || !capability.source || !capability.snapshot
    || snapshotHash(capability.snapshot) !== capability.snapshot.sha256 || !capability.snapshot.packages[capability.package]?.length)
    throw new Error("The dependency runner capability is missing, unsupported or has an invalid advisory checksum.");
  const content = JSON.stringify(capability);
  if (content.length > 2_000_000) throw new Error("The pinned advisory capability exceeds the runner input limit.");
  const files = [{ path: "audit-check.mjs", content: await readFile(script, "utf8") }, { path: "evidence.json", content }];
  return { id: "npm-advisory-check", version: 1, semverVersion: "7.8.5", files: files.map(file => ({ ...file, sha256: hash(file.content), bytes: Buffer.byteLength(file.content) })) };
}
/** Provision outside the candidate so customer changes cannot replace the executable or frozen advisory input. */
export async function prepareFindingCapability(command: Command): Promise<{ command: Command; directory: string; cleanup: () => Promise<void> }> {
  const capability = await findingCapabilityFiles(command), directory = await mkdtemp(path.join(tmpdir(), "automatecli-capability-"));
  const cleanup = () => rm(directory, { recursive: true, force: true });
  try {
    for (const file of capability.files) await writeFile(path.join(directory, file.path), file.content, { mode: 0o400 });
    return { command: { command: process.execPath, args: [path.join(directory, "audit-check.mjs"), path.join(directory, "evidence.json")] }, directory, cleanup };
  } catch (error) { await cleanup(); throw error; }
}
