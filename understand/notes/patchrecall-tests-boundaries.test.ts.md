# patchrecall/tests/boundaries.test.ts

## Purpose
Test suite enforcing boundary constraints: review parsing defensive checks, commit SHA verification against real fixtures, DNS rebinding and cross-origin request protection, Greptile account ready heuristics, secret redaction, and command timeout termination.

## Exports / Public API
- Test suite running under `node:test`.

## Key Logic
1. **Review Parsing Defensive Rejections**:
   - Asserts `{findings: []}` parsed cleanly.
   - Asserts `{status: "completed"}` without array throws `Unrecognized`.
   - Rejects uncompleted statuses (`"running"`, `"failed"`, `"unknown_status"`).
   - Validates against sanitized real Greptile 3.6.2 fixture (`greptile-sanitized-3.6.2.json`).
   - Asserts SHA mismatch rejection.
2. **API DNS Rebinding & Origin Protection**:
   - Tests `localRequestAllowed` rejects foreign host header (`other.example:3000`) on GET.
   - Tests `localRequestAllowed` rejects cross-origin POST (`https://other.example`).
3. **Account Readiness**:
   - Tests `greptileAccountReady` returns false for exit code 0 when output contains `"Not signed in"`.
4. **Credential Redaction**:
   - Tests `redact()` strips environment variables matching `TOKEN`.
5. **Process Timeout**:
   - Tests `execute` rejects and kills hanging process when timeout expires.

## Inputs, Outputs, Side Effects
- Inputs: Mock requests, strings, real JSON fixture.
- Outputs: Test assertions.
- Side effects: Temporarily sets and restores `process.env.PATCHRECALL_TEST_TOKEN`.

## Dependencies on Other Project Files
- Imports: `parseReview`, `greptileAccountReady`, `GREPTILE_CONTRACT_VERSION` from `../server/review`, `execute`, `redact` from `../server/process`, `localRequestAllowed` from `../server/api`.
- Fixture: `patchrecall/tests/fixtures/greptile-sanitized-3.6.2.json`.

## Invariants / Assumptions
- All boundary security rules must be preserved.

## Smells, Bugs, Dead Code, Security Concerns
- None.

## Tests Covering It
- Self-executing via `npm test`.
