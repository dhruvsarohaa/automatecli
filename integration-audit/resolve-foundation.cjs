const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.resolve(__dirname, '..');
const mergeRoot = path.join(__dirname, 'merge');
const rows = JSON.parse(fs.readFileSync(path.join(mergeRoot, 'results.json'), 'utf8'));
const normalize = text => text.replace(/\r\n/g, '\n');
const digest = text => crypto.createHash('sha256').update(text).digest('hex');
const both = (current, incoming) => current + '\n' + incoming;
const current = value => value;

const resolutions = {
  'patchrecall/server/types.ts': [
    (a, b) => a.replace('  editorModel?: string;\n};', '  editorModel?: string;\n' + b.replace('  engineRegistry?: EngineRegistrySettings;\n', '') + '\n};'),
    (a, b) => a.slice(0, a.indexOf('\n};')) + '\n' + b
      .replace('status: "pending" | "synced" | "local_only"', 'status: "local" | "pending" | "synced" | "local_only"')
      .replace('"recall" | "edit"', '"recall" | "plan" | "edit"'),
    (a, b) => both(a, b.replace('  reviewError?: string;\n', '')),
    () => 'export type StoreData = { schemaVersion?: number; settings: Settings; projects: Project[]; runs: Run[]; tombstones?: FactTombstone[]; imports?: ImportOperation[]; revision?: number; runPage?: { total: number; offset: number; limit: number; hasMore: boolean }; persistence?: { status: "healthy" | "error"; error?: string; lastSavedAt?: string; measurements?: import("./run-metrics").OperationStats } };',
  ],
  'patchrecall/server/env.ts': [
    both,
    () => 'export function aiderEnvironment(model?: string, connectionOrUrl?: CodingConnection | string): Record<string, string> {\n  const connection = typeof connectionOrUrl === "string" ? undefined : connectionOrUrl;\n  const baseUrl = typeof connectionOrUrl === "string" ? connectionOrUrl : connection?.baseUrl;',
    () => String.raw`  for (const name of ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "OPENROUTER_API_KEY"] as const) {
    const value = credentialValue(name); if (value) env[name] = value;
  }
  if (model?.startsWith("ollama")) {
    const endpoint = baseUrl || process.env.OLLAMA_API_BASE || "http://127.0.0.1:11434";
    env.OLLAMA_API_BASE = modelEndpoint(endpoint).href.replace(/\/$/, "");
    if (process.env.OLLAMA_API_KEY) env.OLLAMA_API_KEY = process.env.OLLAMA_API_KEY;
  } else if (baseUrl) {
    if (!model?.startsWith("openai/")) throw new Error("A custom coding endpoint requires an openai/ or ollama_chat/ model identifier.");
    env.OPENAI_API_BASE = modelEndpoint(baseUrl).href.replace(/\/$/, "");
    if (!env.OPENAI_API_KEY && ["localhost", "127.0.0.1", "[::1]"].includes(new URL(baseUrl).hostname)) env.OPENAI_API_KEY = "local-endpoint";
  }
  if (connection?.mode === "local") {
    delete env.GOOGLE_API_KEY; delete env.GEMINI_API_KEY; delete env.ANTHROPIC_API_KEY; delete env.OPENROUTER_API_KEY;
    env.OPENAI_API_KEY = "local-not-required";`,
    (a, b) => a + '\n' + b.replace('"GREPTILE_API_KEY", ', ''),
    current,
  ],
  'patchrecall/server/engines/aider.ts': [
    both,
    (a, b) => a.split('\n')[0] + '\n' + b,
    () => '      env: aiderEnvironment(run.settings.model, run.settings.codingConnection || run.settings.codingBaseUrl),',
    (a, b) => b + '\n' + a.slice(a.indexOf('    if (settings.codingConnection')),
  ],
  'patchrecall/server/engines/registry.ts': [both],
  'patchrecall/server/project-overview.ts': [
    a => a.replace('Project, Run', 'Project, ProjectCapabilities, ProjectSource, Run'),
  ],
  'patchrecall/server/store.ts': [both],
  'patchrecall/server/memory-journal.ts': [
    () => '    if (!["local", "pending", "synced", "local_only"].includes(r.status as string)) return false;',
    a => a.replace('receipt.status === "local"', '["local", "local_only"].includes(receipt.status)'),
    () => '      receipt: { id, kind: classification, status: run.settings.memoryPolicy === "local_only" ? "local_only" : run.settings.memoryMode === "hybrid" && graphAllowed(original) ? "pending" : "local", createdAt: now(), attempts: 0 }, runId: run.id, project, settings: run.settings,',
    () => '    await this.reconcile();\n    if (this.store.data.settings.memoryMode !== "hybrid" || this.store.data.settings.memoryPolicy === "local_only") return this.summary();',
  ],
  'patchrecall/server/memory-timeline.ts': [
    () => 'import type { FactTombstone, MemoryReceipt, Project, Run } from "./types";',
    (_a, b) => b,
    current,
    a => a.replace('run.reviewedSha && run.reviewedSha', 'run.reviewedSha && !run.reviewError && run.reviewedSha'),
  ],
  'patchrecall/tests/engines.test.ts': [
    () => '  assert.deepEqual(registered.repair, ["aider", "account-cli", "automatecli-fixer"]);\n  assert.deepEqual(registered.review, ["greptile", "local-model", "automatecli-reviewer", "none"]);',
  ],
};

const report = [];
for (const row of rows) {
  if (!row.changed || (row.conflicts && !resolutions[row.file])) continue;
  const fileRoot = path.join(mergeRoot, row.file.replaceAll('/', '__'));
  const original = normalize(fs.readFileSync(fileRoot + '.current', 'utf8'));
  const live = normalize(fs.readFileSync(path.join(root, row.file), 'utf8'));
  if (original !== live) throw new Error('Source changed since the audit: ' + row.file);
  let index = 0;
  let merged = normalize(fs.readFileSync(fileRoot + '.merged', 'utf8')).replace(
    /<<<<<<<[^\n]*\n([\s\S]*?)\n=======\n([\s\S]*?)\n>>>>>>>[^\n]*/g,
    (_match, a, b) => {
      const resolver = resolutions[row.file]?.[index++];
      if (!resolver) throw new Error('Missing conflict resolution: ' + row.file);
      return resolver(a, b);
    },
  );
  if (index !== row.conflicts || /^(<<<<<<<|=======|>>>>>>>)/m.test(merged)) throw new Error('Unresolved merge: ' + row.file);
  if (row.file.endsWith('/engines/aider.ts')) {
    merged = merged.replaceAll('aiderEnvironment(settings.model, settings.codingBaseUrl)', 'aiderEnvironment(settings.model, settings.codingConnection || settings.codingBaseUrl)');
    merged = merged.replace('...(run.settings.aiderArchitect ?', '...(!asking && run.settings.aiderArchitect ?');
  }
  fs.writeFileSync(path.join(root, row.file), merged);
  report.push({ file: row.file, conflictsResolved: index, before: digest(original), after: digest(merged) });
}
fs.writeFileSync(path.join(__dirname, 'foundation-resolution.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report.map(({file, conflictsResolved}) => ({file, conflictsResolved})), null, 2));
