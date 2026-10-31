const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');
const mergeRoot = path.join(__dirname, 'merge');
const normalize = value => value.replace(/\r\n/g, '\n');
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const both = (a, b) => a + '\n' + b;
const incoming = (_a, b) => b;

const resolutions = {
  'patchrecall/server/readiness.ts': [
    (a, b) => a.replace('import { getDefaultRegistry } from "./engines";', b),
    (a, b) => a + '\n}\n\n' + b,
    () => String.raw`    safe("models", "Models & request access", () => !graphActive
      ? codingAccess(settings, Boolean(options.probeModel), options.signal)
      : memory instanceof GraphitiMemoryEngine
        ? googleAccess(settings, Boolean(options.probeModel), options.signal)
        : Promise.resolve({ id: "models", name: "Memory model access", status: "ready", detail: "The selected memory adapter owns its request-access checks." })),`,
  ],
  'patchrecall/server/workflow.ts': [
    (a, b) => b.split('\n')[0] + '\n' + a,
    both,
    (a, b) => a + '\n' + b.split('\n').at(-1),
    (_a, b) => b.replace('await this.event(run, id, detail);', 'await this.event(run, id, detail, true);'),
    (_a, b) => b + '\n    if (!project.contextPolicy) project.contextPolicy = project.visibility === "public" ? "public" : "local-only";\n    assertModelAccess(project, this.store.data.settings);',
    (a, b) => b
      .replace('if (!this.store.data.settings.model)', 'if (!this.store.data.settings.model && this.store.data.settings.codingConnection?.mode !== "account")')
      .replace('Choose an Aider model', 'Choose a coding model')
      .replace('"recall", "edit"', '"recall", ...(kind === "change" && this.shouldPlan(project, this.store.data.settings) ? ["plan"] : []), "edit"'),
    a => '      await this.recall(run, project, failures, signal);\n' + a.slice(a.indexOf('      if (project.smartContext !== false)')).replace('if (project.smartContext !== false)', 'if (this.shouldPlan(project, run.settings))'),
    () => String.raw`        const reviewResult = await measureRun(run, "review", () => reviewEngine.review(run, project, {
          signal, artifactsFolder: this.artifacts(run),
        }), { signal });
        if (reviewResult.reviewedSha !== run.candidateSha || reviewResult.evidence?.coverage === "incomplete") throw new Error("Reviewer returned incomplete evidence or a different candidate revision. No complete review was recorded.");
        if (await git(run.worktree, ["rev-parse", "HEAD"], signal) !== run.candidateSha || await this.candidateGit(run, ["status", "--porcelain"], signal)) throw new Error("The candidate changed during review. No complete review was recorded.");
        run.findings = reviewResult.findings;
        run.reviewedSha = reviewResult.reviewedSha;
        run.reviewEvidence = reviewResult.evidence;
        await this.phase(run, "review", "done", run.findings.length + " review finding(s) · " + run.reviewedSha.slice(0, 8));
      } catch (error) {
        signal.throwIfAborted();
        run.reviewError = redact((error as Error).message);
        run.findings = []; run.reviewedSha = "";
        if (run.settings.reviewPolicy !== "best_effort" && reviewEngine.id !== "none") {
          await this.phase(run, "review", "failed", "Review incomplete: " + run.reviewError);
          throw error;
        }
        if (await git(run.worktree, ["rev-parse", "HEAD"], signal) !== run.candidateSha || await this.candidateGit(run, ["status", "--porcelain"], signal)) throw new Error("The candidate changed during unavailable review. No checked candidate can be retained.");
        await this.phase(run, "review", "skipped", "UNREVIEWED: review was skipped or unavailable. Checks passed; no clean review or approved memory is claimed. " + run.reviewError);
      }
      for (const phase of run.implementationPhases || []) if (phase.status === "applied" && !run.reviewError && !run.findings.length) phase.status = "verified";`,
    (_a, b) => b.replace('true);', 'true);').replace(');', ', true);'),
  ],
  'patchrecall/server/api.ts': [
    both,
    (a, b) => b.split('\n')[0] + '\n' + a
      .replace('engineRegistry: engineRegistrySchema, codingConnection: connectionSchema.optional()', 'engineRegistry: engineRegistrySchema, reviewPolicy: z.enum(["required", "best_effort"]).optional(), codingBaseUrl: endpointSchema.optional(), modelReview: z.object({ baseUrl: endpointSchema.refine(value => !!value, "Set a reviewer endpoint."), model: z.string().trim().max(200) }).optional(), memoryPolicy: z.enum(["required", "optional", "local_only"]).optional(), learning: z.object({ enabled: z.boolean() }).optional(), codingConnection: codingConnectionSchema.optional()'),
    a => '    schemaVersion: data.schemaVersion,\n    imports: data.imports,\n' + a.replace('projects: data.projects,', 'projects: data.projects.map(project => presentProject(project, data.settings)),'),
    () => String.raw`  issues: IssueService;
  intelligence: ProjectIntelligence;
  imports: ProjectImports;
  folders: FolderImports;
  constructor(public store: Store, public origin: string, workflow?: Workflow, intelligence?: ProjectIntelligence) {
    this.issues = new IssueService(store.directory);
    this.intelligence = intelligence || new ProjectIntelligence(store, undefined, undefined, this.issues);
    this.workflow = workflow || new Workflow(store);
    this.repositories = new RepositoryConnector(store.directory);
    this.imports = new ProjectImports(store, this.repositories, async (project, signal) => {
      await indexRepository(project, this.workflow.local, signal);
      project.visibility = await this.intelligence.visibility(project);
      project.contextPolicy ||= project.visibility === "public" ? "public" : "local-only";
      project.smartContext ??= true;
    });
    this.folders = new FolderImports(store);
  }`,
    () => String.raw`      reviewer.checkReadiness
        ? reviewer.checkReadiness(this.store.data.projects[0] || {} as Project, settings).then(item => ({ ready: item.status !== "action_required" && reviewer.id !== "none", detail: item.detail }))
        : Promise.resolve({ ready: false, detail: "Candidate review uses the selected model. It has no separate preflight; its completed evidence is recorded during the run." }),
      !graphMemoryEnabled(settings) ? this.workflow.local.checkReadiness() : this.workflow.memory.checkReadiness`,
    () => '          this.workflow.repairEngine.name,\n          reviewer.name,\n          graphMemoryEnabled(settings) ? "Optional memory graph" : "Persistent local memory",',
    a => a.replace(' : this.store.data);', ' : { ...this.store.data, projects: this.store.data.projects.map(project => presentProject(project, this.store.data.settings)) });'),
    a => a.replace('this.store.data.settings = settings;', 'for (const project of this.store.data.projects) delete project.readiness;\n        this.store.data.settings = settings;'),
    incoming,
    a => '        Object.assign(overview, { source: presentProject(project, this.store.data.settings).source, capabilities: presentProject(project, this.store.data.settings).capabilities });\n' + a,
    a => a,
  ],
  'patchrecall/server/index.ts': [
    a => a.replace('void api.workflow.shutdown().then(() => process.exit(0)', 'void Promise.all([api.workflow.shutdown(), api.imports.shutdown(), api.folders.shutdown()]).then(() => store.save()).then(() => process.exit(0)'),
  ],
  'patchrecall/tests/workflow.test.ts': [both],
};

