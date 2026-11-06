# Fixture Metadata (`evaluation/fixtures/fixture-07-semver-comparator/metadata.json`)

## Purpose
Defines the benchmark specification for `fixture-07-semver-comparator` (Semantic version comparator), including task description and recalled project memory/convention.

## Contents
- `id`: `"fixture-07-semver-comparator"`
- `title`: `"Semantic version comparator"`
- `task`: `Fix compareSemver in src/index.mjs so it compares semver strings (major.minor.patch[-prerelease]) numerically, and ranks release versions higher than prerelease versions.`
- `memory`: `Version convention: Split into numeric [major, minor, patch] and optional prerelease tag. Compare numbers numerically (e.g. 10 > 2). A version with no prerelease has higher precedence than one with a prerelease (1.0.0 > 1.0.0-alpha). Return 1 if v1 > v2, -1 if v1 < v2, 0 if equal.`

## Dependencies & Dependents
- Read by `evaluation/harness.mjs` to supply task prompts and memory context to the repair loop.
