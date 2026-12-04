import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Store, root } from "./store";
import { execute, redact } from "./process";
import { RepositoryConnector, autoConfigure } from "./projects";
import { checkReadiness } from "./readiness";
import { Workflow } from "./workflow";
import { getDefaultRegistry } from "./engines";
import { buildProjectOverview } from "./project-overview";
import { buildMemoryTimeline } from "./memory-timeline";
import { compareRuns } from "./history-summary";
import { credentialNames, credentialPresence, credentialValueProblem, saveCredential } from "./credentials";
import { canonicalizeEndpoints, codingModel, connectionHasKey, localModels } from "./connections";
import { canonicalEndpoint, endpointKindFor } from "./endpoint-forms";
import { AccountCliRepairEngine } from "./engines/account-cli";
import { AIDER_STARTUP_TIMEOUT_MS } from "./engines/aider";
import { accountCommand } from "./account-tools";
import { gitEnvironment, greptileEnvironment, projectEnvironment } from "./env";
import { indexRepository } from "./repository-context";
import { IssueService, localIssues, sortIssues } from "./project-issues";
import { SecurityScanService, findingCheck, scanSummary, securityIssues } from "./security-scan";
import { ContributionService } from "./contribution";
import { followUpTask } from "./contribution-status";
import { ProjectIntelligence } from "./project-intelligence";
import { graphAllowed, graphMemoryEnabled, graphRecallEnabled } from "./context-policy";
import { selectReviewer } from "./engines/selection";
import { providerlessModelName, codingModelIsLocal } from "./model-probe";
import { attachRecordedChecks } from "./claim-evidence";
import { presentProject } from "./project-capabilities";
import { ProjectImports } from "./project-imports";
import { modelEndpoint } from "./model-endpoint";
import { FolderImports } from "./folder-imports";
import type { EngineStatus, Project, Run, StoreData } from "./types";
import { readRunEvents } from "./run-evidence";
import { summarizeMetrics } from "./run-metrics";
import { candidateVerified } from "./verification";
import { explainError } from "./user-errors";

// The saved-state schema refuses a NUL byte in a command. It must be refused here too: otherwise the project is changed in memory,
// the save that follows fails, and every later save fails with it until the app restarts.
const command = z.object({ command: z.string().trim().min(1).max(1000).refine(value => !value.includes("\0"), "A command cannot contain a NUL byte."), args: z.array(z.string().max(4000).refine(value => !value.includes("\0"), "A command argument cannot contain a NUL byte.")).max(60), restartPolicy: z.enum(["rerun", "manual"]).optional() });
// Keys can be sent to any of these endpoints, so plain HTTP is only accepted on loopback.
const endpointSchema = z.string().max(1000).refine(value => { if (!value) return true; try { modelEndpoint(value); return true; } catch { return false; } }, "Use HTTPS or loopback HTTP, without credentials or query parameters.");
const codingConnectionSchema = z.object({ mode: z.enum(["api", "local", "account"]), provider: z.enum(["openai", "anthropic", "gemini", "openrouter", "compatible", "ollama"]), baseUrl: endpointSchema.optional(), tool: z.enum(["codex", "claude", "antigravity"]).optional(), executable: command.optional() }).refine(value => value.mode !== "local" || ["ollama", "compatible"].includes(value.provider), "Local connections require Ollama or an OpenAI-compatible server.").refine(value => value.mode !== "api" || value.provider !== "ollama", "Use the local model connection for Ollama.");
const engineRegistrySchema = z.object({
  repair: z.string().max(100).optional(),
  review: z.string().max(100).optional(),
  memory: z.string().max(100).optional(),
}).optional();
const modelId = z.string().max(200).regex(/^[\w./:-]*$/, "Use a model identifier without spaces or shell characters.");
const settingsSchema = z.object({ reviewMode: z.enum(["selected-model", "greptile"]).optional(), planningModel: modelId.optional(), aiderArchitect: z.boolean().optional(), editorModel: modelId.optional(), memoryMode: z.enum(["local", "hybrid"]).optional(), graphRecall: z.boolean().optional(), aider: command, greptile: command, python: command, model: z.string().max(200),
  memoryProvider: z.enum(["gemini", "openai", "compatible"]), memoryModel: z.string().max(200), embeddingModel: z.string().max(200), rerankerModel: z.string().max(200),
  memoryBaseUrl: endpointSchema, embeddingBaseUrl: endpointSchema,
  maxAttempts: z.number().int().min(1).max(5), timeoutSeconds: z.number().int().min(30).max(1800),
  phaseTimeoutSeconds: z.record(z.string().regex(/^[a-z0-9-]{1,60}$/), z.number().int().min(1).max(1800)).optional(),
  modelCapacity: z.strictObject({ contextTokens: z.number().int().min(512).max(1048576).optional(), outputTokens: z.number().int().positive().max(1048576).optional(), queueTimeoutSeconds: z.number().int().min(1).max(1800).optional() }).optional(),
  engineRegistry: engineRegistrySchema, reviewPolicy: z.enum(["required", "best_effort"]).optional(), codingBaseUrl: endpointSchema.optional(), modelReview: z.object({ baseUrl: endpointSchema.refine(value => !!value, "Set a reviewer endpoint."), model: z.string().trim().max(200) }).optional(), memoryPolicy: z.enum(["required", "optional", "local_only"]).optional(), learning: z.object({ enabled: z.boolean() }).optional(), codingConnection: codingConnectionSchema.optional(), accountExecutables: z.object({ codex: command.optional(), claude: command.optional(), antigravity: command.optional() }).optional() }).refine(value => !value.codingConnection || /^[\w./:-]*$/.test(value.model), "Use a model identifier without spaces or shell characters.");
const projectSchema = z.object({ name: z.string().trim().min(1).max(100), baseBranch: z.string().min(1).max(300).refine(value => safeBranchName(value), "Use a valid branch name: no leading dash, spaces, control characters, or the sequences .. @{ // ~ ^ : ? * [ \\."), setup: z.array(command).max(8), checks: z.array(command).max(8),
  runtime: z.object({ mode: z.enum(["host", "container"]), image: z.string().max(200).optional() }).optional() });
const connectionSchema = z.object({ path: z.string().trim().min(1).max(2000).refine(value => !value.includes("\0"), "Enter a directory path without NUL bytes.").optional(), url: z.string().trim().min(1).max(2000).optional() })
  .refine(value => Boolean(value.path) !== Boolean(value.url), "Choose one GitHub URL or one local directory.");

