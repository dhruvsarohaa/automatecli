import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { modelEndpoint } from "./model-endpoint";
import { claimFileLock } from "./store-lock";
import type { ModelCapacityBudget } from "./model-capacity";

export type ModelCallTelemetry = {
  version: 1; endpoint: string; model: string; step?: string;
  startedAt: string; completedAt: string;
  queueMs: number; metadataMs: number; requestMs: number; retryWaitMs: number; attempts: number;
  outcome: "answered" | "failed" | "cancelled" | "busy";
  capacity?: ModelCapacityBudget;
};
export type ModelCallObserver = (event: ModelCallTelemetry) => void | Promise<void>;
export type ModelCallContext = {
  telemetry: ModelCallTelemetry;
  metadata<T>(operation: () => Promise<T>): Promise<T>;
  request<T>(operation: () => Promise<T>): Promise<T>;
  wait(ms: number, signal?: AbortSignal): Promise<void>;
};
export class ModelBusyError extends Error {
  readonly code = "model_endpoint_busy";
  constructor(readonly endpoint: string, readonly queueMs: number) {
    super(`The model endpoint remained busy for ${Math.round(queueMs / 1000)} s. No model request was sent. Wait for the current call to finish or split the work, then retry.`);
    this.name = "ModelBusyError";
  }
}
/** Native and OpenAI-compatible routes to the same server share one lease.
 * Models also share it: loading another model is work on the same endpoint. */
export function modelEndpointIdentity(value: string): string {
  const endpoint = modelEndpoint(value);
  if (["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname.toLowerCase())) endpoint.hostname = "localhost";
  endpoint.pathname = endpoint.pathname.replace(/\/$/, "").replace(/(?:\/v1(?:\/chat\/completions|\/models)?|\/api(?:\/chat|\/generate|\/ps|\/show)?)$/i, "") || "/";
  return endpoint.href;
}
export type ModelCallOptions = { endpoint: string; model: string; step?: string; signal?: AbortSignal; queueTimeoutMs?: number; directory?: string; onModelCall?: ModelCallObserver };
export async function runModelCall<T>(options: ModelCallOptions, operation: (context: ModelCallContext) => Promise<T>): Promise<T> {
  const started = Date.now(), endpoint = modelEndpointIdentity(options.endpoint);
  const queueTimeoutMs = Math.max(1, Math.min(1_800_000, options.queueTimeoutMs ?? 30_000));
  const telemetry: ModelCallTelemetry = { version: 1, endpoint, model: options.model, ...(options.step ? { step: options.step } : {}), startedAt: new Date(started).toISOString(), completedAt: "", queueMs: 0, metadataMs: 0, requestMs: 0, retryWaitMs: 0, attempts: 0, outcome: "failed" };
  let release: (() => Promise<void>) | undefined;
  const context: ModelCallContext = {
    telemetry,
    metadata: async work => { const start = Date.now(); try { return await work(); } finally { telemetry.metadataMs += Math.max(0, Date.now() - start); } },
    request: async work => { const start = Date.now(); telemetry.attempts++; try { return await work(); } finally { telemetry.requestMs += Math.max(0, Date.now() - start); } },
    wait: async (ms, signal) => { const start = Date.now(); try { await delay(ms, undefined, { signal }); } finally { telemetry.retryWaitMs += Math.max(0, Date.now() - start); } },
  };
  try {
    options.signal?.throwIfAborted();
    const directory = options.directory ?? process.env.AUTOMATECLI_MODEL_LOCK_DIRECTORY ?? path.join(tmpdir(), "automatecli-model-scheduler");
    await mkdir(directory, { recursive: true });
    const file = path.join(directory, createHash("sha256").update(endpoint).digest("hex") + ".lock");
    for (;;) {
      options.signal?.throwIfAborted();
      try { release = await claimFileLock(file, Math.min(50, Math.max(1, queueTimeoutMs - (Date.now() - started))), true); break; }
      catch (error) {
        if (!/A live AutomateCLI writer/.test((error as Error).message)) throw error;
        if (Date.now() - started >= queueTimeoutMs) throw new ModelBusyError(endpoint, Date.now() - started);
      }
    }
    telemetry.queueMs = Math.max(0, Date.now() - started);
    options.signal?.throwIfAborted();
    const result = await operation(context);
    telemetry.outcome = "answered";
    return result;
  } catch (error) {
    if (!release) telemetry.queueMs = Math.max(0, Date.now() - started);
    telemetry.outcome = options.signal?.aborted ? "cancelled" : error instanceof ModelBusyError ? "busy" : "failed";
    throw error;
  } finally {
    try { await release?.(); }
    finally { telemetry.completedAt = new Date().toISOString(); await options.onModelCall?.(structuredClone(telemetry)); }
  }
}
