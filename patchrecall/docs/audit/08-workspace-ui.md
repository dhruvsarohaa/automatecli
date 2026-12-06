# Audit 08: workspace UI (`/workspace`)

Scope: `src/components/*` (except landing, hosted and benchmark files), `src/lib/*`, and the workspace stylesheets. Line numbers refer to the tree before this workstream's commits unless a new file is named. "Fixed" means fixed on branch `worktree-agent-a2374ef4618efb241`.

## Findings

### P0

None found. No path shows a success the evidence does not support: `CandidateReceipt`, `CheckComparison` and the verify verdict already derive "verified" from `candidateEligibility`.

### P1

**1. A candidate check from another commit read as a pass.** `workspace.tsx` (old) `CheckComparison` candidate column and `CheckEvidence` (old lines 1092, 1101) drew `check-pass` from `code === 0` alone and never showed the check's commit. Failure scenario: the candidate is amended after checks ran. The Checks tab still shows green "Passed" rows for commit `aaaa…` while the candidate is `cccc…`. Only the receipt, one tab away, said "differ". Principle 2 (a candidate keeps its identity) was broken on the evidence screen itself.
Fixed in the second commit: every check row shows its commit, and a candidate result whose commit differs or is missing is drawn as a warning ("ran on X, not Y") with an explanation, in both the comparison table and the check list. Baseline rows show their commit without judging it.

**2. A refresh after a user action joined a read that began before the action.** `WorkspacePoller.refresh()` returned the in-flight promise, and `perform()` / `action()` / the selection effect all called it. Failure scenario: the user clicks "Stop run" while a poll is in flight. The click's `await refresh()` resolves with the poll that started before the stop, so the UI still shows "In progress" with a spinning icon for up to 1.2 s (5 s when idle). Switching to another run behaved the same: the details for the new run waited for the next poll.
Fixed in the second commit: `refresh({ fresh: true })` shares one trailing read that starts when the current one ends. Plain `refresh()` keeps the join behaviour that `reliability.test.ts` asserts. The workspace now uses fresh refreshes after actions and selection changes.

**3. The first run's details were dropped, so the Workbench stayed on a summary for a poll cycle.** `workspace.tsx` (old line 137) compared `selected.projectId` captured before the awaits with the project selected afterwards. On first load the project id moves from "" to the first project during the same read, so the guard failed and `setRunDetail` was skipped. The diff, checks and review tabs were empty until the next poll.
Fixed in the second commit: the guard now compares the run id that was fetched with the run id the current selection resolves to (`selectedRunId`, pure and tested).

**4. A failed first load left "Opening your workspace…" forever.** Old line 206: with no state, only the small topbar badge changed to "Reconnecting". Failure scenario: the server is not running. The user sees an animated loading line and no error, no retry.
Fixed in the second commit: the loading page becomes an alert naming the failure with a "Try again" button; the loading state is a `role="status"`.

### P2

**5. A run-detail failure was reported as a lost connection, or swallowed.** The detail fetch lived inside the single poll read, so a 404 for one run failed the whole refresh, switched the app to "Reconnecting", and backed off polling for every panel. Fixed in the second commit: the detail error is recorded per run and shown as "These details may be out of date" on that run only; state polling continues. Abort errors still propagate.

**6. `api()` produced unreadable errors.** `lib/api.ts` called `response.json()` unguarded: a proxy 502 page surfaced as "Unexpected token <", a dropped connection as "Failed to fetch", an empty 200 as a JSON error. Fixed in the second commit: `ApiError` with sentences for unreachable, unreadable and status-only answers; an aborted request rethrows its reason. Tested with a stubbed `fetch`.

**7. No live region for run progress.** Nothing announced phase changes. Fixed in the second commit: `runAnnouncement()` (new `lib/run-progress.ts`) feeds a polite, atomic `role="status"` region in `RunPanel`. Its text changes only when the phase or state changes, so polling does not repeat it.

**8. A blocked run named a remedy with no button.** `server/status.ts` returns a "Repository settings" action for a missing toolchain executable; `RunPanel` only drew `view_check` and `link` actions. Failure scenario: "Missing executable: cargo" blocks a run and the banner offers nothing to click. Also, the header and the banner each drew the same action, giving two identical buttons. Fixed in the second commit: one `StatusAction` component draws every kind, the settings button opens the project dialog, and the banner and header no longer duplicate.

