# patchrecall/src/components/workspace.tsx

## Purpose
Main client-side single-page application component for AutomateCLI / PatchRecall, coordinating view navigation (Workbench, Project Memory, Run History, Engines & Attribution), state polling, repository connection, task composition, real-time evidence inspection, before/after check comparisons, and user decision workflows.

## Exports / Public API
- `function Workspace(): JSX.Element`:
  - Primary client workspace component mounted by `src/app/page.tsx`.

## Key Logic
1. **View Routing & Navigation**:
   - Four top-level views: `"workspace"` (Workbench), `"memory"` (Project Memory), `"history"` (Run History), `"engines"` (Engines & Attribution).
   - Sidebar with brand mark, view switcher, repository list, and connection trigger.
2. **Dynamic Polling & Revalidation**:
   - Polls `/api/state` every 1200ms when any run is in `status: "running"`.
   - Polls `/api/state` every 5000ms when any run has pending memory journal receipts.
   - Halts polling when state is idle to minimize network overhead.
3. **Task Composition & Execution**:
   - `startTask`: Submits task prompt to `POST /api/runs`, sets stage to `"diagnose"`.
   - Action dispatching: `action(action, note)` sends `"fix"`, `"finish"`, `"remember"`, or `"cancel"` to `POST /api/runs/:id/action`.
4. **Evidence Inspection & Before/After Comparison**:
   - Seven sequential stage tabs corresponding to workflow phases:
     - `prepare`: Clean checkout and dependency setup evidence.
     - `diagnose`: Pre-repair baseline check execution and extracted observations.
     - `recall`: Recalled memory facts with provenance episodes.
     - `edit`: Monospace diff viewer with addition/deletion styling and patch download.
     - `validate`: Candidate validation checks and comparison against baseline.
     - `review`: Static code review findings and reviewed commit SHA.
     - `remember`: Memory receipts and accepted convention documentation.
   - `CheckComparison`: Table aligning configured commands before repair (baseline) against candidate attempts side-by-side.
5. **Memory & Knowledge Management (`MemoryView` & `JournalStatus`)**:
   - Semantic query search against Graphiti with scope toggle (`"verified"` vs `"diagnostics"`).
   - Displays memory facts with validity dates and source episodes.
   - Allows deletion of individual memory facts (`POST /api/memory/delete`).
   - `JournalStatus`: Displays write-ahead journal count, sync errors, and manual retry button (`POST /api/memory/sync`).
6. **Engine Configuration & Attributions (`EnginesView`)**:
   - Configures active adapters via engine registry dropdowns (`repair`, `review`, `memory`).
   - Configures LLM providers (Gemini, OpenAI, OpenAI-compatible endpoint).
   - Manages retry limits (`maxAttempts`), execution timeouts, and command executables.
   - Displays live credential presence, engine health statuses, upstream licenses, and third-party notices.

## Inputs, Outputs, Side Effects
- Inputs: User interaction, browser events, REST API JSON responses.
- Outputs: Interactive React DOM tree.
- Side effects:
  - Network: calls `/api/*` endpoints.
  - Browser: manages clipboard (`navigator.clipboard.writeText`), timers (`setInterval`).

## Dependencies on Other Project Files
- Imports: `Button` from `./ui/button`, `Modal` from `./ui/dialog`, `cn` from `@/lib/utils`, types from `../../server/types`, `checkLabel`, `checkPassed` from `../../server/diagnostics`, `getRunStatusInfo` from `../../server/status`.
- Depended on by: `patchrecall/src/app/page.tsx`.

## Invariants / Assumptions
- Requires `"use client"` directive.
- API operations assume local origin `/api/*`.

## Smells, Bugs, Dead Code, Security Concerns
- Large diffs could cause browser rendering lag; mitigated by server-side `lightweightState` pruning on poll routes.

## Tests Covering It
- Next.js build (`next build`), Playwright browser reviews.
