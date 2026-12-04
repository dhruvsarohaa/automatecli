import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { git, redact } from "./process";
import { checkPassed } from "./diagnostics";
import { candidateVerified } from "./verification";
import { PreparedRepository } from "./prepared-repository";
import type { CheckResult, Fact, Project, Run, StoreData } from "./types";

export type MemoryKind = "context" | "overview" | "accepted" | "outcome" | "diagnostic" | "test" | "preference" | "intent";
/** `files` are the repository paths a lesson is about. Recall uses them to notice that the code a lesson describes has since changed. */
export type MemoryDocument = { id: string; projectId: string; kind: MemoryKind; title: string; body: string; source: string; commitSha?: string; runId?: string; updatedAt: string; pinned?: boolean; files?: string[] };
/** A recalled document, with the runs whose near-identical lesson was folded into it. */
export type RecalledDocument = MemoryDocument & { alsoFrom: string[]; /** False for a recent verified lesson added because few lessons matched the task. */ matched: boolean };
/** Recall tops up to this many lessons with recent verified ones when fewer match the task. */
export const STANDING_LESSONS = 3;

// Words that appear in nearly every task and failure log. Left in an OR query they match almost every lesson, so recall returns the
// whole memory in index order instead of the lessons that apply. They stay searchable when they are all the user typed.
const STOP = new Set(`a an and are as at be been but by can could did do does for from had has have how if in into is it its may might more most no not of on or our out so than that the their them then there these they this those to too was we were what when where which while who why will with would you your
all any both each few just only own same some such very also about after again before between during over under up down off once here now per via
fix fixes fixed fixing failing fails failed fail error errors issue issues bug bugs problem problems please make makes made need needs use uses used using get gets got new add adds added update updates updated change changes changed implement feature one two
test tests testing passed passes pass expected received actual assertionerror assert true false null undefined
src lib ts tsx js jsx mjs cjs py json md npm npx yarn pnpm run node code file files`.split(/\s+/));
const SPECIFIC_SHAPE = /[a-z][A-Z]|[A-Za-z]\d|\d[A-Za-z]|^[A-Z]{4,}$/;
const SOURCE_PATH = /[\w@.\\/-]+\.(?:[cm]?[jt]sx?|py|rs|go|java|rb|sql|md|json|ya?ml|toml|css|html?)\b/g;
const TOKEN = /[\p{L}\p{N}\p{M}_]+/gu;
const fold = (text: string) => text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLocaleLowerCase();
const OBSERVED = "\nObserved baseline failures:\n";

