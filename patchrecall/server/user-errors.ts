import { effectiveCodingConnection } from "./context-policy";
import { endpointHost } from "./model-endpoint";
import type { PhaseId, Run, Settings } from "./types";

/**
 * Turns the raw low-level errors that can end a run (a bare TimeoutError, "fetch failed", "spawn ENOENT", a JSON parse
 * error, an HTTP status with no context) into one sentence that names the step, the engine or model and the endpoint
 * host, and says what to do. A message that is already specific is returned unchanged; only raw or generic shapes are
 * translated. The original error is never lost here: callers record it in the run's event log.
 */
export type ErrorContext = {
  /** What was happening, as a phrase that follows "while", for example "editing". */
  step?: string;
  /** The model name, as the user set it. */
  model?: string;
  /** Any endpoint URL or host. Only host:port is ever printed, never a path, credentials or a query. */
  endpoint?: string;
  /** "ollama" gets Ollama-specific advice. */
  provider?: string;
  /** A tool the step runs, for spawn failures, for example "Aider". */
  tool?: string;
};

type Loose = { name?: string; message?: string; code?: string; status?: number; syscall?: string; path?: string; cause?: unknown; issues?: { path?: (string | number)[]; message?: string }[] };

const STEP_TEXT: Record<PhaseId, string> = {
  prepare: "preparing the worktree", diagnose: "running the checks at the base commit", recall: "recalling memory", plan: "planning the change",
  edit: "editing the code", validate: "running the checks on the candidate", review: "reviewing the candidate", remember: "saving what was learned",
};

const loose = (value: unknown): Loose => (value && typeof value === "object" ? value as Loose : { message: String(value ?? "") });
const causeChain = (error: unknown): Loose[] => { const chain: Loose[] = []; for (let item: unknown = error; item && typeof item === "object" && chain.length < 4; item = (item as Loose).cause) chain.push(item as Loose); return chain; };
const codeOf = (error: unknown) => causeChain(error).map(item => item.code).find((code): code is string => typeof code === "string");

/** host:port of the endpoint for a sentence, or undefined when it is not a URL. */
const hostOf = (endpoint?: string) => endpointHost(endpoint) ?? undefined;

/** "while editing the code with ollama_chat/qwen2.5-coder at 127.0.0.1:11434" */
function where(context: ErrorContext) {
  const host = hostOf(context.endpoint);
  const using = [context.model ? `model ${context.model}` : "", host ? `at ${host}` : ""].filter(Boolean).join(" ");
  return `${context.step ? `While ${context.step}` : "The request"}${using ? ` (${using})` : ""}:`;
}

const statusAdvice = (status: number, context: ErrorContext): string => {
  const ollama = context.provider === "ollama";
  const model = context.model ?? "the selected model", host = hostOf(context.endpoint);
  if (status === 404) return ollama
    ? `HTTP 404, model not found or wrong endpoint. Run "ollama pull ${model.replace(/^ollama(?:_chat)?\//, "")}" or pick an installed model in Connections, and check the endpoint${host ? ` (${host})` : ""} is Ollama's address.`
    : `HTTP 404, model not found or wrong endpoint. Check ${model} and the endpoint${host ? ` (${host})` : ""} in Connections.`;
  if (status === 401 || status === 403) return `HTTP ${status}, the API key is missing, wrong or not allowed to use ${model}. Check the key in Connections.`;
  if (status === 429) return "HTTP 429, a rate limit or quota was hit. Wait a minute and run again, or switch to another model.";
  if (status === 400 || status === 422) return `HTTP ${status}, the server rejected the request. ${model} may not support this kind of request, or its context window is too small for this task.`;
  if (status >= 500) return `HTTP ${status}, the model service is failing or still loading ${model}. Try again shortly; if it keeps happening, check the server's own log.`;
  return `HTTP ${status}. Check ${model} and the endpoint in Connections.`;
};

