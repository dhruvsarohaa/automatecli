# Fixture Implementation (`evaluation/fixtures/fixture-01-off-by-one/src/index.mjs`)

## Purpose
Initial buggy implementation for `fixture-01-off-by-one` (Array pagination slicing). Targeted for autonomous repair by Aider/AutomateCLI.

## Implementation Details
```javascript
export function paginateArray(items, page, pageSize) {
  // BUG: uses 0-based page offset and wrong end index
  const start = page * pageSize;
  const end = start + pageSize;
  return items.slice(start, end);
}
```

## Task Requirement
Fix paginateArray in src/index.mjs so it slices correctly for 1-based page numbers and returns empty array on out-of-bounds or invalid inputs.

## Intended Convention / Memory Guidance
Pagination convention: Pages are 1-indexed. Slicing formula is startIndex = (page - 1) * pageSize, endIndex = startIndex + pageSize. If page < 1 or pageSize < 1, return []. If startIndex >= array.length, return [].

## Invariants & Test Coverage
- Verified initially failing or incomplete by visible test `test/test.mjs`.
- Verified completely fixed when passing both `test/test.mjs` and `test/hidden.test.mjs`.