/** An error that already knows the status the client should see; anything else is a 400, or a 500 for a storage fault. */
export class HttpError extends Error {
  // Not called `status`: explainError reads a numeric `status` as an HTTP reply from a model server.
  constructor(public readonly httpStatus: number, message: string) { super(message); this.name = "HttpError"; }
}
export const MAX_BODY_BYTES = 100_000;
const BODY_DEADLINE_MS = 30_000;
// Faults of this machine rather than of the request. Missing files and permission errors usually trace back to a path the user typed, so they stay 400.
const STORAGE_FAULTS = new Set(["ENOSPC", "EIO", "EMFILE", "ENFILE", "EROFS", "EDQUOT", "ENOMEM"]);
export function statusFor(error: unknown): number {
  if (error instanceof HttpError) return error.httpStatus;
  if (error instanceof z.ZodError) return 400;
  return STORAGE_FAULTS.has((error as NodeJS.ErrnoException | undefined)?.code || "") ? 500 : 400;
}
function json(res: ServerResponse, code: number, value: unknown, headers: Record<string, string> = {}) {
  res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers }); res.end(JSON.stringify(value));
}
/**
 * The JSON body, limited in bytes (not characters) and in time. Chunks are joined as bytes and decoded once, so a multi-byte character
 * that straddles two chunks is not corrupted. A declared oversize body is refused without reading it, and a client that stalls is cut off.
 */
