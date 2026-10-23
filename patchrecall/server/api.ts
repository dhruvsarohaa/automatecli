import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Store, root } from "./store";
import { execute, redact } from "./process";
import { RepositoryConnector, autoConfigure } from "./projects";
import { checkReadiness } from "./readiness";
import { Workflow } from "./workflow";
import { greptileAccountReady } from "./review";
import { getDefaultRegistry } from "./engines";
import { buildProjectOverview } from "./project-overview";
import { buildMemoryTimeline } from "./memory-timeline";
import { compareRuns } from "./history-summary";
import type { EngineStatus, Project, Run, StoreData } from "./types";

const command = z.object({ command: z.string().trim().min(1).max(1000), args: z.array(z.string().max(4000)).max(60) });
const engineRegistrySchema = z.object({
  repair: z.string().max(100).optional(),
  review: z.string().max(100).optional(),
  memory: z.string().max(100).optional(),
}).optional();
const settingsSchema = z.object({ aider: command, greptile: command, python: command, model: z.string().max(200),
  memoryProvider: z.enum(["gemini", "openai", "compatible"]), memoryModel: z.string().max(200), embeddingModel: z.string().max(200), rerankerModel: z.string().max(200),
  memoryBaseUrl: z.string().max(1000), embeddingBaseUrl: z.string().max(1000),
  maxAttempts: z.number().int().min(1).max(5), timeoutSeconds: z.number().int().min(30).max(1800),
  engineRegistry: engineRegistrySchema, reviewPolicy: z.enum(["required", "best_effort"]).optional() });
const projectSchema = z.object({ name: z.string().trim().min(1).max(100), baseBranch: z.string().min(1).max(300), setup: z.array(command).max(8), checks: z.array(command).max(8),
  runtime: z.object({ mode: z.enum(["host", "container"]), image: z.string().max(200).optional() }).optional() });

function json(res: ServerResponse, code: number, value: unknown) {
  res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }); res.end(JSON.stringify(value));
}
async function body(req: IncomingMessage) {
  let text = "";
  for await (const chunk of req) { text += chunk; if (text.length > 100_000) throw new Error("Request is too large."); }
  return JSON.parse(text || "{}");
}
export function localRequestAllowed(req: Pick<IncomingMessage, "headers" | "method">, origin: string) {
  if (req.headers.host !== new URL(origin).host) return false;
  if (req.method === "GET") return !req.headers.origin || req.headers.origin === origin;
  return req.headers.origin === origin && Boolean(req.headers["content-type"]?.startsWith("application/json"));
}