/** One query term. `words` are FTS words (a stem when `prefix`). `specific` terms are identifiers, error codes and file names, which rarely occur by chance. */
export type RecallTerm = { words: string[]; prefix: boolean; specific: boolean };
function stem(word: string) {
  if (word.length >= 7 && word.endsWith("ing")) return word.slice(0, -3);
  if (word.length >= 6 && word.endsWith("ies")) return word.slice(0, -3);
  if (word.length >= 6 && word.endsWith("ed")) return word.slice(0, -2);
  if (word.length >= 5 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}
function termsFrom(text: string): { normal: RecallTerm[]; specific: RecallTerm[]; raw: string[] } {
  const normal: RecallTerm[] = [], specific: RecallTerm[] = [], raw: string[] = [];
  const plain = (lower: string, exact: boolean) => {
    if (STOP.has(lower) || (lower.length < 2 && /^[\x00-\x7f]*$/.test(lower))) return;
    const base = exact ? lower : stem(lower);
    (exact ? specific : normal).push({ words: [base], prefix: !exact && base.length >= 4, specific: exact });
  };
  const named = new Set<string>();
  for (const found of text.match(SOURCE_PATH) || []) { const base = found.split(/[\\/]/).pop()!.replace(/\.[^.]+$/, ""); if (base.length >= 2) named.add(base); }
  for (const base of named) for (const word of base.match(TOKEN) || []) plain(fold(word), true);
  for (const token of text.match(TOKEN) || []) {
    raw.push(token);
    if (/^\d+$/.test(token) || /^[0-9a-f]{12,}$/i.test(token) || token.length > 40) continue;
    if (token.includes("_")) {
      const words = fold(token).split("_").filter(Boolean);
      if (words.length > 1) specific.push({ words, prefix: false, specific: true }); else if (words.length) plain(words[0], false);
      continue;
    }
    if (SPECIFIC_SHAPE.test(token)) {
      plain(fold(token), true);
      for (const part of token.split(/(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/)) if (part.length >= 4) plain(fold(part), false);
      continue;
    }
    plain(fold(token), false);
  }
  return { normal, specific, raw };
}
/**
 * Turns a task, optionally followed by "Observed baseline failures:" and the failing output, into FTS terms. Everyday words,
 * numbers and hashes are dropped. Identifiers, error codes and file names are kept as exact terms. The task keeps its own share of
 * the term budget so a long failure log cannot push it out. A query made only of everyday words falls back to those words.
 */
export function recallTerms(query: string): { terms: RecallTerm[]; tokenized: boolean } {
  const at = query.indexOf(OBSERVED);
  const task = termsFrom(at < 0 ? query : query.slice(0, at)), failure = termsFrom(at < 0 ? "" : query.slice(at + OBSERVED.length));
  const tokenized = task.raw.length + failure.raw.length > 0;
  const seen = new Set<string>(), terms: RecallTerm[] = [];
  const add = (list: RecallTerm[], limit: number) => { let taken = 0; for (const term of list) { const key = `${term.words.join(" ")}|${term.prefix}`; if (taken >= limit || seen.has(key)) continue; seen.add(key); terms.push(term); taken++; } };
  add(task.normal, 14); add([...task.specific, ...failure.specific], 12); add(failure.normal, 6);
  if (!terms.length && tokenized) add([...task.raw, ...failure.raw].map(token => ({ words: [fold(token)], prefix: fold(token).length >= 4, specific: false })), 24);
  return { terms, tokenized };
}
const ftsExpression = (terms: RecallTerm[]) => terms.map(term => `"${term.words.join(" ").replaceAll('"', '""')}"${term.prefix ? "*" : ""}`).join(" OR ");
function termCoverage(document: MemoryDocument, terms: RecallTerm[]) {
  const tokens = fold(`${document.title} ${document.body}`).match(TOKEN) || [], set = new Set(tokens);
  let matched = 0, specific = false;
  for (const term of terms) {
    const hit = term.prefix ? tokens.some(token => token.startsWith(term.words[0])) : term.words.every(word => set.has(word));
    if (hit) { matched++; if (term.specific) specific = true; }
  }
  return { matched, specific };
}
const squash = (text: string) => fold(text).replace(/\s+/g, " ").trim();
const shortSha = (sha?: string) => (sha || "").slice(0, 8);
const parseFiles = (text: string): string[] => { try { const value = JSON.parse(text); return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []; } catch { return []; } };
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
        CREATE TABLE IF NOT EXISTS documents(id TEXT PRIMARY KEY, project_id TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, source TEXT NOT NULL, commit_sha TEXT, run_id TEXT, updated_at TEXT NOT NULL, pinned INTEGER NOT NULL DEFAULT 0, deleted INTEGER NOT NULL DEFAULT 0, files TEXT);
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
      // Databases created before lessons recorded their files have no such column.
      if (!(db.prepare("PRAGMA table_info(documents)").all() as { name: string }[]).some(column => column.name === "files")) {
        try { db.exec("ALTER TABLE documents ADD COLUMN files TEXT"); } catch (error) { if (!/duplicate column/i.test((error as Error).message)) throw error; }
      }
      return action(db);
    } finally { db.close(); }
  }
  health() { return this.use(db => { db.prepare("SELECT count(*) FROM documents").get(); return { ready: true, detail: "Local persistent memory and full-text index are available. No model API is needed for retrieval." }; }); }
  async checkReadiness() { return this.health(); }
  async request<T>(operation: string, project: Project | null, _settings: unknown, payload: Record<string, unknown> = {}, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    if (operation === "health") return this.health() as T;
    if (operation === "search" && project) {
      const exclude = new Set(Array.isArray(payload.tombstones) ? payload.tombstones.map(String) : []);
      const current = this.contextRevision(project.id)?.sha;
      // Over-fetch, so a lesson whose files have changed can move behind the lessons that still apply without leaving the list short.
      const documents = this.recall(project.id, String(payload.query || ""), { limit: 24, sourceSha: current, exclude });
      const stale = await this.staleness(project, documents, current, signal);
      // Matched lessons first, current before possibly stale; recent lessons that did not match the task come last.
      const ordered = documents.map((document, index) => ({ document, index })).sort((a, b) => Number(stale.has(a.document.id)) - Number(stale.has(b.document.id)) || a.index - b.index).map(({ document }) => document);
      const standing = ordered.filter(document => !document.matched);
      return [...ordered.filter(document => document.matched).slice(0, 12 - standing.length), ...standing].map(document => this.fact(document, stale.get(document.id))) as T;
    }
    throw new Error("This operation is not supported by the local recall adapter.");
  }
  private put(db: DatabaseSync, document: MemoryDocument) {
    const value = JSON.parse(redact(JSON.stringify(document))) as MemoryDocument;
    // A document id belongs to the project that first wrote it. A colliding id from another project is refused, never merged into that
    // project's row, so one project's text can not appear in another project's recall.
    db.prepare(`INSERT INTO documents(id,project_id,kind,title,body,source,commit_sha,run_id,updated_at,pinned,files) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET kind=excluded.kind,title=excluded.title,body=excluded.body,source=excluded.source,commit_sha=excluded.commit_sha,updated_at=excluded.updated_at,pinned=excluded.pinned,files=COALESCE(excluded.files,documents.files) WHERE documents.project_id=excluded.project_id`).run(value.id, value.projectId, value.kind, value.title, value.body.slice(0, 64000), value.source, value.commitSha || null, value.runId || null, value.updatedAt, Number(Boolean(value.pinned)), value.files?.length ? JSON.stringify(value.files.slice(0, 64)) : null);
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
        // put() preserves an explicit user deletion on an existing ID. A pin has to be carried across, because put() writes the pin it is given.
        const pinned = new Set((db.prepare("SELECT id FROM documents WHERE project_id=? AND pinned=1 AND deleted=0").all(projectId) as { id: string }[]).map(row => String(row.id)));
        for (const document of documents) this.put(db, { ...document, pinned: document.pinned || pinned.has(document.id) });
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
          // A baseline check ran at the base commit by definition. A candidate check with no recorded commit is not attributed to the
          // candidate: recorded evidence is looked up by commit, and a guess would let it vouch for code it never ran on.
          db.prepare(`INSERT INTO test_records VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET code=excluded.code,error=excluded.error,output=excluded.output,commit_sha=excluded.commit_sha,at=excluded.at WHERE test_records.project_id=excluded.project_id`).run(id, run.projectId, run.id, stage === "baseline" ? 0 : run.attempt, stage, redact(command), check.code, check.error ? redact(check.error) : null, redact(check.output).slice(-64000), check.commitSha || (stage === "baseline" ? run.baseSha : undefined) || null, check.at);
          this.put(db, { id, projectId: run.projectId, runId: run.id, kind: "test", title: `${checkPassed(check) ? "Passed" : check.error ? "Execution error" : "Failed"}: ${command}`, body: `${run.task}\n${stage} · attempt ${stage === "baseline" ? 0 : run.attempt}\n${check.error || ""}\n${check.output.slice(-12000)}`, source: `${stage} check · ${run.id}`, commitSha: check.commitSha, updatedAt: check.at });
        });
        db.exec("COMMIT");
      } catch (error) { db.exec("ROLLBACK"); throw error; }
    });
  }
  indexRun(run: Run, project: Project) {
    if (run.kind === "verify") return; // Judging someone else's patch is not project knowledge.
    const signature = createHash("sha256").update(JSON.stringify([run.updatedAt, run.status, run.attempt, run.memoryNote, run.checks.map(check => [check.at, check.code, check.error, check.commitSha]), run.reviewedSha, run.candidateSha, run.reviewError, run.reviewEvidence, run.integrity, run.verify?.integrity, run.phases, run.changedFiles, project.pinnedMemories])).digest("hex");
    if (this.versions.get(run.id) === signature) return;
    const documents: MemoryDocument[] = [];
    const common = { projectId: project.id, runId: run.id, commitSha: run.reviewedSha || run.candidateSha || run.baseSha, updatedAt: run.updatedAt, files: run.changedFiles };
    const verified = candidateVerified(run);
    if (run.memoryNote?.trim()) {
      const id = `conv-${run.id}`, existing = this.document(project.id, id);
      const accepted = { ...common, id, kind: "accepted" as const, title: run.task, body: run.memoryNote, source: `Accepted convention · ${run.id}`, pinned: project.pinnedMemories?.includes(id) };
      // A lesson is bound to the commit that was checked and reviewed. When the run no longer shows a verified candidate (a retry, a
      // later attempt, a review of another commit) it must not be created, and an existing one keeps the commit it was accepted at.
      if (verified) documents.push(accepted);
      else if (existing) documents.push({ ...accepted, commitSha: existing.commitSha, updatedAt: existing.updatedAt, source: existing.source, files: undefined });
    }
    const evidence = [run.task, `Files: ${run.changedFiles.join(", ")}`, `Candidate: ${run.candidateSha || "not produced"}`, ...run.checks.map(check => `${checkPassed(check) ? "PASS" : "FAIL"} ${check.command.command} ${check.command.args.join(" ")}`), ...run.findings.map(finding => `${finding.file}: ${finding.body}`), run.error || ""].join("\n");
    if (run.status !== "running" || run.checks.length) documents.push({ ...common, id: verified ? `outcome-${run.id}` : `diagnostic-${run.id}-${run.attempt}`, kind: verified ? "outcome" : "diagnostic", title: run.task, body: evidence, source: `${verified ? "Checked candidate" : "Diagnostic, not a verified solution"} · ${run.id}`, pinned: project.pinnedMemories?.includes(`outcome-${run.id}`) });
    this.upsert(documents);
    // An outcome recorded for this very candidate whose verification no longer holds (a review that now covers another commit, test
    // integrity flags) stops being a checked solution. An outcome recorded for an earlier candidate of the run stays bound to that commit.
    if (!verified) this.withdrawOutcome(project.id, run);
    this.recordChecks(run, "baseline", run.baseline?.checks || []);
    this.recordChecks(run, "candidate", run.checks);
    this.versions.set(run.id, signature);
  }
  private withdrawOutcome(projectId: string, run: Run) {
    const commits = [...new Set([run.candidateSha, run.reviewedSha].filter(Boolean))];
    if (!commits.length) return;
    this.use(db => db.prepare(`UPDATE documents SET kind='diagnostic', source=? WHERE project_id=? AND id=? AND kind='outcome' AND commit_sha IN (${commits.map(() => "?").join(",")})`).run(`Diagnostic, not a verified solution · ${run.id} (verification no longer holds for this commit)`, projectId, `outcome-${run.id}`, ...commits));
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
      const match = ftsExpression(recallTerms(query).terms);
      const kinds = kind === "all" ? [] : kind === "knowledge" ? ["accepted", "outcome", "context"] : [kind];
      const where = `d.project_id=? AND d.deleted=0${kinds.length ? ` AND d.kind IN (${kinds.map(() => "?").join(",")})` : ""}${sourceSha ? " AND (d.kind!='context' OR d.commit_sha=?)" : ""}${match ? " AND memory_fts MATCH ?" : ""}`;
      const args = [projectId, ...kinds, ...(sourceSha ? [sourceSha] : []), ...(match ? [match] : [])];
      // FTS must drive the join. Starting from the project/kind index can
      // re-run the MATCH scan for each document in that scope.
      const from = match ? "memory_fts CROSS JOIN documents d ON d.rowid=memory_fts.rowid" : "documents d";
      const total = Number(db.prepare(`SELECT count(*) AS total FROM ${from} WHERE ${where}`).get(...args)?.total || 0);
      const documents = db.prepare(`SELECT d.id,d.project_id AS projectId,d.kind,d.title,d.body,d.source,d.commit_sha AS commitSha,d.run_id AS runId,d.updated_at AS updatedAt,d.pinned,d.files FROM ${from} WHERE ${where} ORDER BY d.pinned DESC,${match ? "bm25(memory_fts,4,1)," : ""}d.updated_at DESC,d.id LIMIT ? OFFSET ?`).all(...args, Math.min(100, Math.max(1, limit)), Math.max(0, offset)) as unknown as (Omit<MemoryDocument, "files"> & { files: string | null })[];
      return { documents: documents.map(({ files, ...document }) => ({ ...document, ...(files ? { files: parseFiles(files) } : {}) })) as MemoryDocument[], total, elapsedMs: Math.round((performance.now() - started) * 100) / 100, source: "local" as const };
    });
  }
  /**
   * The lessons a task should be shown. Starts from the BM25 candidates and keeps those that share enough with the task: two terms
   * of a query with several, or one identifier, error code or file name. Then it folds lessons that repeat each other (the same task
   * retried, the same convention accepted twice) into the best-ranked one, keeping the runs they came from as provenance.
   */
  recall(projectId: string, query: string, options: { limit?: number; sourceSha?: string; exclude?: ReadonlySet<string> } = {}): RecalledDocument[] {
    const { terms, tokenized } = recallTerms(query);
    const need = terms.length >= 4 ? 2 : 1;
    const kept: RecalledDocument[] = [], byKey = new Map<string, RecalledDocument>();
    for (const document of this.search(projectId, query, "knowledge", 100, 0, options.sourceSha).documents) {
      if (options.exclude?.has(document.id)) continue;
      if (tokenized && terms.length) {
        const coverage = termCoverage(document, terms);
        if (coverage.matched < need && !coverage.specific) continue;
      }
      const key = `${document.kind}|${squash(document.title)}|${document.kind === "accepted" ? squash(document.body) : document.kind === "outcome" ? [...(document.files || [])].sort().join(",") : document.id}`;
      const first = byKey.get(key);
      if (first) { if (document.runId && document.runId !== first.runId) first.alsoFrom.push(document.runId); continue; }
      const recalled = { ...document, alsoFrom: [], matched: true };
      byKey.set(key, recalled); kept.push(recalled);
    }
    const result = kept.slice(0, Math.min(100, Math.max(1, options.limit ?? 12)));
    // Conventions apply across tasks that share no words ("show money through one helper" matters to a shipping message). When few
    // lessons match, the most recent verified ones follow, labelled as not matched, so they inform without posing as relevant.
    // Repository context documents are not lessons and do not count toward the target.
    const lessons = () => result.filter(document => document.kind !== "context").length;
    if (tokenized && terms.length && lessons() < STANDING_LESSONS) {
      const have = new Set(result.map(document => document.id));
      const pool = this.search(projectId, "", "knowledge", 100, 0, options.sourceSha).documents
        .filter(document => (document.kind === "accepted" || document.kind === "outcome") && !have.has(document.id) && !options.exclude?.has(document.id));
      for (const document of [...pool.filter(item => item.kind === "accepted"), ...pool.filter(item => item.kind === "outcome")]) {
        if (lessons() >= STANDING_LESSONS) break;
        const key = `${document.kind}|${squash(document.title)}|${document.kind === "accepted" ? squash(document.body) : [...(document.files || [])].sort().join(",")}`;
        const first = byKey.get(key);
        if (first) { if (document.runId && document.runId !== first.runId && !first.alsoFrom.includes(document.runId)) first.alsoFrom.push(document.runId); continue; }
        const standing = { ...document, alsoFrom: [], matched: false };
        byKey.set(key, standing); result.push(standing);
      }
    }
    return result;
  }
  private fact(doc: RecalledDocument, stale?: string): Fact {
    const label = doc.kind === "context" ? "Repository context" : doc.kind === "accepted" ? "Accepted convention" : "Checked candidate";
    const notes = [...(doc.matched ? [] : ["recent project lesson, not matched to this task"]), ...(stale ? [`possibly stale: ${stale}`] : [])];
    return { uuid: doc.id, fact: `${label}${notes.length ? ` (${notes.join("; ")})` : ""}: ${doc.title}\n${doc.body.slice(0, 3000)}`, source: [doc.source, ...(doc.runId ? [doc.runId] : []), ...doc.alsoFrom], kind: doc.kind === "outcome" ? "checked" : doc.kind as Fact["kind"], commitSha: doc.commitSha, validAt: doc.updatedAt };
  }
  facts(projectId: string, query: string): Fact[] { return this.recall(projectId, query, { sourceSha: this.contextRevision(projectId)?.sha }).map(document => this.fact(document)); }
  /**
   * Lessons whose files differ between the commit they were recorded at and the commit being worked on. A lesson is not dropped,
   * because a convention can outlive an edit, but the engine is told that the code it describes is not the code in front of it.
   */
  private async staleness(project: Project, documents: RecalledDocument[], current: string | undefined, signal?: AbortSignal) {
    const reasons = new Map<string, string>();
    if (!current || !project.path) return reasons;
    const changed = new Map<string, Set<string> | null>();
    for (const document of documents) {
      if (!["accepted", "outcome"].includes(document.kind) || !document.commitSha || !document.files?.length || document.commitSha === current) continue;
      signal?.throwIfAborted();
      if (!changed.has(document.commitSha)) changed.set(document.commitSha, await git(project.path, ["diff", "--name-only", "-z", document.commitSha, current], signal).then(out => new Set(out.split("\0").filter(Boolean)), () => null));
      const files = changed.get(document.commitSha);
      if (!files) reasons.set(document.id, `its commit ${shortSha(document.commitSha)} is not in this repository, so changes to ${document.files.slice(0, 3).join(", ")} cannot be checked`);
      else {
        const touched = document.files.filter(file => files.has(file));
        if (touched.length) reasons.set(document.id, `${touched.slice(0, 3).join(", ")}${touched.length > 3 ? ` and ${touched.length - 3} more` : ""} changed between its commit ${shortSha(document.commitSha)} and the current code ${shortSha(current)}`);
      }
    }
    return reasons;
  }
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
