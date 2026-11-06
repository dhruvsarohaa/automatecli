# Fixture Metadata (`evaluation/fixtures/fixture-08-token-bucket/metadata.json`)

## Purpose
Defines the benchmark specification for `fixture-08-token-bucket` (Token bucket rate limiter), including task description and recalled project memory/convention.

## Contents
- `id`: `"fixture-08-token-bucket"`
- `title`: `"Token bucket rate limiter"`
- `task`: `Fix TokenBucket in src/index.mjs so it refills tokens continuously based on elapsed time and consumption respects available tokens.`
- `memory`: `Rate limiter convention: TokenBucket(capacity, fillRatePerSec). In consume(count, nowMs), calculate elapsedSec = (nowMs - lastRefill) / 1000. Add elapsedSec * fillRate to current tokens, capped at capacity. If tokens >= count, subtract count, update lastRefill to nowMs, return true; else return false without consuming.`

## Dependencies & Dependents
- Read by `evaluation/harness.mjs` to supply task prompts and memory context to the repair loop.
