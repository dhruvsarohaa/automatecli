// The three arms and the memory plumbing around them. Memory is never written here. It is written by the app's own
// remember phase (MemoryJournal.capture / LocalMemory.indexRun) and read by its recall phase. This file only
// (1) measures what the recall phase returned, (2) snapshots a finished arm-2 store, and (3) copies such a snapshot into
// a fresh store for arm 3, changing nothing but the project identity.
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { LocalMemory, type MemoryDocument } from "../../server/local-memory";
import { memoryContext } from "../../server/memory";
import type { Fact, Run, Settings } from "../../server/types";
import type { Sequence } from "./sequences";

export const ARMS = ["no-memory", "own-memory", "other-memory"] as const;
export type Arm = typeof ARMS[number];
export const ARM_NUMBER: Record<Arm, number> = { "no-memory": 1, "own-memory": 2, "other-memory": 3 };

/**
 * The donor of a sequence is the next sequence with the same number of tasks, in id order, as a ring. The donor's memory then has the
 * same number of earlier runs as the sequence's own. A sequence with no partner of the same length has no donor, and no arm 3.
 */
export function donorMap(sequences: Pick<Sequence, "id" | "tasks">[]): Map<string, string | undefined> {
  const map = new Map<string, string | undefined>();
  const byLength = new Map<number, string[]>();
  for (const sequence of [...sequences].sort((a, b) => a.id.localeCompare(b.id))) byLength.set(sequence.tasks.length, [...(byLength.get(sequence.tasks.length) ?? []), sequence.id]);
  for (const ids of byLength.values()) ids.forEach((id, index) => map.set(id, ids.length > 1 ? ids[(index + 1) % ids.length] : undefined));
  return map;
}

/** The settings of a memory run: the saved model and engines, local memory only, no graph, no training capture. */
export function memorySettings(saved: Settings, maxAttempts: number): Settings {
  return { ...saved, maxAttempts, memoryMode: "local", graphRecall: false, memoryPolicy: "local_only", learning: { enabled: false } };
}

const RUN_ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

export type RecalledMemory = {
  /** Facts the recall phase returned, of every kind. */
  factCount: number;
  /** Facts that come from earlier runs (checked outcomes and accepted conventions). The repository index is not counted. */
  runFactCount: number;
  /** The exact text of those facts as the coding engines receive it. Empty when there are none. */
  text: string;
  chars: number;
  approxTokens: number;
  sha256: string;
  /** Run ids named by those facts. */
  runIds: string[];
  /** Everything the engine's context file holds, with the repository index. The full text is kept in the run's artifacts. */
  deliveredChars: number;
  repositoryContextChars: number;
  contextPacketChars: number;
  /** Convention keywords found in the recalled run memory. */
  keywordsFound: string[];
};

export const isRunMemory = (fact: Fact) => fact.kind !== "context";
export const deliveredMemoryText = (facts: Fact[]) => memoryContext(facts);

export function describeRecall(run: Pick<Run, "facts" | "contextPacket">, keywords: string[]): RecalledMemory {
  const facts = run.facts ?? [];
  const memory = facts.filter(isRunMemory);
  const text = memory.length ? memoryContext(memory) : "";
  const runIds = [...new Set(memory.flatMap(fact => fact.source.join(" ").match(RUN_ID) ?? []))];
  const lower = text.toLowerCase();
  return {
    factCount: facts.length, runFactCount: memory.length, text, chars: text.length, approxTokens: Math.ceil(text.length / 4), sha256: createHash("sha256").update(text).digest("hex"), runIds,
    deliveredChars: facts.length ? memoryContext(facts).length : 0, repositoryContextChars: facts.filter(fact => !isRunMemory(fact)).reduce((sum, fact) => sum + fact.fact.length, 0),
    contextPacketChars: run.contextPacket?.characters ?? 0,
    keywordsFound: keywords.filter(keyword => lower.includes(keyword.toLowerCase())),
  };
}

const sentences = (text: string) => text.split(/(?<=[.!?])\s+/).map(item => item.trim()).filter(item => item.length >= 30);

/**
 * Did the recall phase return only what this arm may recall? Arm 1: no run memory. Arm 2: facts from this sequence's own
 * earlier runs. Arm 3: facts from the donor's runs. A fact with no run id cannot be attributed and is a violation.
 */
