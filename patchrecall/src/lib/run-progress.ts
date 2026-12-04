import { stageTitle } from "./verify-presentation";
import { getRunStatusInfo } from "../../server/status";
import type { PhaseId, Run } from "../../server/types";

export const stages: { id: PhaseId; title: string; engine: string; description: string }[] = [
  { id: "prepare", title: "Prepare", engine: "Git + your toolchain", description: "Clean checkout and configured dependency setup." },
  { id: "diagnose", title: "Baseline", engine: "Your configured checks", description: "Observed results before Coding engine changes code." },
  { id: "recall", title: "Recall", engine: "Local memory", description: "Relevant repository context and knowledge from earlier work." },
  { id: "plan", title: "Plan", engine: "Planning model", description: "Implementation phases from the selected local context." },
  { id: "edit", title: "Edit", engine: "Coding engine", description: "Your task, observed failures, and recalled context." },
  { id: "validate", title: "Checks", engine: "Your toolchain", description: "The validation commands you choose." },
  { id: "review", title: "Review", engine: "Configured reviewer", description: "Repository-aware feedback on the commit." },
  { id: "remember", title: "Save outcome", engine: "Persistent local memory", description: "Automatic evidence; explicitly accepted conventions." },
];

/** The phase a finished run stopped at. Phases after it never ran, so they read as not reached rather than as waiting. */
export function stoppedPhase(run: Run) { return ["blocked", "failed", "cancelled"].includes(run.status) ? run.phases.find(phase => phase.status === "failed") : undefined; }

/** One name per phase, shared by the progress rail and the evidence tabs. */
export function stageName(run: Run, id: PhaseId) { return run.kind === "ask" && id === "edit" ? "Answer" : stageTitle(run, id, stages.find(item => item.id === id)?.title || id); }

/**
 * One sentence for a screen reader about where a run is. It only changes when the run moves to another phase or state,
 * so a polite live region that renders it announces progress without repeating itself on every poll.
 */
export function runAnnouncement(run: Run): string {
  const what = run.kind === "verify" ? "Verification" : run.kind === "ask" ? "Question" : "Run";
  const stop = stoppedPhase(run);
  switch (run.status) {
    case "running": {
      const building = run.implementationPhases?.find(phase => phase.status === "building");
      const current = run.phases.find(phase => phase.status === "running");
      if (building) return `${what} in progress: ${stageName(run, "edit")}, implementation phase ${building.number} of ${run.implementationPhases!.length}.`;
      return current ? `${what} in progress: ${stageName(run, current.id)}.` : `${what} in progress.`;
    }
    case "awaiting_fix": return `${what} paused: ${run.findings.length} review finding${run.findings.length === 1 ? "" : "s"} ${run.findings.length === 1 ? "needs" : "need"} your decision.`;
    case "awaiting_memory": return `${what} finished. ${getRunStatusInfo(run).label}.`;
    case "completed": return `${what} finished.`;
    case "cancelled": return stop ? `${what} stopped at ${stageName(run, stop.id)}.` : `${what} stopped.`;
    default: {
      const outcome = run.status === "failed" ? "failed" : "is blocked";
      return stop ? `${what} ${outcome} at ${stageName(run, stop.id)}.` : `${what} ${outcome}.`;
    }
  }
}
