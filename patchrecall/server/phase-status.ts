import type { ImplementationPhase } from "./types";
export const isPhaseApplied = (phase: ImplementationPhase) => ["completed", "applied", "validating", "verified", "no-change-needed"].includes(phase.status);
export const phaseStatusLabel = (phase: ImplementationPhase) => ({ pending: "Pending", building: "Building", applied: "Applied · not verified", validating: "Validating", verified: "Checks + review passed", failed: "Failed", cancelled: "Stopped", "no-change-needed": "No change proposed", completed: "Built · legacy record" })[phase.status];
