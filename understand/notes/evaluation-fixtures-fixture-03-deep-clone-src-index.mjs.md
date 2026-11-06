# Fixture Implementation (`evaluation/fixtures/fixture-03-deep-clone/src/index.mjs`)

## Purpose
Initial buggy implementation for `fixture-03-deep-clone` (Deep cloning with Date, RegExp, and circular references). Targeted for autonomous repair by Aider/AutomateCLI.

## Implementation Details
```javascript
export function deepClone(obj) {
  // BUG: JSON parse/stringify drops Dates/RegExp and crashes on circular references
  return JSON.parse(JSON.stringify(obj));
}
```

## Task Requirement
Fix deepClone in src/index.mjs to support cloning objects with nested arrays, Date instances, RegExp instances, and circular references.

## Intended Convention / Memory Guidance
Serialization convention: deepClone must handle cyclic references using a WeakMap. It must copy Dates as new Date(value.getTime()) and RegExps as new RegExp(value.source, value.flags). Arrays must remain Arrays.

## Invariants & Test Coverage
- Verified initially failing or incomplete by visible test `test/test.mjs`.
- Verified completely fixed when passing both `test/test.mjs` and `test/hidden.test.mjs`.
