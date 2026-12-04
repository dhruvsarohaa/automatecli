import type { ReactNode } from "react";
import { ArrowClockwise, CheckCircle, ListChecks, Stop, WarningCircle, WarningOctagon, X } from "@phosphor-icons/react";
import { historyReason, historyStatusLabel } from "@/lib/evidence-presentation";
import { cn } from "@/lib/utils";
import { statusTone } from "@/lib/verify-presentation";
export { stages, stageName, stoppedPhase } from "@/lib/run-progress";
import { RecoveryText } from "./recovery-text";
import { getRunStatusInfo } from "../../server/status";
import type { Run } from "../../server/types";

export const statusText: Record<string, string> = {
  running: "In progress",
  awaiting_fix: "Review needs attention",
  awaiting_memory: "Finished: awaiting your decision",
  completed: "Finished",
  blocked: "Blocked: needs setup or attention",
  failed: "Failed",
  cancelled: "Stopped",
};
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