**9. "Not verified" listed only some reasons.** The receipt showed integrity, plan and weak-check blockers but not failing checks, review findings, missing or incomplete review, or missing integrity inspection. Fixed in the second commit: all `candidateEligibility` blockers are listed once ("Why this candidate is not verified"); the two identity notes are not repeated.

**10. History status filters were fake tabs.** `role="tablist"` / `role="tab"` without panels or arrow-key handling. Fixed in the second commit: they are a labelled group of `aria-pressed` buttons.

**11. Navigation semantics.** No skip link, no landmark labels, no current-project marker. Fixed in the second commit: skip link to `#workspace-main`, labelled sidebar, `aria-current` on the selected project, projects grouped.

**12. Copy worktree path failed silently.** `navigator.clipboard.writeText` rejection was unhandled (insecure context, permission denied). Fixed in the second commit: the failure is announced beside the button.

### P3

**13. `workspace.tsx` was 1,110 lines.** Split without behaviour change into `workspace.tsx` (shell and state, 188 lines), `run-panel.tsx`, `run-evidence.tsx`, `history-view.tsx`, `project-dialog.tsx`, `workspace-shared.tsx`, with phase definitions and the announcement in `lib/run-progress.ts`. `RunPanel` is still exported from `workspace.tsx`. The compare modal's two copy-pasted 90-line columns are one `CompareColumn`; the private copy of `api()` is gone. Fixed in d47f4e1.

**14. The composer is disabled while any project has a run in progress** (`running = state.runs.some(...)`, composer textarea `disabled={running}`). Even typing a draft is blocked for another project. Deferred: it may be an intentional single-run guard; the server's concurrency rule decides (see proposals).

**15. Evidence tab panel is not focusable and the tab list has no Home/End.** Deferred: low impact; arrow keys work.

**16. `ActivityLog` dedupes events by `JSON.stringify` on every render and uses index keys.** Deferred: harmless at 600 events, would need an event id from the server.

**17. Retained summary runs in `state.runs` can keep a stale `running` status** if an old run leaves the first 50 returned by the lightweight state while the page holds it from a history page. `running` then disables the composer. Deferred: needs a server signal for "currently running" (see proposals).

**18. Dead and overlapping CSS.** Five workspace stylesheets override each other with `html body` / `html[data-theme] body` selectors. A class-name scan (class defined in a workspace stylesheet, string absent from `src`, `server` and `tests`) lists candidates, for example the `attribution-*`, `timeline-card-*`, `onboarding*`, `overview-section*`, `navigation-toggle`, `architecture-*` and `difficulty-*` families. Deferred: the scan cannot prove them unused, because classes are also built dynamically (`phase-${status}`, `badge-${status}`, `status-${tone}`, `view-${view}`) and the scan's selector parsing mis-reads some compound selectors. Removing rules needs a real CSS parser and a visual diff of both themes; I did not remove anything I could not prove.

**19. Mobile at 390 px.** Not verified in a browser (no dev server allowed). The new rules use wrapping and token spacing only; `.check-commit` wraps below the command in the summary row. The lead should check it.

## Cross-area proposals

- `server/api.ts` (05): return a `running: boolean` or `activeRunIds` on `/api/state/lightweight` so the client does not infer "a run is in progress" from a paged summary list (finding 17), and document whether one run at a time is a rule (finding 14).
- `server/api.ts` (05): `GET /api/runs/:id` for a deleted run returns 404 with `{ error }`; keep that shape, the client now relies on it to mark a run stale.
- `server/status.ts` (owner of server): `RunStatusAction` defines `accept`, `discard` and `fix` kinds that the UI cannot draw because the decision buttons live in `RunPanel` (Finish, Add convention, Repair findings). Either use the actions as the single source for those buttons or drop the unused kinds. The "keep or discard" wording in the product principles has no discard action in the API: `action` accepts `fix | remember | finish | cancel | resume` only. Finish keeps the candidate; there is no way to discard a worktree from the UI.
- Events (05): an `id` per run event would let the activity log dedupe and key rows without serialising each one.

## Tests added

- `tests/workspace-sync.test.ts`: fresh versus joined refresh, no trailing read after stop, selected-run resolution, `api()` failure sentences and abort handling.
- `tests/workspace-evidence.test.ts`: check identity states, stale and missing commit rendering, baseline commit, unverified reasons without repeats, settings remedy, stale-details notice, announcement text and the live region.
