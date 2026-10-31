import path from "node:path";
import { allowedContextFile } from "./context-policy";
import { readableRepositoryFile } from "./repository-context";
import type { RepositorySnapshot } from "./repository-context";
import type { Project } from "./types";
import { sourceImports, type SourceDeclaration } from "./repository-symbols";

type EvidenceKind = "manifest" | "entrypoint" | "source" | "test" | "configuration" | "documentation";
export type EvidenceRole = "configuration" | "entrypoint" | "screen" | "route" | "service" | "storage" | "test" | "documentation" | "source";
export type EvidenceConnection = { from: string; to: string; kind: "import" | "declared entry" | "HTML entry" | "HTTP reference"; line: number; reference: string; primary?: boolean; qualification?: string };
export type EvidenceSection = { startLine: number; endLine: number; startColumn: number; endColumn: number; text: string };
export const evidenceRoles: EvidenceRole[] = ["configuration", "entrypoint", "screen", "route", "service", "storage", "test", "source", "documentation"];
export type RepositoryAudit = {
  sha: string;
  files: { path: string; kind: EvidenceKind; roles: EvidenceRole[]; excerpt: string; sections: EvidenceSection[]; symbols?: SourceDeclaration[]; truncated: boolean }[];
  connections: EvidenceConnection[];
  workflows: { start: string; steps: string[]; tests: string[]; qualification: string }[];
  coverage: { eligible: number; read: number; selected: number; missingRoles: EvidenceRole[] };
  languages: RepositorySnapshot["languages"];
  modules: RepositorySnapshot["modules"];
  structure: string[];
  limited: boolean;
  limitations: string[];
};

function kind(file: string): EvidenceKind {
  if (/(?:^|\/)(?:package\.json|pyproject\.toml|Cargo\.toml|go\.mod|pom\.xml|build\.gradle(?:\.kts)?|requirements[^/]*\.txt|[^/]+\.csproj)$/i.test(file)) return "manifest";
  if (/(?:^|\/)(?:tests?|__tests__)(?:\/|\.)|[._](?:test|spec)\.|(?:^|\/)test_[^/]+\.py$/i.test(file)) return "test";
  if (/(?:^|\/)(?:index|main|app|server|route)\.[^.]+$/i.test(file)) return "entrypoint";
  if (/\.(?:md|markdown|rst|txt)$/i.test(file)) return "documentation";
  if (/\.(?:[cm]?[jt]sx?|py|java|kt|go|rs|cs|cpp|c|swift|rb)$/i.test(file) && !/(?:^|\/)[^/]*config\./i.test(file)) return "source";
  return "configuration";
}

