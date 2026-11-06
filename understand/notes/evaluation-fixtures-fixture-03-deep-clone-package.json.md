# Fixture Manifest (`evaluation/fixtures/fixture-03-deep-clone/package.json`)

## Purpose
NPM package manifest for benchmark fixture `fixture-03-deep-clone` (Deep cloning with Date, RegExp, and circular references).

## Configuration
- `name`: `"fixture-03-deep-clone"`
- `version`: `"1.0.0"`
- `type`: `"module"` (ESM)
- `scripts`:
  - `test`: `"node --test test/test.mjs"`
  - `test:hidden`: `"node --test test/hidden.test.mjs"`
  - `test:all`: `"node --test test/*.mjs"`

## Dependencies & Dependents
- Used by Node.js runtime and test runners in isolated worktrees during evaluation.
