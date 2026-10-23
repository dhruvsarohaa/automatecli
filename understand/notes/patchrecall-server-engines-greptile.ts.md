# patchrecall/server/engines/greptile.ts

## Purpose
Adapter wrapping the Greptile CLI (contract 3.6.2) as an implementation of `ReviewEngine`, executing cloud repository-aware reviews against candidate commits, asserting base/candidate worktree immutability, and evaluating account readiness.

## Exports / Public API
- `class GreptileReviewEngine implements ReviewEngine`:
  - `readonly id: string = "greptile"`
  - `readonly name: string = "Static Verification & Review Gatekeeper"`
  - `async review(run: Run, project: Project, options?: ReviewOptions): Promise<ReviewResult>`
  - `async checkReadiness(project: Project, settings: Settings, signal?: AbortSignal): Promise<ReadinessItem>`

## Key Logic
1. **Review Execution**:
   - Executes `greptile review --branch <comparisonBranch> --json` inside `run.worktree`.
   - Passes `inheritEnv: false` and `greptileEnvironment()`.
   - Writes stdout to `artifacts/greptile-<attempt>.json` and full output to `artifacts/greptile-<attempt>.log`.
   - Requires exit code 0.
2. **Two Critical Immutability Assertions**:
   - **Comparison Branch Stability**: Verifies `comparisonBranch^{commit}` still matches `run.baseSha`. Throws if base moved.
   - **Candidate Worktree Stability**: Verifies worktree `HEAD` still matches `run.candidateSha` AND `git status --porcelain` is clean (using `generated-excludes`). Prevents race conditions where files modified during review could falsely inherit an approved review.
3. **Strict Contract Parsing**:
   - Delegates to `parseReview(result.stdout, { expectedSha: run.candidateSha })`.
   - Ensures findings match candidate commit and reported review status is affirmatively complete.
4. **Readiness Evaluation**:
   - Runs `greptile whoami`; validates via `greptileAccountReady()`.
   - Verifies project has a Git remote configured (required for hosted Greptile indexing).
   - Runs `greptile config --json` to verify repository linkage in organization.
   - Returns status `"warning"` explaining that review entitlement is verified when an actual review is accepted.

## Inputs, Outputs, Side Effects
- Inputs: `Run`, `Project`, `ReviewOptions`.
- Outputs: `ReviewResult` (`{ findings, raw, reviewedSha, contractVersion, stdout, output }`).
- Side effects:
  - Filesystem: writes JSON and logs in `artifacts/`.
  - Process: executes `greptile` CLI and Git commands.
  - Network: calls Greptile cloud review services via CLI.

## Dependencies on Other Project Files
- Imports: `execute`, `git` from `../process`, `greptileEnvironment` from `../env`, `greptileAccountReady`, `parseReview` from `../review`, `dataRoot` from `../store`, types.
- Depended on by: `patchrecall/server/engines/registry.ts`, `patchrecall/server/engines/index.ts`.

## Invariants / Assumptions
- The candidate commit and comparison branch must not change while review is running.
- Greptile requires an authenticated account and an upstream Git remote.

## Smells, Bugs, Dead Code, Security Concerns
- Requires external Greptile cloud connectivity and valid account credentials for real reviews; offline runs must use `FixtureReviewEngine`.

## Tests Covering It
- `patchrecall/tests/engines.test.ts`
- `patchrecall/tests/boundaries.test.ts`
- `patchrecall/tests/workflow.test.ts`
