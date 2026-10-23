# patchrecall/tests/status.test.ts

## Purpose
Unit test suite verifying status classification and action extraction logic in `server/status.ts`.

## Exports / Public API
- Test script using Node.js built-in test runner (`node:test`) and assertion library (`node:assert/strict`).

## Key Logic
- Verifies:
  - Safe fallback for null, undefined, and empty objects (defaults to `"running"`).
  - Graceful handling of unknown/malformed status strings.
  - Validation failure after attempt limit produces `"Blocked: validation failed after N attempts"` and `"view_check"` action.
  - Greptile remote requirement yields link to Greptile dashboard.
  - Baseline source mutation yields `"Blocked: baseline checks modified committed source"`.
  - Toolchain missing executable routes to `"settings"`.
  - `awaiting_memory` yields `"Finished: awaiting your decision"` with `"Accept"` and `"Discard"` actions.
  - `awaiting_fix` formats finding counts and repair/finish buttons.
  - States: `completed`, `running`, `failed`, `cancelled`.

## Inputs, Outputs, Side Effects
- Inputs: Synthetic `Run` objects.
- Outputs: Test assertions.
- Side effects: None.

## Dependencies on Other Project Files
- Imports: `getRunStatusInfo` from `../server/status`, `Run` from `../server/types`.

## Invariants / Assumptions
- Status mapping must remain deterministic and robust across any partial run shape.

## Smells, Bugs, Dead Code, Security Concerns
- None.

## Tests Covering It
- Self-executing via `npm test` (`tsx --test tests/*.test.ts`).
