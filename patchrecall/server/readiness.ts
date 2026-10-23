import { execute, git, redact } from "./process";
import { findExecutable } from "./projects";
import { greptileAccountReady } from "./review";
import type { MemoryEngine } from "./memory";
import { AiderRepairEngine, getDefaultRegistry } from "./engines";
import type { Project, ReadinessItem, ReadinessReport, Settings } from "./types";
import { setTimeout as delay } from "node:timers/promises";

// Three total attempts: initial call, then retries after 2s and 4s. No wait after exhaustion.
export async function retryTransient<T>(operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    try { return await operation(); }
    catch (error) {
      signal?.throwIfAborted();
      if (attempt >= 2 || !isTransientFailure(error)) throw error;
      await delay(2_000 * 2 ** attempt, undefined, { signal });
    }
  }
}

export function isTransientFailure(error: unknown): boolean {
  const value = error as { status?: number; statusCode?: number; code?: string | number; name?: string; message?: string; cause?: { code?: string } } | null;
  const message = value?.message || String(error);
  const status = value?.status ?? value?.statusCode ?? (typeof value?.code === "number" ? value.code : undefined);
  // Permanent errors win even when a wrapped error also mentions a retryable status.
  if ([400, 401, 403, 404].includes(status || 0) || /\b(?:400|401|403|404)\b|UNAUTHENTICATED|PERMISSION_DENIED|INVALID_ARGUMENT|NOT_FOUND|invalid api.?key|(?:invalid|bad|unknown) model|model.*(?:not found|not supported)|missing credentials|authentication|unauthorized|forbidden/i.test(message)) return false;
  const timeoutCodes = ["ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "DEADLINE_EXCEEDED"];
  return status === 429 || status === 503 || /\b(?:429|503)\b|RESOURCE_EXHAUSTED|StatusCode\.UNAVAILABLE|^UNAVAILABLE$|timed?\s*out|timeout|deadline.exceeded/i.test(message) || value?.name === "TimeoutError" || timeoutCodes.includes(String(value?.code)) || timeoutCodes.includes(value?.cause?.code || "");
}

type MemoryReadinessItem = ReadinessItem & { memoryUnavailable?: boolean };
export function emptyMemoryReadiness(item: ReadinessItem): boolean {
  return (item as MemoryReadinessItem).memoryUnavailable === true;
}

function memoryFailure(id: string, name: string, error: unknown): MemoryReadinessItem {
  const detail = redact(error instanceof Error ? error.message : String(error)).slice(-1500);
  if (process.env.PATCHRECALL_ALLOW_EMPTY_MEMORY === "1" && isTransientFailure(error)) return {
    id, name, status: "warning", memoryUnavailable: true,
    detail: `EMPTY MEMORY: transient memory failure after 3 attempts. PATCHRECALL_ALLOW_EMPTY_MEMORY=1 permits continuing without retrieved facts. ${detail}`,
  };
  return { id, name, status: "action_required", detail, action: "Retry readiness" };
}

async function providerRequest(url: string, init: RequestInit, signal?: AbortSignal): Promise<Response> {
  return retryTransient(async () => {
    const requestSignal = fetchSignal(init.method === "POST" ? 20_000 : 12_000, signal);
    try {
      const response = await fetch(url, { ...init, signal: requestSignal });
      if (!response.ok) {
        await response.body?.cancel();
        const permanent = [400, 401, 403, 404].includes(response.status);
        throw Object.assign(new Error(`Provider ${init.method || "GET"} ${url.split("/").at(-1)} failed (HTTP ${response.status}). ${permanent ? "Check credentials, model identifier and access; this failure is permanent until configuration changes." : "Check provider availability and rate limits."}`), { status: response.status });
      }
      // Consume the response under the same timeout/retry boundary as the headers.
      return new Response(await response.arrayBuffer(), { status: response.status, headers: response.headers });
    } catch (error) {
      if (requestSignal.aborted && !signal?.aborted) throw new DOMException("Provider request timed out.", "TimeoutError");
      throw error;
    }
  }, signal);
}

export interface CheckReadinessOptions {
  probeModel?: boolean;
  probeGraphWrite?: boolean;
  signal?: AbortSignal;
}

function fetchSignal(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!signal) return timeoutSignal;
  if (typeof (AbortSignal as unknown as { any?: (signals: AbortSignal[]) => AbortSignal }).any === "function") {
    return (AbortSignal as unknown as { any: (signals: AbortSignal[]) => AbortSignal }).any([signal, timeoutSignal]);
  }
  const ctrl = new AbortController();
  if (signal.aborted) { ctrl.abort(); return ctrl.signal; }
  const onAbort = () => ctrl.abort();
  signal.addEventListener("abort", onAbort, { once: true });
  timeoutSignal.addEventListener("abort", onAbort, { once: true });
  return ctrl.signal;
}

