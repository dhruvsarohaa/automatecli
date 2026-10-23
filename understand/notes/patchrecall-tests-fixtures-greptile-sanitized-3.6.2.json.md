# patchrecall/tests/fixtures/greptile-sanitized-3.6.2.json

## Purpose
Sanitized JSON test fixture representing the real API response format emitted by Greptile CLI version 3.6.2.

## Exports / Public API
- Static JSON data fixture.
- Schema:
  - `summary`: string
  - `confidence`: number
  - `confidenceReasoning`: string
  - `comments`: Array of review comment objects (`id`, `path`, `startLine`, `severity`, `body`, `suggestion`, etc.)

## Key Logic
- Serves as regression test ground truth for `parseReview` in `server/review.ts`.
- Validates that Greptile's `comments` array, `path` property, and `startLine` are mapped properly to `Finding.file` and `Finding.line`.

## Inputs, Outputs, Side Effects
- Inputs: None.
- Outputs: Static test fixture.
- Side effects: None.

## Dependencies on Other Project Files
- Used by: `patchrecall/tests/boundaries.test.ts`.

## Invariants / Assumptions
- Must remain unaltered to preserve regression coverage for CLI contract 3.6.2.

## Smells, Bugs, Dead Code, Security Concerns
- Redacted/sanitized of all proprietary repository paths or customer tokens.

## Tests Covering It
- `patchrecall/tests/boundaries.test.ts`.
