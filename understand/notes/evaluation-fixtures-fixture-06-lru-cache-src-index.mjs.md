# Fixture Implementation (`evaluation/fixtures/fixture-06-lru-cache/src/index.mjs`)

## Purpose
Initial buggy implementation for `fixture-06-lru-cache` (LRU cache recency refresh). Targeted for autonomous repair by Aider/AutomateCLI.

## Implementation Details
```javascript
export class LruCache {
  constructor(capacity) {
    this.capacity = capacity;
    this.map = new Map();
  }
  get(key) {
    // BUG: does not update insertion order in Map
    return this.map.get(key);
  }
  set(key, value) {
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.capacity) {
      const oldest = this.map.keys().next().value;
      this.map.delete(oldest);
    }
    this.map.set(key, value);
  }
  has(key) {
    return this.map.has(key);
  }
}
```

## Task Requirement
Fix LruCache in src/index.mjs so that get(key) refreshes recency, preventing frequently read items from being evicted on subsequent set() calls.

## Intended Convention / Memory Guidance
Cache convention: In LRU cache, get(key) must mark the accessed key as most recently used. When capacity is exceeded in set(key, value), the least recently used key must be evicted.

## Invariants & Test Coverage
- Verified initially failing or incomplete by visible test `test/test.mjs`.
- Verified completely fixed when passing both `test/test.mjs` and `test/hidden.test.mjs`.