export function checkIsolation(input: { arm: Arm; recalled: RecalledMemory; allowedRunIds: Set<string>; foreignTexts: string[] }): { ok: boolean; violations: string[] } {
  const { arm, recalled, allowedRunIds } = input;
  const violations: string[] = [];
  if (arm === "no-memory") { if (recalled.runFactCount) violations.push(`arm 1 recalled ${recalled.runFactCount} fact(s) from earlier runs`); }
  else {
    if (recalled.runFactCount && !recalled.runIds.length) violations.push("recalled facts name no run, so their origin is unknown");
    for (const id of recalled.runIds) if (!allowedRunIds.has(id)) violations.push(`recalled a fact from run ${id}, which this arm may not recall`);
    for (const text of input.foreignTexts) for (const sentence of sentences(text)) if (recalled.text.includes(sentence)) violations.push(`recalled text contains a sentence of a task from a sequence this arm may not recall: "${sentence.slice(0, 60)}"`);
  }
  return { ok: !violations.length, violations: [...new Set(violations)] };
}

/** A copy of a store's memory database, made with SQLite's own VACUUM INTO. Returns the run ids that wrote documents to it. */
export function snapshotMemory(storeDirectory: string, destination: string): { runIds: string[]; documents: number } {
  const source = new DatabaseSync(path.join(storeDirectory, "memory.sqlite"));
  try {
    source.prepare("VACUUM INTO ?").run(destination);
    const runIds = (source.prepare("SELECT DISTINCT run_id AS id FROM documents WHERE deleted=0 AND kind!='context' AND run_id IS NOT NULL").all() as { id: string }[]).map(row => row.id).sort();
    return { runIds, documents: Number((source.prepare("SELECT count(*) AS n FROM documents WHERE deleted=0 AND kind!='context'").get() as { n: number }).n) };
  } finally { source.close(); }
}

/**
 * Copies a donor snapshot into a recipient store: every document except the donor's repository index, and the donor's check records,
 * with the project id changed to the recipient's. The documents go in through LocalMemory.upsert, so they are indexed and redacted
 * exactly as the app's own are. Nothing is rewritten, summarised or added.
 */
export async function transplantMemory(snapshotFile: string, recipientDirectory: string, recipientProjectId: string): Promise<{ documents: number; testRecords: number; runIds: string[] }> {
  await mkdir(recipientDirectory, { recursive: true });
  const source = new DatabaseSync(snapshotFile, { readOnly: true });
  let documents: MemoryDocument[], tests: Record<string, string | number | null>[];
  try {
    documents = (source.prepare("SELECT id,kind,title,body,source,commit_sha AS commitSha,run_id AS runId,updated_at AS updatedAt,pinned FROM documents WHERE deleted=0 AND kind!='context' ORDER BY updated_at,id").all() as unknown as (Omit<MemoryDocument, "projectId" | "pinned"> & { pinned: number })[])
      .map(row => ({ ...row, projectId: recipientProjectId, pinned: Boolean(row.pinned), commitSha: row.commitSha ?? undefined, runId: row.runId ?? undefined }));
    tests = source.prepare("SELECT id,run_id,attempt,stage,command,code,error,output,commit_sha,at FROM test_records ORDER BY at,id").all() as Record<string, string | number | null>[];
  } finally { source.close(); }
  const memory = new LocalMemory(recipientDirectory);
  memory.health(); // creates the schema
  memory.upsert(documents);
  const target = new DatabaseSync(path.join(recipientDirectory, "memory.sqlite"));
  try {
    const insert = target.prepare("INSERT OR REPLACE INTO test_records(id,project_id,run_id,attempt,stage,command,code,error,output,commit_sha,at) VALUES(?,?,?,?,?,?,?,?,?,?,?)");
    for (const row of tests) insert.run(row.id, recipientProjectId, row.run_id, row.attempt, row.stage, row.command, row.code, row.error, row.output, row.commit_sha, row.at);
  } finally { target.close(); }
  return { documents: documents.length, testRecords: tests.length, runIds: [...new Set(documents.map(document => document.runId).filter((id): id is string => Boolean(id)))].sort() };
}
