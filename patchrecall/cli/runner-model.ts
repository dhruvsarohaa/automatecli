import { z } from "zod";
import { longFetch } from "../server/long-fetch";
import { readModelResponse } from "../server/model-endpoint";

const modelTags = z.object({ models: z.array(z.object({ name: z.string(), digest: z.string() })) });
export class RunnerModelUnavailable extends Error {}

export function runnerOllamaEndpoint(port: number) { return `http://127.0.0.1:${port}`; }

export async function runnerModelTags(port: number, signal: AbortSignal) {
  const received = await longFetch(`${runnerOllamaEndpoint(port)}/api/tags`, { signal, direct: true });
  if (!received.ok) { await received.body?.cancel(); throw new Error("The local model service is unavailable."); }
  return modelTags.parse(await readModelResponse(received, 128_000)).models;
}

export function runnerModelStatus(tags: Awaited<ReturnType<typeof runnerModelTags>>, model: { name: string; digest: string }) {
  if (tags.some(tag => tag.name === model.name && tag.digest === model.digest)) return "ready";
  return tags.some(tag => tag.name === model.name) ? "digest-mismatch" : "missing";
}

export async function requireRunnerModel(model: { port: number; name: string; digest: string }, signal: AbortSignal) {
  const tags = await runnerModelTags(model.port, AbortSignal.any([signal, AbortSignal.timeout(3_000)])).catch(() => {
    signal.throwIfAborted();
    throw new RunnerModelUnavailable("The local model service is unavailable.");
  });
  if (runnerModelStatus(tags, model) !== "ready") throw new RunnerModelUnavailable("The selected local model digest changed or is unavailable.");
}