export function rolesFor(file: string, text = ""): EvidenceRole[] {
  const category = kind(file);
  if (category === "test" || category === "documentation") return [category];
  const roles = new Set<EvidenceRole>();
  if (category === "manifest" || category === "configuration" || /(?:config|settings)\.[^/]+$/i.test(file)) roles.add("configuration");
  if (category === "entrypoint" || /(?:^|\/)(?:manage\.py|wsgi\.py|asgi\.py|__main__\.py|Program\.cs)$/i.test(file)) roles.add("entrypoint");
  if (/(?:^|\/)(?:screens?|pages?|views?)(?:\/|\.)|(?:^|\/)(?:App|page|layout)\.[cm]?[jt]sx?$/i.test(file)) roles.add("screen");
  if (/(?:^|\/)(?:routes?|controllers?)(?:\/|\.)|(?:handler|controller|router)\.[^/]+$/i.test(file) || /\b(?:app|router)\.(?:get|post|put|delete|patch|route)\s*\(|\b(?:path|pathname)\s*===?\s*["']\//.test(text)) roles.add("route");
  if (/(?:^|\/)(?:services?|clients?|workers?)(?:\/|\.)|(?:service|engine|core|worker)\.[^/]+$/i.test(file)) roles.add("service");
  if (/(?:^|\/)(?:models?|schemas?|storage|stores?|repositories|migrations?|db|database)(?:\/|\.)|(?:storage|store|schema|repository|database)\.[^/]+$/i.test(file) || /\b(?:indexedDB|localStorage|DatabaseSync|createTable|mongoose\.model|sqlite3)\b|CREATE\s+TABLE/i.test(text)) roles.add("storage");
  return roles.size ? [...roles] : ["source"];
}

function sectionsFor(text: string, roles: EvidenceRole[], budget: number, references: { value: string; score: number }[]): EvidenceSection[] {
  const lineStarts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") lineStarts.push(i + 1);
  const position = (offset: number) => {
    let low = 0, high = lineStarts.length;
    while (low + 1 < high) { const mid = (low + high) >>> 1; if (lineStarts[mid] <= offset) low = mid; else high = mid; }
    return { line: low + 1, column: offset - lineStarts[low] + 1 };
  };
  const section = (start: number, end: number): EvidenceSection => {
    const a = position(start), b = position(Math.max(start, end - 1));
    return { startLine: a.line, endLine: b.line, startColumn: a.column, endColumn: b.column, text: text.slice(start, end) };
  };
  if (text.length <= budget) return [section(0, text.length)];
  const anchors: { offset: number; score: number }[] = [{ offset: 0, score: 1 }];
  const patterns: [RegExp, number][] = [
    [/\b(?:app|router)\.(?:get|post|put|patch|delete|route|use)\s*\(|\bfetch\s*\(|\baxios\.(?:get|post|put|delete)\s*\(|case\s+["']\/|(?:path|pathname|url)\s*===?\s*["']\//g, 12],
    [/\b(?:indexedDB|localStorage|DatabaseSync|sqlite3)\b|CREATE\s+TABLE|\b(?:model|table|schema)\s*\(/g, roles.includes("storage") ? 12 : 7],
    [/\b(?:test|it|describe|assert|expect)\s*[.(]|\bdef\s+test_/g, roles.includes("test") ? 12 : 4],
    [/\bexport\s+(?:default\s+)?(?:async\s+)?function\b|\b(?:async\s+)?def\s+\w+|\bclass\s+\w+|\bexport\s+(?:async\s+)?(?:const|class)\s+/g, 7],
    [/<(?:h1|h2|main|form|Route)\b|\bcreateRoot\s*\(|\b(?:app|server)\.listen\s*\(/g, 10],
    [/["'](?:scripts|dependencies|main|module|bin|exports|paths)["']\s*:|\[(?:project|tool\.)|\b(?:entry|input|routes)\s*:/g, roles.includes("configuration") ? 12 : 3],
  ];
  for (const [pattern, score] of patterns) {
    let count = 0;
    for (const match of text.matchAll(pattern)) { anchors.push({ offset: match.index!, score }); if (++count >= 200) break; }
  }
  for (const reference of references.slice(0, 30)) {
    const offset = text.indexOf(reference.value); if (offset >= 0) anchors.push({ offset, score: reference.score });
  }
  anchors.sort((a, b) => b.score - a.score || a.offset - b.offset);
  const spans: { start: number; end: number }[] = [];
  const width = Math.floor((budget - 10) / 3);
  for (const anchor of anchors) {
    if (spans.some(span => anchor.offset >= span.start && anchor.offset < span.end)) continue;
    const lineStart = text.lastIndexOf("\n", Math.max(0, anchor.offset - 120));
    const start = Math.max(0, lineStart >= anchor.offset - 240 ? lineStart + 1 : anchor.offset - 120);
    spans.push({ start, end: Math.min(text.length, start + width) });
    if (spans.length === 3) break;
  }
  // Include a later region even when a large, unfamiliar file has no recognized declarations.
  if (spans.length < 3 && !spans.some(span => span.end === text.length)) spans.push({ start: Math.max(0, text.length - width), end: text.length });
  spans.sort((a, b) => a.start - b.start);
  const merged: typeof spans = [];
  for (const span of spans) { const previous = merged.at(-1); if (previous && span.start <= previous.end) previous.end = Math.max(previous.end, span.end); else merged.push({ ...span }); }
  return merged.map(span => section(span.start, span.end));
}

type AuditOptions = { connections?: EvidenceConnection[]; complete?: Set<string>; limitations?: string[]; eligible?: number; declarations?: Map<string, SourceDeclaration[]> };
// Selection is deliberately bounded. Import and endpoint evidence suggests a
// workflow to inspect; it does not establish runtime execution or passing tests.
export function auditRepository(snapshot: RepositorySnapshot, project: Project, options: AuditOptions = {}): RepositoryAudit {
  const eligible = Object.keys(snapshot.texts).filter(file => readableRepositoryFile(file) && allowedContextFile(project, file));
  const paths = new Set(eligible);
  const connections = (options.connections || []).filter(edge => paths.has(edge.from) && paths.has(edge.to));
  const roles = new Map(eligible.map(file => [file, rolesFor(file, snapshot.texts[file])]));
  for (const edge of connections) if (edge.kind === "declared entry" || edge.kind === "HTML entry") roles.get(edge.to)!.push("entrypoint");
  const importance = (file: string) => connections.reduce((sum, edge) => {
    const dataBoundary = edge.to === file && roles.get(file)!.includes("storage") && roles.get(edge.from)!.some(role => ["entrypoint", "screen", "route", "service"].includes(role));
    return sum + (edge.to === file && edge.primary ? 1000 : 0) + (dataBoundary ? 50 : 0) + (edge.from === file || edge.to === file ? 1 : 0);
  }, 0) + (/\b(?:indexedDB|DatabaseSync|sqlite3|IDBDatabase)\b|CREATE\s+TABLE/i.test(snapshot.texts[file]) ? 10 : 0);
  eligible.sort((a, b) => importance(b) - importance(a) || a.split("/").length - b.split("/").length || a.localeCompare(b));
  const selected = new Set<string>();
  // Reserve room for each part of a workflow before filling remaining slots.
  for (let round = 0; round < 2; round++) for (const role of evidenceRoles) {
    if (round && ["source", "documentation"].includes(role)) continue;
    const file = role === "documentation" && round === 0 && snapshot.readmePath && eligible.includes(snapshot.readmePath) ? snapshot.readmePath : eligible.find(file => roles.get(file)!.includes(role) && !selected.has(file));
    if (file) selected.add(file);
  }
  // Keep the important source chain together rather than selecting isolated
  // high-degree modules. Prefer endpoint and data boundaries over UI utilities.
  for (const start of [...selected].filter(file => roles.get(file)!.some(role => role === "entrypoint" || role === "screen"))) {
    const seen = new Set([start]); let current = start;
    for (let depth = 0; depth < 6 && selected.size < 22; depth++) {
      const weight = (edge: EvidenceConnection) => (edge.kind === "HTTP reference" ? 10000 : 0) + roles.get(edge.to)!.reduce((sum, role) => sum + (["storage", "service", "route", "screen"].includes(role) ? 100 : 0), 0) + importance(edge.to);
      const edge = connections.filter(edge => edge.from === current && !seen.has(edge.to) && !roles.get(edge.to)!.includes("test")).sort((a, b) => weight(b) - weight(a) || a.to.localeCompare(b.to))[0];
      if (!edge) break;
      selected.add(edge.to); seen.add(edge.to); current = edge.to;
    }
  }
  for (const file of eligible) { if (selected.size >= 24) break; selected.add(file); }
  const files: RepositoryAudit["files"] = [];
  let remaining = 32000;
  for (const file of selected) {
    if (files.length >= 24 || remaining < 64) break;
    // Fair allocation prevents the first categories from consuming the packet.
    const budget = Math.min(2400, Math.floor(remaining / Math.min(10, selected.size - files.length)));
    const text = snapshot.texts[file], fileRoles = [...new Set(roles.get(file)!)];
    const references = connections.filter(edge => edge.from === file || edge.to === file && edge.kind === "HTTP reference").map(edge => ({ value: edge.reference, score: edge.kind === "HTTP reference" ? 18 : 4 }));
    const sections = sectionsFor(text, fileRoles, budget, references);
    const excerpt = sections.map(section => section.text).join("\n...\n");
    const symbols = (options.declarations?.get(file) || (text.length < 12000 ? sourceImports(file, text).declarations : [])).filter(symbol => sections.some(section => symbol.startLine <= section.endLine && symbol.endLine >= section.startLine)).slice(0, 32);
    files.push({ path: file, kind: kind(file), roles: fileRoles, excerpt, sections, symbols, truncated: excerpt.length < text.length || (!options.complete?.has(file) && text.length >= 12000) });
    remaining -= excerpt.length;
  }
  const chosen = new Set(files.map(file => file.path));
  const selectedConnections = connections.filter(edge => chosen.has(edge.from) && chosen.has(edge.to)).slice(0, 120);
  const workflows: RepositoryAudit["workflows"] = [];
  for (const start of files.filter(file => file.roles.some(role => ["entrypoint", "screen", "route"].includes(role)) && !file.roles.includes("test"))) {
    let visits = 0;
    const score = (steps: string[]) => steps.length + (steps.some(file => roles.get(file)!.includes("storage")) ? 5 : 0) + (steps.some(file => roles.get(file)!.includes("service")) ? 3 : 0) + (selectedConnections.some(edge => edge.kind === "HTTP reference" && steps.includes(edge.from) && steps.includes(edge.to)) ? 5 : 0);
    const walk = (steps: string[]): string[] => {
      if (steps.length >= 7 || ++visits > 512) return steps;
      let best = steps;
      for (const edge of selectedConnections.filter(edge => edge.from === steps.at(-1) && !steps.includes(edge.to) && !roles.get(edge.to)!.includes("test"))) {
        const branch = walk([...steps, edge.to]); if (score(branch) > score(best)) best = branch;
      }
      return best;
    };
    const steps = walk([start.path]);
    if (steps.length < 2 || workflows.some(workflow => steps.every(file => workflow.steps.includes(file)))) continue;
    workflows.push({ start: start.path, steps, tests: [...new Set(selectedConnections.filter(edge => roles.get(edge.from)!.includes("test") && steps.includes(edge.to)).map(edge => edge.from))], qualification: "Static references only: imports and matching endpoint paths indicate connections, not verified call order, configured origins or runtime behavior." });
    if (workflows.length === 6) break;
  }
  const missingRoles = evidenceRoles.filter(role => role !== "source" && role !== "documentation" && !files.some(file => file.roles.includes(role)));
  const limited = snapshot.truncated || (options.eligible || eligible.length) > files.length || files.some(file => file.truncated) || (options.limitations?.length || 0) > 0;
  return {
    sha: snapshot.sha, files, connections: selectedConnections, workflows,
    coverage: { eligible: options.eligible ?? eligible.length, read: eligible.length, selected: files.length, missingRoles }, languages: snapshot.languages,
    modules: snapshot.modules.filter(module => allowedContextFile(project, path.posix.join(module.path, "package.json"))).slice(0, 16).map(module => ({
      ...module, name: module.name.slice(0, 200), description: module.description.slice(0, 1000),
      scripts: Object.fromEntries(Object.entries(module.scripts).slice(0, 12).map(([name, command]) => [name.slice(0, 80), command.slice(0, 400)])),
      dependencies: module.dependencies.slice(0, 24).map(dependency => dependency.slice(0, 160)),
    })),
    structure: [...new Set(snapshot.files.filter(file => allowedContextFile(project, file)).map(file => file.includes("/") ? file.split("/")[0] + "/" : file))].slice(0, 40),
    limited,
    limitations: [
      snapshot.readmePath && snapshot.texts[snapshot.readmePath]?.trim() ? "README documentation is reference material, not proof of behavior." : "No readable README was found; this overview uses committed source, configuration and tests instead.",
      ...(limited ? ["Evidence is sampled: at most 24 files, 2,400 excerpt characters per file and 32,000 excerpt characters total. Selected sections include line/column references; gaps and partial lines are omitted."] : []),
      ...(missingRoles.length ? [`Not established in the selected evidence: ${missingRoles.join(", ")}. Missing evidence does not prove these features are absent.`] : []),
      ...(options.limitations || []),
      "Connections are static references. Dynamic dispatch, computed URLs, aliases and unsupported language constructs may remain unresolved.",
      "Static inspection only. No setup, test commands, services or runtime behavior were executed or verified by this audit.",
    ],
  };
}

export { localRepositorySummary } from "./repository-summary";
