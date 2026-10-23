# Fixture Metadata (`evaluation/fixtures/fixture-04-backoff-jitter/metadata.json`)

## Purpose
Defines the benchmark specification for `fixture-04-backoff-jitter` (Exponential backoff calculation with jitter), including task description and recalled project memory/convention.

## Contents
- `id`: `"fixture-04-backoff-jitter"`
- `title`: `"Exponential backoff calculation with jitter"`
- `task`: `Fix computeBackoff in src/index.mjs so it applies capped exponential backoff with full jitter in range [0, min(maxDelay, baseDelay * 2^attempt)].`
- `memory`: `Retry convention: Exponential backoff delay must be calculated as temp = min(maxDelay, baseDelay * (2 ** attempt)), then multiplied by a random factor or random int in [0, temp]. If randomFn is provided, use randomFn() in [0, 1).`

## Dependencies & Dependents
- Read by `evaluation/harness.mjs` to supply task prompts and memory context to the repair loop.
