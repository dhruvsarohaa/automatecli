import { useState } from "react";
import { ArrowRight, ArrowsLeftRight, ArrowUpRight, Brain, ClockCounterClockwise, GitDiff, MagnifyingGlass, X } from "@phosphor-icons/react";
import { Button } from "./ui/button";
import { Modal } from "./ui/dialog";
import { PerformanceReport } from "./run-performance";
import { Status } from "./workspace-shared";
import { historyReason } from "@/lib/evidence-presentation";
import { cn } from "@/lib/utils";
import { runTitle } from "@/lib/verify-presentation";
import { formatRunOutcome, getRecentRunsSummary, formatRunDuration, groupRunsByDay, compareRuns, type RunComparisonResult } from "../../server/history-summary";
import type { Run } from "../../server/types";

function CompareColumn({ label, run, comp, onSelectRun }: { label: string; run: Run; comp: RunComparisonResult["runA"]; onSelectRun: (runId: string, projectId: string) => void }) {
  return (
    <div className="compare-run-column">
      <div className="column-header">
        <span className="column-run-tag">Run {label} · {comp.id.slice(0, 8)}</span>
        <Status status={comp.status} run={run} compact />
      </div>
      <strong className="compare-task-title">{comp.task}</strong>
      <div className="compare-meta-line">
        <span>{comp.projectName}</span>
        <span>·</span>
        <code>{comp.branch}</code>
      </div>
  
      {/* Memory Card */}
      <div className="compare-section-card">
        <h4>Memory & Recalled Context</h4>
        <div className="compare-stat-row">
          <span>Facts recalled:</span>
          <strong className={cn(comp.memoryFactsCount > 0 ? "highlight-active" : "highlight-muted")}>
            {comp.memoryFactsCount} fact(s)
          </strong>
        </div>
        {comp.memoryFacts.length > 0 ? (
          <ul className="compare-facts-list">
            {comp.memoryFacts.map((f, i) => (
              <li key={i}>{f}</li>
            ))}
          </ul>
        ) : (
          <small className="muted-text">No facts recalled (memory cold/off).</small>
        )}
        {comp.memoryNote && (
          <div className="compare-note-box">
            <small>Accepted convention:</small>
            <p>{comp.memoryNote}</p>
          </div>
        )}
      </div>
  
      {/* Checks Card */}
      <div className="compare-section-card">
        <h4>Validation Checks</h4>
        <div className="compare-stat-row">
          <span>Passed checks:</span>
          <strong>{comp.checksPassed}/{comp.checksTotal} passed</strong>
        </div>
      </div>
  
      {/* Review Findings */}
      <div className="compare-section-card">
        <h4>Review Gatekeeper</h4>
        <div className="compare-stat-row">
          <span>Findings:</span>
          <strong>{comp.findingsCount} finding(s)</strong>
        </div>
      </div>
  
      {/* Work & Efficiency */}
      <div className="compare-section-card">
        <h4>Work & Code Changes</h4>
        <div className="compare-stat-row">
          <span>Duration:</span>
          <strong>{comp.duration}</strong>
        </div>
        <div className="compare-stat-row">
          <span>Attempts:</span>
          <strong>{comp.attempts} att.</strong>
        </div>
        <div className="compare-stat-row">
          <span>Files changed:</span>
          <strong>{comp.filesChanged} file(s)</strong>
        </div>
        <div className="compare-stat-row">
          <span>Lines changed:</span>
          <span className="diff-lines-text">
            <span className="diff-add">+{comp.diffStats.additions}</span>{" "}
            <span className="diff-del">−{comp.diffStats.deletions}</span>
          </span>
        </div>
      </div>
  
      <Button
        variant="secondary"
        size="small"
        onClick={() => onSelectRun(run.id, run.projectId)}
      >
        Open Run {label} in Workbench <ArrowRight size={16} weight="regular" />
      </Button>
    </div>
  );
}

