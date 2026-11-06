// gold-check: writes the dataset's own gold patches as predictions, so the official harness setup can be validated with no model.
// This is the only file that reads the gold patch. It imports nothing from the agent side and nothing on the agent side imports it.
import { readFile, writeFile } from "node:fs/promises";
import type { Prediction } from "./predictions";

export const GOLD_MODEL_NAME = "automatecli-gold-check";

export async function goldPredictions(datasetFile: string, instanceIds: string[]): Promise<Prediction[]> {
  const wanted = new Set(instanceIds), found = new Map<string, string>();
  for (const line of (await readFile(datasetFile, "utf8")).split(/\r?\n/)) {
    if (!line.trim()) continue;
    const row = JSON.parse(line) as Record<string, unknown>;
    const id = row["instance_id"];
    if (typeof id === "string" && wanted.has(id)) {
      if (typeof row["patch"] !== "string" || !row["patch"].trim()) throw new Error(`${id} has no gold patch in ${datasetFile}.`);
      found.set(id, row["patch"]);
    }
  }
  const missing = instanceIds.filter(id => !found.has(id));
  if (missing.length) throw new Error(`These instances are not in ${datasetFile}: ${missing.join(", ")}`);
  return instanceIds.map(id => ({ instance_id: id, model_name_or_path: GOLD_MODEL_NAME, model_patch: found.get(id)! }));
}

export async function writeGoldPredictions(datasetFile: string, instanceIds: string[], outputFile: string): Promise<number> {
  const predictions = await goldPredictions(datasetFile, instanceIds);
  await writeFile(outputFile, predictions.map(item => JSON.stringify(item)).join("\n") + "\n");
  return predictions.length;
}