export function lightweightState(data: StoreData): StoreData {
  return {
    settings: data.settings,
    projects: data.projects,
    runs: data.runs.map(run => ({
      ...run,
      diff: run.diff ? `[diff: ${run.changedFiles?.length || 0} file(s), ${run.diff.length} bytes]` : "",
      baseline: run.baseline ? {
        ...run.baseline,
        checks: run.baseline.checks.map(c => ({
          ...c,
          output: c.output ? c.output.slice(-200) : "",
        })),
      } : undefined,
      checks: run.checks.map(c => ({
        ...c,
        output: c.output ? c.output.slice(-200) : "",
      })),
    })),
    tombstones: data.tombstones,
  };
}
export class Api {
  workflow: Workflow;
  repositories: RepositoryConnector;
  constructor(public store: Store, public origin: string, workflow?: Workflow) { this.workflow = workflow || new Workflow(store); this.repositories = new RepositoryConnector(store.directory); }
  async health(): Promise<EngineStatus[]> {
    const settings = this.store.data.settings;
    const checks = await Promise.allSettled([
      execute({ command: "git", args: ["--version"] }, { timeoutMs: 10_000 }),
      this.workflow.repairEngine.checkReadiness
        ? this.workflow.repairEngine.checkReadiness(settings)
        : execute({ command: settings.aider.command, args: [...settings.aider.args, "--version"] }, { timeoutMs: 20_000 }),
      execute({ command: settings.greptile.command, args: [...settings.greptile.args, "whoami"] }, { timeoutMs: 20_000 }),
      this.workflow.memory.checkReadiness
        ? this.workflow.memory.checkReadiness(settings)
        : this.workflow.memory.request<{ detail: string }>("health", null, settings),
    ]);
    return checks.map((result, index) => {
      const item = {
        id: ["git", "aider", "greptile", "graphiti"][index],
        name: [
          "Git",
          "Autonomous Repair Subsystem (HF/Open-Weights Engine)",
          "Static Verification & Review Gatekeeper",
          "Temporal Context & Memory Graph Bridge",
        ][index],
      };
      if (result.status === "rejected") return { ...item, ready: false, detail: redact(result.reason.message) };
      const data = result.value;
      if ("ready" in data) return { ...item, ready: data.ready, detail: data.detail };
      if ("code" in data) return { ...item, ready: index === 2 ? greptileAccountReady(data.code, data.stdout) : data.code === 0, detail: data.output.trim().slice(-1500) || `Exit code ${data.code}` };
      return { ...item, ready: true, detail: (data as { detail: string }).detail };
    });
  }
  async handle(req: IncomingMessage, res: ServerResponse) {
    try {
      if (!localRequestAllowed(req, this.origin)) return json(res, 403, { error: "Only requests from the local AutomateCLI application are allowed." });
      const url = new URL(req.url || "/", this.origin); const route = url.pathname;
      if (req.method === "GET" && (route === "/api/state" || route === "/api/state/lightweight")) {
        const lightweight = route === "/api/state/lightweight" || url.searchParams.get("lightweight") === "true";
        return json(res, 200, lightweight ? lightweightState(this.store.data) : this.store.data);
      }
      if (req.method === "GET" && (route === "/api/engines" || route === "/api/engines/attribution")) {
        return json(res, 200, {
          registered: getDefaultRegistry().listRegistered(),
          attributions: getDefaultRegistry().getAttributions(),
          notices: getDefaultRegistry().getThirdPartyNotices(),
          current: this.store.data.settings.engineRegistry || {
            repair: "aider",
            review: "greptile",
            memory: "graphiti",
          },
        });
      }
      if (req.method === "GET" && route === "/api/runs/compare") {
        const idA = url.searchParams.get("a");
        const idB = url.searchParams.get("b");
        if (!idA || !idB) return json(res, 400, { error: "Parameters 'a' and 'b' run IDs are required." });
        const runA = this.store.data.runs.find(r => r.id === idA);
        const runB = this.store.data.runs.find(r => r.id === idB);
        if (!runA || !runB) return json(res, 404, { error: "One or both runs were not found." });
        const comparison = compareRuns(runA, runB);
        return json(res, 200, comparison);
      }
      const singleRunRoute = route.match(/^\/api\/runs\/([\w-]+)$/);
      if (req.method === "GET" && singleRunRoute) {
        const run = this.store.data.runs.find(r => r.id === singleRunRoute[1]);
        if (!run) return json(res, 404, { error: "Run not found." });
        return json(res, 200, run);
      }
      if (req.method === "POST" && route === "/api/health") return json(res, 200, { engines: await this.health() });
      if (req.method === "POST" && route === "/api/settings") {
        this.store.data.settings = settingsSchema.parse(await body(req)); await this.store.save(); return json(res, 200, { ok: true });
      }
      if (req.method === "POST" && route === "/api/projects") {
        const input = z.object({ path: z.string().trim().min(1).max(2000).optional(), url: z.string().trim().min(1).max(2000).optional() }).refine(value => Boolean(value.path) !== Boolean(value.url), "Choose one GitHub URL or one local directory.").parse(await body(req));
        const controller = new AbortController();
        const disconnected = () => { if (!res.writableEnded) controller.abort(); };
        res.once("close", disconnected);
        try {
          const project = await this.repositories.connect(input, controller.signal);
          const existing = this.store.data.projects.find(p => p.namespace === project.namespace);
          if (existing) return json(res, 200, existing);
          project.readiness = await checkReadiness(project, this.store.data.settings, this.workflow.memory);
          if (controller.signal.aborted) return;
          const concurrent = this.store.data.projects.find(p => p.namespace === project.namespace);
          if (concurrent) return json(res, 200, concurrent);
          this.store.data.projects.push(project); await this.store.save(); return json(res, 201, project);
        } finally { res.removeListener("close", disconnected); }
      }
      const prepareRoute = route.match(/^\/api\/projects\/([\w-]+)\/prepare$/);
      if (req.method === "POST" && prepareRoute) {
        const project = this.store.data.projects.find(project => project.id === prepareRoute[1]);
        if (!project) return json(res, 404, { error: "Repository not found." });
        if (this.workflow.busy()) throw new Error("Wait for the running task before changing its setup.");
        const input = z.object({ redetect: z.boolean().optional(), probeModel: z.boolean().optional(), probeGraphWrite: z.boolean().optional() }).parse(await body(req));
        if (input.redetect) await autoConfigure(project);
        project.readiness = await checkReadiness(project, this.store.data.settings, this.workflow.memory, { probeModel: input.probeModel, probeGraphWrite: input.probeGraphWrite });
        await this.store.save(); return json(res, 200, project.readiness);
      }
      const projectRoute = route.match(/^\/api\/projects\/([\w-]+)$/);
      if (req.method === "POST" && projectRoute) {
        const project = this.store.data.projects.find(p => p.id === projectRoute[1]);
        if (!project) return json(res, 404, { error: "Repository not found." });
        if (this.workflow.busy()) throw new Error("Wait for the current run before changing repository commands.");
        const update = projectSchema.parse(await body(req));
        const runtime = update.runtime ? { ...project.runtime, ...update.runtime, toolchain: project.runtime?.toolchain || "Custom commands", requirements: [], notes: project.runtime?.notes || [] } : project.runtime;
        Object.assign(project, update, { runtime, autoConfigure: false }); delete project.readiness;
        await this.store.save(); return json(res, 200, project);
      }
      const overviewRoute = route.match(/^\/api\/projects\/([\w-]+)\/overview$/);
      if (req.method === "GET" && overviewRoute) {
        const project = this.store.data.projects.find(p => p.id === overviewRoute[1]);
        if (!project) return json(res, 404, { error: "Repository not found." });
        const overview = await buildProjectOverview(project, this.store.data.runs);
        return json(res, 200, overview);
      }
      const timelineRoute = route.match(/^\/api\/projects\/([\w-]+)\/memory\/timeline$/);
      if (req.method === "GET" && timelineRoute) {
        const project = this.store.data.projects.find(p => p.id === timelineRoute[1]);
        if (!project) return json(res, 404, { error: "Repository not found." });
        const result = buildMemoryTimeline(project, this.store.data.runs);
        return json(res, 200, result);
      }
      const pinRoute = route.match(/^\/api\/projects\/([\w-]+)\/memory\/pin$/);
      if (req.method === "POST" && pinRoute) {
        const project = this.store.data.projects.find(p => p.id === pinRoute[1]);
        if (!project) return json(res, 404, { error: "Repository not found." });
        const input = z.object({ id: z.string().min(1).max(200), pinned: z.boolean() }).parse(await body(req));
        project.pinnedMemories = project.pinnedMemories || [];
        if (input.pinned) {
          if (!project.pinnedMemories.includes(input.id)) project.pinnedMemories.push(input.id);
        } else {
          project.pinnedMemories = project.pinnedMemories.filter(id => id !== input.id);
        }
        await this.store.save();
        return json(res, 200, { success: true, pinnedMemories: project.pinnedMemories });
      }
      const editRoute = route.match(/^\/api\/projects\/([\w-]+)\/memory\/edit$/);
      if (req.method === "POST" && editRoute) {
        const project = this.store.data.projects.find(p => p.id === editRoute[1]);
        if (!project) return json(res, 404, { error: "Repository not found." });
        const input = z.object({ id: z.string().min(1).max(200), note: z.string().trim().min(1).max(6000) }).parse(await body(req));
        const targetRunId = input.id.startsWith("conv-") ? input.id.slice(5) : input.id;
        const run = this.store.data.runs.find(r => r.projectId === project.id && r.id === targetRunId);
        if (!run) return json(res, 404, { error: "Run convention not found." });
        run.memoryNote = input.note;
        run.updatedAt = new Date().toISOString();
        await this.store.save();
        return json(res, 200, { success: true, runId: run.id, note: run.memoryNote });
      }
      if (req.method === "POST" && route === "/api/runs") {
        const input = z.object({ projectId: z.string(), task: z.string().trim().min(3).max(12_000), kind: z.enum(["change", "ask"]).optional() })
          .refine(value => value.kind === "ask" || value.task.length >= 10, "Describe the coding change in at least 10 characters.").parse(await body(req));
        const project = this.store.data.projects.find(p => p.id === input.projectId);
        if (!project) return json(res, 404, { error: "Choose a connected repository." });
        return json(res, 201, await this.workflow.create(project, input.task, input.kind));
      }
      const runRoute = route.match(/^\/api\/runs\/([\w-]+)\/action$/);
      if (req.method === "POST" && runRoute) {
        const input = z.object({ action: z.enum(["fix", "remember", "finish", "cancel"]), note: z.string().trim().max(6000).optional() }).parse(await body(req));
        const run = this.store.data.runs.find(r => r.id === runRoute[1]);
        if (!run) return json(res, 404, { error: "Run not found." });
        await this.workflow.action(run, input.action, input.note); return json(res, 200, run);
      }
      if (req.method === "POST" && route === "/api/memory") {
        const input = z.object({ projectId: z.string(), query: z.string().trim().min(1).max(2000), scope: z.enum(["verified", "diagnostics"]).optional() }).parse(await body(req));
        const project = this.store.data.projects.find(p => p.id === input.projectId);
        if (!project) return json(res, 404, { error: "Repository not found." });
        const facts = await this.workflow.memory.request("search", project, this.store.data.settings, { query: input.query, scope: input.scope });
        return json(res, 200, { facts });
      }
      if (req.method === "GET" && route === "/api/memory/journal") return json(res, 200, await this.workflow.journal.summary());
      if (req.method === "POST" && route === "/api/memory/sync") {
        if (this.workflow.busy()) throw new Error("Wait for the current task before retrying memory synchronization.");
        return json(res, 200, await this.workflow.journal.flush(true));
      }
      if (req.method === "POST" && route === "/api/memory/delete") {
        const input = z.object({ projectId: z.string(), uuid: z.string().min(1).max(200) }).parse(await body(req));
        const project = this.store.data.projects.find(p => p.id === input.projectId);
        if (!project) return json(res, 404, { error: "Repository not found." });

        // If deleting a convention from a run, clear memoryNote
        const targetRunId = input.uuid.startsWith("conv-") ? input.uuid.slice(5) : (input.uuid.startsWith("outcome-") ? input.uuid.slice(8) : input.uuid);
        const run = this.store.data.runs.find(r => r.projectId === project.id && r.id === targetRunId);
        if (run && (input.uuid.startsWith("conv-") || run.memoryNote)) {
          delete run.memoryNote;
          run.updatedAt = new Date().toISOString();
        }

        let result = { deleted: true };
        try {
          result = await this.workflow.memory.request("delete", project, this.store.data.settings, { uuid: input.uuid });
        } catch {
          // Continue even if memory engine is offline or item is local-only
        }
        this.store.data.tombstones = this.store.data.tombstones || [];
        if (!this.store.data.tombstones.some(t => t.uuid === input.uuid)) {
          this.store.data.tombstones.push({ uuid: input.uuid, namespace: project.namespace, deletedAt: new Date().toISOString() });
        }
        await this.store.save();
        return json(res, 200, result);
      }
      if (req.method === "GET" && route === "/api/environment") {
        return json(res, 200, { envFile: path.join(root, ".env.local"), keys: ["GOOGLE_API_KEY", "OPENAI_API_KEY", "NEO4J_URI", "NEO4J_PASSWORD"].map(name => ({ name, present: Boolean(process.env[name]) })) });
      }
      const artifactRoute = route.match(/^\/api\/runs\/([\w-]+)\/patch$/);
      if (req.method === "GET" && artifactRoute) {
        const run = this.store.data.runs.find(r => r.id === artifactRoute[1]);
        if (!run) return json(res, 404, { error: "Run not found." });
        const patch = await readFile(path.join(this.workflow.artifacts(run), "candidate.patch"), "utf8");
        res.writeHead(200, { "Content-Type": "text/plain", "Content-Disposition": `attachment; filename="automatecli-${run.id.slice(0, 8)}.patch"`, "Cache-Control": "no-store" }); res.end(patch); return;
      }
      return json(res, 404, { error: "Unknown application endpoint." });
    } catch (error) {
      const message = error instanceof z.ZodError ? error.issues.map(issue => `${issue.path.join(".")}: ${issue.message}`).join("; ") : (error as Error).message;
      if (!res.headersSent && !res.destroyed) json(res, 400, { error: redact(message) });
    }
  }
}