export async function googleAccess(settings: Settings, probe: boolean, signal?: AbortSignal): Promise<ReadinessItem> {
  if (!settings.model || !settings.memoryModel || !settings.embeddingModel || !settings.rerankerModel) return {
    id: "models", name: "Models & request access", status: "action_required", detail: "Choose coding, extraction, embedding, and reranking models in Engines.", action: "Configure models",
  };
  if (!settings.model.startsWith("gemini/") || settings.memoryProvider !== "gemini") return {
    id: "models", name: "Models & request access", status: "warning", detail: "Model names are configured. Automatic request probing currently supports the shared Gemini route; other providers are checked when their engine runs.",
  };
  const key = process.env.GOOGLE_API_KEY;
  if (!key) return { id: "models", name: "Models & request access", status: "action_required", detail: "Set GOOGLE_API_KEY in .env.local and restart AutomateCLI.", action: "Configure credentials" };
  const codingKey = process.env.GEMINI_API_KEY || key;
  const models = [settings.model.slice("gemini/".length), settings.memoryModel, settings.embeddingModel, settings.rerankerModel];
  const memoryErrors: unknown[] = [];
  const memoryProbe = async (check: () => Promise<void>) => {
    try { await check(); }
    catch (error) {
      signal?.throwIfAborted();
      if (!isTransientFailure(error)) throw error;
      memoryErrors.push(error);
    }
  };
  for (const [index, model] of models.entries()) {
    if (!/^[\w.\/-]+$/.test(model) || model.includes("..")) return { id: "models", name: "Models & request access", status: "action_required", detail: "A configured model identifier is invalid.", action: "Configure models" };
    const check = async () => {
      const response = await providerRequest(`https://generativelanguage.googleapis.com/v1beta/models/${model}`, {
        headers: { "x-goog-api-key": index === 0 ? codingKey : key },
      }, signal);
      await response.body?.cancel();
    };
    if (index === 0) await check(); else await memoryProbe(check);
  }
  if (!probe) return memoryErrors.length ? memoryFailure("models", "Models & request access", memoryErrors[0]) : { id: "models", name: "Models & request access", status: "warning", detail: "The provider recognizes all four model settings. A small live text and embedding request will check current request access before coding; these POSTs can consume quota and do not read a remaining-token balance." };
  const requests = [
    { model: models[0], method: "generateContent", key: codingKey, body: { contents: [{ parts: [{ text: "Reply OK." }] }], generationConfig: { maxOutputTokens: 32 } } },
    { model: models[2], method: "embedContent", key, body: { content: { parts: [{ text: "AutomateCLI readiness check" }] }, outputDimensionality: 768 } },
  ];
  // Extraction may use a different text model/key from coding.
  if (models[1] !== models[0] || key !== codingKey) requests.push({ model: models[1], method: "generateContent", key, body: { contents: [{ parts: [{ text: "Reply OK." }] }], generationConfig: { maxOutputTokens: 32 } } });
  for (const request of requests) {
    const check = async () => {
      const response = await providerRequest(`https://generativelanguage.googleapis.com/v1beta/models/${request.model}:${request.method}`, {
        method: "POST", headers: { "x-goog-api-key": request.key, "Content-Type": "application/json" }, body: JSON.stringify(request.body),
      }, signal);
      const data = await response.json() as Record<string, unknown>;
      if (request.method === "embedContent") {
        const embedding = data.embedding as { values?: unknown[] } | undefined;
        if (!Array.isArray(embedding?.values) || embedding.values.length !== 768) {
          throw new Error("The embedding model did not return the required 768 dimensions. Configure a compatible model.");
        }
      } else if (request.method === "generateContent") {
        const candidates = data.candidates as Array<{ content?: { parts?: Array<{ text?: string }> } }> | undefined;
        const text = candidates?.[0]?.content?.parts?.[0]?.text;
        if (typeof text !== "string" || !text.trim()) {
          throw new Error(`The model ${request.model} returned HTTP 200 but did not provide usable text output. Check model capabilities.`);
        }
      }
    };
    // The first text request verifies coding access, which empty-memory mode must never bypass.
    if (request === requests[0]) await check(); else await memoryProbe(check);
  }
  return memoryErrors.length ? memoryFailure("models", "Models & request access", memoryErrors[0]) : { id: "models", name: "Models & request access", status: "ready", detail: "Small live text and embedding POSTs succeeded and can consume quota. Future quota, availability, and structured extraction are not guaranteed by this check." };
}

