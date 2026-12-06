import type { FactTombstone, MemoryReceipt, Project, Run } from "./types";
import { checkPassed } from "./diagnostics";
import { candidateVerified } from "./verification";

const MIN_TEXT_MATCH = 12;

export interface MemoryTimelineItem {
  id: string;
  kind: "accepted" | "outcome";
  title: string;
  what: string;
  when: string;
  runId: string;
  runTask: string;
  commitSha?: string;
  syncStatus: MemoryReceipt["status"];
  syncError?: string;
  usedInLaterRunsCount: number;
  usedInRunIds: string[];
  pinned: boolean;
}

export interface MemoryTimelineResult {
  timeline: MemoryTimelineItem[];
  stats: {
    total: number;
    accepted: number;
    outcomes: number;
    synced: number;
    pending: number;
  };
}

export function buildMemoryTimeline(project: Project, runs: Run[] = [], tombstones: FactTombstone[] = []): MemoryTimelineResult {
  if (!project || !project.id) {
    return {
      timeline: [],
      stats: { total: 0, accepted: 0, outcomes: 0, synced: 0, pending: 0 },
    };
  }

  const projectRuns = (runs || []).filter(r => r && r.projectId === project.id);
  const pinnedIds = new Set(project.pinnedMemories || []);
  const deleted = new Set(tombstones.filter(item => item.namespace === project.namespace).map(item => item.uuid));

  const items: MemoryTimelineItem[] = [];

  for (const run of projectRuns) {
    const runTime = new Date(run.createdAt || 0).getTime();

    // Find later runs in the same project to compute "used in X later runs"
    const laterRuns = projectRuns.filter(r => {
      if (r.id === run.id) return false;
      const t = new Date(r.createdAt || 0).getTime();
      return t > runTime;
    });

    // 1. Accepted convention item
    if (run.memoryNote && typeof run.memoryNote === "string" && run.memoryNote.trim() && !deleted.has(`conv-${run.id}`)) {
      const convId = `conv-${run.id}`;
      const acceptedReceipt = (run.memoryReceipts || []).find(r => r && r.kind === "accepted");
      const syncStatus = acceptedReceipt?.status || "local";

      const noteText = run.memoryNote.trim();

      const usedInRuns = laterRuns.filter(laterRun => {
        if (!laterRun.facts || !Array.isArray(laterRun.facts) || laterRun.facts.length === 0) return false;
        return laterRun.facts.some(fact => {
          if (!fact) return false;
          // Check source references
          if (Array.isArray(fact.source) && fact.source.some(s => typeof s === "string" && (s.includes(run.id) || (acceptedReceipt?.id && s.includes(acceptedReceipt.id))))) {
            return true;
          }
          // Check if fact text contains or matches convention note
          // Containment of a very short string proves nothing: every note contains an empty fact, and a one-word note is inside most facts.
          if (typeof fact.fact === "string" && fact.fact.trim().length >= MIN_TEXT_MATCH && noteText.length >= MIN_TEXT_MATCH && (fact.fact.includes(noteText) || noteText.includes(fact.fact.trim()))) {
            return true;
          }
          // Check commit SHA
          if (run.candidateSha && fact.commitSha && fact.commitSha === run.candidateSha) {
            return true;
          }
          return false;
        });
      });

      items.push({
        id: convId,
        kind: "accepted",
        title: "Accepted team convention",
        what: noteText,
        when: run.updatedAt || run.createdAt || new Date().toISOString(),
        runId: run.id,
        runTask: run.task || "Autonomous coding task",
        commitSha: (run.reviewedSha || run.candidateSha || run.baseSha || "").slice(0, 12),
        syncStatus,
        syncError: acceptedReceipt?.error,
        usedInLaterRunsCount: usedInRuns.length,
        usedInRunIds: usedInRuns.map(r => r.id),
        pinned: pinnedIds.has(convId) || pinnedIds.has(run.id),
      });
    }

    // 2. Verified outcome item (completed run with passing checks and no findings)
    const isCompleted = run.status === "completed";

    if (isCompleted && candidateVerified(run) && !deleted.has(`outcome-${run.id}`)) {
      const outcomeId = `outcome-${run.id}`;
      const outcomeReceipt = (run.memoryReceipts || []).find(r => r && r.kind === "outcome");
      const syncStatus = outcomeReceipt?.status || "local";

      const usedInRuns = laterRuns.filter(laterRun => {
        if (!laterRun.facts || !Array.isArray(laterRun.facts) || laterRun.facts.length === 0) return false;
        return laterRun.facts.some(fact => {
          if (!fact) return false;
          if (Array.isArray(fact.source) && fact.source.some(s => typeof s === "string" && (s.includes(run.id) || (outcomeReceipt?.id && s.includes(outcomeReceipt.id))))) {
            return true;
          }
          if (run.candidateSha && fact.commitSha && fact.commitSha === run.candidateSha) {
            return true;
          }
          return false;
        });
      });

      const checksCount = run.checks.length;
      items.push({
        id: outcomeId,
        kind: "outcome",
        title: "Verified solution outcome",
        what: `Verified patch for "${run.task}". All ${checksCount} check(s) passed with 0 review findings.`,
        when: run.updatedAt || run.createdAt || new Date().toISOString(),
        runId: run.id,
        runTask: run.task || "Autonomous coding task",
        commitSha: (run.reviewedSha || run.candidateSha || "").slice(0, 12),
        syncStatus,
        syncError: outcomeReceipt?.error,
        usedInLaterRunsCount: usedInRuns.length,
        usedInRunIds: usedInRuns.map(r => r.id),
        pinned: pinnedIds.has(outcomeId) || pinnedIds.has(run.id),
      });
    }
  }

  // Sort: Pinned items first, then by date descending
  items.sort((a, b) => {
    if (a.pinned && !b.pinned) return -1;
    if (!a.pinned && b.pinned) return 1;
    return new Date(b.when).getTime() - new Date(a.when).getTime();
  });

  const stats = {
    total: items.length,
    accepted: items.filter(i => i.kind === "accepted").length,
    outcomes: items.filter(i => i.kind === "outcome").length,
    synced: items.filter(i => i.syncStatus === "synced").length,
    pending: items.filter(i => i.syncStatus === "pending").length,
  };

  return {
    timeline: items,
    stats,
  };
}
