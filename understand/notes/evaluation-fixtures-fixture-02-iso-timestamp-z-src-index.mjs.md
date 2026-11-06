# Fixture Implementation (`evaluation/fixtures/fixture-02-iso-timestamp-z/src/index.mjs`)

## Purpose
Initial buggy implementation for `fixture-02-iso-timestamp-z` (ISO timestamp formatting). Targeted for autonomous repair by Aider/AutomateCLI.

## Implementation Details
```javascript
export function formatUtcIso(date) {
  // BUG: uses local time getters instead of UTC and omits zero-padding and Z
  const y = date.getFullYear();
  const m = date.getMonth() + 1;
  const d = date.getDate();
  const h = date.getHours();
  const min = date.getMinutes();
  const s = date.getSeconds();
  return `${y}-${m}-${d}T${h}:${min}:${s}`;
}
```

## Task Requirement
Fix formatUtcIso in src/index.mjs so it formats UTC date into strict ISO-8601 YYYY-MM-DDTHH:mm:ss.sssZ with 2-digit zero padding and milliseconds.

## Intended Convention / Memory Guidance
Time formatting convention: Always produce strict UTC ISO-8601 with .sssZ suffix. Zero-pad all fields (year 4 digits, month/day/hours/minutes/seconds 2 digits, milliseconds 3 digits).

## Invariants & Test Coverage
- Verified initially failing or incomplete by visible test `test/test.mjs`.
- Verified completely fixed when passing both `test/test.mjs` and `test/hidden.test.mjs`.