/** Output tail of a failed Aider run, mapped to the same advice. Aider reports model errors only as text. */
function aiderOutput(message: string, context: ErrorContext): string | undefined {
  if (!/^Aider exited with code/i.test(message)) return undefined;
  const ctx = { ...context, tool: "Aider" };
  if (/APIConnectionError|Connection refused|ConnectError|Max retries exceeded|actively refused|getaddrinfo/i.test(message)) return `${where(ctx)} Aider could not reach the model server. ${context.provider === "ollama" ? "Start Ollama (ollama serve) and run again." : "Check that the server is running and the endpoint is right in Connections."}`;
  // Bare numbers are ambiguous in a log tail, so a status only counts when it follows a word like "status" or "HTTP".
  const http = (codes: string) => new RegExp(`(?:status(?:[_ ]code)?|HTTP(?:/[\\d.]+)?|error)\\W{0,3}(?:${codes})\\b`, "i");
  if (/NotFoundError|model ['"]?[\w./:-]+['"]? not found/i.test(message) || http("404").test(message)) return `${where(ctx)} Aider's model server answered ${statusAdvice(404, context)}`;
  if (/AuthenticationError|invalid api key|incorrect api key/i.test(message) || http("401|403").test(message)) return `${where(ctx)} Aider's model server answered ${statusAdvice(401, context)}`;
  if (/RateLimitError/i.test(message) || http("429").test(message)) return `${where(ctx)} Aider's model server answered ${statusAdvice(429, context)}`;
  if (/ServiceUnavailable|InternalServerError/i.test(message) || http("50[0-4]").test(message)) return `${where(ctx)} Aider's model server answered ${statusAdvice(503, context)}`;
  return undefined;
}

/**
 * The sentence to show the user for `error`. Anything not recognised as a raw shape comes back as its own message,
 * so errors that already say what to do (and the fix hints other code adds) are left exactly as they were.
 */
export function explainError(error: unknown, context: ErrorContext = {}): string {
  const value = loose(error), message = typeof value.message === "string" ? value.message : String(error ?? "");
  const chain = causeChain(error), code = codeOf(error);
  const host = hostOf(context.endpoint), model = context.model;

  // HTTP errors carry their status. Leave a message that already names this model or host alone.
  if (typeof value.status === "number" && value.status >= 400 && value.status < 600) {
    const specific = (model && message.includes(model)) || (host && message.includes(host));
    if (!specific) return `${where(context)} the model server answered ${statusAdvice(value.status, context)}`;
    return message;
  }
  const generic = /^(?:the operation was aborted due to timeout|this operation was aborted|the operation was aborted|operation timed out|aborted)\.?$/i.test(message.trim()) || !message.trim();
  if (value.name === "TimeoutError" && generic || value.name === "AbortError" && generic || generic && chain.some(item => item.name === "TimeoutError")) {
    return `${where(context)} the model did not finish in time (request timed out). ${context.provider === "ollama" ? "A large local model can take minutes to load on its first request; run it once in Ollama, or raise the timeout in Connections." : "Check the server is responding, or raise the timeout in Connections."}`;
  }
  const network = new Set(["ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"]);
  if ((value.name === "TypeError" && /^fetch failed$/i.test(message.trim())) || (code && network.has(code) && !/^Cannot launch /.test(message))) {
    const refused = code === "ECONNREFUSED" || /ECONNREFUSED/.test(message);
    const missing = code === "ENOTFOUND" || code === "EAI_AGAIN";
    const advice = refused && context.provider === "ollama" ? "Ollama is not running there. Start it (ollama serve or the Ollama app) and run again."
      : refused ? "Nothing is listening at that address. Start the model server, or correct the endpoint in Connections."
      : missing ? "The host name could not be found. Check the endpoint spelling in Connections and your network."
      : "The connection dropped or timed out. Check the server is running, and the endpoint in Connections.";
    return `${where(context)} could not reach ${host ?? "the model server"}${code ? ` (${code})` : ""}. ${advice}`;
  }
  const launch = message.match(/^Cannot launch (.+?): /);
  if (launch || ((code === "ENOENT" || code === "EACCES" || code === "EPERM") && /^spawn/.test(value.syscall ?? "") ) || /^spawn \S+ (?:ENOENT|EACCES|EPERM)/.test(message)) {
    const command = launch?.[1] ?? value.path ?? message.match(/^spawn (\S+)/)?.[1] ?? context.tool ?? "the command";
    const tool = context.tool && context.tool !== command ? `${context.tool} (${command})` : command;
    if (/EACCES|EPERM/.test(message) || code === "EACCES" || code === "EPERM") return `${where(context)} Cannot launch ${tool}: it was found but is not allowed to run (spawn ${command} ${code === "EPERM" || /EPERM/.test(message) ? "EPERM" : "EACCES"}). Check its file permissions or antivirus, or set a different path in Connections.`;
    if (/ENOENT/.test(message) || code === "ENOENT") return `${where(context)} Cannot launch ${tool}: it is not installed or not on PATH. Install it, or set its full path in Connections (Repository settings for a check command).`;
  }
  // A parse error is only a model reply when the caller says a model was in use; a bad request body is not.
  const modelStep = Boolean(context.model || context.endpoint);
  if (modelStep && value.name === "SyntaxError" && /JSON|Unexpected (?:token|end|non-whitespace)|is not valid/i.test(message)) {
    return `${where(context)} the model's reply was not valid JSON, so nothing could be applied. Run again; if it repeats, use a larger or better instruction-following model${model ? ` than ${model}` : ""}.`;
  }
  if (modelStep && value.name === "ZodError" && Array.isArray(value.issues) && value.issues.length) {
    const first = value.issues[0];
    return `${where(context)} the model's reply did not match the required format (${[first.path?.join("."), first.message].filter(Boolean).join(": ")}). Run again; if it repeats, use a larger or better instruction-following model${model ? ` than ${model}` : ""}.`;
  }
  const aider = aiderOutput(message, context);
  if (aider) return aider;
  return message;
}

/** The original error as one line for the event log: name, message and any system code, so nothing is lost by translating. */
export function technicalDetail(error: unknown): string {
  const value = loose(error), code = codeOf(error);
  const name = value.name && value.name !== "Error" ? `${value.name}: ` : "";
  const cause = loose(value.cause);
  return `${name}${typeof value.message === "string" ? value.message : String(error)}${code ? ` [${code}]` : ""}${cause.message && cause.message !== value.message ? ` (cause: ${cause.message})` : ""}`;
}

/** The step and model/endpoint that were in use when a run failed in `phase`. Reads settings only; never a key. */
export function errorContext(run: Pick<Run, "settings" | "verify">, phase?: PhaseId): ErrorContext {
  const settings: Settings = run.settings;
  const reviewing = phase === "review";
  const step = phase ? STEP_TEXT[phase] : undefined;
  // Steps that run commands or touch memory involve no model; naming one there would blame the wrong thing.
  if (phase && !["plan", "edit", "review"].includes(phase)) return { step };
  const modelReviewer = reviewing && (run.verify?.reviewEngine === "local-model" || (!run.verify?.reviewEngine && settings.engineRegistry?.review === "local-model")) && settings.modelReview?.baseUrl;
  if (modelReviewer) return { step, model: settings.modelReview?.model, endpoint: settings.modelReview?.baseUrl, provider: /11434/.test(settings.modelReview?.baseUrl ?? "") ? "ollama" : "compatible" };
  let endpoint: string | undefined, provider: string | undefined;
  try {
    const connection = effectiveCodingConnection(settings);
    endpoint = connection?.baseUrl || (connection?.provider === "ollama" ? "http://127.0.0.1:11434" : undefined);
    provider = connection?.provider;
  } catch { /* A malformed saved endpoint is reported where it is validated. */ }
  if (!provider && /^ollama/.test(settings.model ?? "")) provider = "ollama";
  return { step, model: settings.model || undefined, endpoint, provider };
}
