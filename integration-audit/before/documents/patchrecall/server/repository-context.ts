import { execute, git, redact } from "./process";
import { gitEnvironment } from "./env";
import type { Project } from "./types";
import type { LocalMemory, MemoryDocument } from "./local-memory";

export type RepositorySnapshot = { sha: string; files: string[]; texts: Record<string, string>; languages: { name: string; files: number }[]; modules: { path: string; name: string; description: string; scripts: Record<string, string>; dependencies: string[] }[]; readmePath?: string; dirty: boolean; inspectedAt: string; truncated: boolean };
const cache = new Map<string, Promise<RepositorySnapshot>>();
const ignored = /(^|\/)(node_modules|\.git|\.engines|dist|build|target|vendor|fixtures|\.next|coverage|\.patchrecall|\.?secrets?|credentials?|\.ssh|\.aws|\.kube|\.azure)(\/|$)|(^|\/)(\.env[^/]*|(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock|[^/]*\.min\.[^/]*)|credentials?[^/]*|(?:\.?secrets?|tokens?|service[-_]account)(?:[.-][^/]*)?|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.[^/]*)?|[^/]*\.(?:pem|key|p12|pfx))$/i;
export const safeRepositoryFile = (file: string) => !ignored.test(file);
export const readableRepositoryFile = (file: string) => safeRepositoryFile(file) && (/\.(?:[cm]?[jt]sx?|py|java|go|rs|cs|swift|kt|rb|cpp|c|h|css|html|json|md|markdown|rst|txt|toml|ya?ml|xml|sql|sh)$/i.test(file) || /(?:^|\/)(?:Dockerfile|Makefile|README|go\.mod|\.gitignore|\.gitattributes)$/i.test(file));
const languageNames: Record<string, string> = { ts: "TypeScript", tsx: "TypeScript", js: "JavaScript", jsx: "JavaScript", mjs: "JavaScript", py: "Python", java: "Java", kt: "Kotlin", go: "Go", rs: "Rust", cs: "C#", cpp: "C++", c: "C", swift: "Swift", rb: "Ruby" };
export async function readCommittedFile(project: Project, sha: string, file: string, signal?: AbortSignal) {
  const result = await execute({ command: "git", args: ["show", `${sha}:${file}`] }, { cwd: project.path, signal, inheritEnv: false, env: gitEnvironment(), timeoutMs: 30000 });
  if (result.code !== 0) throw new Error("Cannot read committed file evidence.");
  return result.stdout;
}
export async function repositorySnapshot(project: Project, signal?: AbortSignal): Promise<RepositorySnapshot> {
  signal?.throwIfAborted();
  const sha = await git(project.path, ["rev-parse", "--verify", "HEAD^{commit}"], signal).catch(() => { signal?.throwIfAborted(); return ""; });
  const dirty = Boolean(await git(project.path, ["status", "--porcelain", "--untracked-files=no"], signal).catch(() => { signal?.throwIfAborted(); return ""; }));
  if (!sha) return { sha: "", dirty, files: [], texts: {}, languages: [], modules: [], inspectedAt: new Date().toISOString(), truncated: false };
  const key = `${project.path}:${sha}`;
  if (!cache.has(key)) {
    if (cache.size >= 16) cache.delete(cache.keys().next().value!);
    const pending = (async () => {
      const files = (await git(project.path, ["ls-tree", "-r", "--name-only", "-z", sha], signal)).split("\0").filter(file => file && !ignored.test(file));
      const manifest = /(?:^|\/)(?:package\.json|pyproject\.toml|Cargo\.toml|go\.mod|pom\.xml|build\.gradle(?:\.kts)?|requirements[^/]*\.txt|[^/]+\.csproj)$/i;
      const candidates = files.filter(file => /(?:^|\/)(?:readme(?:\.(?:md|markdown|txt|rst))?|Dockerfile|Makefile)$/i.test(file) || manifest.test(file) || /\.(?:md|markdown|rst|[cm]?[jt]sx?|py|java|kt|go|rs|cs|cpp|c|swift|rb|json|toml|ya?ml)$/i.test(file));
      const rank = (file: string) => /^readme/i.test(file) ? 0 : manifest.test(file) ? 1 : /(?:^|\/)readme/i.test(file) ? 2 : /(?:^|\/)(index|main|app|server)\./i.test(file) ? 3 : /\.(?:[cm]?[jt]sx?|py|java|kt|go|rs|cs|cpp|c|swift|rb)$/i.test(file) ? 4 : 5;
      const selected = candidates.sort((a, b) => rank(a) - rank(b) || a.split("/").length - b.split("/").length || a.localeCompare(b)).slice(0, 400);
      const texts: Record<string, string> = {};
      let contentTruncated = false;
      for (let start = 0; start < selected.length; start += 4) await Promise.all(selected.slice(start, start + 4).map(async file => {
        const content = await readCommittedFile(project, sha, file, signal).catch(() => { signal?.throwIfAborted(); return ""; });
        if (!content.includes("\0") && !/-----BEGIN [\w ]*PRIVATE KEY-----/.test(content)) {
          const safe = redact(content);
          contentTruncated ||= safe.length > 12000;
          texts[file] = safe.slice(0, 12000);
        }
      }));
      const counts = new Map<string, number>();
      for (const file of files) { const language = languageNames[file.split(".").pop() || ""]; if (language) counts.set(language, (counts.get(language) || 0) + 1); }
      const modules: RepositorySnapshot["modules"] = [];
      for (const [file, text] of Object.entries(texts)) if (/(?:^|\/)package\.json$/.test(file)) {
        try {
          const pkg = JSON.parse(text);
          modules.push({ path: file.replace(/package\.json$/, "") || ".", name: typeof pkg.name === "string" ? pkg.name : file, description: typeof pkg.description === "string" ? pkg.description : "", scripts: Object.fromEntries(Object.entries(pkg.scripts || {}).filter((entry): entry is [string, string] => typeof entry[1] === "string")), dependencies: Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).slice(0, 50) });
        } catch { /* Invalid or truncated manifests are omitted rather than invented. */ }
      }
      return { sha, dirty, files, texts, languages: [...counts].map(([name, files]) => ({ name, files })).sort((a, b) => b.files - a.files), modules, readmePath: selected.find(file => /(?:^|\/)readme(?:\.(?:md|markdown|txt|rst))?$/i.test(file)), inspectedAt: new Date().toISOString(), truncated: candidates.length > selected.length || contentTruncated };
    })();
    cache.set(key, pending); pending.catch(() => cache.delete(key));
  }
  return { ...await cache.get(key)!, dirty };
}

