import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { redact } from "./process";
import { checkPassed } from "./diagnostics";
import { candidateVerified } from "./verification";
import { PreparedRepository } from "./prepared-repository";
import type { CheckResult, Fact, Project, Run, StoreData } from "./types";

export type MemoryKind = "context" | "overview" | "accepted" | "outcome" | "diagnostic" | "test" | "preference" | "intent";
export type MemoryDocument = { id: string; projectId: string; kind: MemoryKind; title: string; body: string; source: string; commitSha?: string; runId?: string; updatedAt: string; pinned?: boolean };
export type TestRecord = { id: string; projectId: string; runId: string; attempt: number; stage: "baseline" | "candidate"; command: string; code: number | null; error?: string; output: string; commitSha?: string; at: string };
export class LocalMemory {
  private versions = new Map<string, string>();
  private prepared?: PreparedRepository;
  constructor(private directory: string) {}
  repositoryIndex() { return this.prepared ||= new PreparedRepository(this.directory); }
  private use<T>(action: (db: DatabaseSync) => T): T {
    mkdirSync(this.directory, { recursive: true });
    const db = new DatabaseSync(path.join(this.directory, "memory.sqlite"));
    try {
      db.exec(`PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS documents(id TEXT PRIMARY KEY, project_id TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, source TEXT NOT NULL, commit_sha TEXT, run_id TEXT, updated_at TEXT NOT NULL, pinned INTEGER NOT NULL DEFAULT 0, deleted INTEGER NOT NULL DEFAULT 0);
        CREATE INDEX IF NOT EXISTS document_scope ON documents(project_id, deleted, kind, updated_at);
        CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(title,body,content='documents',content_rowid='rowid',tokenize='unicode61');
        CREATE TRIGGER IF NOT EXISTS doc_insert AFTER INSERT ON documents BEGIN INSERT INTO memory_fts(rowid,title,body) VALUES(new.rowid,new.title,new.body); END;
        CREATE TRIGGER IF NOT EXISTS doc_delete AFTER DELETE ON documents BEGIN INSERT INTO memory_fts(memory_fts,rowid,title,body) VALUES('delete',old.rowid,old.title,old.body); END;
        CREATE TRIGGER IF NOT EXISTS doc_update AFTER UPDATE OF title,body ON documents BEGIN INSERT INTO memory_fts(memory_fts,rowid,title,body) VALUES('delete',old.rowid,old.title,old.body); INSERT INTO memory_fts(rowid,title,body) VALUES(new.rowid,new.title,new.body); END;
        CREATE TABLE IF NOT EXISTS test_records(id TEXT PRIMARY KEY, project_id TEXT NOT NULL, run_id TEXT NOT NULL, attempt INTEGER NOT NULL, stage TEXT NOT NULL, command TEXT NOT NULL, code INTEGER, error TEXT, output TEXT NOT NULL, commit_sha TEXT, at TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS test_scope ON test_records(project_id,at DESC);
        CREATE INDEX IF NOT EXISTS test_command ON test_records(project_id,command,at DESC);
        CREATE INDEX IF NOT EXISTS test_commit_scope ON test_records(project_id,commit_sha,at DESC);
        CREATE TABLE IF NOT EXISTS context_revisions(project_id TEXT PRIMARY KEY, sha TEXT NOT NULL, indexed_at TEXT NOT NULL, files INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS project_context(project_id TEXT PRIMARY KEY, goal TEXT NOT NULL DEFAULT '', preferences TEXT NOT NULL DEFAULT '', share_preferences INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL);`);
      return action(db);
    } finally { db.close(); }
  }
  health() { return this.use(db => { db.prepare("SELECT count(*) FROM documents").get(); return { ready: true, detail: "Local persistent memory and full-text index are available. No model API is needed for retrieval." }; }); }
  async checkReadiness() { return this.health(); }
  async request<T>(operation: string, project: Project | null, _settings: unknown, payload: Record<string, unknown> = {}, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    if (operation === "health") return this.health() as T;
    if (operation === "search" && project) return this.facts(project.id, String(payload.query || "")) as T;
    throw new Error("This operation is not supported by the local recall adapter.");
  }
  private put(db: DatabaseSync, document: MemoryDocument) {
    const value = JSON.parse(redact(JSON.stringify(document))) as MemoryDocument;
    db.prepare(`INSERT INTO documents(id,project_id,kind,title,body,source,commit_sha,run_id,updated_at,pinned) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,body=excluded.body,source=excluded.source,commit_sha=excluded.commit_sha,updated_at=excluded.updated_at,pinned=excluded.pinned`).run(value.id, value.projectId, value.kind, value.title, value.body.slice(0, 64000), value.source, value.commitSha || null, value.runId || null, value.updatedAt, Number(Boolean(value.pinned)));
  }
  upsert(documents: MemoryDocument[]) {
    this.use(db => { db.exec("BEGIN IMMEDIATE"); try { for (const doc of documents) this.put(db, doc); db.exec("COMMIT"); } catch (error) { db.exec("ROLLBACK"); throw error; } });
  }
  replaceOverviewClaims(projectId: string, documents: MemoryDocument[]) {
    this.use(db => {
      db.exec("BEGIN IMMEDIATE");
      try {
        const wanted = new Set(documents.map(document => document.id));
        const existing = db.prepare("SELECT id FROM documents WHERE project_id=? AND source='Repository claim evidence' AND deleted=0 AND pinned=0").all(projectId);
        for (const document of existing) if (!wanted.has(String(document.id))) db.prepare("UPDATE documents SET deleted=1 WHERE project_id=? AND id=?").run(projectId, document.id);
        // put() preserves an explicit user deletion or pin on an existing ID.
        for (const document of documents) this.put(db, document);
        db.exec("COMMIT");
      } catch (error) { db.exec("ROLLBACK"); throw error; }
    });
  }
  document(projectId: string, id: string) {
    return this.use(db => db.prepare("SELECT id,project_id AS projectId,kind,title,body,source,commit_sha AS commitSha,updated_at AS updatedAt FROM documents WHERE project_id=? AND id=? AND deleted=0").get(projectId, id) as MemoryDocument | undefined);
  }
  contextRevision(projectId: string) { return this.use(db => db.prepare("SELECT sha,indexed_at AS indexedAt,files FROM context_revisions WHERE project_id=?").get(projectId) as { sha: string; indexedAt: string; files: number } | undefined); }
  replaceContext(project: Project, sha: string, documents: MemoryDocument[]) {
    this.use(db => {
      db.exec("BEGIN IMMEDIATE");
      try {
        // Refresh raw preview files without erasing durable engineering notes.
        // Retrieval separately requires current-commit source interpretations.
        db.prepare("DELETE FROM documents WHERE project_id=? AND kind='context' AND source LIKE 'Committed file:%'").run(project.id);
        for (const document of documents) this.put(db, document);
        db.prepare("INSERT INTO context_revisions VALUES(?,?,?,?) ON CONFLICT(project_id) DO UPDATE SET sha=excluded.sha,indexed_at=excluded.indexed_at,files=excluded.files").run(project.id, sha, new Date().toISOString(), documents.length);
        db.exec("COMMIT");
      } catch (error) { db.exec("ROLLBACK"); throw error; }
    });
  }
  recordChecks(run: Run, stage: "baseline" | "candidate", checks: CheckResult[]) {
    if (!checks.length) return;
    this.use(db => {
      db.exec("BEGIN IMMEDIATE");
      try {
        checks.forEach((check, index) => {
          const id = `test-${run.id}-${stage}-${stage === "baseline" ? 0 : run.attempt}-${index}`;
          const command = [check.command.command, ...check.command.args].join(" ");
          db.prepare(`INSERT INTO test_records VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET code=excluded.code,error=excluded.error,output=excluded.output,commit_sha=excluded.commit_sha,at=excluded.at`).run(id, run.projectId, run.id, stage === "baseline" ? 0 : run.attempt, stage, redact(command), check.code, check.error ? redact(check.error) : null, redact(check.output).slice(-64000), check.commitSha || (stage === "baseline" ? run.baseSha : run.candidateSha) || null, check.at);
          this.put(db, { id, projectId: run.projectId, runId: run.id, kind: "test", title: `${checkPassed(check) ? "Passed" : check.error ? "Execution error" : "Failed"}: ${command}`, body: `${run.task}\n${stage} · attempt ${stage === "baseline" ? 0 : run.attempt}\n${check.error || ""}\n${check.output.slice(-12000)}`, source: `${stage} check · ${run.id}`, commitSha: check.commitSha, updatedAt: check.at });
        });
        db.exec("COMMIT");
      } catch (error) { db.exec("ROLLBACK"); throw error; }
    });
  }
  indexRun(run: Run, project: Project) {
    if (run.kind === "verify") return; // Judging someone else's patch is not project knowledge.
    const signature = createHash("sha256").update(JSON.stringify([run.updatedAt, run.status, run.attempt, run.memoryNote, run.checks.map(check => [check.at, check.code, check.error, check.commitSha]), run.reviewedSha, run.candidateSha, run.reviewError, run.reviewEvidence, run.integrity, run.verify?.integrity, run.phases, project.pinnedMemories])).digest("hex");
    if (this.versions.get(run.id) === signature) return;
    const documents: MemoryDocument[] = [];
    const common = { projectId: project.id, runId: run.id, commitSha: run.reviewedSha || run.candidateSha || run.baseSha, updatedAt: run.updatedAt };
    if (run.memoryNote?.trim()) documents.push({ ...common, id: `conv-${run.id}`, kind: "accepted", title: run.task, body: run.memoryNote, source: `Accepted convention · ${run.id}`, pinned: project.pinnedMemories?.includes(`conv-${run.id}`) });
    const verified = candidateVerified(run);
    const evidence = [run.task, `Files: ${run.changedFiles.join(", ")}`, `Candidate: ${run.candidateSha || "not produced"}`, ...run.checks.map(check => `${checkPassed(check) ? "PASS" : "FAIL"} ${check.command.command} ${check.command.args.join(" ")}`), ...run.findings.map(finding => `${finding.file}: ${finding.body}`), run.error || ""].join("\n");
    if (run.status !== "running" || run.checks.length) documents.push({ ...common, id: verified ? `outcome-${run.id}` : `diagnostic-${run.id}-${run.attempt}`, kind: verified ? "outcome" : "diagnostic", title: run.task, body: evidence, source: `${verified ? "Checked candidate" : "Diagnostic, not a verified solution"} · ${run.id}`, pinned: project.pinnedMemories?.includes(`outcome-${run.id}`) });
    this.upsert(documents);
    this.recordChecks(run, "baseline", run.baseline?.checks || []);
    this.recordChecks(run, "candidate", run.checks);
    this.versions.set(run.id, signature);
  }
  reconcile(data: StoreData, projectId?: string) {
    const projects = new Map(data.projects.filter(project => !projectId || project.id === projectId).map(project => [project.id, project]));
    for (const run of data.runs) { const project = projects.get(run.projectId); if (project) this.indexRun(run, project); }
    this.use(db => {
      const pin = db.prepare("UPDATE documents SET pinned=1 WHERE project_id=? AND id=? AND deleted=0");
      const remove = db.prepare("UPDATE documents SET deleted=1 WHERE project_id=? AND id=? AND deleted=0");
      for (const project of data.projects) for (const id of project.pinnedMemories || []) pin.run(project.id, id);
      for (const item of data.tombstones || []) { const project = data.projects.find(project => project.namespace === item.namespace); if (project) remove.run(project.id, item.uuid); }
    });
  }
  search(projectId: string, query: string, kind = "knowledge", limit = 12, offset = 0, sourceSha?: string) {
    const started = performance.now();
    return this.use(db => {
      const terms = [...new Set(query.toLocaleLowerCase().match(/[\p{L}\p{N}_]+/gu) || [])].slice(0, 24);
      const match = terms.map(term => `"${term.replaceAll('"', '""')}"*`).join(" OR ");
      const kinds = kind === "all" ? [] : kind === "knowledge" ? ["accepted", "outcome", "context"] : [kind];
      const where = `d.project_id=? AND d.deleted=0${kinds.length ? ` AND d.kind IN (${kinds.map(() => "?").join(",")})` : ""}${sourceSha ? " AND (d.kind!='context' OR d.commit_sha=?)" : ""}${match ? " AND memory_fts MATCH ?" : ""}`;
      const args = [projectId, ...kinds, ...(sourceSha ? [sourceSha] : []), ...(match ? [match] : [])];
      // FTS must drive the join. Starting from the project/kind index can
      // re-run the MATCH scan for each document in that scope.
      const from = match ? "memory_fts CROSS JOIN documents d ON d.rowid=memory_fts.rowid" : "documents d";
      const total = Number(db.prepare(`SELECT count(*) AS total FROM ${from} WHERE ${where}`).get(...args)?.total || 0);
      const documents = db.prepare(`SELECT d.id,d.project_id AS projectId,d.kind,d.title,d.body,d.source,d.commit_sha AS commitSha,d.run_id AS runId,d.updated_at AS updatedAt,d.pinned FROM ${from} WHERE ${where} ORDER BY d.pinned DESC,${match ? "bm25(memory_fts,4,1)," : ""}d.updated_at DESC,d.id LIMIT ? OFFSET ?`).all(...args, Math.min(100, Math.max(1, limit)), Math.max(0, offset)) as unknown as MemoryDocument[];
      return { documents, total, elapsedMs: Math.round((performance.now() - started) * 100) / 100, source: "local" as const };
    });
  }
  facts(projectId: string, query: string): Fact[] { return this.search(projectId, query, "knowledge", 12, 0, this.contextRevision(projectId)?.sha).documents.map(doc => ({ uuid: doc.id, fact: `${doc.kind === "context" ? "Repository context" : doc.kind === "accepted" ? "Accepted convention" : "Checked candidate"}: ${doc.title}\n${doc.body.slice(0, 3000)}`, source: [doc.source, ...(doc.runId ? [doc.runId] : [])], kind: doc.kind === "outcome" ? "checked" : doc.kind as Fact["kind"], commitSha: doc.commitSha, validAt: doc.updatedAt })); }
  remove(projectId: string, id: string) { this.use(db => db.prepare("UPDATE documents SET deleted=1 WHERE project_id=? AND id=?").run(projectId, id)); }
  pin(projectId: string, id: string, pinned: boolean) { this.use(db => db.prepare("UPDATE documents SET pinned=? WHERE project_id=? AND id=? AND deleted=0").run(Number(pinned), projectId, id)); }
  projectContext(projectId: string) { return this.use(db => db.prepare("SELECT goal,preferences,share_preferences AS sharePreferences,updated_at AS updatedAt FROM project_context WHERE project_id=?").get(projectId) as { goal: string; preferences: string; sharePreferences: number; updatedAt: string } | undefined); }
  saveProjectContext(projectId: string, goal: string, preferences: string, sharePreferences: boolean) {
    const updatedAt = new Date().toISOString();
    this.use(db => db.prepare("INSERT INTO project_context VALUES(?,?,?,?,?) ON CONFLICT(project_id) DO UPDATE SET goal=excluded.goal,preferences=excluded.preferences,share_preferences=excluded.share_preferences,updated_at=excluded.updated_at").run(projectId, redact(goal), redact(preferences), Number(sharePreferences), updatedAt));
    this.upsert([{ id: `intent-${projectId}`, projectId, kind: "intent", title: "What we are building", body: goal, source: "Explicit project goal · local record", updatedAt }, { id: `preference-${projectId}`, projectId, kind: "preference", title: "Working preferences", body: preferences, source: "Explicit human preferences · no inferred personality", updatedAt }]);
  }
  checkLedger(projectId: string, limit = 16) {
    return this.use(db => {
      const ranked = "WITH ranked AS (SELECT id, row_number() OVER (PARTITION BY command ORDER BY at DESC, CASE stage WHEN 'candidate' THEN 0 ELSE 1 END, id DESC) AS rank FROM test_records WHERE project_id=?) ";
      const records = db.prepare(ranked + "SELECT t.command,t.code,t.error,substr(t.output,-1200) AS output,t.commit_sha AS commitSha,t.at,t.stage FROM test_records t JOIN ranked r ON r.id=t.id WHERE r.rank=1 ORDER BY t.at DESC LIMIT ?").all(projectId,limit) as unknown as TestRecord[];
      const counts = db.prepare(ranked + "SELECT count(*) AS commands,sum(CASE WHEN t.code=0 AND t.error IS NULL THEN 1 ELSE 0 END) AS passed FROM test_records t JOIN ranked r ON r.id=t.id WHERE r.rank=1").get(projectId)!;
      const commands=Number(counts.commands),passed=Number(counts.passed||0);
      return { records, commands, omitted: Math.max(0,commands-limit), passed, failed: commands-passed };
    });
  }
  tests(projectId: string, filter = "all", limit = 30, offset = 0) {
    return this.use(db => {
      const where = `project_id=?${filter === "passed" ? " AND code=0 AND error IS NULL" : filter === "failed" ? " AND (code!=0 OR code IS NULL OR error IS NOT NULL)" : ""}`;
      const total = Number(db.prepare(`SELECT count(*) AS total FROM test_records WHERE ${where}`).get(projectId)?.total || 0);
      const records = db.prepare(`SELECT id,project_id AS projectId,run_id AS runId,attempt,stage,command,code,error,substr(output,-12000) AS output,commit_sha AS commitSha,at FROM test_records WHERE ${where} ORDER BY at DESC,id LIMIT ? OFFSET ?`).all(projectId, Math.min(100, limit), Math.max(0, offset)) as unknown as TestRecord[];
      const counts = db.prepare("SELECT count(*) AS total,sum(CASE WHEN code=0 AND error IS NULL THEN 1 ELSE 0 END) AS passed FROM test_records WHERE project_id=?").get(projectId)!;
      return { records, total, counts: { total: Number(counts.total), passed: Number(counts.passed || 0), failed: Number(counts.total) - Number(counts.passed || 0) } };
    });
  }
  recordedEvidence(projectId: string, sha: string, limit = 12): TestRecord[] {
    return this.use(db => db.prepare("SELECT id,project_id AS projectId,run_id AS runId,attempt,stage,command,code,error,'' AS output,commit_sha AS commitSha,at FROM test_records WHERE project_id=? AND commit_sha=? ORDER BY at DESC,id LIMIT ?").all(projectId, sha, Math.min(30, Math.max(1, limit))) as unknown as TestRecord[]);
  }
}
