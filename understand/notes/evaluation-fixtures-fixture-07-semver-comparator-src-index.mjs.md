# Fixture Implementation (`evaluation/fixtures/fixture-07-semver-comparator/src/index.mjs`)

## Purpose
Initial buggy implementation for `fixture-07-semver-comparator` (Semantic version comparator). Targeted for autonomous repair by Aider/AutomateCLI.

## Implementation Details
```javascript
export function compareSemver(v1, v2) {
  // BUG: lexicographic string comparison fails on multi-digit numbers (1.10.0 vs 1.2.0)
  if (v1 > v2) return 1;
  if (v1 < v2) return -1;
  return 0;
}
```

## Task Requirement
Fix compareSemver in src/index.mjs so it compares semver strings (major.minor.patch[-prerelease]) numerically, and ranks release versions higher than prerelease versions.

## Intended Convention / Memory Guidance
Version convention: Split into numeric [major, minor, patch] and optional prerelease tag. Compare numbers numerically (e.g. 10 > 2). A version with no prerelease has higher precedence than one with a prerelease (1.0.0 > 1.0.0-alpha). Return 1 if v1 > v2, -1 if v1 < v2, 0 if equal.

## Invariants & Test Coverage
- Verified initially failing or incomplete by visible test `test/test.mjs`.
- Verified completely fixed when passing both `test/test.mjs` and `test/hidden.test.mjs`.
