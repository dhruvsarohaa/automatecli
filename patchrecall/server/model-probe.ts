import type { ModelCallTelemetry } from "./model-scheduler";
// A readiness probe that behaves like a run: one tiny real request to the model, sent through the same code the run uses.
// Only free, local models are probed this way. A hosted model is never called from a readiness check unless the caller asks for it,
// because that would spend the user's money without their noticing.
import { effectiveCodingConnection } from "./context-policy";
import { localModels } from "./connections";
import { HttpStatusError } from "./retry";
import { redact } from "./process";
import { generateText, type TextGenerator } from "./text-model";
import type { Settings } from "./types";

export type ProbeKind = "answered" | "unreachable" | "endpoint_not_found" | "model_missing" | "no_reply" | "timeout" | "error";
export type ModelProbe = {
  ok: boolean;
  kind: ProbeKind;
  /** Wall-clock time of the test request, or of the step that failed. */
  ms: number;
  /** What happened, in plain words. Ends with the fix when the probe failed. */
  detail: string;
  /** True when the model answered but slowly enough that long tasks may hit the run time limit. */
  slow?: boolean;
  modelCall?: ModelCallTelemetry;
};

/** A reply slower than this to a one-word question means a real task will take minutes. */
export const SLOW_PROBE_MS = 15_000;
/** The probe waits longer than a normal call would: the first request loads the model into memory. */
export const PROBE_TIMEOUT_MS = 120_000;
const PROBE_PROMPT = "Reply with the single word OK.";

export function isLoopbackUrl(value?: string): boolean {
  try { return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(value || "").hostname.toLowerCase()); } catch { return false; }
}

/** True when the coding model runs on this machine, so probing it costs nothing. */
export function codingModelIsLocal(settings: Settings): boolean {
  try { return effectiveCodingConnection(settings)?.mode === "local"; } catch { return false; }
}

export function seconds(ms: number): string {
  return ms < 1000 ? "under 1 s" : `${Math.round(ms / 1000)} s`;
}

/** The same prefix handling the run uses (`generateText`, the Aider check), so the listed name and the requested name agree. */
export function providerlessModelName(model: string): string {
  return model.replace(/^(?:gemini|openai|anthropic|openrouter|ollama_chat|ollama)\//, "");
}

function listed(models: string[], model: string): boolean {
  // Ollama resolves "name" to "name:latest".
  return models.some(item => item === model || item === `${model}:latest` || item.replace(/:latest$/, "") === model);
}

export function slowHint(timeoutSeconds?: number): string {
  return `long tasks may need a higher run time limit${timeoutSeconds ? ` (now ${timeoutSeconds} s, under Advanced settings)` : ""}`;
}

/** Turn a failed model request into one sentence that says what is wrong and one that says what to do. */
export function explainProbeFailure(error: unknown, where: { host: string; model: string; timeoutMs?: number; stage?: "list" | "request" }): { kind: ProbeKind; detail: string } {
  const text = redact(error instanceof Error ? error.message : String(error));
  const status = error instanceof HttpStatusError ? error.status : Number(/HTTP (\d{3})/.exec(text)?.[1]) || undefined;
  const { host, model } = where;
  if (status === 404 && where.stage === "list") {
    return { kind: "endpoint_not_found", detail: `The server at ${host} answered 404 (not found) when asked for its model list, so this address is probably wrong. For Ollama's OpenAI-style route the address ends in /v1 (http://127.0.0.1:11434/v1). Check the endpoint in Connections.` };
  }
  if (status === 404) {
    return { kind: "endpoint_not_found", detail: `The server at ${host} answered 404 (not found) to a request for ${model}. The address or the model name is wrong. For Ollama use http://127.0.0.1:11434; for other servers the address usually ends in /v1. Check the endpoint and model in Connections.` };
  }
  if (status === 401 || status === 403) return { kind: "error", detail: `The server at ${host} refused the request (HTTP ${status}). Check the key or access settings for this endpoint in Connections.` };
  if (status && status >= 500) return { kind: "error", detail: `The server at ${host} failed while answering (HTTP ${status}). Check that the model loaded; with Ollama, run "ollama ps" and look at the server log, then try again.` };
  if (status === 400) return { kind: "error", detail: `The server at ${host} rejected the request (HTTP 400). The model name may not exist or may not support chat. Check ${model} in Connections.` };
  const name = (error as { name?: string } | null)?.name;
  if (name === "TimeoutError" || name === "AbortError" || /timed?\s*out|timeout|aborted/i.test(text)) {
    return { kind: "timeout", detail: `${model} did not answer within ${seconds(where.timeoutMs ?? PROBE_TIMEOUT_MS)}. It may still be loading into memory, or this machine may be too slow for it. Try again, or choose a smaller model in Connections.` };
  }
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ECONNRESET|network/i.test(text) || (error as { cause?: unknown } | null)?.cause) {
    return { kind: "unreachable", detail: `Nothing answered at ${host}. Start the model server (Ollama: run "ollama serve" or open the Ollama app) or correct the endpoint in Connections.` };
  }
  return { kind: "error", detail: text.slice(0, 400) || `The request to ${host} failed.` };
}

