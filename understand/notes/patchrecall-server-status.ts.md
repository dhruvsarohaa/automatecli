# patchrecall/server/status.ts

## Purpose
Status explanation and UX helper module mapping low-level workflow run states and error messages into actionable, human-readable status labels, diagnostic explanations, icons, and contextual action buttons.

## Exports / Public API
- `interface RunStatusAction`:
  - `label: string`
  - `kind: "view_check" | "link" | "accept" | "discard" | "fix" | "settings"`
  - `href?: string`
  - `target?: string`
- `interface RunStatusInfo`:
  - `status: RunStatus`
  - `label: string`, `shortLabel: string`, `explanation: string`
  - `iconName: "completed" | "running" | "awaiting_memory" | "awaiting_fix" | "blocked" | "failed" | "cancelled" | "default"`
  - `action?: RunStatusAction`, `actions?: RunStatusAction[]`
- `function getRunStatusInfo(run?: Partial<Run> | null): RunStatusInfo`:
  - Classifies run state and extracts root cause heuristics from `run.error`.

## Key Logic
1. **Granular Classification for Blocked Runs (`status: "blocked"`)**:
   - **Validation Attempt Limit**: Detects when checks failed repeatedly up to `maxAttempts`; yields `"Blocked: validation failed after N attempts"` and links to failing check logs.
   - **Greptile Remote Requirement**: Detects missing remote or unpushed branch errors; provides link to Greptile web console.
   - **Greptile Authentication**: Detects unauthenticated/signed-out errors; prompts user to log in.
   - **Baseline Source Mutation**: Detects when setup/baseline check commands modified tracked git files.
   - **Missing Toolchain**: Identifies missing compiler/runtime executables; routes to Repository settings.
2. **Contextual Action Descriptors**:
   - `awaiting_memory`: Provides `"Accept"` and `"Discard"` actions.
   - `awaiting_fix`: Provides `"Repair findings"` and `"Finish with findings"` actions.
   - `running`: Formats attempt counter (`"In progress · attempt N"`).
   - `cancelled`: Explains worktree is preserved for inspection.

## Inputs, Outputs, Side Effects
- Inputs: `Run` or `Partial<Run>`.
- Outputs: `RunStatusInfo` record.
- Side effects: Pure mapping function.

## Dependencies on Other Project Files
- Imports: `Run`, `RunStatus` from `./types`, `checkPassed` from `./diagnostics`.
- Depended on by: `patchrecall/src/components/workspace.tsx`, `patchrecall/tests/status.test.ts`.

## Invariants / Assumptions
- Status mapping never throws on undefined/null input, defaulting gracefully.

## Smells, Bugs, Dead Code, Security Concerns
- None.

## Tests Covering It
- `patchrecall/tests/status.test.ts`
