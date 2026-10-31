import { open } from "node:fs/promises";
import path from "node:path";

/** Page backwards through evidence without loading the entire streaming log. */
export async function readRunEvents(directory: string, runId: string, before?: number) {
  if (!/^[\w-]+$/.test(runId)) throw new Error("Invalid run identity.");
  const file = await open(path.join(directory, "runs", runId, "events.jsonl"), "r");
  try {
    const size = (await file.stat()).size;
    const end = Math.min(size, before ?? size), start = Math.max(0, end - 64_000);
    const bytes = Buffer.alloc(end - start); await file.read(bytes, 0, bytes.length, start);
    const skip = start ? bytes.indexOf(10) + 1 : 0;
    const lines = bytes.subarray(skip).toString("utf8").split("\n").filter(Boolean);
    return { events: lines.map(line => JSON.parse(line)), nextBefore: start + skip || null, bytes: bytes.length };
  } finally { await file.close(); }
}
