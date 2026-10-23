# Fixture Metadata (`evaluation/fixtures/fixture-09-query-string/metadata.json`)

## Purpose
Defines the benchmark specification for `fixture-09-query-string` (URL query string parser), including task description and recalled project memory/convention.

## Contents
- `id`: `"fixture-09-query-string"`
- `title`: `"URL query string parser"`
- `task`: `Fix parseQueryString in src/index.mjs to decode '+' as spaces, percent-decode components, and collect multiple occurrences of keys into an array.`
- `memory`: `Query parsing convention: Strip leading '?' if present. Split by '&'. For each 'key=value', replace '+' with ' ' before decodeURIComponent. If value is omitted, treat as ''. If key appears multiple times, collect values into an Array.`

## Dependencies & Dependents
- Read by `evaluation/harness.mjs` to supply task prompts and memory context to the repair loop.
