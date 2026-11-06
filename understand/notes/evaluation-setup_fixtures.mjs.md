# Evaluation Fixture Setup Script (`evaluation/setup_fixtures.mjs`)

## Purpose
Sets up and materializes the 12 evaluation fixtures inside `evaluation/fixtures/` with their respective buggy implementation (`src/index.mjs`), visible unit tests (`test/test.mjs`), held-out hidden edge-case tests (`test/hidden.test.mjs`), npm manifest (`package.json`), and task description (`metadata.json`).

## Exports / Public API
- `FIXTURES`: Array of 12 fixture specification objects containing `id`, `title`, `task`, `memory`, `buggyCode`, `visibleTest`, `hiddenTest`.
- `main()`: Top-level async setup orchestrator.

## Key Logic
1. Defines constants: `__dirname` and `fixturesDir` resolving to `evaluation/fixtures`.
2. Encodes 12 benchmark fixture problem definitions covering pagination, ISO timestamp, deep cloning, exponential backoff, URL sanitization, LRU cache, semver comparison, token bucket, query string parsing, CSV parsing, retry predicate, and event emitter.
3. In `main()`, creates `evaluation/fixtures/` if missing.
4. For each fixture:
   - Creates directories `evaluation/fixtures/<id>/src` and `evaluation/fixtures/<id>/test`.
   - Writes `src/index.mjs` with the buggy starter code.
   - Writes `test/test.mjs` with the visible test suite.
   - Writes `test/hidden.test.mjs` with the held-out evaluation test suite.
   - Writes `package.json` with npm scripts: `test`, `test:hidden`, and `test:all` using `node --test`.
   - Writes `metadata.json` with `id`, `title`, `task`, and `memory` guidelines.
5. Logs confirmation for each created fixture.

## Inputs, Outputs, and Side Effects
- **Inputs**: None (hardcoded fixture templates).
- **Outputs**: Writes files to disk under `evaluation/fixtures/`.
- **Side effects**: Creates directories and writes files on local filesystem.

## Dependencies & Dependents
- **Dependencies**: `node:fs/promises` (`mkdir`, `writeFile`), `node:path`, `node:url` (`fileURLToPath`).
- **Dependents**: Invoked during evaluation bootstrapping; used by `evaluation/harness.mjs` to populate test fixtures.

## Invariants & Assumptions
- Standard Node.js test runner (`node --test`) is available in the execution environment.
- Target directory `evaluation/fixtures/` is writable.
- All fixtures use ECMAScript Modules (`"type": "module"` in `package.json`).

## Smells, Bugs, & Technical Debt
- Idempotent overwrite without prompt; running this resets any in-progress changes in `evaluation/fixtures/`.
- Hardcoded inline ES template strings require careful escaping of template variables or regex syntax.

## Test Coverage
- Tested indirectly by `evaluation/harness.mjs` running against the generated fixtures.


### Fixture Implementation Functions & Classes Generated
- `paginateArray`
- `formatUtcIso`
- `deepClone`
- `computeBackoff`
- `sanitizeUrl`
- `LruCache`
- `compareSemver`
- `TokenBucket`
- `parseQueryString`
- `parseCsvLine`
- `retryWithPredicate`
- `EventEmitter`