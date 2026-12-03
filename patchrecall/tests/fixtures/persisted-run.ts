import { defaults } from "../../server/store";
import type { Run } from "../../server/types";

/** A complete stored record; individual tests can change only the fields they exercise. */
export function persistedRun(overrides: Partial<Run> = {}): Run {
  return { id: "fixture-run", projectId: "fixture-project", projectName: "Fixture", task: "Fixture task",
    createdAt: "2026-11-16T00:00:00Z", updatedAt: "2026-11-16T00:00:00Z", status: "completed",
    phases: [], attempt: 0, branch: "", worktree: "", baseSha: "", candidateSha: "", reviewedSha: "",
    settings: defaults(), facts: [], findings: [], checks: [], diff: "", changedFiles: [], events: [], ...overrides };
}
