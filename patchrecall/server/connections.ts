import type { CodingConnection, Settings } from "./types";
import { credentialValue } from "./credentials";
import { bareModelName, canonicalEndpoint, endpointKindFor, ollamaBase, openaiBase } from "./endpoint-forms";

export const providerCredentials = { openai: "OPENAI_API_KEY", anthropic: "ANTHROPIC_API_KEY", gemini: "GOOGLE_API_KEY", openrouter: "OPENROUTER_API_KEY", compatible: "OPENAI_API_KEY", ollama: undefined } as const;

export function codingModel(model: string, connection?: CodingConnection) {
  if (!connection || connection.mode === "account" || !model) return model;
  const prefix = connection.provider === "ollama" ? "ollama_chat/" : connection.provider === "compatible" ? "openai/" : `${connection.provider}/`;
  // LiteLLM wants `ollama_chat/` for Ollama. A name typed with the other spelling (`ollama/…`) must not end up as `ollama_chat/ollama/…`.
  if (connection.provider === "ollama") return prefix + bareModelName(model);
  return model.startsWith(prefix) ? model : prefix + model;
}

// Ollama's native API lives at the server root and an OpenAI-compatible one under /v1. People paste either form for either, so every
// consumer reads an endpoint through one of these two (see endpoint-forms.ts) instead of appending a route to what was typed.
export { ollamaBase, openaiBase } from "./endpoint-forms";

/** Saves every model endpoint in settings in the form its consumer reads, so the stored value is canonical whatever was typed. */
export function canonicalizeEndpoints<T extends Settings>(settings: T): T {
  const connection = settings.codingConnection;
  const kind = connection && endpointKindFor(connection.provider);
  return {
    ...settings,
    ...(connection ? { codingConnection: { ...connection, ...(connection.baseUrl && kind ? { baseUrl: canonicalEndpoint(kind, connection.baseUrl) } : {}) } } : {}),
    ...(settings.codingBaseUrl ? { codingBaseUrl: canonicalEndpoint("openai", settings.codingBaseUrl) } : {}),
    ...(settings.modelReview ? { modelReview: { ...settings.modelReview, baseUrl: canonicalEndpoint("openai", settings.modelReview.baseUrl), model: bareModelName(settings.modelReview.model) } } : {}),
    ...(settings.memoryBaseUrl ? { memoryBaseUrl: canonicalEndpoint("openai", settings.memoryBaseUrl) } : {}),
    ...(settings.embeddingBaseUrl ? { embeddingBaseUrl: canonicalEndpoint("openai", settings.embeddingBaseUrl) } : {}),
  };
}

export async function localModels(connection: CodingConnection, signal?: AbortSignal) {
  if (connection.mode !== "local" || !connection.baseUrl) throw new Error("Choose a local server and enter its endpoint first.");
  const base = connection.provider === "ollama" ? ollamaBase(connection.baseUrl) : openaiBase(connection.baseUrl);
  const route = connection.provider === "ollama" ? "/api/tags" : "/models";
  const response = await fetch(base + route, { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000), redirect: "error" });
  if (!response.ok) throw new Error(`The local server returned HTTP ${response.status}. Check the endpoint and start the server.`);
  const result = await response.json();
  const list = connection.provider === "ollama" ? result.models?.map((model: { name?: string }) => model.name) : result.data?.map((model: { id?: string }) => model.id);
  if (!Array.isArray(list)) throw new Error("The server did not return a recognized model list. Check the endpoint type.");
  return list.filter((model: unknown): model is string => typeof model === "string" && Boolean(model)).slice(0, 100);
}

export function connectionHasKey(connection: CodingConnection) {
  const name = providerCredentials[connection.provider];
  return name ? Boolean(credentialValue(name) || (name === "GOOGLE_API_KEY" && credentialValue("GEMINI_API_KEY"))) : true;
}
