import type { Run } from "../../server/types";

export function currentRun(summary?: Run, detail?: Run | null): Run | undefined {
  if (!summary) return undefined;
  if (!detail || detail.id !== summary.id) return summary;
  if (detail.snapshotRevision !== undefined && summary.snapshotRevision !== undefined && detail.snapshotRevision !== summary.snapshotRevision) return detail.snapshotRevision > summary.snapshotRevision ? detail : summary;
  if ((detail.revision || 0) !== (summary.revision || 0)) return (detail.revision || 0) > (summary.revision || 0) ? detail : summary;
  return Date.parse(detail.updatedAt) >= Date.parse(summary.updatedAt) ? detail : summary;
}

/** The run the workbench shows for a selection: the chosen run, else the newest run of the chosen (or first) project. */
export function selectedRunId(selection: { projectId: string; runId: string }, state: { projects: { id: string }[]; runs: { id: string; projectId: string }[] }): string | undefined {
  return selection.runId || state.runs.find(run => run.projectId === (selection.projectId || state.projects[0]?.id))?.id;
}

/**
 * A single flight includes state AND selected details; the timer never overlaps it, and a plain
 * refresh joins the flight in progress. A caller reacting to a change (a selection, a cancel, a new
 * run) asks for a fresh refresh instead: the flight in progress began before that change and may carry
 * the old answer, so these requests share one trailing flight that starts as soon as the current one ends.
 */
export class WorkspacePoller {
  private flight?: Promise<void>;
  private trailing?: Promise<void>;
  private timer?: ReturnType<typeof setTimeout>;
  private controller?: AbortController;
  private failures = 0;
  private stopped = false;
  constructor(private read: (signal: AbortSignal) => Promise<void>, private healthy: () => void, private failed: (error: unknown) => void, private interval: () => number = () => 1200, private timeoutMs = 10000) {}
  refresh(options: { fresh?: boolean } = {}): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.flight) return options.fresh ? this.trailing ??= this.flight.then(() => { this.trailing = undefined; return this.refresh(); }) : this.flight;
    if (this.timer) clearTimeout(this.timer);
    const controller = this.controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(new Error("Workspace refresh timed out.")), this.timeoutMs);
    this.flight = Promise.resolve().then(() => this.read(controller.signal)).then(() => { if (!this.stopped) { this.failures = 0; this.healthy(); } }).catch(error => {
      if (!this.stopped) { this.failures++; this.failed(error); }
    }).finally(() => {
      clearTimeout(deadline); this.flight = undefined;
      if (!this.stopped) this.timer = setTimeout(() => { void this.refresh(); }, this.failures ? Math.min(15000, 1000 * 2 ** Math.min(this.failures, 4)) : this.interval());
    });
    return this.flight;
  }
  stop() { this.stopped = true; if (this.timer) clearTimeout(this.timer); this.controller?.abort(); }
}
