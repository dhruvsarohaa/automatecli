# Fixture Metadata (`evaluation/fixtures/fixture-11-retry-predicate/metadata.json`)

## Purpose
Defines the benchmark specification for `fixture-11-retry-predicate` (Async retry with shouldRetry predicate), including task description and recalled project memory/convention.

## Contents
- `id`: `"fixture-11-retry-predicate"`
- `title`: `"Async retry with shouldRetry predicate"`
- `task`: `Fix retryWithPredicate in src/index.mjs so it checks shouldRetry(error) before retrying; if shouldRetry returns false, abort immediately without retrying.`
- `memory`: `Resilience convention: In retryWithPredicate(fn, { maxRetries, shouldRetry }), catch error. If attempt < maxRetries AND (shouldRetry ? shouldRetry(error) : true), retry. Otherwise throw error immediately.`

## Dependencies & Dependents
- Read by `evaluation/harness.mjs` to supply task prompts and memory context to the repair loop.
