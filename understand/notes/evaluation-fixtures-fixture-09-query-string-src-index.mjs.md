# Fixture Implementation (`evaluation/fixtures/fixture-09-query-string/src/index.mjs`)

## Purpose
Initial buggy implementation for `fixture-09-query-string` (URL query string parser). Targeted for autonomous repair by Aider/AutomateCLI.

## Implementation Details
```javascript
export function parseQueryString(qs) {
  // BUG: does not convert '+' to space and overwrites duplicate keys
  const res = {};
  if (!qs) return res;
  const str = qs.startsWith("?") ? qs.slice(1) : qs;
  for (const pair of str.split("&")) {
    if (!pair) continue;
    const [k, v = ""] = pair.split("=");
    res[decodeURIComponent(k)] = decodeURIComponent(v);
  }
  return res;
}
```

## Task Requirement
Fix parseQueryString in src/index.mjs to decode '+' as spaces, percent-decode components, and collect multiple occurrences of keys into an array.

## Intended Convention / Memory Guidance
Query parsing convention: Strip leading '?' if present. Split by '&'. For each 'key=value', replace '+' with ' ' before decodeURIComponent. If value is omitted, treat as ''. If key appears multiple times, collect values into an Array.

## Invariants & Test Coverage
- Verified initially failing or incomplete by visible test `test/test.mjs`.
- Verified completely fixed when passing both `test/test.mjs` and `test/hidden.test.mjs`.
