# Fixture Implementation (`evaluation/fixtures/fixture-10-csv-parser/src/index.mjs`)

## Purpose
Initial buggy implementation for `fixture-10-csv-parser` (CSV line parser with quoted fields). Targeted for autonomous repair by Aider/AutomateCLI.

## Implementation Details
```javascript
export function parseCsvLine(line) {
  // BUG: naive split by comma breaks on quoted commas
  return line.split(",");
}
```

## Task Requirement
Fix parseCsvLine in src/index.mjs so it parses comma-separated fields while respecting quotes (commas inside quotes are not delimiters, and double quotes represent an escaped quote).

## Intended Convention / Memory Guidance
CSV convention: Iterate characters. Maintain insideQuotes flag. If char is quote and next char is quote, add single quote. If char is quote, toggle insideQuotes. If comma and not insideQuotes, push field. Otherwise append char.

## Invariants & Test Coverage
- Verified initially failing or incomplete by visible test `test/test.mjs`.
- Verified completely fixed when passing both `test/test.mjs` and `test/hidden.test.mjs`.
