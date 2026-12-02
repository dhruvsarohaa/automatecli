import { bareModelName, ollamaBase } from "./endpoint-forms";
import { modelEndpoint } from "./model-endpoint";
import { longFetch } from "./long-fetch";

export const CONSERVATIVE_CONTEXT_TOKENS = 4096;
export type ModelCapacityBudget = {
  effectiveContextTokens: number;
  advertisedContextTokens?: number;
  runtimeContextTokens?: number;
  operatorContextCap?: number;
  outputTokens: number;
  estimatedInputTokens: number;
  inputBudgetTokens: number;
  safetyTokens: number;
  estimator: "utf8-bytes-conservative";
  source: "loaded-runtime" | "requested-local-context" | "conservative-default";
  runtimeVerified: boolean;
  observedAt: string;
  metadataUnavailable?: boolean;
};
export type ModelCapacityConfiguration = { contextTokens?: number; outputTokens?: number; queueTimeoutSeconds?: number };
export type CapacityOptions = {
  local: boolean; ollama?: boolean; direct?: boolean; signal?: AbortSignal; timeoutMs?: number;
  configuration?: ModelCapacityConfiguration; maxTokens?: number;
};
const positiveInteger = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 0;
const sameModel = (left: unknown, right: string) => typeof left === "string" && bareModelName(left).replace(/:latest$/, "") === bareModelName(right).replace(/:latest$/, "");

/** A deliberately conservative estimate, not a tokenizer or measured usage.
 * UTF-8 bytes avoid the optimistic characters/4 assumption for code and Unicode.
 * Message framing and an additional safety reserve also occupy the context. */
export function estimateInputTokens(messages: readonly string[]): number {
  return messages.reduce((total, text) => total + Buffer.byteLength(text, "utf8") + 16, 0);
}
export class ModelCapacityError extends Error {
  readonly code = "model_context_capacity";
  constructor(readonly budget: ModelCapacityBudget) {
    super(`Split this task or candidate: the conservative input estimate is ${budget.estimatedInputTokens} tokens, but the effective ${budget.effectiveContextTokens}-token context permits ${budget.inputBudgetTokens} input tokens after reserving ${budget.outputTokens} for the response and ${budget.safetyTokens} for framing. No source was truncated and no model request was sent.`);
    this.name = "ModelCapacityError";
  }
}
export class ModelOutputTruncatedError extends Error {
  readonly code = "model_output_truncated";
  constructor() { super("The model reached its response limit. Split this task or request a smaller response; incomplete output was not accepted."); this.name = "ModelOutputTruncatedError"; }
}

/** Metadata requests read only the selected local endpoint. Advertised model
 * context cannot raise the bound; /api/ps is the loaded runtime observation.
 * Missing metadata falls back to 4K, and is explicitly unverified. */
