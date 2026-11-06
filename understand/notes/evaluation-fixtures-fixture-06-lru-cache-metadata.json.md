# Fixture Metadata (`evaluation/fixtures/fixture-06-lru-cache/metadata.json`)

## Purpose
Defines the benchmark specification for `fixture-06-lru-cache` (LRU cache recency refresh), including task description and recalled project memory/convention.

## Contents
- `id`: `"fixture-06-lru-cache"`
- `title`: `"LRU cache recency refresh"`
- `task`: `Fix LruCache in src/index.mjs so that get(key) refreshes recency, preventing frequently read items from being evicted on subsequent set() calls.`
- `memory`: `Cache convention: In LRU cache, get(key) must mark the accessed key as most recently used. When capacity is exceeded in set(key, value), the least recently used key must be evicted.`

## Dependencies & Dependents
- Read by `evaluation/harness.mjs` to supply task prompts and memory context to the repair loop.
