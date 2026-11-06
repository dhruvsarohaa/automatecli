import path from "node:path";
import { allowedContextFile } from "./context-policy";
import { execute, redact } from "./process";
import { gitEnvironment } from "./env";
import { readableRepositoryFile, type RepositorySnapshot } from "./repository-context";
import { sourceImports, type SourceDeclaration } from "./repository-symbols";
import { auditRepository, evidenceRoles, rolesFor, type EvidenceConnection } from "./repository-audit";
import type { RepositoryMap } from "./repository-map";
import type { Project } from "./types";

const extensions = ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts", ".py", "/index.ts", "/index.tsx", "/index.js", "/__init__.py"];
const maxReads = 96, maxBytes = 6_000_000, maxFileBytes = 500_000;
type Entry = { file: string; size: number; blob: string; mode: string };
const lineAt = (text: string, offset: number) => 1 + (text.slice(0, offset).match(/\n/g)?.length || 0);

// Read object contents, never a worktree path. stdout preserves leading blank
// lines so evidence locations still refer to the committed source.
async function committed(project: Project, args: string[], signal?: AbortSignal) {
  const result = await execute({ command: "git", args }, { cwd: project.path, inheritEnv: false, env: gitEnvironment(), signal, timeoutMs: 30000 });
  if (result.code !== 0) throw new Error("Cannot read committed repository evidence.");
  return result.stdout;
}

function resolveImport(file: string, reference: string, paths: Set<string>, snapshot: RepositorySnapshot) {
  const bases: string[] = [];
  if (file.endsWith(".py") && reference.startsWith(".")) {
    const dots = reference.match(/^\.+/)![0].length;
    bases.push(path.posix.join(path.posix.dirname(file), "../".repeat(dots - 1), reference.slice(dots).replaceAll(".", "/")));
  } else if (reference.startsWith(".")) bases.push(path.posix.join(path.posix.dirname(file), reference));
  else if (reference.startsWith("@/") || reference.startsWith("~/")) bases.push("src/" + reference.slice(2), reference.slice(2));
  else if (file.endsWith(".py")) bases.push(reference.replaceAll(".", "/"));
  else {
    const module = snapshot.modules.find(module => reference === module.name || reference.startsWith(module.name + "/"));
    if (module) bases.push(path.posix.join(module.path, "package.json"));
  }
  return bases.flatMap(base => [base, base.replace(/\.[cm]?js$/, "")].flatMap(base => extensions.map(extension => path.posix.normalize(base + extension)))).find(candidate => paths.has(candidate));
}

