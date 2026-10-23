# Fixture Manifest (`evaluation/fixtures/fixture-06-lru-cache/package.json`)

## Purpose
NPM package manifest for benchmark fixture `fixture-06-lru-cache` (LRU cache recency refresh).

## Configuration
- `name`: `"fixture-06-lru-cache"`
- `version`: `"1.0.0"`
- `type`: `"module"` (ESM)
- `scripts`:
  - `test`: `"node --test test/test.mjs"`
  - `test:hidden`: `"node --test test/hidden.test.mjs"`
  - `test:all`: `"node --test test/*.mjs"`

## Dependencies & Dependents
- Used by Node.js runtime and test runners in isolated worktrees during evaluation.
