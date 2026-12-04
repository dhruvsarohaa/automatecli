import type { ReactNode } from "react";
import { ArrowClockwise, CheckCircle, ListChecks, Stop, WarningCircle, WarningOctagon, X } from "@phosphor-icons/react";
import { historyReason, historyStatusLabel } from "@/lib/evidence-presentation";
import { cn } from "@/lib/utils";
import { stageTitle, statusTone } from "@/lib/verify-presentation";
import { RecoveryText } from "./recovery-text";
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
export const statusText: Record<string, string> = {
  running: "In progress",
  awaiting_fix: "Review needs attention",
  awaiting_memory: "Finished: awaiting your decision",
  completed: "Finished",
  blocked: "Blocked: needs setup or attention",
  failed: "Failed",
  cancelled: "Stopped",
};
/** The phase a finished run stopped at. Phases after it never ran, so they read as not reached rather than as waiting. */
export function stoppedPhase(run: Run) { return ["blocked", "failed", "cancelled"].includes(run.status) ? run.phases.find(phase => phase.status === "failed") : undefined; }
/** One name per phase, shared by the progress rail and the evidence tabs. */
export function stageName(run: Run, id: PhaseId) { return run.kind === "ask" && id === "edit" ? "Answer" : stageTitle(run, id, stages.find(item => item.id === id)?.title || id); }
export const finishExplanation ="Candidate checks passed and review completed. Add an accepted convention, or finish without one. The candidate and recorded evidence are kept.";
export function dateLabel(value: string) { return new Date(value).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }); }
export function ErrorMessage({ message, close }: { message: string; close?: () => void }) {
  return <div className="error-message" role="alert"><WarningCircle size={18} weight="regular" /><span><RecoveryText message={message} /></span>{close && <button aria-label="Dismiss error" onClick={close}><X size={16} weight="regular" /></button>}</div>;
}
export function Status({ status, run, children, compact = false }: { status: string; run?: Run | Partial<Run> | null; children?: ReactNode; compact?: boolean }) {
  const info = run ? getRunStatusInfo(run) : null;
  const label = compact && run ? historyStatusLabel(run) : info ? info.label : (children || statusText[status] || status);
  const iconName = info ? info.iconName : (status as any);

  let iconNode = <span className="status-dot" />;
  if (iconName === "completed") {
    iconNode = <span className="status-icon"><CheckCircle size={16} weight="regular" /></span>;
  } else if (iconName === "running") {
    iconNode = <span className="status-icon"><ArrowClockwise className="rotating" size={16} weight="regular" /></span>;
  } else if (iconName === "awaiting_memory") {
    iconNode = <span className="status-icon"><CheckCircle size={16} weight="regular" /></span>;
  } else if (iconName === "awaiting_fix") {
    iconNode = <span className="status-icon"><ListChecks size={16} weight="regular" /></span>;
  } else if (iconName === "blocked") {
    iconNode = <span className="status-icon"><WarningOctagon size={16} weight="regular" /></span>;
  } else if (iconName === "failed") {
    iconNode = <span className="status-icon"><WarningCircle size={16} weight="regular" /></span>;
  } else if (iconName === "cancelled") {
    iconNode = <span className="status-icon"><Stop size={16} weight="regular" /></span>;
  }

  return (
    <span className={cn("status", `status-${statusTone(run, status)}`)} title={historyReason(run) || (run?.status === "awaiting_memory" ? finishExplanation : info?.explanation || (typeof label === "string" ? label : undefined))}>
      {iconNode}
      <span>{label}</span>
    </span>
  );
}
export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) { return <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>; }
