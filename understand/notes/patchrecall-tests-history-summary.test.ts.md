# History Summary Unit Tests (`patchrecall/tests/history-summary.test.ts`)

## Purpose
Unit test suite verifying diff parsing, line additions/deletions accuracy, one-line run outcome formatting, and multi-run statistical aggregation.

## Test Cases
- `parseDiffStats handles null, undefined, empty string, and malformed inputs`
- `parseDiffStats accurately counts additions and deletions while ignoring diff headers`
- `formatRunOutcome handles empty, null, and malformed run inputs safely`
- `formatRunOutcome generates structured one-line outcome exactly matching spec`
- `formatRunOutcome handles stopped and blocked runs cleanly`
- `getRecentRunsSummary aggregates statistics across the last 5 runs`

## Dependencies
- Imports `parseDiffStats`, `formatRunOutcome`, `getRecentRunsSummary` from `../server/history-summary`.
