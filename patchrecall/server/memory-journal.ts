import { mkdir, open, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import type { MemoryEngine } from "./memory";
import type { Store } from "./store";
import type { MemoryReceipt, Project, Run, Settings } from "./types";
import { redact } from "./process";
import { checkPassed } from "./diagnostics";

import { graphAllowed, graphMemoryEnabled } from "./context-policy";
import { candidateVerified } from "./verification";
type Entry = { receipt: MemoryReceipt; runId: string; project: Project; settings: Settings; payload: Record<string, unknown> };
const now = () => new Date().toISOString();

export class MemoryJournal {
  private active = new Set<string>();
  private timer?: ReturnType<typeof setInterval>;
  constructor(private store: Store, private engine: () => MemoryEngine, private onCapture?: (run: Run, project: Project) => void) {}
  get directory() { return path.join(this.store.directory, "memory-journal"); }
  get quarantineDirectory() { return path.join(this.directory, "quarantine"); }
  private file(id: string) { if (!/^[a-f\d-]{36}$/.test(id)) throw new Error("Invalid memory record identifier."); return path.join(this.directory, `${id}.json`); }

  private isValidEntry(entry: unknown, name: string): entry is Entry {
    if (!entry || typeof entry !== "object") return false;
    const candidate = entry as Partial<Entry>;
    if (!candidate.receipt || typeof candidate.receipt !== "object") return false;
    const r = candidate.receipt;
    if (typeof r.id !== "string" || !/^[a-f\d-]{36}$/.test(r.id)) return false;
    if (name !== `${r.id}.json`) return false;
    if (!["outcome", "accepted", "diagnostic"].includes(r.kind as string)) return false;
    if (!["local", "pending", "synced", "local_only"].includes(r.status as string)) return false;
    if (typeof r.createdAt !== "string") return false;
    if (typeof r.attempts !== "number") return false;
    if (typeof candidate.runId !== "string" || !candidate.runId) return false;
    if (!candidate.project || typeof candidate.project !== "object" || typeof candidate.project.id !== "string") return false;
    if (!candidate.settings || typeof candidate.settings !== "object") return false;
    if (!candidate.payload || typeof candidate.payload !== "object") return false;
    return true;
  }

  private async quarantine(name: string, reason: string) {
    const source = path.join(this.directory, name);
    await mkdir(this.quarantineDirectory, { recursive: true });
    const target = path.join(this.quarantineDirectory, name);
    await rename(source, target).catch(async () => {
      await rename(source, path.join(this.quarantineDirectory, `${Date.now()}-${name}`)).catch(() => {});
    });
    console.error(`Quarantined journal record ${name}: ${reason}`);
    await writeFile(
      path.join(this.quarantineDirectory, `${name}.recovery.json`),
      JSON.stringify({ quarantinedAt: now(), originalName: name, reason }, null, 2)
    ).catch(() => {});
  }

  private async write(entry: Entry) {
    await mkdir(this.directory, { recursive: true });
    const temporary = this.file(entry.receipt.id) + ".tmp";
    const handle = await open(temporary, "w", 0o600);
    try { await handle.writeFile(JSON.stringify(entry, null, 2)); await handle.sync(); } finally { await handle.close(); }
    // Windows refuses to replace a file another process (an indexer, an antivirus scan) has open. Retry briefly rather than failing the
    // remember phase after the payload is already safely on disk.
    for (let attempt = 0; ; attempt++) {
      try { await rename(temporary, this.file(entry.receipt.id)); return; }
      catch (error) {
        if (attempt >= 6 || !["EPERM", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException).code || "")) throw error;
        await new Promise(resolve => setTimeout(resolve, 40 * (attempt + 1)));
      }
    }
  }

  private async publish(entry: Entry) {
    const run = this.store.data.runs.find(run => run.id === entry.runId);
    if (!run) {
      console.warn(`Orphan journal record ${entry.receipt.id} preserved for missing run ${entry.runId}`);
      return;
    }
    run.memoryReceipts ||= [];
    const index = run.memoryReceipts.findIndex(receipt => receipt.id === entry.receipt.id);
    if (index >= 0) run.memoryReceipts[index] = structuredClone(entry.receipt);
    else run.memoryReceipts.push(structuredClone(entry.receipt));
    const phase = run.phases.find(phase => phase.id === "remember");
    if (phase) {
      const pending = run.memoryReceipts.filter(receipt => receipt.status === "pending").length;
      phase.status = pending ? "pending" : "done";
      phase.detail = pending ? `Saved locally; ${pending} graph synchronization(s) pending. Retry is available.` : run.memoryReceipts.some(receipt => ["local", "local_only"].includes(receipt.status)) ? "Saved in persistent local memory. Graph synchronization is optional." : "Important run details saved locally and synchronized to Graphiti.";
    }
    await this.store.save();
  }

  async reconcile() {
    const entries = await this.entries();
    for (const entry of entries) {
      await this.publish(entry);
    }
  }

  async capture(run: Run, kind: MemoryReceipt["kind"], note?: string, options: { signal?: AbortSignal; defer?: boolean } = {}): Promise<MemoryReceipt> {
    const original = this.store.data.projects.find(project => project.id === run.projectId);
    if (!original) throw new Error("Cannot journal a run without its repository identity.");
    this.onCapture?.(run, original);
    const verified = kind !== "diagnostic" && candidateVerified(run);
    const classification = verified ? kind : "diagnostic";
    const hash = createHash("sha256").update([run.id, run.attempt, run.reviewedSha || run.snapshotId || "", classification, classification === "diagnostic" ? `${run.status}:${run.error || ""}` : "", note || ""].join(":" )).digest("hex").slice(0, 32);
    const id = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20)}`;
    const name = `${id}.json`;
    let text: string | undefined;
    try { text = await readFile(this.file(id), "utf8"); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    if (text !== undefined) {
      // A record that cannot be read back is quarantined and written again from the run, not allowed to fail the remember phase for good.
      let existing: unknown;
      try { existing = JSON.parse(text); } catch { existing = undefined; }
      if (this.isValidEntry(existing, name)) { await this.publish(existing); return existing.receipt; }
      await this.quarantine(name, `Unreadable or invalid journal record found while saving ${name}`);
    }
    const project = { ...original, namespace: verified ? original.namespace : `${original.namespace}__diagnostics` };
    const entry: Entry = JSON.parse(redact(JSON.stringify({
      receipt: { id, kind: classification, status: run.settings.memoryPolicy === "local_only" ? "local_only" : graphMemoryEnabled(run.settings) && graphAllowed(original) ? "pending" : "local", createdAt: now(), attempts: 0 }, runId: run.id, project, settings: run.settings,
      payload: { name: `${verified ? "Checked candidate" : "Diagnostic outcome"} ${run.id.slice(0, 8)}`, source: `AutomateCLI run ${run.id}; commit ${run.reviewedSha || run.candidateSha || run.baseSha}; journal ${id}`,
        episodeId: id,
        episode: { task: run.task, attempt: run.attempt, status: classification === "outcome" ? "checked_candidate" : classification === "accepted" ? "accepted_candidate" : run.status, verification: verified ? "configured_checks_passed_and_review_returned_no_findings" : "unverified_diagnostic_history",
          acceptedKnowledge: classification === "accepted" ? note : undefined, acceptance: classification === "accepted" ? "explicit_user_acceptance" : "not_recorded", merged: false,
          commit: run.reviewedSha || run.candidateSha || null,
          snapshotId: run.snapshotId || run.candidateSha || null,
          base: run.baseSha, files: run.changedFiles,
          baseline: run.baseline ? { baseCommit: run.baseSha, startedAt: run.baseline.startedAt, completedAt: run.baseline.completedAt || null, configuredCommands: run.baseline.plan,
            checks: run.baseline.checks.map(check => ({ command: check.command, exitCode: check.code, executionError: check.error, observations: check.observations, outputExcerpt: check.output.slice(-4000) })) } : undefined,
          checks: run.checks.map(check => ({ command: check.command, exitCode: check.code, executionError: check.error, failureExcerpt: checkPassed(check) ? undefined : check.output.slice(-4000) })),
          reviewFindings: run.findings.map(finding => ({ file: finding.file, line: finding.line, severity: finding.severity, body: finding.body })), error: run.error, recordedAt: now() } },
    }))) as Entry;
    // Persist and fsync the complete payload before any external service call.
    await this.write(entry); await this.publish(entry);
    // External graph work is queued; local evidence and recall are ready immediately.
    return entry.receipt;
  }

  private async sync(entry: Entry, signal?: AbortSignal) {
    if (entry.receipt.status !== "pending" || this.active.has(entry.receipt.id)) return;
    this.active.add(entry.receipt.id);
    try {
      entry.receipt.attempts += 1;
      // A stable episode UUID allows replaying the same journal record after interruption.
      const result = await this.engine().request<{ episodeId: string }>("remember", entry.project, { ...entry.settings, timeoutSeconds: Math.min(entry.settings.timeoutSeconds, 90) }, entry.payload, signal);
      if (!result.episodeId) throw new Error("Graphiti returned no episode identifier.");
      entry.receipt.status = "synced"; entry.receipt.episodeId = result.episodeId; delete entry.receipt.error; delete entry.receipt.nextRetryAt;
    } catch (error) {
      entry.receipt.error = redact((error as Error).message).slice(-1200);
      entry.receipt.nextRetryAt = new Date(Date.now() + Math.min(3_600_000, 30_000 * 2 ** Math.min(entry.receipt.attempts, 7))).toISOString();
    } finally {
      try { await this.write(entry); await this.publish(entry); } finally { this.active.delete(entry.receipt.id); }
    }
  }

  async entries(): Promise<Entry[]> {
    const names = await readdir(this.directory).catch(error => { if (error.code === "ENOENT") return []; throw error; });
    const records = await Promise.all(names.filter(name => /^[a-f\d-]{36}\.json$/.test(name)).map(async name => {
      try {
        const text = await readFile(path.join(this.directory, name), "utf8");
        const entry = JSON.parse(text);
        if (!this.isValidEntry(entry, name)) {
          await this.quarantine(name, `Invalid journal record schema in ${name}`);
          return null;
        }
        return entry as Entry;
      } catch (error) {
        await this.quarantine(name, redact((error as Error).message));
        return null;
      }
    }));
    return records.filter((entry): entry is Entry => entry !== null);
  }

  async summary() {
    const entries = await this.entries();
    return {
      saved: entries.length,
      syncEnabled: graphMemoryEnabled(this.store.data.settings),
      pending: entries.filter(entry => entry.receipt.status === "pending").length,
      localOnly: entries.filter(entry => entry.receipt.status === "local_only").length,
      syncPaused: this.store.data.settings.memoryPolicy === "local_only",
      records: entries.map(entry => ({
        ...entry.receipt,
        runId: entry.runId,
        projectId: entry.project.id,
        orphan: !this.store.data.runs.some(run => run.id === entry.runId),
      })).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    };
  }

  async flush(force = false) {
    if (!graphMemoryEnabled(this.store.data.settings)) return this.summary();
    await this.reconcile();
    const entries = await this.entries();
    for (const entry of entries) {
      const project = this.store.data.projects.find(project => project.id === entry.project.id);
      if (!project || !graphAllowed(project) || !graphAllowed(entry.project)) continue;
      if (entry.receipt.status === "local") entry.receipt.status = "pending";
      if (entry.receipt.status !== "pending") continue;
      // Automatic work is bounded. Durable pending records remain available for manual retry.
      if (!force && (entry.receipt.attempts >= 8 || (entry.receipt.nextRetryAt && entry.receipt.nextRetryAt > now()))) continue;
      if (force) entry.settings = { ...this.store.data.settings };
      await this.sync(entry);
    }
    return this.summary();
  }

  start() {
    if (this.timer) return;
    // Workflow recovery reconciles once on startup. Local-only operation must
    // not re-save every historical run on a recurring synchronization timer.
    if (graphMemoryEnabled(this.store.data.settings)) void this.flush().catch(error => console.error("Memory journal recovery:", redact((error as Error).message)));
    this.timer = setInterval(() => { if (graphMemoryEnabled(this.store.data.settings)) void this.flush().catch(error => console.error("Memory journal synchronization:", redact((error as Error).message))); }, 60_000);
    this.timer.unref();
  }

  stop() { if (this.timer) clearInterval(this.timer); this.timer = undefined; }
}