const recallMethod = String.raw`  private shouldPlan(project: Project, settings: Settings) {
    return project.smartContext !== false && this.getRepairEngine(settings).id !== "automatecli-fixer" && (!this.customRepairEngine || project.smartContext === true);
  }
  private reviewer(project: Project, settings: Settings, generate?: TextGenerator): ReviewEngine {
    return this.customReviewEngine || selectReviewer(settings, project, generate);
  }
  private async recall(run: Run, project: Project, failures: CheckResult[], signal: AbortSignal) {
    await measureRun(run, "context", () => indexRepository({ ...project, path: run.worktree }, this.local, signal), { purpose: "repository-index", signal });
    this.local.reconcile(this.store.data, project.id);
    const graph = graphMemoryEnabled(run.settings) && graphAllowed(project);
    const readiness = await checkReadiness(project, run.settings, graph ? this.memory : this.local, {
      probeModel: true, probeGraphWrite: graph, signal,
      repairEngine: this.getRepairEngine(run.settings), reviewEngine: this.reviewer(project, run.settings),
    });
    project.readiness = readiness; await this.store.save();
    if (!readiness.ready) throw new Error(readiness.items.filter(item => item.status === "action_required").map(item => item.name + ": " + item.detail).join("\n"));
    const observed = failures.map(check => check.command.command + " " + check.command.args.join(" ") + "\n" + check.output.slice(-2000)).join("\n");
    const query = run.task.slice(0, 8000) + (observed ? "\nObserved baseline failures:\n" + observed.slice(0, 4000) : "");
    const tombstones = (this.store.data.tombstones || []).filter(item => item.namespace === project.namespace).map(item => item.uuid);
    run.facts = await measureRun(run, "context", () => this.local.request<Fact[]>("search", project, run.settings, { query, tombstones }, signal), { purpose: "memory-search", signal });
    const localCount = run.facts.length;
    run.recallStatus = run.settings.memoryPolicy === "local_only" ? "disabled" : "recalled";
    const warnings = graph ? readiness.items.filter(emptyMemoryReadiness) : [];
    for (const warning of warnings) await this.event(run, "recall", warning.detail);
    if (warnings.length) run.recallStatus = "unavailable";
    if (graph && !warnings.length) {
      try {
        const facts = await measureRun(run, "context", () => retryTransient(() => this.memory.request<Fact[]>("search", project, run.settings, { query, tombstones }, signal), signal), { purpose: "graph-search", signal });
        const seen = new Set(run.facts.map(fact => fact.uuid));
        run.facts.push(...facts.filter(fact => !seen.has(fact.uuid)));
      } catch (error) {
        signal.throwIfAborted();
        if (run.settings.memoryPolicy !== "optional" && (process.env.PATCHRECALL_ALLOW_EMPTY_MEMORY !== "1" || !isTransientFailure(error))) throw error;
        run.recallStatus = "unavailable";
        await this.event(run, "recall", (run.settings.memoryPolicy === "optional" ? "OPTIONAL MEMORY: graph recall failed; continuing with local evidence. " : "EMPTY MEMORY: transient graph search failed after 3 attempts; the selected fallback permits local evidence. ") + redact((error as Error).message));
      }
    }
    run.contextPacket = measureRunSync(run, "context", () => buildTaskContext(project, run, this.store.data, this.local));
    if (project.contextPolicy === "scoped") run.facts = [];
    await writeFile(path.join(this.artifacts(run), "context-packet.json"), JSON.stringify(run.contextPacket, null, 2));
    const detail = graph
      ? run.recallStatus === "unavailable" ? "Graph recall unavailable; " + localCount + " local fact(s) retained under the selected fallback policy" : run.facts.length + " relevant local and graph fact(s) retrieved"
      : localCount + " relevant local fact(s) retrieved. Graph recall is " + (run.settings.memoryPolicy === "local_only" ? "disabled by policy" : "disabled for this mode or source policy");
    await this.phase(run, "recall", "done", detail);
  }
`;