function CompareRunsModal({
  open,
  onOpenChange,
  runA,
  runB,
  onSelectRun,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  runA: Run;
  runB: Run;
  onSelectRun: (runId: string, projectId: string) => void;
}) {
  const comp = compareRuns(runA, runB);

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Side-by-side run comparison"
      description="Contrast code changes, checks, duration, attempts, and memory context across two runs."
    >
      <div className="compare-modal-body">
        {/* Contrast Summary Banner */}
        <div className="compare-contrast-banner">
          <Brain size={18} weight="regular" />
          <div>
            <strong>Memory Context Contrast:</strong>
            <p>{comp.contrast.memorySummary}</p>
          </div>
        </div>

        {/* 2-Column Comparison Grid */}
        <div className="compare-two-columns">
          <CompareColumn label="A" run={runA} comp={comp.runA} onSelectRun={onSelectRun} />
          <CompareColumn label="B" run={runB} comp={comp.runB} onSelectRun={onSelectRun} />
        </div>
      </div>
      <div className="modal-actions">
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          Close comparison
        </Button>
      </div>
    </Modal>
  );
}
export function HistoryView({
  runs,
  onSelectRun,
  onOpenWorkbench,
}: {
  runs: Run[];
  onSelectRun: (runId: string, projectId: string) => void;
  onOpenWorkbench: () => void;
}) {
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "finished" | "blocked" | "running">("all");
  const [selectedForCompare, setSelectedForCompare] = useState<string[]>([]);
  const [compareModalOpen, setCompareModalOpen] = useState(false);

  // Status counts
  const allCount = runs.length;
  const finishedCount = runs.filter(r => r.status === "completed" || r.status === "awaiting_memory").length;
  const blockedCount = runs.filter(r => r.status === "blocked" || r.status === "failed" || r.status === "awaiting_fix").length;
  const runningCount = runs.filter(r => r.status === "running").length;

  // Filter runs by status tab
  const statusFiltered = runs.filter(run => {
    if (statusFilter === "finished") return run.status === "completed" || run.status === "awaiting_memory";
    if (statusFilter === "blocked") return run.status === "blocked" || run.status === "failed" || run.status === "awaiting_fix";
    if (statusFilter === "running") return run.status === "running";
    return true;
  });

  // Filter runs by search query
  const q = search.trim().toLowerCase();
  const filteredRuns = !q ? statusFiltered : statusFiltered.filter(run => {
    return (
      (run.task && run.task.toLowerCase().includes(q)) ||
      (run.projectName && run.projectName.toLowerCase().includes(q)) ||
      (run.branch && run.branch.toLowerCase().includes(q)) ||
      (run.candidateSha && run.candidateSha.toLowerCase().includes(q)) ||
      (run.baseSha && run.baseSha.toLowerCase().includes(q)) ||
      (run.memoryNote && run.memoryNote.toLowerCase().includes(q))
    );
  });

  // Group by day
  const dayGroups = groupRunsByDay(filteredRuns);

  // Selected runs for compare
  const runA = runs.find(r => r.id === selectedForCompare[0]);
  const runB = runs.find(r => r.id === selectedForCompare[1]);

  function toggleCompare(runId: string) {
    setSelectedForCompare(curr => {
      if (curr.includes(runId)) {
        return curr.filter(id => id !== runId);
      }
      if (curr.length >= 2) {
        return [curr[1], runId];
      }
      return [...curr, runId];
    });
  }

  return (
    <>
      <div className="page-title">
        <div>
          <h1>Run history</h1>
          <p>Your changes and their outcomes, in one place</p>
        </div>
      </div>

      {runs.length > 0 && <details className="page-disclosure history-overview"><summary>Activity summary</summary><RecentRunsCard runs={runs} onSelectRun={onSelectRun} /></details>}
      <PerformanceReport />

      {/* History Toolbar: Filter tabs & Search box */}
      <div className="history-toolbar">
        <div className="history-filter-pills" role="tablist" aria-label="Filter runs by status">
          <button
            type="button"
            role="tab"
            aria-selected={statusFilter === "all"}
            className={cn("pill-btn", statusFilter === "all" && "pill-btn-active")}
            onClick={() => setStatusFilter("all")}
          >
            All ({allCount})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={statusFilter === "finished"}
            className={cn("pill-btn", statusFilter === "finished" && "pill-btn-active")}
            onClick={() => setStatusFilter("finished")}
          >
            Finished ({finishedCount})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={statusFilter === "blocked"}
            className={cn("pill-btn", statusFilter === "blocked" && "pill-btn-active")}
            onClick={() => setStatusFilter("blocked")}
          >
            Blocked ({blockedCount})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={statusFilter === "running"}
            className={cn("pill-btn", statusFilter === "running" && "pill-btn-active")}
            onClick={() => setStatusFilter("running")}
          >
            Running ({runningCount})
          </button>
        </div>

        <div className="history-search-wrap">
          <MagnifyingGlass size={16} weight="regular" />
          <input
            type="text"
            className="history-search-input"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search runs, branches or SHAs"
            aria-label="Search run history"
          />
          {search && (
            <button
              type="button"
              className="icon-button"
              aria-label="Clear search"
              onClick={() => setSearch("")}
            >
              <X size={16} weight="regular" />
            </button>
          )}
        </div>
      </div>

      {/* Floating/Docked Compare Bar when runs are selected */}
      {selectedForCompare.length > 0 && (
        <div className="history-compare-bar" role="status" aria-live="polite">
          <div className="compare-bar-content">
            <ArrowsLeftRight size={18} weight="regular" />
            {selectedForCompare.length === 1 ? (
              <span>
                Selected <strong>{runA?.task.slice(0, 40)}…</strong> — select 1 more run to compare side by side.
              </span>
            ) : (
              <span>
                Selected 2 runs: <strong>{runA?.id.slice(0, 8)}</strong> vs <strong>{runB?.id.slice(0, 8)}</strong>
              </span>
            )}
          </div>
          <div className="compare-bar-actions">
            {selectedForCompare.length === 2 && (
              <Button
                variant="default"
                size="small"
                onClick={() => setCompareModalOpen(true)}
              >
                <GitDiff size={16} weight="regular" />
                Compare side by side
              </Button>
            )}
            <Button
              variant="secondary"
              size="small"
              onClick={() => setSelectedForCompare([])}
            >
              Clear selection
            </Button>
          </div>
        </div>
      )}

      {/* Grouped History List */}
      <div className="history-table">
        <div className="history-table-head">
          <span className="th-compare">Select</span>
          <span>Task / repository</span>
          <span>Status</span>
          <span className="th-stats">Duration & stats</span>
        </div>

        {dayGroups.length === 0 ? (
          <div className="table-empty">
            <ClockCounterClockwise size={24} weight="regular" />
            <h2>{search || statusFilter !== "all" ? "No matching runs found" : "No attempts yet"}</h2>
            <p>
              {search || statusFilter !== "all"
                ? `No runs matched your active filters (${statusFilter !== "all" ? `Status: ${statusFilter}` : ""} ${search ? `Query: "${search}"` : ""}).`
                : "Completed and interrupted runs will appear here with their evidence."}
            </p>
            {search || statusFilter !== "all" ? (
              <Button
                variant="secondary"
                size="small"
                onClick={() => {
                  setSearch("");
                  setStatusFilter("all");
                }}
              >
                Reset filters
              </Button>
            ) : (
              <Button variant="secondary" onClick={onOpenWorkbench}>
                Open workbench<ArrowRight size={16} weight="regular" />
              </Button>
            )}
          </div>
        ) : (
          dayGroups.map(group => (
            <div key={group.dayKey} className="history-day-section">
              <div className="history-day-header">
                <h3>{group.dayLabel}</h3>
                <span>{group.runs.length} run{group.runs.length === 1 ? "" : "s"}</span>
              </div>

              {group.runs.map(item => {
                const isSelected = selectedForCompare.includes(item.id);
                const duration = formatRunDuration(item.createdAt, item.updatedAt, item.status);
                const filesCount = Array.isArray(item.changedFiles) ? item.changedFiles.length : 0;
                const attemptsCount = typeof item.attempt === "number" ? item.attempt : 1;
                const timeOfDay = new Date(item.createdAt).toLocaleTimeString(undefined, {
                  hour: "2-digit",
                  minute: "2-digit",
                });

                return (
                  <div key={item.id} className={cn("history-row-wrap", isSelected && "history-row-selected")}>
                    <label className="compare-checkbox-col">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => toggleCompare(item.id)}
                        aria-label={`Select run ${item.id.slice(0, 8)} for comparison`}
                        title={isSelected ? "Deselect for comparison" : "Select for side-by-side comparison"}
                      />
                    </label>
                    <button
                      type="button"
                      className="history-row"
                      onClick={() => onSelectRun(item.id, item.projectId)}
                    >
                      <span className="history-task-col">
                        <strong>{runTitle(item)}</strong>
                        <span className="history-outcome-line">{historyReason(item) || formatRunOutcome(item)}</span>
                        <small>{item.projectName} · {item.branch}</small>
                      </span>

                      <Status status={item.status} run={item} compact />

                      <span className="history-stats-col">
                        <div className="row-metrics-chips">
                          <span className="row-metric-badge" title="Run duration">{duration}</span>
                          <span className="row-metric-badge" title="Files modified in candidate">{filesCount} file{filesCount === 1 ? "" : "s"}</span>
                        </div>
                        <span className="row-time-text">{timeOfDay}<ArrowUpRight size={16} weight="regular" /></span>
                      </span>
                    </button>
                  </div>
                );
              })}
            </div>
          ))
        )}
      </div>

      {/* Compare Modal */}
      {runA && runB && (
        <CompareRunsModal
          open={compareModalOpen}
          onOpenChange={setCompareModalOpen}
          runA={runA}
          runB={runB}
          onSelectRun={(id, pId) => {
            onSelectRun(id, pId);
            setCompareModalOpen(false);
          }}
        />
      )}
    </>
  );
}
function RecentRunsCard({ runs, onSelectRun }: { runs: Run[]; onSelectRun?: (runId: string, projectId: string) => void }) {
  if (!runs.length) return null;
  const summary = getRecentRunsSummary(runs);
  const sample = runs.slice(0, 5);

  return (
    <section className="recent-runs-card" aria-label="Recent run outcomes">
      <div className="recent-runs-header">
        <div className="recent-runs-title-group">
          <ClockCounterClockwise size={18} weight="regular" />
          <div>
            <h2>What happened in the last {summary.totalRuns} run{summary.totalRuns === 1 ? "" : "s"}</h2>
            <p className="recent-runs-subtext">{summary.summaryText}</p>
          </div>
        </div>
      </div>
      <div className="recent-runs-metrics-grid">
        <div className="recent-metric-tile">
          <span className="metric-label">Validation checks</span>
          <strong className="metric-val">
            {summary.checksTotal > 0 ? `${summary.checksPassed}/${summary.checksTotal}` : "None run"}
          </strong>
          <small className="metric-hint">
            {summary.checksTotal > 0 ? `${Math.round((summary.checksPassed / summary.checksTotal) * 100)}% pass rate` : "No checks configured"}
          </small>
        </div>
        <div className="recent-metric-tile">
          <span className="metric-label">Lines changed</span>
          <strong className="metric-val">
            +{summary.totalAdditions} <span className="metric-diff-del">−{summary.totalDeletions}</span>
          </strong>
          <small className="metric-hint">{summary.totalFilesModified} file modification(s)</small>
        </div>
        <div className="recent-metric-tile">
          <span className="metric-label">Review findings</span>
          <strong className="metric-val">{summary.findingsTotal}</strong>
          <small className="metric-hint">
            {summary.findingsTotal === 0 ? "No findings recorded" : `${summary.findingsTotal} finding(s) reported`}
          </small>
        </div>
        <div className="recent-metric-tile">
          <span className="metric-label">Run outcomes</span>
          <strong className="metric-val">
            {summary.successfulRuns}/{summary.totalRuns}
          </strong>
          <small className="metric-hint">
            {summary.blockedOrFailedRuns > 0 ? `${summary.blockedOrFailedRuns} blocked / failed` : "All runs ready"}
          </small>
        </div>
      </div>
      <div className="recent-runs-mini-stream">
        <span className="mini-stream-label">Recent outcomes</span>
        <div className="mini-stream-chips">
          {sample.map(item => (
            <button
              key={item.id}
              type="button"
              className="mini-run-chip"
              onClick={() => onSelectRun?.(item.id, item.projectId)}
              title={`${item.task} — ${historyReason(item) || formatRunOutcome(item)}`}
            >
              <Status status={item.status} run={item} compact />
              <span className="chip-task">{runTitle(item)}</span>
              <span className="chip-outcome">{historyReason(item) || formatRunOutcome(item)}</span>
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
