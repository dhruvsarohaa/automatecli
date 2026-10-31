import type { Run } from "../../server/types";

export function currentRun(summary?: Run, detail?: Run | null): Run | undefined {
  if (!summary) return undefined;
  if (!detail || detail.id !== summary.id) return summary;
  if (detail.snapshotRevision !== undefined && summary.snapshotRevision !== undefined && detail.snapshotRevision !== summary.snapshotRevision) return detail.snapshotRevision > summary.snapshotRevision ? detail : summary;
  if ((detail.revision || 0) !== (summary.revision || 0)) return (detail.revision || 0) > (summary.revision || 0) ? detail : summary;
  return Date.parse(detail.updatedAt) >= Date.parse(summary.updatedAt) ? detail : summary;
}

/** A single flight includes state AND selected details. Manual refreshes join it. */
export class WorkspacePoller {
  private flight?: Promise<void>;
  private timer?: ReturnType<typeof setTimeout>;
  private controller?: AbortController;
  private failures = 0;
  private stopped = false;
  constructor(private read: (signal: AbortSignal) => Promise<void>, private healthy: () => void, private failed: (error: unknown) => void, private interval: () => number = () => 1200, private timeoutMs = 10000) {}
  refresh(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.flight) return this.flight;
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
