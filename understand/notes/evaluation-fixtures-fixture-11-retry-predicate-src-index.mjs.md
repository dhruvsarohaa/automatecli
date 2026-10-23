# Fixture Implementation (`evaluation/fixtures/fixture-11-retry-predicate/src/index.mjs`)

## Purpose
Initial buggy implementation for `fixture-11-retry-predicate` (Async retry with shouldRetry predicate). Targeted for autonomous repair by Aider/AutomateCLI.

## Implementation Details
```javascript
export async function retryWithPredicate(fn, options = {}) {
  const maxRetries = options.maxRetries ?? 3;
  let lastError;
  // BUG: retries unconditionally without checking shouldRetry predicate
  for (let i = 0; i <= maxRetries; i++) {
    try {
      return await fn(i);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}
```

## Task Requirement
Fix retryWithPredicate in src/index.mjs so it checks shouldRetry(error) before retrying; if shouldRetry returns false, abort immediately without retrying.

## Intended Convention / Memory Guidance
Resilience convention: In retryWithPredicate(fn, { maxRetries, shouldRetry }), catch error. If attempt < maxRetries AND (shouldRetry ? shouldRetry(error) : true), retry. Otherwise throw error immediately.

## Invariants & Test Coverage
- Verified initially failing or incomplete by visible test `test/test.mjs`.
- Verified completely fixed when passing both `test/test.mjs` and `test/hidden.test.mjs`.