/**
 * Check that the coding model will answer a run: the server is reachable, the model is installed, and one tiny request sent through
 * `generateText` (the call the run's planning uses, with its URL and model-name handling) comes back with text. It never throws.
 */
export async function probeCodingModel(settings: Settings, options: { signal?: AbortSignal; generate?: TextGenerator; timeoutMs?: number; now?: () => number } = {}): Promise<ModelProbe> {
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? PROBE_TIMEOUT_MS;
  const model = providerlessModelName(settings.model.trim());
  if (!model) return { ok: false, kind: "error", ms: 0, detail: "No coding model is chosen. Choose one in Connections." };
  const connection = effectiveCodingConnection(settings);
  const host = (() => { try { return connection?.baseUrl ? new URL(connection.baseUrl).host : "the model server"; } catch { return "the model server"; } })();

  const started = now();
  if (connection?.mode === "local" && connection.baseUrl) {
    try {
      const models = await localModels(connection, options.signal);
      if (!listed(models, model)) {
        return { ok: false, kind: "model_missing", ms: now() - started, detail: `${host} is running but ${model} is not installed there${models.length ? ` (installed: ${models.slice(0, 5).join(", ")}${models.length > 5 ? ", ..." : ""})` : ""}. ${connection.provider === "ollama" ? `Run "ollama pull ${model}"` : "Load the model"}, or choose an installed model in Connections.` };
      }
    } catch (error) {
      options.signal?.throwIfAborted();
      const message = redact((error as Error).message);
      if (/^The (?:local server returned HTTP|server did not return)/.test(message)) return { ok: false, kind: "endpoint_not_found", ms: now() - started, detail: `${message} ${connection.provider === "ollama" ? "For Ollama use http://127.0.0.1:11434." : "OpenAI-compatible servers usually need an address ending in /v1."} Correct it in Connections.` };
      return { ok: false, kind: "unreachable", ms: now() - started, detail: explainProbeFailure(error, { host, model }).detail };
    }
  }

  const requested = now(); let modelCall: ModelCallTelemetry | undefined;
  try {
    const reply = await (options.generate ?? generateText)(settings, PROBE_PROMPT, options.signal, { timeoutMs, capMs: timeoutMs, maxTokens: 32, onModelCall: event => { modelCall = event; } });
    const ms = now() - requested;
    if (!reply.trim()) return { ok: false, kind: "no_reply", ms, detail: `${model} answered with an empty reply. The model may not support chat. Choose another model in Connections.` };
    const slow = ms >= SLOW_PROBE_MS;
    return { ok: true, kind: "answered", ms, slow, modelCall, detail: slow ? `${model} at ${host} answered in ${seconds(ms)}; ${slowHint(settings.timeoutSeconds)}.` :`${model} at ${host} is reachable and answered in ${seconds(ms)}.` };
  } catch (error) {
    options.signal?.throwIfAborted();
    const message = error instanceof Error ? error.message : "";
    if (/returned no usable text/.test(message)) return { ok: false, kind: "no_reply", ms: now() - requested, detail: `${model} answered with no text. The model may not support chat. Choose another model in Connections.` };
    const explained = explainProbeFailure(error, { host, model, timeoutMs });
    return { ok: false, kind: explained.kind, ms: now() - requested, modelCall, detail: explained.detail };
  }
}
