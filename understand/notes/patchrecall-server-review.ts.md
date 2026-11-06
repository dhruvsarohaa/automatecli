# patchrecall/server/review.ts

## Purpose
Strict contract verification and parser for Greptile review engine output (locked to contract version 3.6.2), enforcing affirmative status checks, SHA validation, and strict rejection of unrecognized JSON to prevent false-positive clean reviews.

## Exports / Public API
- `const GREPTILE_CONTRACT_VERSION = "3.6.2"`: Target Greptile CLI contract specification.
- `function greptileAccountReady(code: number, output: string): boolean`:
  - Evaluates account readiness; rejects zero exit codes containing unauthenticated/login-required messages.
- `interface ParseReviewOptions`:
  - `expectedSha?: string`
- `function parseReview(output: string, options?: ParseReviewOptions): { findings: Finding[]; raw: unknown; contractVersion: string }`:
  - Parses raw JSON review payload, verifies commit SHA and affirmative completed status, extracts and deduplicates findings.

## Key Logic
1. **Defensive Parsing & Affirmative Clean Reviews**:
   - Refuses to infer a "clean review" from missing or unrecognized JSON. If JSON is invalid or lacks findings/comments arrays, throws descriptive error halting workflow and preserving raw response for audit.
2. **Commit SHA Verification**:
   - If `expectedSha` is provided, compares against `headSha`, `head_sha`, or `commit` in payload.
   - Throws error if Greptile reviewed a different commit than the candidate SHA.
3. **Affirmative Completed Status Check**:
   - Collects all reported status strings (`obj.status`, `review.status`, `data.status`).
   - Requires every status to be in `["completed", "complete", "success", "ok"]`.
   - If a status is `"pending"`, `"failed"`, or unknown, throws immediately.
4. **Candidate Array Combination & Finding Normalization**:
   - Scans for arrays across top-level, `obj.findings`, `obj.comments`, `review.findings`, `review.comments`, `data.findings`, `data.comments`.
   - Combines non-empty candidate arrays to ensure competing populated arrays are not dropped.
   - Normalizes locations: extracts file path, start line, severity, and text body.
   - Deduplicates findings via unique key `${file}:${line}:${body}`.
   - Generates deterministic 16-character SHA-256 hash IDs when upstream IDs are absent.

## Inputs, Outputs, Side Effects
- Inputs: Raw output string from Greptile CLI, `ParseReviewOptions`.
- Outputs: `{ findings: Finding[]; raw: unknown; contractVersion: string }`.
- Side effects: Pure parser, no I/O.

## Dependencies on Other Project Files
- Imports: `Finding` from `./types`.
- Depended on by: `patchrecall/server/engines/greptile.ts`, `patchrecall/server/readiness.ts`.

## Invariants / Assumptions
- Never infer zero findings unless the response explicitly contains an empty findings/comments array with a verified completed status.
- Commit identity must match `expectedSha` when provided.

## Smells, Bugs, Dead Code, Security Concerns
- None identified; parser is designed specifically to prevent security regressions caused by treating unknown tool responses as passing reviews.

## Tests Covering It
- `patchrecall/tests/boundaries.test.ts`
- `patchrecall/tests/workflow.test.ts`
- `patchrecall/tests/engines.test.ts`
