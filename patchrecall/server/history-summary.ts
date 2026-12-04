import type { Run, CheckResult } from "./types";
import { checkPassed } from "./diagnostics";

export interface DiffStats {
  additions: number;
  deletions: number;
}

export function parseDiffStats(diff?: string | null): DiffStats {
  if (!diff || typeof diff !== "string") {
    return { additions: 0, deletions: 0 };
  }
  let additions = 0;
  let deletions = 0;
  const lines = diff.split(/\r?\n/);
  for (const line of lines) {
    if (line.startsWith("+") && !line.startsWith("+++")) {
      additions++;
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      deletions++;
    }
  }
  return { additions, deletions };
}

export function formatRunOutcome(run?: Partial<Run> | null): string {
  if (run?.kind === "ask") return run.answer ? "Repository answer saved; no code changes or checks claimed." : "Read-only repository question.";
  if (run?.kind === "verify" && run.verify?.verdict && run.status !== "cancelled") return run.verify.verdict.reasons[0] || "Verification finished.";
  if (run?.reviewError) return "Checks captured; review skipped or unavailable. Candidate retained as unreviewed evidence.";
  if (!run || typeof run !== "object") {
    return "No run data available";
  }

  // 1. Files & diff stats
  const filesCount = Array.isArray(run.changedFiles) ? run.changedFiles.length : 0;
  const stats = parseDiffStats(run.diff);
  const diffPart = filesCount > 0
    ? `Changed ${filesCount} file${filesCount === 1 ? "" : "s"} (+${stats.additions} −${stats.deletions})`
    : "No files changed";

  // 2. Checks stats
  const checks: CheckResult[] = Array.isArray(run.checks) ? run.checks : [];
  let checksPart = "No checks run";
  if (checks.length > 0) {
    const passed = checks.filter(c => checkPassed(c)).length;
    checksPart = `${passed}/${checks.length} checks passed`;
  } else if (run.baseline?.checks?.length) {
    const basePassed = run.baseline.checks.filter(c => checkPassed(c)).length;
    checksPart = `${basePassed}/${run.baseline.checks.length} baseline checks`;
  }

  // 3. Review findings stats
  const findingsCount = Array.isArray(run.findings) ? run.findings.length : 0;
  const reviewed = Boolean(run.reviewedSha) || run.phases?.some(p => p.id === "review" && p.status === "done");
  // A review is bound to the commit it read. Its findings (or their absence) say nothing about a different candidate commit.
  const reviewOfOtherCommit = Boolean(run.candidateSha && run.reviewedSha && run.reviewedSha !== run.candidateSha);
  const reviewPart = reviewOfOtherCommit
    ? "review covers an earlier commit, not this candidate"
    : reviewed || run.status === "awaiting_fix" || run.status === "awaiting_memory" || run.status === "completed"
    ? `${findingsCount} review finding${findingsCount === 1 ? "" : "s"}`
    : "Review not run";

  // Handle cancelled or blocked early
  if (run.status === "cancelled") {
    return `Stopped by you · ${diffPart}`;
  }
  if (run.status === "blocked") {
    if (checks.length > 0) {
      return `${diffPart}, ${checksPart}, blocked at attempt limit`;
    }
    const cleanError = run.error ? run.error.split(/\r?\n/)[0]?.slice(0, 48) : "needs attention";
    return `Blocked before candidate: ${cleanError}`;
  }

  return `${diffPart}, ${checksPart}, ${reviewPart}.`;
}

export interface RecentRunsSummary {
  totalRuns: number;
  successfulRuns: number;
  blockedOrFailedRuns: number;
  totalAdditions: number;
  totalDeletions: number;
  totalFilesModified: number;
  checksPassed: number;
  checksTotal: number;
  findingsTotal: number;
  summaryText: string;
}

