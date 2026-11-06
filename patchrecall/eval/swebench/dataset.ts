// Reads the local dataset file for everything except gold-check. Rows come out as agent views and nothing else.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { DatasetError, toAgentView, type AgentInstance } from "./agent-view";

/** One JSON object per line. Each line is reduced to the agent view as soon as it is parsed. */
export async function readAgentInstances(file: string): Promise<AgentInstance[]> {
  let content: string;
  try { content = await readFile(file, "utf8"); }
  catch { throw new DatasetError(`The dataset file ${file} could not be read. Pass --dataset <file.jsonl>; the README in evaluation/swebench says how to make it.`); }
  const instances: AgentInstance[] = [], seen = new Set<string>();
  for (const [index, line] of content.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    let parsed: unknown;
    try { parsed = JSON.parse(line); } catch { throw new DatasetError(`${file} line ${index + 1} is not valid JSON.`); }
    const instance = toAgentView(parsed);
    if (seen.has(instance.instanceId)) throw new DatasetError(`${file} has the instance ${instance.instanceId} more than once.`);
    seen.add(instance.instanceId);
    instances.push(instance);
  }
  if (!instances.length) throw new DatasetError(`${file} holds no instances.`);
  return instances;
}

export const sha256File = (file: string): Promise<string> => new Promise((resolve, reject) => {
  const hash = createHash("sha256");
  createReadStream(file).on("data", chunk => hash.update(chunk)).on("error", reject).on("end", () => resolve(hash.digest("hex")));
});