export async function modelCapacity(endpoint: string, model: string, messages: readonly string[], options: CapacityOptions): Promise<ModelCapacityBudget> {
  const configuration = options.configuration ?? {};
  let advertisedContextTokens: number | undefined, runtimeContextTokens: number | undefined;
  let metadataUnavailable: boolean | undefined;
  if (options.local) {
    const base = ollamaBase(modelEndpoint(endpoint).href);
    const bounded = AbortSignal.timeout(Math.max(1, Math.min(1500, options.timeoutMs ?? 1500)));
    const signal = options.signal ? AbortSignal.any([options.signal, bounded]) : bounded;
    const request = async (route: string, init?: RequestInit): Promise<unknown> => {
      try {
        const url = base + route;
        const response = options.direct ? await longFetch(url, { direct: true, signal, method: init?.method,
          headers: init?.headers as Record<string, string> | undefined, body: init?.body as string | undefined })
          : await fetch(url, { ...init, signal, redirect: "error" });
        if (!response.ok) { await response.body?.cancel(); return undefined; }
        // Metadata is small; reject an endpoint that advertises a larger body.
        if (Number(response.headers.get("content-length")) > 131072) { await response.body?.cancel(); return undefined; }
        if (!response.body) return undefined;
        const reader = response.body.getReader(), chunks: Uint8Array[] = []; let size = 0;
        try {
          for (;;) {
            const { value, done } = await reader.read(); if (done) break;
            size += value.byteLength; if (size > 131072) return undefined;
            chunks.push(value);
          }
        } finally { await reader.cancel().catch(() => {}); }
        return JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch { options.signal?.throwIfAborted(); return undefined; }
    };
    const [running, shown] = await Promise.all([
      request("/api/ps"), request("/api/show", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: bareModelName(model) }) }),
    ]);
    if (running && typeof running === "object" && "models" in running && Array.isArray(running.models)) {
      const loaded = running.models.find((entry: unknown) => entry && typeof entry === "object" && "name" in entry && sameModel(entry.name, model)) as { context_length?: unknown } | undefined;
      if (positiveInteger(loaded?.context_length)) runtimeContextTokens = loaded.context_length;
    }
    if (shown && typeof shown === "object" && "model_info" in shown && shown.model_info && typeof shown.model_info === "object") {
      const values = Object.entries(shown.model_info).filter(([key, value]) => /(?:^|\.)context_length$/.test(key) && positiveInteger(value)).map(([, value]) => Number(value));
      if (values.length) advertisedContextTokens = Math.min(...values);
    }
    if (!runtimeContextTokens) metadataUnavailable = true;
  }
  const operatorContextCap = positiveInteger(configuration.contextTokens) ? configuration.contextTokens : undefined;
  // A busy Ollama can be slow to answer /api/ps. Falling back to 4K there would send num_ctx 4096 and make Ollama reload the model at
  // the smaller size, so the next call reloads it again. For a local Ollama model the operator's configured context is the size it is
  // served at; use it when the runtime cannot be observed, still bounded by the model's advertised context.
  let effectiveContextTokens = runtimeContextTokens ?? (options.local && options.ollama && operatorContextCap ? operatorContextCap : CONSERVATIVE_CONTEXT_TOKENS);
  if (advertisedContextTokens) effectiveContextTokens = Math.min(effectiveContextTokens, advertisedContextTokens);
  if (operatorContextCap) effectiveContextTokens = Math.min(effectiveContextTokens, operatorContextCap);
  const safetyTokens = 256;
  const defaultOutput = Math.min(4096, Math.floor(effectiveContextTokens / 4));
  const outputTokens = Math.min(positiveInteger(options.maxTokens) ? options.maxTokens : defaultOutput, positiveInteger(configuration.outputTokens) ? configuration.outputTokens : defaultOutput);
  const budget: ModelCapacityBudget = {
    effectiveContextTokens, ...(advertisedContextTokens ? { advertisedContextTokens } : {}), ...(runtimeContextTokens ? { runtimeContextTokens } : {}), ...(operatorContextCap ? { operatorContextCap } : {}),
    outputTokens, estimatedInputTokens: estimateInputTokens(messages), inputBudgetTokens: effectiveContextTokens - outputTokens - safetyTokens, safetyTokens,
    estimator: "utf8-bytes-conservative", source: runtimeContextTokens ? "loaded-runtime" : options.ollama ? "requested-local-context" : "conservative-default",
    runtimeVerified: Boolean(runtimeContextTokens), observedAt: new Date().toISOString(), ...(metadataUnavailable ? { metadataUnavailable } : {}),
  };
  if (budget.estimatedInputTokens > budget.inputBudgetTokens || outputTokens < 1) throw new ModelCapacityError(budget);
  return budget;
}

export function assertCompleteModelOutput(provider: string, data: any) {
  if (provider === "ollama" ? data.done_reason === "length" : provider === "gemini" ? data.candidates?.some((candidate: any) => candidate.finishReason === "MAX_TOKENS") : provider === "anthropic" ? data.stop_reason === "max_tokens" : data.choices?.some((choice: any) => choice.finish_reason === "length")) throw new ModelOutputTruncatedError();
  const complete = provider === "ollama" ? data.done === true && data.done_reason === "stop"
    : provider === "gemini" ? data.candidates?.length > 0 && data.candidates.every((candidate: any) => candidate.finishReason === "STOP")
    : provider === "anthropic" ? ["end_turn", "stop_sequence"].includes(data.stop_reason)
    : data.choices?.length === 1 && data.choices[0].finish_reason === "stop" && !data.choices[0].message?.tool_calls?.length && !data.choices[0].message?.refusal;
  if (!complete) throw new Error("The selected model did not report a complete response. Missing or unknown completion metadata cannot establish a complete answer.");
}
