import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execute, git, redact } from "./process";
import { gitEnvironment } from "./env";
import { allowedContextFile } from "./context-policy";
import { readableRepositoryFile } from "./repository-context";
import { sourceImports } from "./repository-symbols";
import type { Project } from "./types";

type FileEntry = { file: string; blob: string; size: number; mode: string };
type IndexedFile = FileEntry & { status: string; reason: string; symbols: string; imports: string };
export type Preparation = { sha: string; total: number; eligible: number; indexed: number; pending: number; skipped: number; excluded: number };
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const extensions = ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", "/index.ts", "/index.tsx", "/index.js", "/__init__.py"];
export function taskTerms(query: string) {
  const stop = new Set(["the", "this", "that", "with", "from", "into", "have", "should", "would", "please", "feature", "implement", "change", "changes", "build", "add", "fix", "and", "for", "our", "repo", "repository", "code"]);
  return [...new Set(query.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().match(/[\p{L}\p{N}_]{2,}/gu) || [])].filter(term => !stop.has(term)).slice(0, 24);
}

// The index is local reference data. It never runs repository scripts or a
// model, and never grants write access to the files selected for a task.
export class PreparedRepository {
  constructor(private directory: string) {}
  private use<T>(action: (db: DatabaseSync) => T): T {
    mkdirSync(this.directory, { recursive: true });
    const db = new DatabaseSync(path.join(this.directory, "repository-index.sqlite"));
    try {
      db.exec(`PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS revisions(project TEXT PRIMARY KEY,sha TEXT NOT NULL,scope TEXT NOT NULL,total INTEGER NOT NULL,excluded INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS files(project TEXT NOT NULL,file TEXT NOT NULL,blob TEXT NOT NULL,size INTEGER NOT NULL,mode TEXT NOT NULL,status TEXT NOT NULL,reason TEXT NOT NULL,symbols TEXT NOT NULL,imports TEXT NOT NULL,PRIMARY KEY(project,file));
        CREATE TABLE IF NOT EXISTS chunks(project TEXT NOT NULL,file TEXT NOT NULL,blob TEXT NOT NULL,part INTEGER NOT NULL,body TEXT NOT NULL,PRIMARY KEY(project,file,part));
        CREATE VIRTUAL TABLE IF NOT EXISTS source_search USING fts5(project UNINDEXED,file,body,part UNINDEXED);
        CREATE TABLE IF NOT EXISTS edges(project TEXT NOT NULL,source TEXT NOT NULL,target TEXT NOT NULL,PRIMARY KEY(project,source,target));
        CREATE INDEX IF NOT EXISTS edge_target ON edges(project,target);
        CREATE TABLE IF NOT EXISTS notes(project TEXT NOT NULL,file TEXT NOT NULL,blob TEXT NOT NULL,part INTEGER NOT NULL,route TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(project,file,blob,part,route));
        CREATE TABLE IF NOT EXISTS snapshots(project TEXT PRIMARY KEY,sha TEXT NOT NULL,version TEXT NOT NULL,body TEXT NOT NULL);`);
      return action(db);
    } finally { db.close(); }
  }
  private transaction<T>(db: DatabaseSync, action: () => T) {
    db.exec("BEGIN IMMEDIATE");
    try { const value = action(); db.exec("COMMIT"); return value; } catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  snapshot(projectId: string, sha: string): string | undefined {
    return this.use(db => db.prepare("SELECT body FROM snapshots WHERE project=? AND sha=? AND version='source-evidence-v2'").get(projectId, sha)?.body as string | undefined);
  }
  saveSnapshot(projectId: string, sha: string, body: string) {
    this.use(db => db.prepare("INSERT INTO snapshots VALUES(?,?,'source-evidence-v2',?) ON CONFLICT(project) DO UPDATE SET sha=excluded.sha,version=excluded.version,body=excluded.body").run(projectId, sha, body));
  }
  progress(projectId: string): Preparation | undefined {
    return this.use(db => {
      const revision = db.prepare("SELECT sha,total,excluded FROM revisions WHERE project=?").get(projectId);
      if (!revision) return undefined;
      const counts = db.prepare("SELECT count(*) AS eligible,sum(status='indexed') AS indexed,sum(status='pending') AS pending,sum(status='skipped') AS skipped FROM files WHERE project=?").get(projectId)!;
      return { sha: String(revision.sha), total: Number(revision.total), excluded: Number(revision.excluded), eligible: Number(counts.eligible), indexed: Number(counts.indexed || 0), pending: Number(counts.pending || 0), skipped: Number(counts.skipped || 0) };
    });
  }
  retry(projectId: string) { this.use(db => db.prepare("UPDATE files SET status='pending',reason='' WHERE project=? AND status='skipped' AND reason LIKE 'Read error:%'").run(projectId)); }
  async inventory(project: Project, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const sha = await git(project.path, ["rev-parse", "--verify", "HEAD^{commit}"], signal);
    const scope = hash(JSON.stringify(["preparation-v1", project.contextPolicy, project.contextPaths]));
    const current = this.use(db => db.prepare("SELECT sha,scope FROM revisions WHERE project=?").get(project.id));
    if (current?.sha === sha && current.scope === scope) return this.progress(project.id)!;
    const tree = await git(project.path, ["ls-tree", "-r", "-l", "-z", "--full-tree", sha], signal);
    const entries = tree.split("\0").filter(Boolean).map(entry => {
      const tab = entry.indexOf("\t"), [mode, , blob, size] = entry.slice(0, tab).trim().split(/\s+/);
      return { file: entry.slice(tab + 1), mode, blob, size: Number(size) || 0 };
    });
    const eligible = entries.filter(entry => readableRepositoryFile(entry.file) && allowedContextFile(project, entry.file));
    this.use(db => this.transaction(db, () => {
      const old = new Map((db.prepare("SELECT * FROM files WHERE project=?").all(project.id) as unknown as IndexedFile[]).map(file => [file.file, file]));
      const wanted = new Map(eligible.map(file => [file.file, file]));
      for (const [file, previous] of old) if (wanted.get(file)?.blob !== previous.blob) {
        db.prepare("DELETE FROM chunks WHERE project=? AND file=?").run(project.id, file);
        db.prepare("DELETE FROM source_search WHERE project=? AND file=?").run(project.id, file);
        db.prepare("DELETE FROM notes WHERE project=? AND file=?").run(project.id, file);
      }
      db.prepare("DELETE FROM files WHERE project=?").run(project.id);
      db.prepare("DELETE FROM edges WHERE project=?").run(project.id);
      const insert = db.prepare("INSERT INTO files VALUES(?,?,?,?,?,?,?,?,?)");
      for (const file of eligible) {
        const previous = old.get(file.file), reusable = previous?.blob === file.blob;
        const reason = file.mode !== "100644" && file.mode !== "100755" ? "Not a regular Git blob; links and submodules are not followed" : file.size > 500000 ? "File exceeds the 500,000-byte source reading limit" : "";
        insert.run(project.id, file.file, file.blob, file.size, file.mode, reason ? "skipped" : reusable ? previous.status : "pending", reason || (reusable ? previous.reason : ""), reusable ? previous.symbols : "[]", reusable ? previous.imports : "[]");
      }
      db.prepare("INSERT INTO revisions VALUES(?,?,?,?,?) ON CONFLICT(project) DO UPDATE SET sha=excluded.sha,scope=excluded.scope,total=excluded.total,excluded=excluded.excluded").run(project.id, sha, scope, entries.length, entries.length - eligible.length);
      this.refreshEdges(db, project.id);
    }));
    return this.progress(project.id)!;
  }
  private refreshEdges(db: DatabaseSync, projectId: string) {
    const files = db.prepare("SELECT file,imports FROM files WHERE project=? AND status='indexed'").all(projectId) as unknown as { file: string; imports: string }[];
    const paths = new Set(files.map(file => file.file)), insert = db.prepare("INSERT OR IGNORE INTO edges VALUES(?,?,?)");
    db.prepare("DELETE FROM edges WHERE project=?").run(projectId);
    for (const file of files) for (const imported of JSON.parse(file.imports) as string[]) {
      const bases = imported.startsWith(".") ? [path.posix.normalize(path.posix.join(path.posix.dirname(file.file), imported))] : imported.startsWith("@/") ? ["src/" + imported.slice(2), imported.slice(2)] : file.file.endsWith(".py") ? [imported.replaceAll(".", "/")] : [];
      const target = bases.flatMap(base => extensions.map(extension => base + extension).concat(extensions.map(extension => base.replace(/\.js$/, "") + extension))).find(candidate => paths.has(candidate));
      if (target && target !== file.file) insert.run(projectId, file.file, target);
    }
  }
  async prepare(project: Project, options: { signal?: AbortSignal; batchSize?: number; busy?: () => boolean; read?: (sha: string, file: string) => Promise<string> } = {}) {
    const progress = await this.inventory(project, options.signal);
    const pending = this.use(db => db.prepare("SELECT * FROM files WHERE project=? AND status='pending' ORDER BY CASE WHEN file LIKE '%main.%' OR file LIKE '%index.%' OR file LIKE '%package.json' THEN 0 ELSE 1 END,file LIMIT ?").all(project.id, Math.min(32, Math.max(1, options.batchSize || 8))) as unknown as IndexedFile[]);
    let read = 0;
    for (const file of pending) {
      options.signal?.throwIfAborted(); if (options.busy?.()) break;
      let source: string;
      try { source = options.read ? await options.read(progress.sha, file.file) : await this.read(project, progress.sha, file.file, options.signal); }
      catch (error) {
        options.signal?.throwIfAborted();
        this.use(db => db.prepare("UPDATE files SET status='skipped',reason=? WHERE project=? AND file=? AND blob=?").run("Read error: " + redact((error as Error).message).slice(0, 300), project.id, file.file, file.blob));
        read++; continue;
      }
      options.signal?.throwIfAborted(); read++;
      const reason = source.includes("\0") ? "Binary content" : /-----BEGIN [\w ]*PRIVATE KEY-----/.test(source) ? "Private-key material" : source.length > 500000 ? "File exceeds the source reading limit" : "";
      const safe = redact(source);
      const parsed = reason ? { exports: [], imports: [] } : sourceImports(file.file, safe, 512);
      const chunks = safe.match(/[\s\S]{1,14000}/g) || [""];
      this.use(db => this.transaction(db, () => {
        if (db.prepare("SELECT sha FROM revisions WHERE project=?").get(project.id)?.sha !== progress.sha) throw new Error("Repository index changed during preparation; retry current revision.");
        db.prepare("UPDATE files SET status=?,reason=?,symbols=?,imports=? WHERE project=? AND file=? AND blob=?").run(reason ? "skipped" : "indexed", reason, JSON.stringify(parsed.exports), JSON.stringify(parsed.imports), project.id, file.file, file.blob);
        if (!reason) chunks.forEach((body, part) => {
          db.prepare("INSERT OR REPLACE INTO chunks VALUES(?,?,?,?,?)").run(project.id, file.file, file.blob, part, body);
          db.prepare("INSERT INTO source_search(project,file,body,part) VALUES(?,?,?,?)").run(project.id, file.file, parsed.exports.join(" ") + "\n" + body, part);
        });
      }));
    }
    if (read) this.use(db => this.refreshEdges(db, project.id));
    return { ...this.progress(project.id)!, read };
  }
  private async read(project: Project, sha: string, file: string, signal?: AbortSignal) {
    const result = await execute({ command: "git", args: ["show", `${sha}:${file}`] }, { cwd: project.path, inheritEnv: false, env: gitEnvironment(), signal, timeoutMs: 30000 });
    if (result.code !== 0) throw new Error(`Cannot read committed source: ${file}`);
    return result.stdout;
  }
  noteWork(projectId: string, route: string) {
    return this.use(db => {
      const counts = db.prepare("SELECT count(*) AS total,count(n.body) AS completed FROM chunks c LEFT JOIN notes n ON n.project=c.project AND n.file=c.file AND n.blob=c.blob AND n.part=c.part AND n.route=? WHERE c.project=?").get(route, projectId)!;
      const next = db.prepare("SELECT c.file,c.blob,c.part,c.body FROM chunks c LEFT JOIN notes n ON n.project=c.project AND n.file=c.file AND n.blob=c.blob AND n.part=c.part AND n.route=? WHERE c.project=? AND n.body IS NULL ORDER BY c.file,c.part LIMIT 1").get(route, projectId) as { file: string; blob: string; part: number; body: string } | undefined;
      return { total: Number(counts.total), completed: Number(counts.completed), next };
    });
  }
  saveNote(projectId: string, sha: string, route: string, segment: { file: string; blob: string; part: number }, body: string) {
    this.use(db => {
      if (db.prepare("SELECT sha FROM revisions WHERE project=?").get(projectId)?.sha !== sha || db.prepare("SELECT blob FROM files WHERE project=? AND file=?").get(projectId, segment.file)?.blob !== segment.blob) throw new Error("Stale source note discarded.");
      db.prepare("INSERT OR REPLACE INTO notes VALUES(?,?,?,?,?,?)").run(projectId, segment.file, segment.blob, segment.part, route, redact(body));
    });
  }
  notes(projectId: string, route: string) {
    return this.use(db => db.prepare("SELECT n.file,n.part,n.body FROM notes n JOIN files f ON f.project=n.project AND f.file=n.file AND f.blob=n.blob WHERE n.project=? AND n.route=?").all(projectId, route) as unknown as { file: string; part: number; body: string }[]);
  }
  retrieve(project: Project, sha: string, query: string, interpretedFiles: string[] = []) {
    const started = performance.now(), terms = taskTerms(query), progress = this.progress(project.id);
    const empty = { files: [] as { file: string; reason: string; excerpt: string }[], edges: [] as { from: string; to: string }[], coverage: progress, elapsedMs: 0 };
    if (progress?.sha !== sha) return empty;
    return this.use(db => {
      const scope = project.contextPolicy === "scoped" ? project.contextPaths || [] : undefined;
      const restrictions = scope ? " AND (" + (scope.length ? scope.map(() => "(file=? OR substr(file,1,length(?)+1)=?||'/')").join(" OR ") : "0") + ")" : "";
      const scopeArgs = (scope || []).flatMap(value => { const prefix = value.replace(/\/$/, ""); return [prefix, prefix, prefix]; });
      const match = terms.map(term => `"${term}"*`).join(" OR ");
      const hits = match ? db.prepare(`SELECT file,part FROM source_search WHERE project=? AND source_search MATCH ?${restrictions} ORDER BY bm25(source_search,0,5,1,0) LIMIT 24`).all(project.id, match, ...scopeArgs) as unknown as { file: string; part: number }[] : [];
      const selected = new Map<string, { reason: string; part: number }>();
      for (const hit of hits) { if (selected.size >= 4) break; if (!selected.has(hit.file)) selected.set(hit.file, { reason: "Task keywords or symbols matched indexed source", part: Number(hit.part) }); }
      for (const file of interpretedFiles) {
        if (selected.size >= 5) break;
        if (allowedContextFile(project, file) && !selected.has(file) && db.prepare("SELECT 1 FROM files WHERE project=? AND file=? AND status='indexed'").get(project.id, file)) selected.set(file, { reason: "Current-commit engineering notes matched the task", part: 0 });
      }
      if (!selected.size) for (const row of db.prepare(`SELECT file FROM files WHERE project=? AND status='indexed'${restrictions} ORDER BY CASE WHEN file LIKE '%main.%' OR file LIKE '%index.%' THEN 0 ELSE 1 END,file LIMIT 3`).all(project.id, ...scopeArgs)) selected.set(String(row.file), { reason: "No direct match; entry-point inventory fallback, relevance unconfirmed", part: 0 });
      const edges: { from: string; to: string }[] = [];
      for (const file of [...selected.keys()]) {
        const neighbors = db.prepare("SELECT source,target FROM edges WHERE project=? AND (source=? OR target=?) ORDER BY CASE WHEN source LIKE '%test%' THEN 0 ELSE 1 END,source,target LIMIT 16").all(project.id, file, file);
        for (const edge of neighbors) {
          const from = String(edge.source), to = String(edge.target), neighbor = from === file ? to : from;
          if (!allowedContextFile(project, neighbor) || !db.prepare("SELECT 1 FROM files WHERE project=? AND file=? AND status='indexed'").get(project.id, neighbor)) continue;
          if (edges.length < 16) edges.push({ from, to });
          if (selected.size < 8 && !selected.has(neighbor)) selected.set(neighbor, { reason: from === file ? `Static dependency of ${file}` : `Static consumer/test importing ${file}`, part: 0 });
        }
      }
      const files = [...selected].map(([file, selection]) => {
        const body = String(db.prepare("SELECT body FROM chunks WHERE project=? AND file=? AND part=?").get(project.id, file, selection.part)?.body || "");
        const position = terms.map(term => body.toLowerCase().indexOf(term)).filter(index => index >= 0).sort((a, b) => a - b)[0] || 0;
        const start = Math.max(0, position - 400);
        return { file, reason: selection.reason, excerpt: body.slice(start, start + 1500) };
      });
      return { files, edges, coverage: progress, elapsedMs: Math.round((performance.now() - started) * 100) / 100 };
    });
  }
}
