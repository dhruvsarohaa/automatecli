// The pre-registration guard for the memory evaluation. Same rules as the Phase 2 guard: a registered run needs a committed
// protocol with its placeholders filled in. The decision constants are read from the protocol so they cannot change unseen.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { repositoryRoot } from "../fixtures";
import { ProtocolError } from "../protocol";

export { ProtocolError, protocolCommitted } from "../protocol";

export const memoryProtocolPath = path.join(repositoryRoot, "evaluation", "memory", "PROTOCOL.md");

/** The numbers the decision uses. Defaults equal the committed protocol; a test keeps them equal. */
export type DecisionConstants = {
  margin: number; alpha: number; minimumCells: number; headroomCeiling: number; memoryPresentFloor: number;
  sizeRatioFloor: number; sizeRatioCeiling: number; invalidShareGap: number;
};
export const DEFAULT_DECISION: DecisionConstants = { margin: 0.2, alpha: 0.05, minimumCells: 10, headroomCeiling: 0.9, memoryPresentFloor: 0.8, sizeRatioFloor: 0.5, sizeRatioCeiling: 2, invalidShareGap: 0.1 };

export type MemoryProtocol = {
  path: string;
  sha256: string;
  /** Lines that still say TBD. */
  placeholders: { line: number; text: string }[];
  model?: string;
  repeats?: number;
  reviewer?: string;
  maxAttempts?: number;
  decision: DecisionConstants;
};

const field = (text: string, label: string) => text.match(new RegExp(String.raw`^[-*]\s*${label}:\s*(.+?)\s*$`, "mi"))?.[1];
const whole = (value?: string) => value && /^\d+$/.test(value) ? Number(value) : undefined;
const real = (text: string, label: string, fallback: number) => { const value = field(text, label); return value && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : fallback; };

export async function readMemoryProtocol(file = memoryProtocolPath): Promise<MemoryProtocol> {
  let text: string;
  try { text = await readFile(file, "utf8"); }
  catch { throw new ProtocolError(`The protocol ${file} could not be read. A run needs a protocol written before it starts.`); }
  const placeholders = text.split(/\r?\n/).flatMap((line, index) => /\bTBD\b/.test(line) ? [{ line: index + 1, text: line.trim() }] : []);
  const unset = (value?: string) => value && !/\bTBD\b/.test(value) ? value : undefined;
  return {
    path: file, sha256: createHash("sha256").update(text.replace(/\r\n/g, "\n")).digest("hex"), placeholders,
    model: unset(field(text, "Model")), repeats: whole(field(text, "Repeats per sequence and arm")), reviewer: unset(field(text, "Change-run reviewer")), maxAttempts: whole(field(text, "Max attempts per task")),
    decision: {
      margin: real(text, "Decision margin", DEFAULT_DECISION.margin), alpha: real(text, "Decision alpha", DEFAULT_DECISION.alpha), minimumCells: real(text, "Minimum analysable cells", DEFAULT_DECISION.minimumCells),
      headroomCeiling: real(text, "Headroom ceiling", DEFAULT_DECISION.headroomCeiling), memoryPresentFloor: real(text, "Memory-present floor", DEFAULT_DECISION.memoryPresentFloor),
      sizeRatioFloor: real(text, "Size ratio floor", DEFAULT_DECISION.sizeRatioFloor), sizeRatioCeiling: real(text, "Size ratio ceiling", DEFAULT_DECISION.sizeRatioCeiling), invalidShareGap: real(text, "Invalid share gap", DEFAULT_DECISION.invalidShareGap),
    },
  };
}

/** Throws unless a run may start. A pilot may start with placeholders; a registered run may not. */
export function assertMayRunMemory(protocol: MemoryProtocol, options: { pilot: boolean; committed: boolean }): void {
  if (options.pilot) return;
  if (protocol.placeholders.length) {
    const lines = protocol.placeholders.map(item => `  line ${item.line}: ${item.text}`).join("\n");
    throw new ProtocolError(`Refusing to run: ${protocol.path} still has TBD placeholders. Fill them in and commit the protocol before the first registered run, or pass --pilot for a pilot run that is labelled as one.\n${lines}`);
  }
  if (!protocol.model) throw new ProtocolError(`Refusing to run: ${protocol.path} does not name a model ("Model: <name>").`);
  if (!protocol.repeats) throw new ProtocolError(`Refusing to run: ${protocol.path} does not give the number of repeats ("Repeats per sequence and arm: <n>").`);
  if (!protocol.reviewer) throw new ProtocolError(`Refusing to run: ${protocol.path} does not name the change-run reviewer ("Change-run reviewer: <engine>").`);
  if (!options.committed) throw new ProtocolError(`Refusing to run: ${protocol.path} has changes that are not committed. Commit the protocol before the run so the registration predates it.`);
}
