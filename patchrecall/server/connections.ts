import type { CodingConnection } from "./types";
import { credentialValue } from "./credentials";

export const providerCredentials = { openai: "OPENAI_API_KEY", anthropic: "ANTHROPIC_API_KEY", gemini: "GOOGLE_API_KEY", openrouter: "OPENROUTER_API_KEY", compatible: "OPENAI_API_KEY", ollama: undefined } as const;

export function codingModel(model: string, connection?: CodingConnection) {
  if (!connection || connection.mode === "account" || !model) return model;
  const prefix = connection.provider === "ollama" ? "ollama_chat/" : connection.provider === "compatible" ? "openai/" : `${connection.provider}/`;
  return model.startsWith(prefix) ? model : prefix + model;
}

/** Ollama's native API lives at the server root. People often paste its OpenAI-compatible address (`…/v1`), so accept both. */
export function ollamaBase(endpoint: string) {
  return endpoint.replace(/\/+$/, "").replace(/\/v1$/i, "");
}

export async function localModels(connection: CodingConnection, signal?: AbortSignal) {
  if (connection.mode !== "local" || !connection.baseUrl) throw new Error("Choose a local server and enter its endpoint first.");
  const base = connection.provider === "ollama" ? ollamaBase(connection.baseUrl) : connection.baseUrl.replace(/\/+$/, "");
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
