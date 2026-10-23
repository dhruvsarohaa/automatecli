# History & Diff Statistics Formatter (`patchrecall/server/history-summary.ts`)

## Purpose
Parses unified Git diffs to compute additions and deletions, generates human-readable one-line run outcome summaries, and aggregates metrics across recent workflow runs.

## Exports / Public API
- `interface DiffStats`: `{ additions: number, deletions: number }`
- `function parseDiffStats(diff?: string | null): DiffStats`:
  - Iterates over diff lines; counts lines starting with `+` (excluding `+++`) and `-` (excluding `---`).
- `function formatRunOutcome(run?: Partial<Run> | null): string`:
  - Formats structured one-line outcome string (e.g. `"Changed 3 files (+42 −7), 2/2 checks passed, 0 review findings."`).
  - Handles cancelled (`"Stopped by you · ..."`) and blocked runs cleanly.
- `interface RecentRunsSummary`: `{ totalRuns, successfulRuns, blockedOrFailedRuns, totalAdditions, totalDeletions, totalFilesModified, checksPassed, checksTotal, findingsTotal, summaryText }`
- `function getRecentRunsSummary(runs?: Partial<Run>[] | null): RecentRunsSummary`:
  - Aggregates metrics over the last 5 runs, computing pass rates and line count modifications.

## Inputs, Outputs, & Side Effects
- Inputs: Diff text strings, `Run` objects.
- Outputs: `DiffStats` and `RecentRunsSummary` objects.
- Pure utility functions with zero side effects.

## Dependencies & Dependents
- Imports `checkPassed` from `./diagnostics` and types from `./types`.
- Tested by `patchrecall/tests/history-summary.test.ts`.

## Test Coverage
- Fully covered by `patchrecall/tests/history-summary.test.ts` (boundary tests for null, malformed diffs, cancellations).
