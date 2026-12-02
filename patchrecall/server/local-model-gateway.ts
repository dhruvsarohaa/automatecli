import { createServer } from "node:http";
import { once } from "node:events";
import { modelCapacity, assertCompleteModelOutput } from "./model-capacity";
import { modelJson } from "./model-endpoint";
import { bareModelName, ollamaBase } from "./endpoint-forms";
import type { ModelCallContext } from "./model-scheduler";
import type { Settings } from "./types";

/** A lifetime-scoped loopback gateway lets external Aider calls enforce the
 * same full-message budget as native analysis, including follow-up requests.
 * The caller holds the actual endpoint lease; this gateway never takes it twice. */
/** Absent, null, empty string or empty array: clients such as LiteLLM send these placeholders on plain text messages. */
const empty = (value: unknown) => value == null || value === "" || (Array.isArray(value) && value.length === 0);
/**
 * One external chat message reduced to { role, content } text. Text split into typed parts is joined; empty placeholder fields are
 * dropped. Real images, tool calls and tool results are still refused, and the error names the field.
 */
export function textMessage(message: any): { role: string; content: string } {
  if (!message || !["system", "user", "assistant"].includes(message.role)) throw Error("External messages must be complete text without multimodal or tool context (unsupported role).");
  for (const key of ["images", "tool_calls", "function_call", "tool_call_id"]) if (!empty(message[key])) throw Error(`External messages must be complete text without multimodal or tool context (${key}).`);
  let content = message.content;
  if (Array.isArray(content)) {
    if (!content.every((part: any) => part && part.type === "text" && typeof part.text === "string")) throw Error("External messages must be complete text without multimodal or tool context (non-text content part).");
    content = content.map((part: any) => part.text).join("");
  }
  if (content == null && message.role === "assistant") content = "";
  if (typeof content !== "string") throw Error("External messages must be complete text without multimodal or tool context (content).");
  return { role: message.role, content };
}

export async function localModelGateway(settings: Settings, endpoint: string, provider: "ollama" | "compatible", call: ModelCallContext, signal?: AbortSignal) {
  const allowed = new Set([settings.model, settings.editorModel].filter(Boolean).map(value => bareModelName(value!).replace(/:latest$/, "")));
  const base = provider === "ollama" ? ollamaBase(endpoint) : endpoint.replace(/\/$/, "");
  let generating = false;
  const server = createServer(async (request, response) => {
    try {
      const route = request.url || "/";
      if (request.method === "GET" && ["/api/tags", "/api/ps", "/api/version", "/v1/models"].includes(route)) {
        const suffix = provider === "compatible" ? "/models" : route;
        const result = await call.metadata(() => modelJson(new URL(base + suffix), {}, AbortSignal.any([AbortSignal.timeout(5000), ...(signal ? [signal] : [])])));
        response.writeHead(200, { "Content-Type": "application/json" }); response.end(JSON.stringify(result)); return;
      }
      if (request.method !== "POST" || !["/api/chat", "/api/generate", "/v1/chat/completions", "/chat/completions", "/api/show"].includes(route)) throw Error("This external model route is outside the local gateway contract.");
      const chunks: Buffer[] = []; let size = 0;
      for await (const chunk of request) { size += chunk.length; if (size > 1024 * 1024) throw Error("External model request exceeds the bounded input limit."); chunks.push(chunk); }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (!allowed.has(bareModelName(body.model || "").replace(/:latest$/, ""))) throw Error("The external tool requested an unapproved model. No fallback route was used.");
      if (route === "/api/show") {
        const data = await call.metadata(() => modelJson(new URL(base + route), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, AbortSignal.any([AbortSignal.timeout(5000), ...(signal ? [signal] : [])])));
        response.writeHead(200, { "Content-Type": "application/json" }); response.end(JSON.stringify(data)); return;
      }
      if (body.stream === true || [body.tools, body.functions].some(value => value != null && (!Array.isArray(value) || value.length))
        || ["images", "suffix", "template", "context"].some(key => body[key] != null) || body.raw === true) throw Error("Local Aider gateway requires bounded non-streaming text generation. Multimodal, tool and custom-template context is unsupported.");
      // One tool process can send parallel requests. Its outer endpoint lease
      // does not serialize those requests, so reject a second generation here.
      if (generating) {
        response.writeHead(429, { "Content-Type": "application/json", "Retry-After": "1" });
        response.end(JSON.stringify({ error: "The selected local model is busy with this tool's previous request. No additional model request was sent." })); return;
      }
      generating = true;
      try {
      if (Array.isArray(body.messages) && (body.system != null || body.prompt != null)) throw Error("External requests must use one complete text-message format.");
      if (Array.isArray(body.messages)) body.messages = body.messages.map(textMessage);
      const messages = Array.isArray(body.messages) ? body.messages.map((message: { content: string }) => message.content) : [body.system || "", body.prompt];
      if (!messages.every((message: unknown) => typeof message === "string")) throw Error("External prompt is incomplete.");
      const budget = await call.metadata(() => modelCapacity(endpoint, body.model, messages, { local: true, ollama: provider === "ollama", signal, configuration: settings.modelCapacity, maxTokens: body.max_tokens || body.options?.num_predict }));
      call.telemetry.capacity = budget;
      if (provider === "ollama") body.options = { ...body.options, num_ctx: budget.effectiveContextTokens, num_predict: budget.outputTokens };
      else body.max_tokens = budget.outputTokens;
      body.stream = false;
      const target = provider === "ollama" ? base + (route === "/api/generate" ? route : "/api/chat") : base + "/chat/completions";
      const data = await call.request(() => modelJson(new URL(target), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, AbortSignal.any([AbortSignal.timeout(settings.timeoutSeconds * 1000), ...(signal ? [signal] : [])])));
      assertCompleteModelOutput(provider === "ollama" ? "ollama" : "openai", data);
      response.writeHead(200, { "Content-Type": "application/json" }); response.end(JSON.stringify(data));
      } finally { generating = false; }
    } catch (error) {
      response.writeHead(400, { "Content-Type": "application/json" }); response.end(JSON.stringify({ error: (error as Error).message }));
    }
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); if (!address || typeof address === "string") throw Error("Local gateway could not listen.");
  return { baseUrl: `http://127.0.0.1:${address.port}${provider === "compatible" ? "/v1" : ""}`, close: async () => { server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); } };
}