export async function body(req: Pick<IncomingMessage, "headers"> & AsyncIterable<unknown>, deadlineMs = BODY_DEADLINE_MS) {
  const declared = Number(req.headers?.["content-length"]);
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) throw new HttpError(413, "Request is too large.");
  const chunks: Buffer[] = []; let size = 0, timer: NodeJS.Timeout | undefined;
  const read = (async () => {
    for await (const chunk of req) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
      size += bytes.length; if (size > MAX_BODY_BYTES) throw new HttpError(413, "Request is too large.");
      chunks.push(bytes);
    }
  })();
  read.catch(() => {});
  const stalled = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new HttpError(408, "The request body took too long to arrive.")), deadlineMs); timer.unref?.(); });
  try { await Promise.race([read, stalled]); } finally { clearTimeout(timer); }
  const text = Buffer.concat(chunks).toString("utf8");
  try { return JSON.parse(text || "{}"); } catch { throw new HttpError(400, "The request body is not valid JSON."); }
}
/** PORT as a real TCP port. `Number("abc")` is NaN, and listen(NaN) quietly picks a random port the origin check then refuses. */
export function listenPort(value: string | undefined, fallback = 3000): number {
  if (value === undefined || value === "") return fallback;
  const port = Number(value);
  if (!/^\d+$/.test(value.trim()) || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`PORT must be a whole number from 1 to 65535, not "${value}".`);
  return port;
}
/** A branch name is passed to Git as an argument, so it must not read as an option or contain characters Git refuses in a ref. */
export const safeBranchName = (value: string) => !/^-|\.\.|@\{|\/\/|[\s\x00-\x1f\x7f~^:?*[\\]|[./]$|\.lock$/.test(value) && !value.startsWith("/");
const noNul = (value: string) => !value.includes("\0");
// Every response refuses to be framed, so another page can't overlay the workspace and steer clicks.
export const SECURITY_HEADERS = { "X-Frame-Options": "DENY", "Content-Security-Policy": "frame-ancestors 'none'", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Cross-Origin-Resource-Policy": "same-origin" } as const;
export function applySecurityHeaders(res: Pick<ServerResponse, "setHeader">) {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
}
export function localRequestAllowed(req: Pick<IncomingMessage, "headers" | "method">, origin: string) {
  if (req.headers.host !== new URL(origin).host) return false;
  // Browsers send no Origin on a plain cross-site GET such as an <img>, but they do label it here.
  if (["cross-site", "same-site"].includes(String(req.headers["sec-fetch-site"] || ""))) return false;
  if (req.method === "GET") return !req.headers.origin || req.headers.origin === origin;
  return req.headers.origin === origin && Boolean(req.headers["content-type"]?.startsWith("application/json"));
}

export function lightweightState(data: StoreData, offset = 0, limit = 50): StoreData {
  limit = Math.max(1, Math.min(100, limit)); offset = Math.max(0, offset);
  const page = data.runs.slice(offset, offset + limit);
  const selected = offset ? page : [...page, ...data.runs.filter(run => run.status === "running" && !page.includes(run))];
  return {
    schemaVersion: data.schemaVersion,
    imports: data.imports,
    revision: data.revision,
    persistence: data.persistence,
    recovery: data.recovery,
    runPage: { total: data.runs.length, offset, limit, hasMore: offset + limit < data.runs.length },
    settings: data.settings,
    projects: data.projects.map(project => presentProject(project, data.settings)),
    runs: selected.map(run => ({
      ...run,
      metrics: run.metrics ? { ...run.metrics, samples: [] } : undefined,
      snapshotRevision: data.revision || 0,
      implementationPlan: "",
      facts: run.facts.slice(0, 8).map(fact => ({ ...fact, fact: fact.fact.slice(0, 1000) })),
      findings: run.findings.slice(0, 40).map(finding => ({ ...finding, body: finding.body.slice(0, 500) })),
      implementationPhases: run.implementationPhases?.slice(0, 12).map(phase => ({ ...phase, description: phase.description.slice(0, 500), attempts: phase.attempts?.slice(-2), executions: phase.executions?.slice(-2) })),
      currentPhaseIndex: run.currentPhaseIndex,
      events: run.events?.slice(-6).map(event => ({ ...event, message: event.message.slice(-500) })) || [],
      contextPacket: run.contextPacket ? { ...run.contextPacket, text: "" } : undefined,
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
  issues: IssueService;
  security: SecurityScanService;
  contributions: ContributionService;
  private publishing = new Set<string>();
  private publicationRecoveryDirty = false;
  intelligence: ProjectIntelligence;
  imports: ProjectImports;
  folders: FolderImports;
  constructor(public store: Store, public origin: string, workflow?: Workflow, intelligence?: ProjectIntelligence) {
    this.issues = new IssueService(store.directory);
    this.security = new SecurityScanService(store.directory);
    this.intelligence = intelligence || new ProjectIntelligence(store, undefined, undefined, this.issues);
    this.workflow = workflow || new Workflow(store);
    this.contributions = new ContributionService(store.directory, undefined, undefined, undefined, {
      verify: (run, project, sha) => this.workflow.validatePublication(run, project, sha),
    });
    this.repositories = new RepositoryConnector(store.directory);
    this.imports = new ProjectImports(store, this.repositories, async (project, signal) => {
      await indexRepository(project, this.workflow.local, signal);
      project.visibility = await this.intelligence.visibility(project);
      project.contextPolicy ||= project.visibility === "public" ? "public" : "local-only";
      project.smartContext ??= true;
    });
    this.folders = new FolderImports(store);
  }
  async shutdown() {
    this.workflow.stopAdmitting();
    await Promise.all([this.intelligence.shutdown(), this.workflow.shutdown(), this.imports.shutdown(), this.folders.shutdown()]);
    await this.store.close();
  }
  /** Restore confirmed publication receipts when the external effect outlived its state.json save. */
  async recoverPublications() {
    const receipts = await Promise.all(this.store.data.runs.map(async run => ({ run, saved: await this.contributions.receiptFor(run.id) })));
    receipts.sort((a, b) => {
      const at = (value: typeof a) => value.saved ? value.saved.mode === "publish" ? value.saved.receipt.openedAt : value.saved.receipt.at : "";
      return at(a).localeCompare(at(b));
    });
    let changed = false;
    for (const { run, saved } of receipts) {
      if (!saved) continue;
      if (saved.mode === "publish") {
        if (!run.contribution) { run.contribution = saved.receipt; changed = true; }
      } else {
        const parent = this.store.data.runs.find(item => item.id === saved.parentRunId && item.projectId === run.projectId);
        if (!parent?.contribution) throw new Error("A confirmed publication update has no matching parent receipt. Its journal is preserved for recovery.");
        const previous = parent.contribution.updates || [];
        if (!previous.some(item => item.runId === run.id && item.sha === saved.receipt.sha)) {
          const latest = previous.map(item => item.at).sort().at(-1);
          parent.contribution.updates = [...previous, saved.receipt];
          if (!latest || latest <= saved.receipt.at) parent.contribution.sha = saved.receipt.sha;
          changed = true;
        }
        if (run.contributionUpdate?.sha !== saved.receipt.sha) { run.contributionUpdate = { sha: saved.receipt.sha, at: saved.receipt.at }; changed = true; }
      }
    }
    if (changed) this.publicationRecoveryDirty = true;
    if (this.publicationRecoveryDirty) { await this.store.save(); this.publicationRecoveryDirty = false; }
  }
  /**
   * One row each for Git, coding, review and memory. A row is "ready" only when the thing a run needs was actually tried: a model on this machine is
   * asked one tiny question the way a run asks it. A hosted model is not called (that costs money), so its row says "not checked" instead of "ready".
   */
  async health(): Promise<EngineStatus[]> {
    const settings = this.store.data.settings;
    const project = this.store.data.projects[0];
    const reviewer = selectReviewer(settings, project);
    const repair = this.workflow.repairEngine;
    const graph = graphMemoryEnabled(settings);
    // Background repository analysis shares the model server; a check queued behind it would time out without saying why.
    const [git, coding, review, memory] = await this.intelligence.whileForeground(() => Promise.allSettled([
      execute({ command: "git", args: ["--version"] }, { timeoutMs: 10_000, inheritEnv: false, env: gitEnvironment() }),
      repair.checkReadiness
        ? repair.checkReadiness(settings)
        : execute({ command: settings.aider.command, args: [...settings.aider.args, "--version"] }, { timeoutMs: AIDER_STARTUP_TIMEOUT_MS, inheritEnv: false, env: projectEnvironment() }),
      reviewer.checkReadiness
        ? reviewer.checkReadiness(project || {} as Project, settings, undefined, { probeLocal: true })
        : Promise.resolve(undefined),
      !graph ? this.workflow.local.checkReadiness() : this.workflow.memory.checkReadiness
        ? this.workflow.memory.checkReadiness(settings)
        : this.workflow.memory.request<{ detail: string }>("health", null, settings),
    ]));
    const failed = (result: PromiseRejectedResult, step = "checking engines") => redact(explainError(result.reason, { step }));
    const row = (id: string, name: string, state: EngineStatus["state"], detail: string): EngineStatus => ({ id, name, ready: state === "ready", state, detail });
    const rows: EngineStatus[] = [];

    rows.push(git.status === "rejected" ? row("git", "Git", "not_ready", failed(git) + " Install Git and open a new terminal.")
      : row("git", "Git", git.value.code === 0 ? "ready" : "not_ready", git.value.output.trim().slice(-300) || `Exit code ${git.value.code}`));

    const model = providerlessModelName(settings.model.trim());
    const codingName = repair.id === "aider" ? `Aider with ${model || "no model chosen"}${codingModelIsLocal(settings) ? " (local)" : ""}`
      : repair.id === "account-cli" ? ({ codex: "Codex CLI", claude: "Claude Code", antigravity: "Antigravity" } as Record<string, string>)[settings.codingConnection?.tool || "codex"] || repair.name
      : repair.id === "automatecli-fixer" ? `Structured fixer${model ? ` with ${model}` : ""}` : repair.name;
    if (coding.status === "rejected") rows.push(row("aider", codingName, "not_ready", failed(coding)));
    else if ("code" in coding.value) rows.push(row("aider", codingName, coding.value.code === 0 ? "not_checked" : "not_ready", coding.value.output.trim().slice(-700) || `Exit code ${coding.value.code}`));
    else rows.push(row("aider", codingName, !coding.value.ready ? "not_ready" : coding.value.verified === false ? "not_checked" : "ready", coding.value.detail));

    if (review.status === "rejected") rows.push(row("greptile", reviewer.name, "not_ready", failed(review)));
    else if (!review.value) rows.push(row("greptile", reviewer.name, "not_ready", "Candidate review uses the selected model. It has no separate preflight; its completed evidence is recorded during the run."));
    else {
      const item = review.value;
      // Review skipped on purpose is not an error, but it is not a working reviewer either.
      rows.push(row("greptile", item.name, reviewer.id === "none" || item.status === "action_required" ? "not_ready" : item.status === "ready" ? "ready" : "not_checked", item.detail));
    }

    const memoryName = graph ? "Memory graph (Graphiti)" : "Local memory";
    rows.push(memory.status === "rejected" ? row("graphiti", memoryName, "not_ready", failed(memory))
      : row("graphiti", memoryName, "ready" in memory.value && !memory.value.ready ? "not_ready" : "ready", memory.value.detail));
    return rows;
  }
  async handle(req: IncomingMessage, res: ServerResponse) {
    try {
      if (!localRequestAllowed(req, this.origin)) return json(res, 403, { error: "Only requests from the local AutomateCLI application are allowed." });
      const url = new URL(req.url || "/", this.origin); const route = url.pathname;
      if (req.method === "GET" && route === "/api/credentials") return json(res, 200, { keys: credentialPresence() });
      if (req.method === "POST" && route === "/api/credentials") {
        if (this.workflow.busy()) throw new Error("Wait for the current run before changing credentials.");
        const input = z.object({ name: z.enum(credentialNames), value: z.string().trim().max(8000).refine(value => !credentialValueProblem(value), "Enter a single-line credential without control characters.") }).parse(await body(req));
        return json(res, 200, { keys: await saveCredential(this.store.directory, input.name, input.value) });
      }
      if (req.method === "POST" && route === "/api/connections/check") {
        if (this.workflow.busy()) throw new Error("Wait for the current run before checking connections.");
        const connection = codingConnectionSchema.parse(await body(req));
        if (connection.mode === "local") {
          const models = await localModels(connection).catch(error => { throw new Error(explainError(error, { step: "checking the local model server", endpoint: connection.baseUrl, provider: connection.provider })); });
          // `endpoint` is the address as it was understood and will be saved, so the form can show it.
          return json(res, 200, { endpoint: canonicalEndpoint(endpointKindFor(connection.provider) ?? "openai", connection.baseUrl), ready: models.length > 0, detail: models.length ? `Server reachable · ${models.length} model(s) available. Model inference is checked when a task starts.` : "Server reachable, but no models are loaded. Load a model and check again.", models });
        }
        if (connection.mode === "account") {
          const settings = { ...this.store.data.settings, codingConnection: connection };
          return json(res, 200, { ...await new AccountCliRepairEngine().checkReadiness(settings), executable: accountCommand(settings) });
        }
        return json(res, 200, { ready: connectionHasKey(connection), detail: connectionHasKey(connection) ? "A provider key is configured. Model access and quota are checked when a task starts." : "Add your provider API key below, or set it in the server environment." });
      }
      if (req.method === "GET" && (route === "/api/state" || route === "/api/state/lightweight")) {
        const lightweight = route === "/api/state/lightweight" || url.searchParams.get("lightweight") === "true";
        return json(res, 200, lightweight ? lightweightState({ ...this.store.data, persistence: this.store.persistence, recovery: this.store.recovery }) : { ...this.store.data, persistence: this.store.persistence, recovery: this.store.recovery, projects: this.store.data.projects.map(project => presentProject(project, this.store.data.settings)) });
      }
      if (req.method === "GET" && route === "/api/metrics") {
        const projectId = url.searchParams.get("projectId");
        return json(res, 200, { ...summarizeMetrics(projectId ? this.store.data.runs.filter(run => run.projectId === projectId) : this.store.data.runs), persistence: this.store.persistence.measurements });
      }
      if (req.method === "GET" && route === "/api/runs/history") {
        const offset = Math.max(0, Number(url.searchParams.get("offset")) || 0);
        return json(res, 200, lightweightState(this.store.data, offset, 50));
      }
      const eventsRoute = route.match(/^\/api\/runs\/([\w-]+)\/events$/);
      if (req.method === "GET" && eventsRoute) {
        const run = this.store.data.runs.find(item => item.id === eventsRoute[1]);
        if (!run) return json(res, 404, { error: "Run not found." });
        const before = url.searchParams.has("before") ? Number(url.searchParams.get("before")) : undefined;
        if (before !== undefined && (!Number.isSafeInteger(before) || before < 0)) return json(res, 400, { error: "Invalid evidence cursor." });
        try { return json(res, 200, await readRunEvents(this.store.directory, run.id, before)); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; return json(res, 200, { events: run.events, nextBefore: null }); }
      }
      if (req.method === "GET" && route === "/api/learning") return json(res, 200, { enabled: this.store.data.settings.learning?.enabled !== false, automaticWeightUpdates: false, directory: this.workflow.learning.directory, records: await this.workflow.learning.list() });
      if (req.method === "GET" && (route === "/api/engines" || route === "/api/engines/attribution")) {
        return json(res, 200, {
          registered: getDefaultRegistry().listRegistered(),
          attributions: getDefaultRegistry().getAttributions(),
          support: getDefaultRegistry().getSupport(),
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
        return json(res, 200, { ...run, snapshotRevision: this.store.data.revision || 0 });
      }
      if (req.method === "POST" && route === "/api/health") return json(res, 200, { engines: await this.health() });
      if (req.method === "POST" && route === "/api/settings") {
        if (this.workflow.busy()) throw new Error("Wait for the current run before changing engine settings.");
        const settings = canonicalizeEndpoints(settingsSchema.parse(await body(req)));
        settings.accountExecutables = { ...this.store.data.settings.accountExecutables, ...settings.accountExecutables };
        if (settings.codingConnection && settings.engineRegistry?.repair !== "automatecli-fixer") {
          settings.model = codingModel(settings.model, settings.codingConnection);
          settings.engineRegistry = { ...settings.engineRegistry, repair: settings.codingConnection.mode === "account" ? "account-cli" : "aider" };
          if (settings.codingConnection.mode === "account") {
            const tool = settings.codingConnection.tool || "codex";
            const executable = accountCommand(settings);
            settings.accountExecutables = { ...settings.accountExecutables, [tool]: executable };
            settings.codingConnection.executable = executable;
          }
        }
        if (settings.engineRegistry?.repair === "automatecli-fixer") {
          if (settings.codingConnection?.mode === "account") throw new Error("The structured fixer requires a model endpoint, not an account CLI.");
          settings.codingBaseUrl = settings.codingConnection?.baseUrl || settings.codingBaseUrl;
          modelEndpoint(settings.codingBaseUrl || "");
        }
        for (const project of this.store.data.projects) delete project.readiness;
        this.store.data.settings = settings; await this.store.save(); return json(res, 200, { ok: true });
      }
      if (req.method === "POST" && route === "/api/imports") {
        if (this.folders.busy()) throw new Error("Wait for the folder operation to finish.");
        return json(res, 202, await this.imports.start(connectionSchema.parse(await body(req))));
      }
      if (req.method === "POST" && route === "/api/folders/inspect") {
        const input = z.object({ path: z.string().trim().min(1).max(2000).refine(noNul, "Enter a directory path without NUL bytes.") }).parse(await body(req));
        return json(res, 200, await this.folders.inspect(input.path));
      }
      if (req.method === "POST" && route === "/api/folders/import") {
        if (this.workflow.busy() || this.store.data.imports?.some(item => item.status === "running")) throw new Error("Wait for the active task or connection before importing a folder.");
        const input = z.object({ inspectionId: z.string().uuid(), fingerprint: z.string().length(64), exclude: z.array(z.string().max(2000)).max(5000).optional(), projectId: z.string().uuid().optional(), expectedSnapshotId: z.string().uuid().optional() }).parse(await body(req));
        const controller = new AbortController();
        const disconnected = () => { if (!res.writableEnded) controller.abort(); };
        res.once("close", disconnected);
        try { return json(res, 201, presentProject(await this.folders.create(input, controller.signal), this.store.data.settings)); }
        finally { res.removeListener("close", disconnected); }
      }
      const importRoute = route.match(/^\/api\/imports\/([\w-]+)(\/cancel)?$/);
      if (importRoute) {
        const operation = this.store.data.imports?.find(item => item.id === importRoute[1]);
        if (!operation) return json(res, 404, { error: "Connection not found." });
        if (req.method === "POST" && importRoute[2]) return json(res, 200, await this.imports.cancel(operation.id));
        if (req.method === "GET" && !importRoute[2]) return json(res, 200, operation);
      }
      if (req.method === "POST" && route === "/api/projects") {
        if (this.folders.busy()) throw new Error("Wait for the folder operation to finish.");
        const input = connectionSchema.parse(await body(req));
        const existingIds = new Set(this.store.data.projects.map(project => project.id));
        const operation = await this.imports.start(input);
        const disconnected = () => { if (!res.writableEnded) void this.imports.cancel(operation.id).catch(() => {}); };
        res.once("close", disconnected);
        try {
          await this.imports.wait(operation.id);
          if (operation.status !== "completed") throw new Error(operation.error || "Project connection did not complete.");
          const project = this.store.data.projects.find(item => item.id === operation.projectId)!;
          return json(res, existingIds.has(project.id) ? 200 : 201, presentProject(project, this.store.data.settings));
        } finally { res.removeListener("close", disconnected); }
      }
      const inspectRoute = route.match(/^\/api\/projects\/([\w-]+)\/inspect$/);
      if (req.method === "POST" && inspectRoute) {
        const project = this.store.data.projects.find(item => item.id === inspectRoute[1]);
        if (!project) return json(res, 404, { error: "Project not found." });
        project.readiness = await checkReadiness(project, this.store.data.settings, this.workflow.memory, { scope: "inspection" });
        await this.store.save(); return json(res, 200, presentProject(project, this.store.data.settings));
      }
      const prepareRoute = route.match(/^\/api\/projects\/([\w-]+)\/prepare$/);
      if (req.method === "POST" && prepareRoute) {
        const project = this.store.data.projects.find(project => project.id === prepareRoute[1]);
        if (!project) return json(res, 404, { error: "Repository not found." });
        if (this.workflow.busy()) throw new Error("Wait for the running task before changing its setup.");
        const input = z.object({ redetect: z.boolean().optional(), probeModel: z.boolean().optional(), probeGraphWrite: z.boolean().optional() }).parse(await body(req));
        if (input.redetect) await autoConfigure(project);
        await indexRepository(project, this.workflow.local);
        project.readiness = await this.intelligence.whileForeground(() => checkReadiness(project, this.store.data.settings, graphRecallEnabled(this.store.data.settings) && graphAllowed(project) ? this.workflow.memory : this.workflow.local, { probeModel: input.probeModel, probeGraphWrite: input.probeGraphWrite, localReview: project.contextPolicy === "local-only" || project.contextPolicy === "scoped" && !project.allowHostedReview }));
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
        await this.store.save(); return json(res, 200, presentProject(project, this.store.data.settings));
      }
      const contextRoute = route.match(/^\/api\/projects\/([\w-]+)\/(context|analysis)$/);
      if (contextRoute) {
        const project = this.store.data.projects.find(p => p.id === contextRoute[1]);
        if (!project) return json(res, 404, { error: "Repository not found." });
        if (req.method === "GET") return json(res, 200, contextRoute[2] === "analysis" ? { analysis: this.intelligence.view(await this.intelligence.ensure(project)) } : { context: this.workflow.local.projectContext(project.id), policy: project.contextPolicy || "local-only", paths: project.contextPaths || [], visibility: project.visibility || "unknown", allowHostedReview: Boolean(project.allowHostedReview), smartContext: project.smartContext !== false });
        if (req.method === "POST" && contextRoute[2] === "analysis") { await body(req); return json(res, 202, { analysis: await this.intelligence.ensure(project, true) }); }
        if (req.method === "POST") {
          if (this.workflow.busy()) throw new Error("Wait for the running task before changing context permissions.");
          const input = z.object({ goal: z.string().max(6000), preferences: z.string().max(6000), sharePreferences: z.boolean(), policy: z.enum(["local-only", "scoped", "public"]), paths: z.array(z.string().trim().min(1).max(500).refine(p => !p.startsWith("/") && !p.includes("\\") && !p.split("/").some(s => s === ".." || s === ".git") && !/^[A-Za-z]:/.test(p), "Use repository-relative files or folders.")).max(30), allowHostedReview: z.boolean(), smartContext: z.boolean() }).parse(await body(req));
          if (input.policy === "public") { if (await this.intelligence.visibility(project) !== "public") throw new Error("Public access requires a verified public GitHub repository."); project.visibility = "public"; }
          if (input.policy === "scoped" && !input.paths.length) throw new Error("Choose at least one approved source path.");
          this.intelligence.cancel(project.id);
          Object.assign(project, { contextPolicy: input.policy, contextPaths: input.paths, allowHostedReview: input.policy === "local-only" ? false : input.allowHostedReview, smartContext: input.smartContext });
          this.workflow.local.saveProjectContext(project.id, input.goal, input.preferences, input.sharePreferences);
          await this.store.save(); return json(res, 200, { saved: true });
        }
      }
      const overviewRoute = route.match(/^\/api\/projects\/([\w-]+)\/overview$/);
      if (req.method === "GET" && overviewRoute) {
        const project = this.store.data.projects.find(p => p.id === overviewRoute[1]);
        if (!project) return json(res, 404, { error: "Repository not found." });
        await indexRepository(project, this.workflow.local);
        this.workflow.local.reconcile(this.store.data, project.id);
        const overview = await buildProjectOverview(project, this.store.data.runs);
        Object.assign(overview, { source: presentProject(project, this.store.data.settings).source, capabilities: presentProject(project, this.store.data.settings).capabilities });
        const analysis = this.intelligence.view(await this.intelligence.ensure(project));
        const recorded = attachRecordedChecks(overview.summary, overview.claimEvidence, this.workflow.local.recordedEvidence(project.id, overview.commitSha), overview.commitSha);
        return json(res, 200, { ...overview, summary: analysis?.summary || recorded.summary, claimEvidence: analysis?.summary ? analysis.claimEvidence || [] : recorded.claimEvidence, analysis, memory: this.workflow.local.contextRevision(project.id), tests: this.workflow.local.tests(project.id, "all", 1).counts });
      }
      const scanRoute = route.match(/^\/api\/projects\/([\w-]+)\/security-scan$/);
      if (req.method === "POST" && scanRoute) {
        const project = this.store.data.projects.find(p => p.id === scanRoute[1]);
        if (!project) return json(res, 404, { error: "Repository not found." });
        return json(res, 200, scanSummary(await this.security.scan(project)));
      }
      const insightsRoute = route.match(/^\/api\/projects\/([\w-]+)\/(issues|tests|memory\/index)$/);
      if (req.method === "GET" && insightsRoute) {
        const project = this.store.data.projects.find(p => p.id === insightsRoute[1]);
        if (!project) return json(res, 404, { error: "Repository not found." });
        const limit = z.coerce.number().int().min(1).max(100).parse(url.searchParams.get("limit") || 20);
        const offset = z.coerce.number().int().min(0).max(100000).parse(url.searchParams.get("offset") || 0);
        if (insightsRoute[2] === "issues") {
          const [snapshot, github, scan] = await Promise.all([indexRepository(project, this.workflow.local), this.issues.github(project, url.searchParams.get("refresh") === "true"), this.security.latest(project)]);
          const difficulty = z.enum(["all", "easy", "medium", "hard"]).parse(url.searchParams.get("difficulty") || "all");
          const source = z.enum(["all", "github", "local", "security"]).parse(url.searchParams.get("source") || "all");
          const issues = sortIssues([...github.issues, ...securityIssues(scan), ...localIssues(project, this.store.data.runs, snapshot)]);
          const available = url.searchParams.get("available") === "true";
          const filtered = issues.filter(issue => (!available || issue.source === "github" && !issue.assigned && !issue.locked) && (difficulty === "all" || issue.difficulty === difficulty) && (source === "all" || (source === "github" || source === "security" ? issue.source === source : issue.source !== "github" && issue.source !== "security")));
          const { issues: githubIssues, ...githubState } = github;
          return json(res, 200, { issues: filtered.slice(offset, offset + limit), total: filtered.length, counts: Object.fromEntries(["easy", "medium", "hard"].map(level => [level, issues.filter(issue => issue.difficulty === level).length])), github: { ...githubState, count: githubIssues.length }, security: scanSummary(scan) });
        }
        if (insightsRoute[2] === "tests") {
          this.workflow.local.reconcile(this.store.data, project.id);
          const status = z.enum(["all", "passed", "failed"]).parse(url.searchParams.get("status") || "all");
          return json(res, 200, this.workflow.local.tests(project.id, status, limit, offset));
        }
        await indexRepository(project, this.workflow.local);
        this.workflow.local.reconcile(this.store.data, project.id);
        const kind = z.enum(["knowledge", "all", "context", "overview", "accepted", "outcome", "diagnostic", "test", "preference", "intent"]).parse(url.searchParams.get("kind") || "knowledge");
        const query = z.string().max(2000).parse(url.searchParams.get("query") || "");
        return json(res, 200, { ...this.workflow.local.search(project.id, query, kind, limit, offset), revision: this.workflow.local.contextRevision(project.id) });
      }
      const timelineRoute = route.match(/^\/api\/projects\/([\w-]+)\/memory\/timeline$/);
      if (req.method === "GET" && timelineRoute) {
        const project = this.store.data.projects.find(p => p.id === timelineRoute[1]);
        if (!project) return json(res, 404, { error: "Repository not found." });
        const result = buildMemoryTimeline(project, this.store.data.runs, this.store.data.tombstones);
        return json(res, 200, result);
      }
      const pinRoute = route.match(/^\/api\/projects\/([\w-]+)\/memory\/pin$/);
      if (req.method === "POST" && pinRoute) {
        const project = this.store.data.projects.find(p => p.id === pinRoute[1]);
        if (!project) return json(res, 404, { error: "Repository not found." });
        const input = z.object({ id: z.string().min(1).max(2400), pinned: z.boolean() }).parse(await body(req));
        project.pinnedMemories = project.pinnedMemories || [];
        if (input.pinned) {
          if (!project.pinnedMemories.includes(input.id)) project.pinnedMemories.push(input.id);
        } else {
          project.pinnedMemories = project.pinnedMemories.filter(id => id !== input.id);
        }
        await this.store.save();
        this.workflow.local.pin(project.id, input.id, input.pinned);
        return json(res, 200, { success: true, pinnedMemories: project.pinnedMemories });
      }
      const editRoute = route.match(/^\/api\/projects\/([\w-]+)\/memory\/edit$/);
      if (req.method === "POST" && editRoute) {
        const project = this.store.data.projects.find(p => p.id === editRoute[1]);
        if (!project) return json(res, 404, { error: "Repository not found." });
        const input = z.object({ id: z.string().min(1).max(2400), note: z.string().trim().min(1).max(6000) }).parse(await body(req));
        const targetRunId = input.id.startsWith("conv-") ? input.id.slice(5) : input.id;
        const run = this.store.data.runs.find(r => r.projectId === project.id && r.id === targetRunId);
        if (!run) return json(res, 404, { error: "Run convention not found." });
        if (!run.memoryNote?.trim() && !candidateVerified(run)) throw new Error("A new accepted lesson requires matching candidate checks and a completed clean review. Existing historical conventions can still be edited.");
        run.memoryNote = input.note;
        run.updatedAt = new Date().toISOString();
        await this.store.save();
        this.workflow.local.indexRun(run, project);
        return json(res, 200, { success: true, runId: run.id, note: run.memoryNote });
      }
      if (req.method === "POST" && route === "/api/runs") {
        if (this.folders.busy()) throw new Error("Wait for the folder operation to finish before starting a run.");
        const input = z.object({ projectId: z.string(), task: z.string().trim().min(3).max(12_000), kind: z.enum(["change", "ask"]).optional(), securityPackage: z.string().trim().min(1).max(200).optional(), followUpOf: z.string().max(100).optional() })
          .refine(value => value.kind === "ask" || value.task.length >= 10, "Describe the coding change in at least 10 characters.").parse(await body(req));
        const project = this.store.data.projects.find(p => p.id === input.projectId);
        if (!project) return json(res, 404, { error: "Choose a connected repository." });
        // A fix started from a scan finding carries that finding as a check, so the run shows it present at baseline and gone on the candidate.
        const proof = input.securityPackage && input.kind !== "ask" ? findingCheck(await this.security.latest(project), project, input.securityPackage) : null;
        if (input.securityPackage && input.kind !== "ask" && !proof) throw new Error("This dependency finding has no current source-bound verification. Run a new dependency scan before starting its repair.");
        const parent = input.followUpOf && input.kind !== "ask" ? this.store.data.runs.find(r => r.id === input.followUpOf && r.projectId === project.id && r.contribution) : undefined;
        if (input.followUpOf && input.kind !== "ask" && !parent) throw new Error("The pull request this follows could not be found for this repository.");
        if (parent) {
          const current = await this.contributions.sync(parent.contribution!);
          parent.contribution!.status = current;
          await this.store.save();
          if (["closed", "merged"].includes(current.state)) throw new Error(`Pull request #${parent.contribution!.number} is ${current.state}. Refresh Contributions before starting a follow-up.`);
          if (!current.headSha || current.headSha !== parent.contribution!.sha) throw new Error("The pull request branch moved outside this workspace. Its current revision needs verification before starting a follow-up.");
        }
        const created = await this.workflow.create(project, input.task, input.kind, proof ? [proof] : [], parent?.contribution!.sha);
        if (parent) { created.followUpOf = parent.id; await this.store.save(); }
        return json(res, 201, created);
      }
      if (req.method === "POST" && route === "/api/runs/verify") {
        if (this.folders.busy()) throw new Error("Wait for the folder operation to finish before starting a run.");
        const input = z.object({ projectId: z.string().max(100), head: z.string().trim().min(1).max(200), base: z.string().trim().min(1).max(200).optional() }).parse(await body(req));
        const project = this.store.data.projects.find(p => p.id === input.projectId);
        if (!project) return json(res, 404, { error: "Choose a connected repository." });
        return json(res, 201, await this.workflow.createVerify(project, { head: input.head, base: input.base }));
      }
      if (route === "/api/contributions" || route === "/api/contributions/refresh") {
        await this.recoverPublications();
        const opened = () => this.store.data.runs.filter(r => r.contribution);
        const list = (errors: Record<string, string> = {}) => ({ items: opened().map(r => ({ runId: r.id, projectId: r.projectId, projectName: r.projectName, task: r.task.split(/\r?\n/)[0].slice(0, 200), contribution: r.contribution!,
          followUpTask: r.contribution!.status ? followUpTask(r.contribution!, r.contribution!.status) : "", error: errors[r.id] })) });
        if (req.method === "GET" && route === "/api/contributions") return json(res, 200, list());
        if (req.method === "POST" && route === "/api/contributions/refresh") {
          const errors: Record<string, string> = {};
          // One at a time, and only pull requests that can still change.
          for (const r of opened().filter(r => r.contribution!.status?.state !== "merged").slice(0, 60)) {
            try { r.contribution!.status = await this.contributions.sync(r.contribution!); } catch (failure) { errors[r.id] = (failure as Error).message.slice(0, 300); }
          }
          await this.store.save();
          return json(res, 200, list(errors));
        }
      }
      const contributionRoute = route.match(/^\/api\/runs\/([\w-]+)\/contribution$/);
      if (contributionRoute && (req.method === "GET" || req.method === "POST")) {
        await this.recoverPublications();
        const run = this.store.data.runs.find(r => r.id === contributionRoute[1]);
        if (!run) return json(res, 404, { error: "Run not found." });
        const project = this.store.data.projects.find(p => p.id === run.projectId);
        if (!project) return json(res, 404, { error: "Repository not found." });
        if (run.followUpOf) {
          const parent = this.store.data.runs.find(r => r.id === run.followUpOf);
          if (req.method === "GET") return json(res, 200, await this.contributions.previewUpdate(run, parent, project));
          const input = z.object({ action: z.literal("prepare").optional(), title: z.string().trim().min(5).max(200), confirm: z.literal(true).optional(), operationDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(), policyDigest: z.string().regex(/^[a-f0-9]{64}$/), policyConfirmed: z.boolean().optional(), claSigned: z.boolean().optional() })
            .refine(value => value.action === "prepare" || value.confirm === true && Boolean(value.operationDigest), "Publication requires explicit approval of a prepared operation.").parse(await body(req));
          if (this.publishing.has(run.id)) throw new Error("This commit is already being pushed.");
          this.publishing.add(run.id);
          try {
            if (input.action === "prepare") return json(res, 200, await this.contributions.prepareUpdate(run, parent, project, { ...input, message: input.title }));
            const pushed = await this.contributions.update(run, parent, project, { ...input, message: input.title });
            if (!parent!.contribution!.updates?.some(item => item.at > pushed.at)) parent!.contribution!.sha = pushed.sha;
            if (!parent!.contribution!.updates?.some(item => item.runId === pushed.runId && item.sha === pushed.sha)) parent!.contribution!.updates = [...(parent!.contribution!.updates || []), pushed];
            run.contributionUpdate = { sha: pushed.sha, at: pushed.at }; run.updatedAt = pushed.at; await this.store.save();
            return json(res, 201, { ...parent!.contribution!, updated: true });
          } finally { this.publishing.delete(run.id); }
        }
        if (req.method === "GET") return json(res, 200, await this.contributions.preview(run, project));
        // Opening a pull request is public and cannot be taken back, so the request must carry the approved text and an explicit confirmation.
        const input = z.object({ action: z.literal("prepare").optional(), title: z.string().trim().min(5).max(200), body: z.string().max(20_000).refine(value => value.trim().length >= 20, "Describe the contribution in at least 20 characters."), confirm: z.literal(true).optional(), operationDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(), policyDigest: z.string().regex(/^[a-f0-9]{64}$/), policyConfirmed: z.boolean().optional(), claSigned: z.boolean().optional() })
          .refine(value => value.action === "prepare" || value.confirm === true && Boolean(value.operationDigest), "Publication requires explicit approval of a prepared operation.").parse(await body(req));
        if (this.publishing.has(run.id)) throw new Error("A pull request is already being opened for this run.");
        this.publishing.add(run.id);
        try {
          if (input.action === "prepare") return json(res, 200, await this.contributions.prepare(run, project, input));
          run.contribution = await this.contributions.publish(run, project, input); run.updatedAt = new Date().toISOString(); await this.store.save();
        }
        finally { this.publishing.delete(run.id); }
        return json(res, 201, run.contribution);
      }
      const runRoute = route.match(/^\/api\/runs\/([\w-]+)\/action$/);
      if (req.method === "POST" && runRoute) {
        const input = z.object({ action: z.enum(["fix", "remember", "finish", "cancel", "resume"]), note: z.string().trim().max(6000).optional() }).parse(await body(req));
        const run = this.store.data.runs.find(r => r.id === runRoute[1]);
        if (!run) return json(res, 404, { error: "Run not found." });
        await this.workflow.action(run, input.action, input.note); return json(res, 200, run);
      }
      if (req.method === "POST" && route === "/api/memory") {
        const input = z.object({ projectId: z.string(), query: z.string().trim().min(1).max(2000), scope: z.enum(["verified", "diagnostics"]).optional(), source: z.enum(["local", "graph"]).default("local") }).parse(await body(req));
        const project = this.store.data.projects.find(p => p.id === input.projectId);
        if (!project) return json(res, 404, { error: "Repository not found." });
        if (input.source === "graph") {
          if (!graphMemoryEnabled(this.store.data.settings)) throw new Error("Graph access is disabled. Enable graph memory in Connections before searching external records.");
          if (!graphAllowed(project)) throw new Error("Graph memory is available only for projects with verified public-source access. This project's memory stays local.");
          const started = performance.now();
          const tombstones = new Set((this.store.data.tombstones || []).filter(item => item.namespace === project.namespace).map(item => item.uuid));
          const facts = await this.workflow.memory.request<import("./types").Fact[]>("search", project, this.store.data.settings, { query: input.query, scope: input.scope, tombstones: [...tombstones] });
          return json(res, 200, { facts: facts.filter(fact => !tombstones.has(fact.uuid)), elapsedMs: Math.round(performance.now() - started), source: "graph" });
        }
        await indexRepository(project, this.workflow.local);
        this.workflow.local.reconcile(this.store.data, project.id);
        const result = this.workflow.local.search(project.id, input.query, input.scope === "diagnostics" ? "diagnostic" : "knowledge");
        const facts = input.scope === "diagnostics" ? result.documents.map(doc => ({ uuid: doc.id, fact: doc.body, source: [doc.source], kind: "diagnostic", commitSha: doc.commitSha })) : this.workflow.local.facts(project.id, input.query);
        return json(res, 200, { facts, elapsedMs: result.elapsedMs, source: "local" });
      }
      if (req.method === "GET" && route === "/api/memory/journal") return json(res, 200, await this.workflow.journal.summary());
      if (req.method === "POST" && route === "/api/memory/sync") {
        if (this.workflow.busy()) throw new Error("Wait for the current task before retrying memory synchronization.");
        return json(res, 200, await this.workflow.journal.flush(true));
      }
      if (req.method === "POST" && route === "/api/memory/delete") {
        const input = z.object({ projectId: z.string(), uuid: z.string().min(1).max(2400), source: z.enum(["local", "graph"]).default("local") }).parse(await body(req));
        const project = this.store.data.projects.find(p => p.id === input.projectId);
        if (!project) return json(res, 404, { error: "Repository not found." });
        let graphDeleted = false;
        let graphError: string | undefined;
        if (input.source === "graph") {
          if (!graphMemoryEnabled(this.store.data.settings) || !graphAllowed(project)) throw new Error("Graph deletion requires enabled graph memory and verified public-source access. Local records remain available.");
          try {
            const result = await this.workflow.memory.request<{ deleted: string | boolean }>("delete", project, this.store.data.settings, { uuid: input.uuid });
            if (result.deleted !== true && result.deleted !== input.uuid) throw new Error("The graph service did not confirm deletion of this fact.");
            graphDeleted = true;
          } catch (error) { graphError = redact((error as Error).message); }
        }

        // If deleting a convention from a run, clear memoryNote
        const targetRunId = input.uuid.startsWith("conv-") ? input.uuid.slice(5) : (input.uuid.startsWith("outcome-") ? input.uuid.slice(8) : input.uuid);
        const run = this.store.data.runs.find(r => r.projectId === project.id && r.id === targetRunId);
        if (input.source === "local" && run && input.uuid.startsWith("conv-")) {
          delete run.memoryNote;
          run.updatedAt = new Date().toISOString();
        }

        this.workflow.local.remove(project.id, input.uuid);
        this.store.data.tombstones = this.store.data.tombstones || [];
        if (!this.store.data.tombstones.some(t => t.uuid === input.uuid && t.namespace === project.namespace)) {
          this.store.data.tombstones.push({ uuid: input.uuid, namespace: project.namespace, deletedAt: new Date().toISOString() });
        }
        await this.store.save();
        return json(res, 200, {
          deleted: input.source === "local" || graphDeleted, removedFromRecall: true, graphDeleted, scope: graphDeleted ? "graph" : "local",
          detail: input.source === "local" ? "Removed from local recall. Existing external graph copies are not changed." : graphDeleted ? "The graph service confirmed deletion. A local tombstone also excludes this fact from future recall." : "Hidden from future recall by a local tombstone. The external graph copy was not confirmed deleted.",
          ...(graphError ? { error: graphError } : {}),
        });
      }
      if (req.method === "GET" && route === "/api/environment") {
        return json(res, 200, { envFile: path.join(root, ".env.local"), keys: ["GOOGLE_API_KEY", "OPENAI_API_KEY", "AUTOMATECLI_REVIEW_API_KEY", "NEO4J_URI", "NEO4J_PASSWORD"].map(name => ({ name, present: Boolean(process.env[name]) })) });
      }
      const artifactRoute = route.match(/^\/api\/runs\/([\w-]+)\/patch$/);
      const folderRecoveryRoute = route.match(/^\/api\/runs\/([\w-]+)\/folder-recovery$/);
      if (folderRecoveryRoute) {
        const run = this.store.data.runs.find(item => item.id === folderRecoveryRoute[1]);
        if (!run) return json(res, 404, { error: "Run not found." });
        if (req.method === "GET") return json(res, 200, { operations: await this.folders.recoveries(run) });
        if (req.method === "POST") {
          if (this.workflow.busy() || this.folders.busy()) throw Error("Wait for the active operation before restoring original files.");
          const input = z.strictObject({ confirmed: z.literal(true), operationId: z.string().uuid(), expectedRevision: z.number().int().nonnegative(), expectedDigest: z.string().regex(/^[a-f0-9]{64}$/), candidateSha: z.string().regex(/^[a-f0-9]{40,64}$/), snapshotId: z.string().uuid() }).parse(await body(req));
          return json(res, 200, await this.folders.recover(run, input));
        }
      }
      const folderResultRoute = route.match(/^\/api\/runs\/([\w-]+)\/(folder-export|folder-apply)$/);
      if (folderResultRoute) {
        const run = this.store.data.runs.find(item => item.id === folderResultRoute[1]);
        if (!run) return json(res, 404, { error: "Run not found." });
        if (req.method === "GET" && folderResultRoute[2] === "folder-export") {
          const bytes = await this.folders.export(run);
          res.writeHead(200, { "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="automatecli-folder-${run.id.slice(0, 8)}.zip"`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }); res.end(bytes); return;
        }
        if (req.method === "POST" && folderResultRoute[2] === "folder-apply") {
          if (this.workflow.busy() || this.store.data.imports?.some(item => item.status === "running")) throw new Error("Wait for the active task or connection before applying changes.");
          const input = z.object({ candidateSha: z.string().regex(/^[a-f0-9]{40,64}$/), snapshotId: z.string().uuid() }).parse(await body(req));
          const result = await this.folders.apply(run, input);
          return json(res, result.status === "applied" ? 200 : 409, { ...result, ...(result.status !== "applied" ? { error: "Original-folder conflicts prevented a complete apply. " + result.conflicts.map(item => `${item.path}: ${item.reason}`).join("; ") } : {}) });
        }
      }
      const evidenceRoute = route.match(/^\/api\/runs\/([\w-]+)\/evidence\.(json|md)$/);
      if (req.method === "GET" && evidenceRoute) {
        const run = this.store.data.runs.find(r => r.id === evidenceRoute[1]);
        if (!run) return json(res, 404, { error: "Run not found." });
        const text = await readFile(path.join(this.workflow.artifacts(run), `evidence.${evidenceRoute[2]}`), "utf8").catch(error => { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; });
        if (text === undefined) return json(res, 404, { error: "No evidence has been written for this run yet." });
        res.writeHead(200, { "Content-Type": evidenceRoute[2] === "json" ? "application/json; charset=utf-8" : "text/markdown; charset=utf-8", "Content-Disposition": `attachment; filename="automatecli-${run.id.slice(0, 8)}-evidence.${evidenceRoute[2]}"`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }); res.end(text); return;
      }
      if (req.method === "GET" && artifactRoute) {
        const run = this.store.data.runs.find(r => r.id === artifactRoute[1]);
        if (!run) return json(res, 404, { error: "Run not found." });
        const patch = await readFile(path.join(this.workflow.artifacts(run), "candidate.patch"), "utf8").catch(error => { if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new HttpError(404, "No candidate patch has been written for this run yet."); throw error; });
        res.writeHead(200, { "Content-Type": "text/plain", "Content-Disposition": `attachment; filename="automatecli-${run.id.slice(0, 8)}.patch"`, "Cache-Control": "no-store" }); res.end(patch); return;
      }
      return json(res, 404, { error: "Unknown application endpoint." });
    } catch (error) {
      // Request validation reads as field messages; anything else that is a raw low-level error (fetch failed, a bare timeout, ENOENT) gets a sentence with the fix.
      const message = error instanceof z.ZodError ? error.issues.map(issue => issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message).join("; ") : explainError(error);
      const status = statusFor(error);
      // A refused or abandoned body is still arriving; tell the client the connection ends here instead of reading the rest.
      if (!res.headersSent && !res.destroyed) json(res, status, { error: redact(message) }, status === 413 || status === 408 ? { Connection: "close" } : {});
    }
  }
}
