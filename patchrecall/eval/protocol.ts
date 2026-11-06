// The pre-registration guard. A registered run needs a committed protocol with its placeholders filled in.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { git } from "../server/process";
import { repositoryRoot } from "./fixtures";

export const protocolPath = path.join(repositoryRoot, "evaluation", "PROTOCOL.md");

export class ProtocolError extends Error {}

export type Protocol = {
  path: string;
  sha256: string;
  /** Lines that still say TBD. */
  placeholders: { line: number; text: string }[];
  model?: string;
  repeats?: number;
  loopMaxAttempts?: number;
};

const field = (text: string, label: string) => text.match(new RegExp(String.raw`^[-*]\s*${label}:\s*(.+?)\s*$`, "mi"))?.[1];

export async function readProtocol(file = protocolPath): Promise<Protocol> {
  let text: string;
  try { text = await readFile(file, "utf8"); }
  catch { throw new ProtocolError(`The protocol ${file} could not be read. A run needs a protocol written before it starts.`); }
  const placeholders = text.split(/\r?\n/).flatMap((line, index) => /\bTBD\b/.test(line) ? [{ line: index + 1, text: line.trim() }] : []);
  const model = field(text, "Model"), repeats = field(text, "Repeats per fixture and condition"), attempts = field(text, "Loop max attempts");
  const number = (value?: string) => value && /^\d+$/.test(value) ? Number(value) : undefined;
  return {
    path: file, sha256: createHash("sha256").update(text).digest("hex"), placeholders,
    model: model && !/\bTBD\b/.test(model) ? model : undefined, repeats: number(repeats), loopMaxAttempts: number(attempts),
  };
}

/** True when the file is tracked and has no uncommitted change. Run records say whether this held. */
export async function protocolCommitted(file = protocolPath): Promise<boolean> {
  try {
    const relative = path.relative(repositoryRoot, file).replaceAll("\\", "/");
    await git(repositoryRoot, ["ls-files", "--error-unmatch", "--", relative]);
    return (await git(repositoryRoot, ["status", "--porcelain", "--", relative])) === "";
  } catch { return false; }
}

/** Throws unless a run may start. A pilot may start with placeholders; a registered run may not. */
export function assertMayRun(protocol: Protocol, options: { pilot: boolean; committed: boolean }): void {
  if (options.pilot) return;
  if (protocol.placeholders.length) {
    const lines = protocol.placeholders.map(item => `  line ${item.line}: ${item.text}`).join("\n");
    throw new ProtocolError(`Refusing to run: ${protocol.path} still has TBD placeholders. Fill them in and commit the protocol before the first registered run, or pass --pilot for a pilot run that is labelled as one.\n${lines}`);
  }
  if (!protocol.model) throw new ProtocolError(`Refusing to run: ${protocol.path} does not name a model ("Model: <name>").`);
  if (!protocol.repeats) throw new ProtocolError(`Refusing to run: ${protocol.path} does not give the number of repeats ("Repeats per fixture and condition: <n>").`);
  if (!options.committed) throw new ProtocolError(`Refusing to run: ${protocol.path} has changes that are not committed. Commit the protocol before the run so the registration predates it.`);
}
