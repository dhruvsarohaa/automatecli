// How long a model call may wait for an answer, and what the user reads when it does not come.
//
// A model on this machine (Ollama on a laptop) needs minutes for a long prompt, so its limit is the run-wide "Timeout (seconds)" setting
// and nothing shorter. A hosted model answers in seconds, so a call to it keeps a short per-call default, still never above the setting.
// Whatever expires, the user is told which step waited, for which model, for how long and what to change. Raw "The operation was
// aborted due to timeout" text is never shown, and a cancellation by the user is never reported as a timeout.
import { effectiveCodingConnection } from "./context-policy";
import type { Settings } from "./types";
import { timeoutSettingLocation } from "./ui-routes";

/** What a hosted model call may take unless the caller asks for something else. */
export const HOSTED_MODEL_TIMEOUT_MS = 90_000;
/** The largest value the "Timeout (seconds)" setting accepts. */
export const MAX_TIMEOUT_SECONDS = 1800;
const DEFAULT_TIMEOUT_SECONDS = 600;
const SETTING_LOCATION = timeoutSettingLocation;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

export const isLoopbackHost = (host: string) => LOOPBACK.has(host.toLowerCase());

/** True when the coding model runs on this machine: Ollama, or an OpenAI-compatible endpoint on a loopback address. */
export function isLocalModel(settings: Settings): boolean {
  try {
    const connection = effectiveCodingConnection(settings);
    // Older settings name an Ollama model without saving a connection; that model still runs on this machine.
    if (!connection) return /^ollama(?:_chat)?\//.test(settings.model);
    if (connection.mode === "account") return false;
    if (!connection.baseUrl) return connection.provider === "ollama";
    return isLoopbackHost(new URL(connection.baseUrl).hostname);
  } catch { return false; }
}

/** The run-wide limit in milliseconds, as the "Timeout (seconds)" setting states it. */
export function settingTimeoutMs(settings: Pick<Settings, "timeoutSeconds">): number {
  const seconds = Number(settings.timeoutSeconds);
  return (Number.isFinite(seconds) && seconds > 0 ? seconds : DEFAULT_TIMEOUT_SECONDS) * 1000;
}

export type ModelTimeout = {
  ms: number;
  /** The model runs on this machine. */
  local: boolean;
  /** The limit is the user's "Timeout (seconds)" setting, so changing that setting changes it. False when a shorter per-call default applies. */
  fromSetting: boolean;
};

/**
 * The limit for one model call. A local model gets the whole run-wide setting: a caller's shorter hint (the hosted-oriented 90 s or 180 s
 * defaults) never undercuts it. A hosted model gets the caller's hint, or 90 s, but never more than the setting.
 */
export function modelTimeout(settings: Settings, requestedMs?: number, local = isLocalModel(settings)): ModelTimeout {
  const limit = settingTimeoutMs(settings);
  if (local) return { ms: limit, local, fromSetting: true };
  const wanted = requestedMs !== undefined && requestedMs > 0 ? requestedMs : HOSTED_MODEL_TIMEOUT_MS;
  return { ms: Math.min(limit, wanted), local, fromSetting: wanted >= limit };
}

/** A limit and the caller's own abort signal, combined, so a timeout can be told from a cancellation afterwards. */
export function modelDeadline(ms: number, user?: AbortSignal) {
  const timeout = AbortSignal.timeout(ms), started = Date.now();
  return {
    signal: user ? AbortSignal.any([user, timeout]) : timeout,
    /** The caller cancelled. This wins over a timeout that expired at the same moment. */
    cancelled: () => Boolean(user?.aborted),
    timedOut: () => timeout.aborted && !user?.aborted,
    elapsedMs: () => Date.now() - started,
  };
}

const seconds = (ms: number) => `${Math.max(1, Math.round(ms / 1000))} s`;
const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export type TimeoutDetails = { step?: string; model?: string; waitedMs: number; local: boolean; fromSetting: boolean; settingSeconds: number };

/** The message the user reads: which step, which model, how long, and the one thing to change. */
export function describeModelTimeout(details: TimeoutDetails): string {
  const step = sentence(details.step || "the model request"), model = details.model || "the model";
  const head = `${step} timed out: no reply from ${model} within ${seconds(details.waitedMs)}.`;
  const canRaise = details.fromSetting && details.settingSeconds < MAX_TIMEOUT_SECONDS;
  if (details.local) {
    if (canRaise) return `${head} Local models can be slow on long prompts: raise ${SETTING_LOCATION} (now ${details.settingSeconds}, up to ${MAX_TIMEOUT_SECONDS}), or choose a faster model.`;
    // A fixed cap shorter than the setting (a readiness check) is not something the setting changes, so do not point at it.
    if (!details.fromSetting) return `${head} The model may still be loading, or another request may be ahead of it on the model server. Try again, or choose a faster or smaller model.`;
    return `${head} Local models can be slow on long prompts. This is already the longest time limit (${MAX_TIMEOUT_SECONDS} s), so choose a faster or smaller model, or split the task.`;
  }
  return canRaise
    ? `${head} The provider may be slow or busy: try again, raise ${SETTING_LOCATION} (now ${details.settingSeconds}, up to ${MAX_TIMEOUT_SECONDS}), or choose a faster model.`
    : `${head} The provider may be slow or busy: try again, or choose a faster model.`;
}

/** A model call that waited for its limit. `message` is already the text for the user. */
export class ModelTimeoutError extends Error {
  constructor(readonly details: TimeoutDetails) { super(describeModelTimeout(details)); this.name = "ModelTimeoutError"; }
}

const TRANSPORT_TIMEOUTS = new Set(["UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "UND_ERR_CONNECT_TIMEOUT", "ETIMEDOUT"]);
/** The HTTP client giving up on its own (no response headers or body bytes in time), as opposed to our limit expiring. */
export function isTransportTimeout(error: unknown): boolean {
  const value = error as { code?: string; name?: string; cause?: { code?: string } } | null;
  return [value?.code, value?.cause?.code].some(code => typeof code === "string" && TRANSPORT_TIMEOUTS.has(code)) || value?.name === "TimeoutError";
}

export type TimeoutContext = { step?: string; model?: string; limit: ModelTimeout; settings: Pick<Settings, "timeoutSeconds"> };

/**
 * Turns the error of a failed model call into the one to throw. A user cancellation passes through untouched so it still reads as a
 * cancellation. A limit that expired, or the HTTP client giving up, becomes a ModelTimeoutError that names the step.
 */
export function explainModelFailure(error: unknown, deadline: ReturnType<typeof modelDeadline>, context: TimeoutContext): unknown {
  if (error instanceof ModelTimeoutError || deadline.cancelled()) return error;
  const expired = deadline.timedOut(), transport = !expired && isTransportTimeout(error);
  if (!expired && !transport) return error;
  return new ModelTimeoutError({ step: context.step, model: context.model, waitedMs: expired ? context.limit.ms : deadline.elapsedMs(), local: context.limit.local, fromSetting: context.limit.fromSetting, settingSeconds: Math.round(settingTimeoutMs(context.settings) / 1000) });
}