export function getRecentRunsSummary(runs?: Partial<Run>[] | null): RecentRunsSummary {
  if (!runs || !Array.isArray(runs) || runs.length === 0) {
    return {
      totalRuns: 0,
      successfulRuns: 0,
      blockedOrFailedRuns: 0,
      totalAdditions: 0,
      totalDeletions: 0,
      totalFilesModified: 0,
      checksPassed: 0,
      checksTotal: 0,
      findingsTotal: 0,
      summaryText: "No runs recorded yet. Start a coding task to record verification evidence.",
    };
  }

  const sample = runs.slice(0, 5);
  let successfulRuns = 0;
  let blockedOrFailedRuns = 0;
  let totalAdditions = 0;
  let totalDeletions = 0;
  let totalFilesModified = 0;
  let checksPassed = 0;
  let checksTotal = 0;
  let findingsTotal = 0;

  for (const run of sample) {
    if (!run) continue;

    if (!run.reviewError && run.kind !== "ask" && (run.status === "completed" || run.status === "awaiting_memory")) {
      successfulRuns++;
    } else if (run.status === "blocked" || run.status === "failed") {
      blockedOrFailedRuns++;
    }

    const stats = parseDiffStats(run.diff);
    totalAdditions += stats.additions;
    totalDeletions += stats.deletions;
    if (Array.isArray(run.changedFiles)) {
      totalFilesModified += run.changedFiles.length;
    }

    if (Array.isArray(run.checks)) {
      for (const check of run.checks) {
        checksTotal++;
        if (checkPassed(check)) {
          checksPassed++;
        }
      }
    }

    if (Array.isArray(run.findings)) {
      findingsTotal += run.findings.length;
    }
  }

  const count = sample.length;
  // With no checks recorded there is no pass rate. Reporting 100% would present the absence of evidence as success.
  const passRate = checksTotal > 0 ? `${checksPassed}/${checksTotal} checks passed (${Math.round((checksPassed / checksTotal) * 100)}%)` : "no checks recorded";
  const summaryText = count === 1
    ? `Latest run changed ${totalFilesModified} file(s) (+${totalAdditions} −${totalDeletions}) with ${checksTotal > 0 ? `${checksPassed}/${checksTotal} checks passed` : "no checks recorded"} and ${findingsTotal} review finding(s).`
    : `In the last ${count} runs: ${passRate}, +${totalAdditions} −${totalDeletions} lines across ${totalFilesModified} file modification(s), and ${findingsTotal} review finding(s).`;

  return {
    totalRuns: count,
    successfulRuns,
    blockedOrFailedRuns,
    totalAdditions,
    totalDeletions,
    totalFilesModified,
    checksPassed,
    checksTotal,
    findingsTotal,
    summaryText,
  };
}

export function formatRunDuration(createdAt?: string | null, updatedAt?: string | null, status?: string | null): string {
  if (!createdAt || typeof createdAt !== "string") return "0s";
  const start = new Date(createdAt).getTime();
  if (isNaN(start)) return "0s";
  if (status === "running") {
    return "Running";
  }
  const end = updatedAt && typeof updatedAt === "string" ? new Date(updatedAt).getTime() : start;
  const durationMs = Math.max(0, (isNaN(end) ? start : end) - start);
  const totalSeconds = Math.round(durationMs / 1000);
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }
  if (totalSeconds >= 3600) {
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  }
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
}

export interface DayGroup<T> {
  dayKey: string;
  dayLabel: string;
  runs: T[];
}