const report = [];
for (const [file, resolvers] of Object.entries(resolutions)) {
  const auditFile = path.join(mergeRoot, file.replaceAll('/', '__'));
  const original = normalize(fs.readFileSync(auditFile + '.current', 'utf8'));
  if (normalize(fs.readFileSync(path.join(root, file), 'utf8')) !== original) throw new Error('Source changed since the audit: ' + file);
  let index = 0;
  let merged = normalize(fs.readFileSync(auditFile + '.merged', 'utf8')).replace(/<<<<<<<[^\n]*\n([\s\S]*?)\n=======\n([\s\S]*?)\n>>>>>>>[^\n]*/g, (_m, a, b) => {
    const resolve = resolvers[index++]; if (!resolve) throw new Error('Missing resolution: ' + file); return resolve(a, b);
  });
  if (index !== resolvers.length || /^(<<<<<<<|=======|>>>>>>>)/m.test(merged)) throw new Error('Unresolved merge: ' + file);
  if (file.endsWith('/readiness.ts')) {
    merged = merged.replace('import { setTimeout as delay }', 'import { LocalMemory } from "./local-memory";\nimport { selectReviewer } from "./engines/selection";\nimport type { RepairEngine, ReviewEngine } from "./engines/types";\nimport { setTimeout as delay }');
    merged = merged.replace('  scope?: "inspection" | "repair";', '  repairEngine?: RepairEngine;\n  reviewEngine?: ReviewEngine;\n  scope?: "inspection" | "repair";');
    merged = merged.replace('  let inspectable = false;\n  let revision: string | undefined;\n  const safe', '  const graphActive = settings.memoryPolicy !== "local_only" && !(memory instanceof LocalMemory);\n  let inspectable = false;\n  let revision: string | undefined;\n  const safe');
    merged = merged.replace('if (id === "memory") return memoryFailure', 'if (id === "memory" || id === "models" && graphActive) return memoryFailure');
    merged = merged.replace('const engine = getDefaultRegistry().getRepair(settings.engineRegistry?.repair);', 'const engine = options.repairEngine || getDefaultRegistry().getRepair(settings.engineRegistry?.repair);');
    merged = merged.replace('      if (options.localReview || settings.reviewMode !== "greptile") return { id: "greptile", name: "Coding model review", status: "ready", detail: "Review uses the coding model and approved context. Greptile is optional and is not required for this run." };\n      const engine = getDefaultRegistry().getReview(settings.engineRegistry?.review);', '      const engine = options.reviewEngine || selectReviewer(settings, project, undefined, options.localReview);');
    merged = merged.replace('return { id: "greptile", name: "Review account & repository", status: "ready", detail: `${engine.name} ready.` };', 'return { id: "greptile", name: engine.name, status: "warning", detail: "The selected reviewer has no separate access probe. A completed candidate review is recorded during the run." };');
    merged = merged.replace('if (settings.memoryPolicy === "local_only") return { id: "memory"', 'if (settings.memoryPolicy === "local_only" && graphActive) return { id: "memory"');
    // A disabled graph may still be passed by an inspection caller. Local storage is checked without a graph request.
    merged = merged.replace('      return retryTransient(async () => {\n        if (typeof memory.checkReadiness', '      if (settings.memoryPolicy === "local_only" && !(memory instanceof LocalMemory)) return { id: "memory", name: "Local journal only", status: "warning", detail: "Graph recall and synchronization are disabled. Outcomes are saved locally without contacting a memory service." };\n      return retryTransient(async () => {\n        if (typeof memory.checkReadiness');
    merged = merged.replace('if (settings.memoryPolicy === "optional") {', 'if (graphActive && settings.memoryPolicy === "optional") {');
    merged = merged.replace('const key = process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY;', 'const key = credentialValue("GOOGLE_API_KEY") || credentialValue("GEMINI_API_KEY");');
  }
  if (file.endsWith('/workflow.ts')) {
    merged = merged.replace('import { assertModelAccess, allowedContextFile }', 'import { selectReviewer } from "./engines/selection";\nimport { repositoryQuestionContext } from "./engines/question";\nimport { assertModelAccess, allowedContextFile, graphAllowed, graphMemoryEnabled }');
    merged = merged.replace('  private modelText(', recallMethod + '  private modelText(');
    merged = merged.replace('    const engine: RepairEngine = this.project(run).contextPolicy === "scoped"', '    const engine: RepairEngine = run.kind !== "ask" && this.project(run).contextPolicy === "scoped"');
    merged = merged.replace('    metricsFor(run).counters.editExecutions++;\n    return await measureRun(run, "agent"', String.raw`    if (run.kind === "ask" && !this.customRepairEngine && (this.project(run).contextPolicy === "scoped" || engine.id !== "aider")) {
      const context = await repositoryQuestionContext(run.worktree, run.task, this.project(run));
      const answer = await this.modelText(run, run.settings, "Answer this read-only repository question from the supplied reference data. Cite relative file paths, distinguish observations from interpretation and state gaps. Do not use tools or claim tests ran.\nQuestion: " + run.task + "\n" + context, signal, "question");
      return { code: 0, output: answer, answer };
    }
    metricsFor(run).counters.editExecutions++;
    return await measureRun(run, "agent"`);
    merged = merged.replace('const reviewEngine = policyReview ? new ContextReviewEngine(reviewText) : this.customReviewEngine || (run.settings.reviewMode === "greptile" ? this.getReviewEngine(run.settings) : new ContextReviewEngine(reviewText));', 'const reviewEngine = this.reviewer(project, run.settings, reviewText);');
    merged = merged.replace('run.findings.length ? "diagnostic" : "outcome"', 'run.reviewError || run.findings.length ? "diagnostic" : "outcome"');
  }
  if (file.endsWith('/api.ts')) {
    // Coding connections and repository import inputs had the same historical schema name.
    merged = merged.replace('const connectionSchema = z.object({ mode:', 'const codingConnectionSchema = z.object({ mode:');
    merged = merged.replace('import { attachRecordedChecks }', 'import { graphAllowed, graphMemoryEnabled } from "./context-policy";\nimport { selectReviewer } from "./engines/selection";\nimport { attachRecordedChecks }');
    merged = merged.replace('const reviewer = this.workflow.getReviewEngine(settings);', 'const reviewer = selectReviewer(settings, this.store.data.projects[0]);');
    merged = merged.replace('await checkReadiness(project, this.store.data.settings, this.workflow.local, { probeModel: input.probeModel, localReview: project.contextPolicy === "local-only" || project.contextPolicy === "scoped" && !project.allowHostedReview })', 'await checkReadiness(project, this.store.data.settings, graphMemoryEnabled(this.store.data.settings) && graphAllowed(project) ? this.workflow.memory : this.workflow.local, { probeModel: input.probeModel, probeGraphWrite: input.probeGraphWrite, localReview: project.contextPolicy === "local-only" || project.contextPolicy === "scoped" && !project.allowHostedReview })');
    merged = merged.replace('        if (this.store.data.settings.memoryPolicy === "local_only") throw new Error("Graph search is disabled in local journal mode. Local records remain available below.");\n', '');
  }
  fs.writeFileSync(path.join(root, file), merged);
  report.push({file, conflictsResolved:index, before:digest(original), after:digest(merged)});
}
fs.writeFileSync(path.join(__dirname, 'application-resolution.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report.map(({file, conflictsResolved})=>({file, conflictsResolved})), null, 2));
