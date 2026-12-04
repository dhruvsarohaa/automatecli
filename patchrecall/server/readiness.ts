import { execute, git, redact } from "./process";
import { projectEnvironment } from "./env";
import { findExecutable } from "./projects";
import { greptileAccountReady } from "./review";
import type { MemoryEngine } from "./memory";
import { GraphitiMemoryEngine, getDefaultRegistry } from "./engines";
import { credentialValue, localCredential } from "./credentials";
import type { Project, ReadinessItem, ReadinessReport, Settings } from "./types";
import { LocalMemory } from "./local-memory";
import { selectReviewer } from "./engines/selection";
import { graphAllowed, graphRecallEnabled } from "./context-policy";
import type { RepairEngine, ReviewEngine } from "./engines/types";
import type { SecretResolver } from "./ports";
import { setTimeout as delay } from "node:timers/promises";
import { onlyWeakChecks, weakChecksDetail } from "./check-strength";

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
  secrets?: SecretResolver;
  repairEngine?: RepairEngine;
  reviewEngine?: ReviewEngine;
  scope?: "inspection" | "repair";
  probeModel?: boolean;
  localReview?: boolean;
  probeGraphWrite?: boolean;
  signal?: AbortSignal;
}

// Connection/inspection must not contact paid providers or require any AI service.
export async function inspectReadiness(project: Project, signal?: AbortSignal): Promise<ReadinessReport> {
  signal?.throwIfAborted();
  let inspectable = false;
  let revision: string | undefined;
  const items: ReadinessItem[] = [];
  try {
    await git(project.path, ["rev-parse", "--show-toplevel"], signal);
    inspectable = true;
    revision = await git(project.path, ["rev-parse", "--verify", "HEAD^{commit}"], signal).catch(() => undefined);
    items.push({ id: "repository", name: "Starting revision", status: revision ? "ready" : "action_required",
      detail: revision ? "Committed source is available. The current HEAD is captured again when a task starts." : "No committed starting revision exists. Inspect the project now; create an initial commit before repair.", action: revision ? undefined : "Project settings" });
    if (revision && project.source && !project.source.initialRevision) project.source.initialRevision = revision;
  } catch (error) {
    signal?.throwIfAborted();
    items.push({ id: "repository", name: "Project source", status: "action_required", detail: redact((error as Error).message), action: "Reconnect project" });
  }
  const required = project.runtime?.mode === "container" ? ["docker"] : project.runtime?.requirements || [];
  const missing = required.filter(name => !findExecutable(name));
  items.push({ id: "toolchain", name: "Toolchain", status: missing.length ? "action_required" : "not_checked",
    detail: missing.length ? `Missing executable(s): ${missing.join(", ")}. Configure the project runtime.` : "Toolchain configuration detected. Setup and validation have not been executed.", action: missing.length ? "Project settings" : "Check readiness" });
  items.push({ id: "validation", name: "Validation commands", status: project.checks.length ? "ready" : "action_required",
    detail: project.checks.length ? onlyWeakChecks(project.checks) ? weakChecksDetail(project.checks) : `${project.checks.length} command(s) configured; none have been run by this inspection.` : "No validation commands are configured. Inspection remains available; add a check before repair.", action: project.checks.length ? undefined : "Project settings" });
  for (const [id, name] of [["aider", "Coding engine"], ["greptile", "Review access"], ["memory", "Graph memory"], ["models", "Memory model access"]]) items.push({
    id, name, status: "not_checked", detail: "Not checked during source inspection. Use Check readiness for service access.", action: "Check readiness",
  });
  return { checkedAt: new Date().toISOString(), ready: false, scope: "inspection", inspection: { ready: inspectable, revision }, items };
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

async function codingAccess(settings: Settings, probe: boolean, signal?: AbortSignal): Promise<ReadinessItem> {
  if (settings.codingConnection?.mode === "account") return { id: "models", name: "Coding access", status: "ready", detail: "The coding CLI manages model access. Persistent local memory needs no extraction or embedding API." };
  if (!settings.model) return { id: "models", name: "Coding access", status: "action_required", detail: "Choose a coding model in Connections.", action: "Configure models" };
  if (!settings.model.startsWith("gemini/")) return { id: "models", name: "Coding access", status: "warning", detail: "Coding model is configured; its request access is checked by the coding engine. Local recall is available without a model API." };
  const key = localCredential("GEMINI_API_KEY") || localCredential("GOOGLE_API_KEY") || credentialValue("GEMINI_API_KEY") || credentialValue("GOOGLE_API_KEY");
  if (!key) return { id: "models", name: "Coding access", status: "action_required", detail: "Add a Gemini coding API key in Connections.", action: "Configure credentials" };
  if (!probe) return { id: "models", name: "Coding access", status: "warning", detail: "Gemini key is configured. Live coding access is checked before the task starts." };
  const model = settings.model.slice(7);
  if (!/^[\w.\/-]+$/.test(model) || model.includes("..")) throw new Error("Invalid coding model identifier.");
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, { method: "POST", headers: { "x-goog-api-key": key, "Content-Type": "application/json" }, body: JSON.stringify({ contents: [{ parts: [{ text: "Reply OK." }] }], generationConfig: { maxOutputTokens: 32 } }), signal: fetchSignal(20_000, signal) });
  if (!response.ok) throw new Error(`Gemini coding request failed (HTTP ${response.status}). Check coding access or choose another engine.`);
  const data = await response.json() as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
  if (!data.candidates?.some(candidate => candidate.content?.parts?.some(part => part.text?.trim()))) throw new Error("Gemini returned no usable coding response.");
  return { id: "models", name: "Coding access", status: "ready", detail: "A small coding request succeeded. Local memory is ready independently of graph services." };
}

