import path from "node:path";
import { sourceImports } from "./repository-symbols";
export { sourceImports } from "./repository-symbols";
import { git, redact } from "./process";
import { readCommittedFile, repositorySnapshot } from "./repository-context";
import type { Project } from "./types";

export type RepositoryMap = { sha: string; readme: string; readmePath?: string; nodes: { file: string; exports: string[] }[]; edges: { from: string; to: string; kind: string }[]; entrypoints: string[]; contributionFiles: string[]; coverage: { totalSourceFiles: number; inspected: number; changedInspected: number; limited: boolean; limits: string[] } };
const previous = new Map<string, { sha: string; nodes: Map<string, { exports: string[]; imports: string[]; limited: boolean }> }>();
const pending = new Map<string, Promise<RepositoryMap>>();
const extensions = ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".py", "/index.ts", "/index.tsx", "/index.js", "/__init__.py"];
export async function buildRepositoryMap(project: Project, signal?: AbortSignal): Promise<RepositoryMap> {
  const snapshot = await repositorySnapshot(project, signal);
  const key = `${project.path}:${snapshot.sha}`;
  if (pending.has(key)) return pending.get(key)!;
  const job = (async () => {
    const readme = snapshot.sha && snapshot.readmePath ? redact(await readCommittedFile(project, snapshot.sha, snapshot.readmePath, signal)) : "";
    if (readme.length > 500000) throw new Error("README exceeds the automatic analysis budget (500,000 characters). Its full contents were not sent to a model.");
    const source = snapshot.files.filter(file => /\.(?:[cm]?[jt]sx?|py|java|go|rs|cs|swift|kt)$/.test(file));
    const selected = source.sort((a, b) => Number(!/(?:^|\/)(index|main|app|server|route)\./.test(a)) - Number(!/(?:^|\/)(index|main|app|server|route)\./.test(b)) || a.localeCompare(b)).slice(0, 400);
    const old = previous.get(project.path);
    const changed = old && old.sha !== snapshot.sha ? new Set((await git(project.path, ["diff", "--name-only", "-z", old.sha, snapshot.sha], signal)).split("\0")) : null;
    const nodes = new Map<string, { exports: string[]; imports: string[]; limited: boolean }>();
    const read = selected.filter(file => !old?.nodes.has(file) || changed?.has(file));
    for (const file of selected) if (!read.includes(file) && old?.nodes.has(file)) nodes.set(file, old.nodes.get(file)!);
    for (let start = 0; start < read.length; start += 8) await Promise.all(read.slice(start, start + 8).map(async file => {
      const content = await git(project.path, ["show", `${snapshot.sha}:${file}`], signal);
      const parsed = sourceImports(file, content.slice(0, 64000));
      nodes.set(file, { ...parsed, limited: content.length > 64000 });
    }));
    const files = new Set(snapshot.files), edges: RepositoryMap["edges"] = [];
    const resolve = (base: string) => extensions.map(extension => base + extension).find(candidate => files.has(candidate));
    for (const [file, node] of nodes) for (const imported of node.imports) {
      let target: string | undefined, kind = "relative import";
      if (imported.startsWith(".")) target = resolve(path.posix.normalize(path.posix.join(path.posix.dirname(file), imported)).replace(/\.js$/, ""));
      else if (imported.startsWith("@/")) { target = resolve("src/" + imported.slice(2)) || resolve(imported.slice(2)); kind = "resolved @ alias"; }
      else if (file.endsWith(".py")) { target = resolve(imported.replaceAll(".", "/")); kind = "Python module reference"; }
      else {
        const workspace = snapshot.modules.find(module => imported === module.name || imported.startsWith(module.name + "/"));
        if (workspace) { target = workspace.path.replace(/\/$/, "") + "/package.json"; kind = "workspace dependency"; }
      }
      if (target && target !== file) edges.push({ from: file, to: target, kind });
    }
    // Read the complete README before synthesizing its contents. Giant inputs
    // fail explicitly rather than being presented as a complete reading.
    const limits = [source.length > selected.length ? "First 400 prioritized source files inspected" : "", [...nodes.values()].some(node => node.limited) ? "Source parsing capped at 64,000 characters per file" : "", "Static import relationships only; dynamic runtime relationships are not proven"].filter(Boolean);
    if (previous.size >= 12) previous.delete(previous.keys().next().value!);
    previous.set(project.path, { sha: snapshot.sha, nodes });
    return { sha: snapshot.sha, readme, readmePath: snapshot.readmePath, nodes: [...nodes].map(([file, node]) => ({ file, exports: node.exports })).concat(snapshot.modules.map(module => ({ file: (module.path === "." ? "" : module.path) + "package.json", exports: [] }))), edges, entrypoints: selected.filter(file => /(?:^|\/)(main|index|app|server|route)\./.test(file)).slice(0, 30), contributionFiles: snapshot.files.filter(file => /(?:contributing|code_of_conduct|security|issue_template|pull_request_template)/i.test(file)).slice(0, 20), coverage: { totalSourceFiles: source.length, inspected: nodes.size, changedInspected: read.length, limited: source.length > selected.length || [...nodes.values()].some(node => node.limited), limits } };
  })();
  if (pending.size >= 16) pending.delete(pending.keys().next().value!);
  pending.set(key, job); job.catch(() => pending.delete(key));
  return job;
}
