import { execute, git, redact } from "./process";
import { findExecutable } from "./projects";
import { greptileAccountReady } from "./review";
import type { MemoryEngine } from "./memory";
import { getDefaultRegistry } from "./engines";
import { credentialValue, localCredential } from "./credentials";
import type { Project, ReadinessItem, ReadinessReport, Settings } from "./types";

export interface CheckReadinessOptions {
  probeModel?: boolean;
  localReview?: boolean;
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

async function codingAccess(settings: Settings, probe: boolean, signal?: AbortSignal): Promise<ReadinessItem> {
  if (settings.codingConnection?.mode === "account") return { id: "models", name: "Coding access", status: "ready", detail: "The coding CLI manages model access. Persistent local memory needs no extraction or embedding API." };
  if (!settings.model) return { id: "models", name: "Coding access", status: "action_required", detail: "Choose a coding model in Engines.", action: "Configure models" };
  if (!settings.model.startsWith("gemini/")) return { id: "models", name: "Coding access", status: "warning", detail: "Coding model is configured; its request access is checked by the coding engine. Local recall is available without a model API." };
  const key = localCredential("GEMINI_API_KEY") || localCredential("GOOGLE_API_KEY") || credentialValue("GEMINI_API_KEY") || credentialValue("GOOGLE_API_KEY");
  if (!key) return { id: "models", name: "Coding access", status: "action_required", detail: "Add a Gemini coding API key in Engines.", action: "Configure credentials" };
  if (!probe) return { id: "models", name: "Coding access", status: "warning", detail: "Gemini key is configured. Live coding access is checked before the task starts." };
  const model = settings.model.slice(7);
  if (!/^[\w.\/-]+$/.test(model) || model.includes("..")) throw new Error("Invalid coding model identifier.");
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, { method: "POST", headers: { "x-goog-api-key": key, "Content-Type": "application/json" }, body: JSON.stringify({ contents: [{ parts: [{ text: "Reply OK." }] }], generationConfig: { maxOutputTokens: 32 } }), signal: fetchSignal(20_000, signal) });
  if (!response.ok) throw new Error(`Gemini coding request failed (HTTP ${response.status}). Check coding access or choose another engine.`);
  const data = await response.json() as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
  if (!data.candidates?.some(candidate => candidate.content?.parts?.some(part => part.text?.trim()))) throw new Error("Gemini returned no usable coding response.");
  return { id: "models", name: "Coding access", status: "ready", detail: "A small coding request succeeded. Local memory is ready independently of graph services." };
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
      const engine = getDefaultRegistry().getRepair(settings.engineRegistry?.repair);
      if (engine.checkReadiness) {
        const res = await engine.checkReadiness(settings, options.signal);
        return {
          id: "aider",
          name: "Coding engine",
          status: res.ready ? "ready" : "action_required",
          detail: res.detail,
          action: res.ready ? undefined : "Configure engines",
        };
      }
      return { id: "aider", name: "Coding engine", status: "ready", detail: `${engine.name} ready.` };
    }),
    safe("greptile", "Review account & repository", async () => {
      if (options.localReview || settings.reviewMode !== "greptile") return { id: "greptile", name: "Coding model review", status: "ready", detail: "Review uses the coding model and approved context. Greptile is optional and is not required for this run." };
      const engine = getDefaultRegistry().getReview(settings.engineRegistry?.review);
      if (engine.checkReadiness) {
        return await engine.checkReadiness(project, settings, options.signal);
      }
      return { id: "greptile", name: "Review account & repository", status: "ready", detail: `${engine.name} ready.` };
    }),
    safe("memory", "Persistent project memory", async () => {
      if (typeof memory.checkReadiness === "function") {
        const res = await memory.checkReadiness(settings, { probeWrite: Boolean(options.probeGraphWrite), signal: options.signal });
        return { id: "memory", name: "Persistent project memory", status: res.ready ? "ready" : "action_required", detail: res.detail };
      }
      await (memory.request as any)("health", { probeWrite: Boolean(options.probeGraphWrite) }, settings, { signal: options.signal });
      return { id: "memory", name: "Persistent project memory", status: "ready", detail: options.probeGraphWrite ? "Graphiti configuration, database connectivity, and graph write verification succeeded." : "Graphiti configuration and database connectivity are available. Important run outcomes also enter a durable local journal with retryable graph synchronization." };
    }),
    safe("models", "Models & request access", () => codingAccess(settings, Boolean(options.probeModel), options.signal)),
  ]);
  return { checkedAt: new Date().toISOString(), ready: !items.some(item => item.status === "action_required"), items };
}