export async function googleAccess(settings: Settings, probe: boolean, signal?: AbortSignal): Promise<ReadinessItem> {
  if (!settings.memoryModel || !settings.embeddingModel || !settings.rerankerModel) return {
    id: "models", name: "Memory model access", status: "action_required", detail: "Choose extraction, embedding and reranking models in Connections.", action: "Configure models",
  };
  if (settings.memoryProvider !== "gemini") return {
    id: "models", name: "Memory model access", status: "warning", detail: "Memory model identifiers are configured. Their actual provider route is checked by Graphiti; coding access is checked separately through Aider.",
  };
  const key = credentialValue("GOOGLE_API_KEY") || credentialValue("GEMINI_API_KEY");
  if (!key) return { id: "models", name: "Memory model access", status: "action_required", detail: "Set GOOGLE_API_KEY or GEMINI_API_KEY and restart AutomateCLI.", action: "Configure credentials" };
  const models = [...new Set([settings.memoryModel, settings.embeddingModel, settings.rerankerModel].map(model => model.replace(/^models\//, "")))];
  const errors: unknown[] = [];
  const checkMemory = async (check: () => Promise<void>) => {
    try { await check(); }
    catch (error) { signal?.throwIfAborted(); if (!isTransientFailure(error)) throw error; errors.push(error); }
  };
  for (const model of models) {
    if (!/^[\w.\/-]+$/.test(model) || model.includes("..")) throw new Error("A memory model identifier is invalid.");
    await checkMemory(async () => {
      const response = await providerRequest("https://generativelanguage.googleapis.com/v1beta/models/" + model, { headers: { "x-goog-api-key": key } }, signal);
      await response.body?.cancel();
    });
  }
  if (!probe) return errors.length ? memoryFailure("models", "Memory model access", errors[0]) : {
    id: "models", name: "Memory model access", status: "warning", detail: "Memory model metadata is available. Generation and embedding have not been tested. Coding uses its own Aider/LiteLLM readiness check.",
  };
  const requests = [
    { model: settings.embeddingModel.replace(/^models\//, ""), method: "embedContent", body: { content: { parts: [{ text: "AutomateCLI readiness" }] }, outputDimensionality: 768 } },
    ...[...new Set([settings.memoryModel, settings.rerankerModel])].map(model => ({ model: model.replace(/^models\//, ""), method: "generateContent", body: { contents: [{ parts: [{ text: "Reply OK." }] }], generationConfig: { maxOutputTokens: 128 } } })),
  ];
  for (const request of requests) await checkMemory(async () => {
    const response = await providerRequest("https://generativelanguage.googleapis.com/v1beta/models/" + request.model + ":" + request.method, {
      method: "POST", headers: { "x-goog-api-key": key, "Content-Type": "application/json" }, body: JSON.stringify(request.body),
    }, signal);
    const data = await response.json() as { embedding?: { values?: unknown[] }; candidates?: { content?: { parts?: { text?: string }[] } }[] };
    if (request.method === "embedContent") {
      if (data.embedding?.values?.length !== 768) throw new Error("The embedding model did not return the required 768 dimensions.");
    } else if (!data.candidates?.some(candidate => candidate.content?.parts?.some(part => part.text?.trim()))) {
      throw new Error("The extraction/reranking model returned no usable text. Check its capabilities.");
    }
  });
  return errors.length ? memoryFailure("models", "Memory model access", errors[0]) : {
    id: "models", name: "Memory model access", status: "ready", detail: "Small memory text and embedding requests succeeded. These consume quota; coding access is verified separately through Aider/LiteLLM.",
  };
}
export async function checkReadiness(project: Project, settings: Settings, memory: MemoryEngine, options: CheckReadinessOptions = {}): Promise<ReadinessReport> {
  if (options.scope === "inspection") return inspectReadiness(project, options.signal);
  if (options.signal?.aborted) throw new Error("Readiness check aborted.");
  const graphActive = graphRecallEnabled(settings) && graphAllowed(project) && !(memory instanceof LocalMemory);
  let inspectable = false;
  let revision: string | undefined;
  const safe = async (id: string, name: string, check: () => Promise<ReadinessItem>): Promise<ReadinessItem> => {
    try {
      if (options.signal?.aborted) throw new Error("Readiness check aborted.");
      return await check();
    } catch (error) {
      options.signal?.throwIfAborted();
      if (id === "memory" || id === "models" && graphActive) return memoryFailure(id, name, error);
      return { id, name, status: "action_required", detail: redact((error as Error).message).slice(-1500), action: "Retry readiness" };
    }
  };
  const items = await Promise.all([
    safe("repository", "Repository & clean candidate", async () => {
      await git(project.path, ["rev-parse", "--show-toplevel"], options.signal);
      inspectable = true;
      revision = await git(project.path, ["rev-parse", "--verify", "HEAD^{commit}"], options.signal);
      const dirty = await git(project.path, ["status", "--porcelain"], options.signal);
      const branch = await git(project.path, ["branch", "--show-current"], options.signal);
      return { id: "repository", name: "Repository & clean candidate", status: dirty || !branch ? "warning" : "ready", detail: dirty ? "Local edits will stay untouched. Coding starts in a clean worktree from committed HEAD; uncommitted edits are excluded." : !branch ? "Detached HEAD is supported. A named comparison branch and candidate branch will be created automatically." : `Committed HEAD is available on ${branch}. A clean candidate and fixed comparison branch will be created automatically.` };
    }),
    safe("toolchain", "Toolchain & dependencies", async () => {
      if (project.runtime?.mode === "container") {
        if (!project.runtime.image) return { id: "toolchain", name: "Toolchain & dependencies", status: "action_required", detail: "Choose a container image in Repository settings.", action: "Repository settings" };
        if (!findExecutable("docker")) return { id: "toolchain", name: "Toolchain & dependencies", status: "action_required", detail: "The detected runtime needs Docker. Install/start Docker, or install the required local toolchain and detect setup again.", action: "Install Docker", url: "https://docs.docker.com/get-started/get-docker/" };
        const result = await execute({ command: "docker", args: ["info", "--format", "{{.ServerVersion}}"] }, { timeoutMs: 12_000, signal: options.signal, inheritEnv: false, env: projectEnvironment() });
        if (result.code !== 0) return { id: "toolchain", name: "Toolchain & dependencies", status: "action_required", detail: "Docker is not ready. Install/start Docker, or supply the runtime locally and detect setup again.", action: "Install or start Docker", url: "https://docs.docker.com/get-started/get-docker/" };
        return { id: "toolchain", name: "Toolchain & dependencies", status: "ready", detail: `${project.runtime.image} supplies ${project.runtime.toolchain}. Image download and dependency installation run automatically when the task starts.` };
      }
      const required = project.runtime?.requirements || [];
      const missing = required.filter(name => !findExecutable(name));
      if (missing.length) return { id: "toolchain", name: "Toolchain & dependencies", status: "action_required", detail: `Missing executable(s): ${missing.join(", ")}. Install the required tools or configure a container image.`, action: "Repository settings" };
      return { id: "toolchain", name: "Toolchain & dependencies", status: "ready", detail: `${project.runtime?.toolchain || "Configured commands"}: ${project.setup.length} setup command(s) will install dependencies in the worktree. Dependency compatibility is verified by execution.` };
    }),
    safe("validation", "Validation commands", async () => ({ id: "validation", name: "Validation commands", status: project.checks.length ? "ready" : "action_required", detail: project.checks.length ? onlyWeakChecks(project.checks) ? weakChecksDetail(project.checks) : `${project.checks.length} command(s) configured. The app records actual exit codes; detection alone is not a passing test.` : "No reliable check was detected. Add validation commands in Repository settings.", action: project.checks.length ? undefined : "Repository settings" })),
    safe("aider", "Coding engine", async () => {
      const engine = options.repairEngine || getDefaultRegistry().getRepair(settings.engineRegistry?.repair);
      if (engine.checkReadiness) {
        const res = await engine.checkReadiness(settings, options.signal, { probeModel: Boolean(options.probeModel), secrets: options.secrets });
        return {
          id: "aider",
          name: "Coding engine",
          status: !res.ready ? "action_required" : res.verified === false ? "warning" : "ready",
          detail: res.detail,
          action: res.ready ? undefined : "Configure engines",
        };
      }
      return { id: "aider", name: "Coding engine", status: "ready", detail: `${engine.name} ready.` };
    }),
    safe("greptile", "Review account & repository", async () => {
      const engine = options.reviewEngine || selectReviewer(settings, project, undefined, options.localReview);
      if (engine.checkReadiness) {
        return await engine.checkReadiness(project, settings, options.signal, { probeModel: options.probeModel, secrets: options.secrets });
      }
      return { id: "greptile", name: engine.name, status: "warning", detail: "The selected reviewer has no separate access probe. A completed candidate review is recorded during the run." };
    }),
    safe("memory", "Persistent project memory", async () => {
      if (!graphActive && !(memory instanceof LocalMemory)) return { id: "memory", name: "Persistent local memory", status: "not_checked", detail: "Task recall uses persistent local memory for this mode or source policy. No graph service was contacted; inspect the local index separately." };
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
    safe("models", "Models & request access", () => !graphActive
      ? codingAccess(settings, Boolean(options.probeModel), options.signal)
      : memory instanceof GraphitiMemoryEngine
        ? googleAccess(settings, Boolean(options.probeModel), options.signal)
        : Promise.resolve({ id: "models", name: "Memory model access", status: "ready", detail: "The selected memory adapter owns its request-access checks." })),
  ]);
  if (graphActive && settings.memoryPolicy === "optional") {
    for (const item of items) if (["memory", "models"].includes(item.id) && item.status === "action_required") {
      item.status = "warning";
      (item as MemoryReadinessItem).memoryUnavailable = true;
      item.detail = "OPTIONAL MEMORY: continuing without graph recall; local outcomes remain durable. " + item.detail;
    }
  }
  if (settings.reviewPolicy === "best_effort") {
    for (const item of items) if (item.id === "greptile" && item.status === "action_required") {
      item.status = "warning";
      item.detail = "Review is unavailable. Best-effort policy allows checked changes to remain explicitly UNREVIEWED. " + item.detail;
    }
  }
  return { checkedAt: new Date().toISOString(), ready: !items.some(item => item.status === "action_required"), items,
    scope: "repair", inspection: { ready: inspectable, revision },
    policy: { review: settings.engineRegistry?.review === "none" ? "skipped" : settings.reviewPolicy || "required", memory: !graphActive ? "local_only" : settings.memoryPolicy === "optional" ? "optional" : process.env.PATCHRECALL_ALLOW_EMPTY_MEMORY === "1" ? "transient_fallback" : "required" } };
}
