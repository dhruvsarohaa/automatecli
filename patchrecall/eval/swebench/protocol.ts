// The pre-registration guard for the SWE-bench evaluation. Same rule as Phase 2: a registered run needs a committed protocol
// with every placeholder filled in. A pilot may run with placeholders and is labelled as one everywhere.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { ProtocolError, protocolCommitted } from "../protocol";
import { repositoryRoot } from "../fixtures";

export { ProtocolError, protocolCommitted };
export const swebenchProtocolPath = path.join(repositoryRoot, "evaluation", "swebench", "PROTOCOL.md");
export const instancesPath = path.join(repositoryRoot, "evaluation", "swebench", "instances.json");

export type SwebenchProtocol = {
  path: string;
  sha256: string;
  placeholders: { line: number; text: string }[];
  model?: string;
  datasetRevision?: string;
  datasetSha256?: string;
  instanceListSha256?: string;
  swebenchVersion?: string;
  verifyReviewer?: string;
  budgetUsd?: number;
  budgetCalls?: number;
  seed?: number;
  instances?: number;
  pilotInstances?: number;
  loopMaxAttempts?: number;
};

const escape = (label: string) => label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const field = (text: string, label: string) => {
  const value = text.match(new RegExp(String.raw`^[-*]\s*${escape(label)}:\s*(.+?)\s*$`, "mi"))?.[1];
  return value && !/\bTBD\b/.test(value) ? value : undefined;
};
const whole = (value?: string) => value && /^\d+$/.test(value) ? Number(value) : undefined;
const amount = (value?: string) => value && /^\d+(\.\d+)?$/.test(value) ? Number(value) : undefined;

export async function readSwebenchProtocol(file = swebenchProtocolPath): Promise<SwebenchProtocol> {
  let text: string;
  try { text = await readFile(file, "utf8"); }
  catch { throw new ProtocolError(`The protocol ${file} could not be read. A run needs a protocol written before it starts.`); }
  return {
    path: file, sha256: createHash("sha256").update(text).digest("hex"),
    placeholders: text.split(/\r?\n/).flatMap((line, index) => /\bTBD\b/.test(line) ? [{ line: index + 1, text: line.trim() }] : []),
    model: field(text, "Model"), datasetRevision: field(text, "Dataset revision"), datasetSha256: field(text, "Dataset file SHA-256")?.toLowerCase(),
    instanceListSha256: field(text, "Instance list SHA-256")?.toLowerCase(), swebenchVersion: field(text, "swebench package version"), verifyReviewer: field(text, "Verify reviewer"),
    budgetUsd: amount(field(text, "Budget cap (estimated USD)")), budgetCalls: whole(field(text, "Budget cap (agent calls)")),
    seed: whole(field(text, "Selection seed")), instances: whole(field(text, "Instances")), pilotInstances: whole(field(text, "Pilot instances")), loopMaxAttempts: whole(field(text, "Loop max attempts")),
  };
}

/** Throws unless a registered run may start. The caller has already decided this is not a pilot. */
export function assertRegistered(protocol: SwebenchProtocol, options: { committed: boolean }): void {
  if (protocol.placeholders.length) {
    const lines = protocol.placeholders.map(item => `  line ${item.line}: ${item.text}`).join("\n");
    throw new ProtocolError(`Refusing to run: ${protocol.path} still has TBD placeholders. Fill them in and commit the protocol before the first registered run, or pass --pilot for a pilot run that is labelled as one.\n${lines}`);
  }
  const missing = ([["Model", protocol.model], ["Dataset revision", protocol.datasetRevision], ["Dataset file SHA-256", protocol.datasetSha256], ["Instance list SHA-256", protocol.instanceListSha256], ["swebench package version", protocol.swebenchVersion], ["Verify reviewer", protocol.verifyReviewer], ["Budget cap (estimated USD)", protocol.budgetUsd], ["Budget cap (agent calls)", protocol.budgetCalls], ["Selection seed", protocol.seed], ["Instances", protocol.instances], ["Loop max attempts", protocol.loopMaxAttempts]] as const).filter(([, value]) => value === undefined).map(([label]) => label);
  if (missing.length) throw new ProtocolError(`Refusing to run: ${protocol.path} does not give: ${missing.join(", ")}.`);
  if (!options.committed) throw new ProtocolError(`Refusing to run: ${protocol.path} has changes that are not committed. Commit the protocol before the run so the registration predates it.`);
}