function toLocalDayString(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function groupRunsByDay<T extends { createdAt: string }>(runs?: T[] | null): DayGroup<T>[] {
  if (!runs || !Array.isArray(runs) || runs.length === 0) return [];
  const groupsMap = new Map<string, { label: string; runs: T[] }>();
  const now = new Date();
  const todayStr = toLocalDayString(now);
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const yesterdayStr = toLocalDayString(yesterday);

  for (const run of runs) {
    if (!run || !run.createdAt || typeof run.createdAt !== "string") continue;
    const d = new Date(run.createdAt);
    if (isNaN(d.getTime())) continue;
    const dateKey = toLocalDayString(d);

    let label: string;
    const formattedDate = d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
    if (dateKey === todayStr) {
      label = `Today · ${formattedDate}`;
    } else if (dateKey === yesterdayStr) {
      label = `Yesterday · ${formattedDate}`;
    } else {
      label = formattedDate;
    }

    let entry = groupsMap.get(dateKey);
    if (!entry) {
      entry = { label, runs: [] };
      groupsMap.set(dateKey, entry);
    }
    entry.runs.push(run);
  }

  return Array.from(groupsMap.entries()).map(([dayKey, entry]) => ({
    dayKey,
    dayLabel: entry.label,
    runs: entry.runs,
  }));
}

export interface RunSideComparison {
  id: string;
  task: string;
  projectName: string;
  branch: string;
  status: string;
  createdAt: string;
  duration: string;
  attempts: number;
  filesChanged: number;
  diffStats: DiffStats;
  checksPassed: number;
  checksTotal: number;
  findingsCount: number;
  memoryFactsCount: number;
  memoryFacts: string[];
  memoryNote?: string;
  commitSha: string;
}

export interface RunComparisonResult {
  runA: RunSideComparison;
  runB: RunSideComparison;
  contrast: {
    memorySummary: string;
    checksSummary: string;
    attemptsSummary: string;
    diffSummary: string;
  };
}

export function buildRunSideComparison(run: Partial<Run>): RunSideComparison {
  const id = run.id || "unknown";
  const task = run.task || "No task described";
  const projectName = run.projectName || "Unknown project";
  const branch = run.branch || "unknown";
  const status = run.status || "unknown";
  const createdAt = run.createdAt || new Date().toISOString();
  const duration = formatRunDuration(run.createdAt, run.updatedAt, run.status);
  const attempts = typeof run.attempt === "number" ? run.attempt : 1;
  const filesChanged = Array.isArray(run.changedFiles) ? run.changedFiles.length : 0;
  const diffStats = parseDiffStats(run.diff);

  const checks = Array.isArray(run.checks) ? run.checks : [];
  const checksPassed = checks.filter(c => checkPassed(c)).length;
  const checksTotal = checks.length;

  const findingsCount = Array.isArray(run.findings) ? run.findings.length : 0;
  // Repository context is returned for every task. Only lessons from earlier runs show that memory was in play.
  const facts = (Array.isArray(run.facts) ? run.facts : []).filter(fact => fact?.kind !== "context");
  const memoryFactsCount = facts.length;
  const memoryFacts = facts.map(f => typeof f.fact === "string" ? f.fact : "").filter(Boolean);
  const memoryNote = run.memoryNote || undefined;
  const commitSha = (run.reviewedSha || run.candidateSha || run.baseSha || "").slice(0, 12);

  return {
    id,
    task,
    projectName,
    branch,
    status,
    createdAt,
    duration,
    attempts,
    filesChanged,
    diffStats,
    checksPassed,
    checksTotal,
    findingsCount,
    memoryFactsCount,
    memoryFacts,
    memoryNote,
    commitSha,
  };
}

export function compareRuns(runA: Partial<Run>, runB: Partial<Run>): RunComparisonResult {
  const compA = buildRunSideComparison(runA || {});
  const compB = buildRunSideComparison(runB || {});

  // 1. Memory Contrast (Memory on vs Memory off)
  let memorySummary = "";
  if (compA.memoryFactsCount > 0 && compB.memoryFactsCount === 0) {
    memorySummary = `Memory active on Run A (${compA.memoryFactsCount} facts recalled) vs cold/no memory on Run B (0 facts).`;
  } else if (compA.memoryFactsCount === 0 && compB.memoryFactsCount > 0) {
    memorySummary = `Cold/no memory on Run A (0 facts) vs memory active on Run B (${compB.memoryFactsCount} facts recalled).`;
  } else if (compA.memoryFactsCount > 0 && compB.memoryFactsCount > 0) {
    memorySummary = `Both runs had memory active (Run A: ${compA.memoryFactsCount} facts, Run B: ${compB.memoryFactsCount} facts).`;
  } else {
    memorySummary = `Neither run recalled context from memory (0 facts recorded).`;
  }
  if (compA.memoryNote || compB.memoryNote) {
    const notePart = compA.memoryNote && compB.memoryNote
      ? "Both runs contributed accepted conventions."
      : compA.memoryNote
      ? "Run A contributed an accepted convention."
      : "Run B contributed an accepted convention.";
    memorySummary += ` ${notePart}`;
  }

  // 2. Checks contrast
  const checksSummary = `Run A passed ${compA.checksPassed}/${compA.checksTotal} checks; Run B passed ${compB.checksPassed}/${compB.checksTotal} checks.`;

  // 3. Attempts and duration contrast
  const attemptsSummary = `Run A required ${compA.attempts} attempt(s) (${compA.duration}); Run B required ${compB.attempts} attempt(s) (${compB.duration}).`;

  // 4. Diff contrast
  const diffSummary = `Run A modified ${compA.filesChanged} file(s) (+${compA.diffStats.additions} −${compA.diffStats.deletions}); Run B modified ${compB.filesChanged} file(s) (+${compB.diffStats.additions} −${compB.diffStats.deletions}).`;

  return {
    runA: compA,
    runB: compB,
    contrast: {
      memorySummary,
      checksSummary,
      attemptsSummary,
      diffSummary,
    },
  };
}
