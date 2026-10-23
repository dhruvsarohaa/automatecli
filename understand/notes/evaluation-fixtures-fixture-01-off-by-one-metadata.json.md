# Fixture Metadata (`evaluation/fixtures/fixture-01-off-by-one/metadata.json`)

## Purpose
Defines the benchmark specification for `fixture-01-off-by-one` (Array pagination slicing), including task description and recalled project memory/convention.

## Contents
- `id`: `"fixture-01-off-by-one"`
- `title`: `"Array pagination slicing"`
- `task`: `Fix paginateArray in src/index.mjs so it slices correctly for 1-based page numbers and returns empty array on out-of-bounds or invalid inputs.`
- `memory`: `Pagination convention: Pages are 1-indexed. Slicing formula is startIndex = (page - 1) * pageSize, endIndex = startIndex + pageSize. If page < 1 or pageSize < 1, return []. If startIndex >= array.length, return [].`

## Dependencies & Dependents
- Read by `evaluation/harness.mjs` to supply task prompts and memory context to the repair loop.