function declaredEntries(file: string, text: string, paths: Set<string>) {
  const references = new Map<string, boolean>();
  if (path.posix.basename(file) === "package.json") {
    try {
      const pkg = JSON.parse(text);
      const visit = (value: unknown, primary: boolean) => {
        if (typeof value === "string") for (const match of value.matchAll(/(?:^|[\s="'])(\.?\/?[\w@./-]+\.(?:[cm]?[jt]sx?|py))(?=$|[\s"';])/g)) references.set(match[1], primary || references.get(match[1]) || false);
        else if (value && typeof value === "object") for (const child of Object.values(value)) visit(child, primary);
      };
      for (const value of [pkg.main, pkg.module, pkg.bin, pkg.exports]) visit(value, true);
      for (const [name, command] of Object.entries(pkg.scripts || {})) visit(command, /^(?:start|dev|serve)(?::|$)/.test(name));
    } catch { /* Invalid declarations do not establish entry points. */ }
  }
  if (file.endsWith(".html")) for (const match of text.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/g)) references.set(match[1], true);
  return [...references].flatMap(([reference, primary]) => {
    const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), reference.replace(/^\//, "")));
    return paths.has(target) ? [{ target, reference, primary }] : [];
  });
}

function endpoints(file: string, parsed: ReturnType<typeof sourceImports>) {
  const requests = parsed.http.filter(endpoint => endpoint.kind === "request"), routes = parsed.http.filter(endpoint => endpoint.kind === "route");
  const nextRoute = file.match(/(?:^|\/)(?:src\/)?app\/(.+)\/route\.[cm]?[jt]s$/);
  if (nextRoute && !/[\[\]()]/.test(nextRoute[1])) routes.push({ value: "/" + nextRoute[1], line: 1, kind: "route" });
  return { requests, routes };
}

export async function collectRepositoryEvidence(snapshot: RepositorySnapshot, project: Project, map?: RepositoryMap, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (!snapshot.sha) return auditRepository(snapshot, project);
  const tree = await committed(project, ["ls-tree", "-r", "-l", "-z", "--full-tree", snapshot.sha], signal);
  const entries: Entry[] = tree.split("\0").filter(Boolean).map(record => {
    const tab = record.indexOf("\t"), [mode, type, blob, size] = record.slice(0, tab).trim().split(/\s+/);
    return { file: record.slice(tab + 1), mode: type === "blob" ? mode : "submodule", size: Number(size) || 0, blob };
  }).filter(entry => readableRepositoryFile(entry.file) && allowedContextFile(project, entry.file));
  const eligible = entries.filter(entry => ["100644", "100755"].includes(entry.mode) && entry.size <= maxFileBytes);
  const paths = new Set(eligible.map(entry => entry.file)), byPath = new Map(eligible.map(entry => [entry.file, entry]));
  const queue = new Map<string, number>(), texts: Record<string, string> = {}, complete = new Set<string>(), visited = new Set<string>();
  const declarations = new Map<string, SourceDeclaration[]>();
  const endpointFiles: ({ file: string } & ReturnType<typeof endpoints>)[] = [];
  const connections: EvidenceConnection[] = [], limitations: string[] = [];
  const priority = (file: string, score: number) => { if (paths.has(file) && !visited.has(file)) queue.set(file, Math.max(score, queue.get(file) || 0)); };
  const sorted = [...paths].sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b));
  // Reserve two seeds for every role. Remaining files enter through connections
  // first; alphabetic source inventory is only a final fallback.
  for (const file of sorted) priority(file, 1);
  for (const role of evidenceRoles) for (const file of sorted.filter(file => rolesFor(file).includes(role)).slice(0, 2)) priority(file, 110);
  for (const file of sorted.filter(file => /(?:^|\/)(?:package\.json|pyproject\.toml|index\.html|tsconfig\.json)$/i.test(file)).slice(0, 12)) priority(file, 120);
  const add = (from: string, to: string, kind: EvidenceConnection["kind"], reference: string, text: string, line?: number, details: Pick<EvidenceConnection, "primary" | "qualification"> = {}) => {
    if (from === to || !paths.has(from) || !paths.has(to)) return;
    if (!connections.some(edge => edge.from === from && edge.to === to && edge.kind === kind)) connections.push({ from, to, kind, reference, line: line ?? lineAt(text, Math.max(0, text.indexOf(reference))), ...details });
    const roles = rolesFor(to);
    priority(to, details.primary ? 125 : roles.includes("storage") ? 115 : roles.includes("service") ? 105 : roles.includes("screen") ? 104 : 100);
  };
  let bytes = 0, failures = 0;
  while (queue.size && visited.size < maxReads) {
    signal?.throwIfAborted();
    const batch = [...queue].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, Math.min(4, maxReads - visited.size)).map(([file]) => byPath.get(file)!);
    const wanted = batch.filter(entry => {
      queue.delete(entry.file); visited.add(entry.file);
      if (bytes + entry.size > maxBytes) return false;
      bytes += entry.size; return true;
    });
    const results = await Promise.allSettled(wanted.map(async entry => {
      const body = await committed(project, ["cat-file", "blob", entry.blob], signal);
      if (body.includes("\0") || /-----BEGIN [\w ]*PRIVATE KEY-----/.test(body)) return;
      return { file: entry.file, text: redact(body) };
    }));
    for (const result of results) {
      signal?.throwIfAborted();
      if (result.status === "rejected" || !result.value) { failures++; continue; }
      const { file, text } = result.value; texts[file] = text; complete.add(file);
      const parsed = sourceImports(file, text);
      declarations.set(file, parsed.declarations);
      endpointFiles.push({ file, ...endpoints(file, parsed) });
      for (const reference of parsed.references) {
        const target = resolveImport(file, reference.value, paths, snapshot); if (target) add(file, target, "import", reference.value, text, reference.line);
      }
      for (const entry of declaredEntries(file, text, paths)) add(file, entry.target, file.endsWith(".html") ? "HTML entry" : "declared entry", entry.reference, text, undefined, { primary: entry.primary });
      // Imported test consumers are prioritized before unrelated source files.
      for (const edge of map?.edges || []) if (edge.to === file && rolesFor(edge.from).includes("test")) priority(edge.from, 115);
      const stem = path.posix.basename(file).replace(/\.[^.]+$/, "").replace(/^(?:test_)|[._](?:test|spec)$/g, "");
      if (stem.length > 2) for (const candidate of sorted) if (rolesFor(candidate).includes("test") && path.posix.basename(candidate).includes(stem)) priority(candidate, 85);
    }
  }
  // Join only literal local endpoints. Computed URLs and runtime routing remain
  // unresolved, rather than being presented as a proven request trace.
  for (const source of endpointFiles) for (const request of source.requests) for (const target of endpointFiles) {
    if (target.routes.some(route => route.value === request.value)) add(source.file, target.file, "HTTP reference", request.value, texts[source.file], request.line, { qualification: request.inferred ? "Static URL path matches; the interpolated base/origin and runtime request destination are not verified." : "Literal URL path matches; runtime request handling is not verified." });
  }
  if (entries.length > eligible.length) limitations.push(`${entries.length - eligible.length} eligible paths excluded: non-regular Git objects or files over ${maxFileBytes.toLocaleString("en-US")} bytes.`);
  if (complete.size < eligible.length) limitations.push(`Focused reading covered ${complete.size} of ${eligible.length} permitted regular files; budgets are ${maxReads} reads and ${maxBytes.toLocaleString("en-US")} bytes. Remaining files require further exploration.`);
  if (failures) limitations.push(`${failures} source reads were unavailable or excluded as binary/private-key content; they were not used as evidence.`);
  return auditRepository({ ...snapshot, files: [...paths], texts, truncated: complete.size < eligible.length }, project, { connections, complete, limitations, eligible: eligible.length, declarations });
}
