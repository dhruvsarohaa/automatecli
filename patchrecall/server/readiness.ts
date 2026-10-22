import { execute, git, redact } from "./process";
import { findExecutable } from "./projects";
import { greptileAccountReady } from "./review";
import type { MemoryEngine } from "./memory";
import type { Project, ReadinessItem, ReadinessReport, Settings } from "./types";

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
  const onAbort = () => ctrl.abort();
  signal.addEventListener("abort", onAbort, { once: true });
  timeoutSignal.addEventListener("abort", onAbort, { once: true });
  return ctrl.signal;
}

async function googleAccess(settings: Settings, probe: boolean, signal?: AbortSignal): Promise<ReadinessItem> {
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
  for (const [index, model] of models.entries()) {
    if (!/^[\w.\/-]+$/.test(model) || model.includes("..")) return { id: "models", name: "Models & request access", status: "action_required", detail: "A configured model identifier is invalid.", action: "Configure models" };
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}`, {
      headers: { "x-goog-api-key": index === 0 ? codingKey : key },
      signal: fetchSignal(12_000, signal),
    });
    if (!response.ok) return { id: "models", name: "Models & request access", status: "action_required", detail: `Provider rejected model ${model} (HTTP ${response.status}). Check model access and credentials.`, action: "Configure models" };
  }
  if (!probe) return { id: "models", name: "Models & request access", status: "warning", detail: "The provider recognizes all four model settings. A small live text and embedding request will check current request access before coding; this does not read a remaining-token balance." };
  const requests = [
    { model: models[0], method: "generateContent", key: codingKey, body: { contents: [{ parts: [{ text: "Reply OK." }] }], generationConfig: { maxOutputTokens: 32 } } },
    { model: models[2], method: "embedContent", key, body: { content: { parts: [{ text: "AutomateCLI readiness check" }] }, outputDimensionality: 768 } },
  ];
  // Extraction may use a different text model/key from coding.
  if (models[1] !== models[0] || key !== codingKey) requests.push({ model: models[1], method: "generateContent", key, body: { contents: [{ parts: [{ text: "Reply OK." }] }], generationConfig: { maxOutputTokens: 32 } } });
  for (const request of requests) {
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${request.model}:${request.method}`, {
      method: "POST", headers: { "x-goog-api-key": request.key, "Content-Type": "application/json" }, body: JSON.stringify(request.body),
      signal: fetchSignal(20_000, signal),
    });
    if (!response.ok) return { id: "models", name: "Models & request access", status: "action_required", detail: response.status === 503 ? `${request.model} is temporarily unavailable (HTTP 503). Retry readiness later or select another model.` : `A live ${request.method} request failed (HTTP ${response.status}). Check provider access and rate limits.`, action: "Retry readiness" };
    const data = await response.json() as Record<string, unknown>;
    if (request.method === "embedContent") {
      const embedding = data.embedding as { values?: unknown[] } | undefined;
      if (!Array.isArray(embedding?.values) || embedding.values.length !== 768) {
        return { id: "models", name: "Models & request access", status: "action_required", detail: "The embedding model did not return the required 768 dimensions.", action: "Configure models" };
      }
    } else if (request.method === "generateContent") {
      const candidates = data.candidates as Array<{ content?: { parts?: Array<{ text?: string }> } }> | undefined;
      const text = candidates?.[0]?.content?.parts?.[0]?.text;
      if (typeof text !== "string" || !text.trim()) {
        return { id: "models", name: "Models & request access", status: "action_required", detail: `The model ${request.model} returned HTTP 200 but did not provide usable text output. Check model capabilities.`, action: "Configure models" };
      }
    }
  }
  return { id: "models", name: "Models & request access", status: "ready", detail: "Small live text and embedding requests succeeded. Future quota, availability, and structured extraction are not guaranteed by this check." };
}

export async function checkReadiness(project: Project, settings: Settings, memory: MemoryEngine, options: CheckReadinessOptions = {}): Promise<ReadinessReport> {
  if (options.signal?.aborted) throw new Error("Readiness check aborted.");
  const safe = async (id: string, name: string, check: () => Promise<ReadinessItem>): Promise<ReadinessItem> => {
    try {
      if (options.signal?.aborted) throw new Error("Readiness check aborted.");
      return await check();
    } catch (error) {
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
      const result = await execute({ command: settings.aider.command, args: [...settings.aider.args, "--version"] }, { timeoutMs: 20_000, signal: options.signal });
      return { id: "aider", name: "Coding engine", status: result.code === 0 ? "ready" : "action_required", detail: result.output.trim().slice(-700) || "The coding executable did not report a version.", action: result.code === 0 ? undefined : "Configure engines" };
    }),
    safe("greptile", "Review account & repository", async () => {
      const account = await execute({ command: settings.greptile.command, args: [...settings.greptile.args, "whoami"] }, { cwd: project.path, timeoutMs: 20_000, signal: options.signal });
      if (!greptileAccountReady(account.code, account.stdout)) return { id: "greptile", name: "Review account & repository", status: "action_required", detail: "Greptile authentication failed. Sign in using the configured CLI or an organization API key.", action: "Open Greptile", url: "https://app.greptile.com/" };
      const remotes = await git(project.path, ["remote"], options.signal);
      if (!remotes) return { id: "greptile", name: "Review account & repository", status: "action_required", detail: "This local repository has no remote. Connect a GitHub/GitLab remote and enable it in your Greptile organization for hosted review.", action: "Open Greptile", url: "https://app.greptile.com/" };
      const config = await execute({ command: settings.greptile.command, args: [...settings.greptile.args, "config", "--json"] }, { cwd: project.path, timeoutMs: 20_000, signal: options.signal });
      if (config.code !== 0) return { id: "greptile", name: "Review account & repository", status: "action_required", detail: `Signed in, but repository configuration could not be loaded. Enable repository access in the Greptile dashboard. ${config.output.slice(-700)}`, action: "Enable repository", url: "https://app.greptile.com/" };
      return { id: "greptile", name: "Review account & repository", status: "warning", detail: "Account and repository configuration are reachable. Review credits and final review entitlement are verified only when Greptile accepts an actual review; API-key login cannot grant repository permissions." };
    }),
    safe("memory", "Persistent project memory", async () => {
      await memory.request("health", { probeWrite: Boolean(options.probeGraphWrite) }, settings, { signal: options.signal });
      return { id: "memory", name: "Persistent project memory", status: "ready", detail: options.probeGraphWrite ? "Graphiti configuration, database connectivity, and graph write verification succeeded." : "Graphiti configuration and database connectivity are available. Important run outcomes also enter a durable local journal with retryable graph synchronization." };
    }),
    safe("models", "Models & request access", () => googleAccess(settings, Boolean(options.probeModel), options.signal)),
  ]);
  return { checkedAt: new Date().toISOString(), ready: !items.some(item => item.status === "action_required"), items };
}
