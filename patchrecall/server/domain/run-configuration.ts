import { createHash } from "node:crypto";
import type { Run } from "../types";

export const runAdmissionKeys = ["id", "projectId", "projectName", "kind", "task", "createdAt", "settings", "baseSha", "branch", "worktree", "comparisonBranch", "sourceSnapshotId", "validationRuntime", "validationSetup"] as const;
export function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) { for (const nested of Object.values(value)) deepFreeze(nested); Object.freeze(value); }
  return value;
}
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => [key, canonical(item)]));
  return value;
}
export function runAdmissionDigest(run: Run, includeCheckPlan = true): string {
  return createHash("sha256").update(JSON.stringify(canonical({ ...Object.fromEntries(runAdmissionKeys.map(key => [key, run[key]])),
    ...(includeCheckPlan && run.kind !== "ask" ? { checkPlan: run.baseline?.plan } : {}),
    verifyRefs: run.verify ? { headRef: run.verify.headRef, baseRef: run.verify.baseRef, reviewerKind: run.verify.reviewerKind } : undefined }))).digest("hex");
}
/** Mutable outcomes stay editable; execution configuration cannot be changed in place. */
export function sealRunConfiguration(run: Run): void {
  for (const key of ["settings", "validationRuntime", "validationSetup"] as const) {
    Object.defineProperty(run, key, { value: deepFreeze(run[key]), writable: false, configurable: false, enumerable: true });
  }
  if (run.kind !== "ask" && run.baseline?.plan) {
    Object.defineProperty(run.baseline, "plan", { value: deepFreeze(run.baseline.plan), writable: false, configurable: false, enumerable: true });
    // Keep outcomes editable without letting whole-baseline replacement swap its plan.
    Object.defineProperty(run, "baseline", { value: run.baseline, writable: false, configurable: false, enumerable: true });
  }
}