export async function indexRepository(project: Project, memory: LocalMemory, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const sha = await git(project.path, ["rev-parse", "--verify", "HEAD^{commit}"], signal).catch(() => { signal?.throwIfAborted(); return ""; });
  const prepared = memory.repositoryIndex();
  const cached = sha ? prepared.snapshot(project.id, sha) : undefined;
  let snapshot: RepositorySnapshot;
  if (cached) {
    snapshot = JSON.parse(cached);
    snapshot.dirty = Boolean(await git(project.path, ["status", "--porcelain", "--untracked-files=no"], signal));
  } else {
    snapshot = await repositorySnapshot(project, signal);
    if (snapshot.sha) prepared.saveSnapshot(project.id, snapshot.sha, JSON.stringify(snapshot));
  }
  signal?.throwIfAborted();
  const revision = memory.contextRevision(project.id);
  if (revision?.sha === snapshot.sha && revision.files === Object.keys(snapshot.texts).length) return snapshot;
  const documents: MemoryDocument[] = Object.entries(snapshot.texts).map(([file, body]) => ({ id: `context-${project.id}-${file}`, projectId: project.id, kind: "context", title: file, body, source: `Committed file: ${file}`, commitSha: snapshot.sha, updatedAt: snapshot.inspectedAt }));
  memory.replaceContext(project, snapshot.sha, documents);
  return snapshot;
}
