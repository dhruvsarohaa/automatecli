// The few shapes a model endpoint can take, and the one place that converts between them. This file has no imports, so the browser can use it too.
//
//   Ollama's native API lives at the server root:  http://127.0.0.1:11434          (/api/tags, /api/chat)
//   An OpenAI-compatible API lives under /v1:      http://127.0.0.1:11434/v1       (/models, /chat/completions)
//
// People paste whichever they have, with or without a trailing slash, with a route copied from the docs, or with no http://. A field
// is read in the form its consumer needs, and saved in that form, so nothing downstream appends a route to the wrong base.
// These helpers only reshape text. They never decide whether an endpoint is allowed; model-endpoint.ts does that.

const LOOPBACK_START = /^(?:localhost|127\.0\.0\.1|\[::1\])(?=[:/]|$)/i;
/** What follows an Ollama server's root: the OpenAI-compatible mount (and its routes), or its native API (and its routes). */
const OLLAMA_SUFFIX = /\/(?:v1(?:\/(?:chat\/completions|completions|embeddings|models))?|api(?:\/(?:chat|generate|tags|embed|embeddings|show|version))?)$/i;
/** A route copied onto the end of an OpenAI-compatible base. */
const OPENAI_ROUTE = /\/(?:chat\/completions|completions|embeddings|models|api\/(?:chat|generate|tags))$/i;
/** Names a client library puts in front of an Ollama model. The Ollama API itself only knows the bare name. */
const OLLAMA_MODEL_PREFIX = /^(?:ollama_chat|ollama)\//i;

/** Adds the scheme people leave off: http:// for this machine, https:// for anything else. Text that already has a scheme is returned trimmed. */
export function withScheme(value: string): string {
  const text = value.trim();
  if (!text || /^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return text;
  return (LOOPBACK_START.test(text) ? "http://" : "https://") + text;
}

/** The parsed endpoint, or undefined when it is not a URL or carries parts a plain endpoint never has. Those are left for validation to report. */
function parsePlain(value: string): URL | undefined {
  try {
    const url = new URL(withScheme(value));
    return url.username || url.password || url.search || url.hash ? undefined : url;
  } catch { return undefined; }
}
const trimSlashes = (text: string) => text.replace(/\/+$/, "");

/** An Ollama server's root, without a trailing slash: `…:11434`, `…:11434/`, `…:11434/v1` and `…:11434/api/chat` all give `…:11434`. */
export function ollamaBase(endpoint: string): string {
  const url = parsePlain(endpoint);
  if (!url) return trimSlashes(endpoint.trim());
  return url.origin + trimSlashes(url.pathname).replace(OLLAMA_SUFFIX, "");
}

/**
 * An OpenAI-compatible base, without a trailing slash, that routes such as `/models` and `/chat/completions` are appended to.
 * With no path at all it is `/v1`, because that is where Ollama, LM Studio, vLLM and the hosted providers mount the API. An existing
 * path (`/v1`, `/api/v1`, `/openai/v1`) is kept, and a route pasted onto the end is dropped.
 */
export function openaiBase(endpoint: string): string {
  const url = parsePlain(endpoint);
  if (!url) return trimSlashes(endpoint.trim());
  return url.origin + (trimSlashes(url.pathname).replace(OPENAI_ROUTE, "") || "/v1");
}

export type EndpointKind = "ollama" | "openai";

/** The form to save a typed endpoint in. Blank stays blank, so "no endpoint" is never turned into one. */
export function canonicalEndpoint(kind: EndpointKind, value: string | undefined): string {
  const text = (value ?? "").trim();
  if (!text) return "";
  return kind === "ollama" ? ollamaBase(text) : openaiBase(text);
}

/** The form an endpoint field expects for a coding provider; undefined for providers that have no endpoint field. */
export function endpointKindFor(provider: string): EndpointKind | undefined {
  return provider === "ollama" ? "ollama" : ["compatible", "openai", "openrouter"].includes(provider) ? "openai" : undefined;
}

/** A model name as the Ollama API and an OpenAI-compatible server know it: without the `ollama_chat/` or `ollama/` a client library adds. */
export function bareModelName(model: string): string {
  return model.trim().replace(OLLAMA_MODEL_PREFIX, "");
}
