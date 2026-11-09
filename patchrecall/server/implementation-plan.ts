import { z } from "zod";
import type { ImplementationPhase, Run } from "./types";
import { jsonResponse } from "./text-model";

const entry = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,59}$/), title: z.string().trim().min(1).max(200),
  description: z.string().trim().min(1).max(6000),
  dependencies: z.array(z.string()).max(12),
  permittedFiles: z.array(z.string().min(1).max(400)).min(1).max(6),
  acceptanceCriteria: z.array(z.string().trim().min(1).max(500)).min(1).max(8),
}).strict();
const ledger = z.object({ phases: z.array(entry).min(1).max(12) }).strict();

/**
 * Smaller models often end a plan with "run the tests" or "review the change" phases that list no files. Those steps already
 * happen after every candidate (configured checks, then review), and a phase with no files could not edit anything anyway,
 * so they are dropped instead of rejecting the whole plan. A plan where no phase names a file is still rejected.
 */
function withoutFilelessPhases(raw: unknown): unknown {
  const phases = (raw as { phases?: unknown } | null)?.phases;
  if (!Array.isArray(phases)) return raw;
  const fileless = (phase: any) => Array.isArray(phase?.permittedFiles) && phase.permittedFiles.length === 0;
  const kept = phases.filter(phase => !fileless(phase));
  if (!kept.length || kept.length === phases.length) return raw;
  const dropped = new Set(phases.filter(fileless).map((phase: any) => phase?.id));
  return { ...(raw as object), phases: kept.map((phase: any) => Array.isArray(phase?.dependencies) ? { ...phase, dependencies: phase.dependencies.filter((id: unknown) => !dropped.has(id)) } : phase) };
}

/** New plans use a validated ledger; historical Markdown remains readable. */
export function parseImplementationPhases(text: string): ImplementationPhase[] {
  if (!text.trim()) return [];
  if (/^(?:\s*\{|\s*```json)/i.test(text)) {
    const parsed = ledger.parse(withoutFilelessPhases(jsonResponse(text))); const seen = new Set<string>();
    return parsed.phases.map((phase, index) => {
      if (seen.has(phase.id) || phase.dependencies.some(id => !seen.has(id))) throw new Error("Phase IDs must be unique and dependencies must refer to earlier phases.");
      seen.add(phase.id);
      return { ...phase, number: index + 1, status: "pending" };
    });
  }
  const phases: ImplementationPhase[] = []; let current: ImplementationPhase | undefined;
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*(?:#{1,6}\s+|(?:[-*]|\d+[.)])\s+)?(?:\*\*)?Phase\s+(\d+)\s*[:.\-–]?\s*(.+?)(?:\*\*)?\s*$/i)
      || line.match(/^\s*\d+[.)]\s+\*\*([^*]+)\*\*\s*$/);
    if (match) {
      const title = (match[2] || match[1]).replace(/\*\*$/, "").trim();
      current = { id: `phase-${phases.length + 1}`, number: phases.length + 1, title, description: "", status: "pending", dependencies: phases.length ? [phases[phases.length - 1].id!] : [] };
      phases.push(current);
    } else if (/^\s*(?:---|#{1,3}\s+(?:Permitted|Regression|Uncertainties|Validation))/i.test(line)) current = undefined;
    else if (current) current.description += (current.description ? "\n" : "") + line.trim();
  }
  return phases;
}

export function interruptImplementation(run: Run, cancelled: boolean, reason: string) {
  for (const phase of run.implementationPhases || []) {
    if (!["building", "validating"].includes(phase.status)) continue;
    phase.status = cancelled ? "cancelled" : "failed"; phase.error = reason;
    const attempt = phase.attempts?.at(-1);
    if (attempt && !attempt.finishedAt) {
      attempt.status = phase.status; attempt.error = reason; attempt.finishedAt = new Date().toISOString();
      attempt.elapsedMs = Date.now() - Date.parse(attempt.startedAt);
    }
  }
}

export { isPhaseApplied } from "./phase-status";