export async function checkReadiness(project: Project, settings: Settings, memory: MemoryEngine, options: CheckReadinessOptions = {}): Promise<ReadinessReport> {
  if (options.signal?.aborted) throw new Error("Readiness check aborted.");
  const safe = async (id: string, name: string, check: () => Promise<ReadinessItem>): Promise<ReadinessItem> => {
    try {
      if (options.signal?.aborted) throw new Error("Readiness check aborted.");
      return await check();
    } catch (error) {
      options.signal?.throwIfAborted();
      if (id === "memory") return memoryFailure(id, name, error);
      return { id, name, status: "action_required", detail: redact((error as Error).message).slice(-1500), action: "Retry readiness" };
    }
  };
  const items = await Promise.all([
    safe("repository", "Repository & clean candidate", async () => {
      await git(project.path, ["rev-parse", "--verify", "HEAD^{commit}"], options.signal);
      const dirty = await git(project.path, ["status", "--porcelain"], options.signal);
      const branch = await git(project.path, ["branch", "--show-current"], options.signal);
      return { id: "repository", name: "Repository & clean candidate", status: dirty || !branch ? "warning" : "ready", detail: dirty ? "Local edits will stay untouched. Coding starts in a clean worktree from committed HEAD; uncommitted edits are excluded." : !branch ? "Detached HEAD is supported. A named comparison branch and candidate branch will be created automatically." : `Committed HEAD is available on ${branch}. A clean candidate and fixed comparison branch will be created automatically.` };
    }),
    safe("toolchain", "Toolchain & dependencies", async () => {
      if (project.runtime?.mode === "container") {
        if (!project.runtime.image) return { id: "toolchain", name: "Toolchain & dependencies", status: "action_required", detail: "Choose a container image in Repository settings.", action: "Repository settings" };
        if (!findExecutable("docker")) return { id: "toolchain", name: "Toolchain & dependencies", status: "action_required", detail: "The detected runtime needs Docker. Install/start Docker, or install the required local toolchain and detect setup again.", action: "Install Docker", url: "https://docs.docker.com/get-started/get-docker/" };
        const result = await execute({ command: "docker", args: ["info", "--format", "{{.ServerVersion}}"] }, { timeoutMs: 12_000, signal: options.signal });
        if (result.code !== 0) return { id: "toolchain", name: "Toolchain & dependencies", status: "action_required", detail: "Docker is not ready. Install/start Docker, or supply the runtime locally and detect setup again.", action: "Install or start Docker", url: "https://docs.docker.com/get-started/get-docker/" };
        return { id: "toolchain", name: "Toolchain & dependencies", status: "ready", detail: `${project.runtime.image} supplies ${project.runtime.toolchain}. Image download and dependency installation run automatically when the task starts.` };
      }
      const required = project.runtime?.requirements || [];
      const missing = required.filter(name => !findExecutable(name));
      if (missing.length) return { id: "toolchain", name: "Toolchain & dependencies", status: "action_required", detail: `Missing executable(s): ${missing.join(", ")}. Install the required tools or configure a container image.`, action: "Repository settings" };
      return { id: "toolchain", name: "Toolchain & dependencies", status: "ready", detail: `${project.runtime?.toolchain || "Configured commands"}: ${project.setup.length} setup command(s) will install dependencies in the worktree. Dependency compatibility is verified by execution.` };
    }),
    safe("validation", "Validation commands", async () => ({ id: "validation", name: "Validation commands", status: project.checks.length ? "ready" : "action_required", detail: project.checks.length ? `${project.checks.length} command(s) configured. The app records actual exit codes; detection alone is not a passing test.` : "No reliable check was detected. Add validation commands in Repository settings.", action: project.checks.length ? undefined : "Repository settings" })),
    safe("aider", "Coding engine", async () => {
      const engine = getDefaultRegistry().getRepair(settings.engineRegistry?.repair);
      if (engine.checkReadiness) {
        const res = engine instanceof AiderRepairEngine
          ? await engine.checkReadiness(settings, options.signal, { probeModel: Boolean(options.probeModel) })
          : await engine.checkReadiness(settings, options.signal);
        return {
          id: "aider",
          name: "Coding engine",
          status: !res.ready ? "action_required" : engine instanceof AiderRepairEngine && !options.probeModel ? "warning" : "ready",
          detail: res.detail,
          action: res.ready ? undefined : "Configure engines",
        };
      }
      return { id: "aider", name: "Coding engine", status: "ready", detail: `${engine.name} ready.` };
    }),
    safe("greptile", "Review account & repository", async () => {
      const engine = getDefaultRegistry().getReview(settings.engineRegistry?.review);
      if (engine.checkReadiness) {
        return await engine.checkReadiness(project, settings, options.signal);
      }
      return { id: "greptile", name: "Review account & repository", status: "ready", detail: `${engine.name} ready.` };
    }),
    safe("memory", "Persistent project memory", async () => {
      return retryTransient(async () => {
        if (typeof memory.checkReadiness === "function") {
          const res = await memory.checkReadiness(settings, { probeWrite: Boolean(options.probeGraphWrite), signal: options.signal });
          if (!res.ready) throw new Error(res.detail);
          return { id: "memory", name: "Persistent project memory", status: "ready", detail: res.detail };
        }
        await memory.request("health", null, settings, { probeWrite: Boolean(options.probeGraphWrite) }, options.signal);
        return { id: "memory", name: "Persistent project memory", status: "ready", detail: options.probeGraphWrite ? "Graphiti configuration, database connectivity, and graph write verification succeeded." : "Graphiti configuration and database connectivity are available. Important run outcomes also enter a durable local journal with retryable graph synchronization." };
      }, options.signal);
    }),
    safe("models", "Models & request access", () => googleAccess(settings, Boolean(options.probeModel), options.signal)),
  ]);
  return { checkedAt: new Date().toISOString(), ready: !items.some(item => item.status === "action_required"), items };
}
