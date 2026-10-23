# Fixture Metadata (`evaluation/fixtures/fixture-10-csv-parser/metadata.json`)

## Purpose
Defines the benchmark specification for `fixture-10-csv-parser` (CSV line parser with quoted fields), including task description and recalled project memory/convention.

## Contents
- `id`: `"fixture-10-csv-parser"`
- `title`: `"CSV line parser with quoted fields"`
- `task`: `Fix parseCsvLine in src/index.mjs so it parses comma-separated fields while respecting quotes (commas inside quotes are not delimiters, and double quotes represent an escaped quote).`
- `memory`: `CSV convention: Iterate characters. Maintain insideQuotes flag. If char is quote and next char is quote, add single quote. If char is quote, toggle insideQuotes. If comma and not insideQuotes, push field. Otherwise append char.`

## Dependencies & Dependents
- Read by `evaluation/harness.mjs` to supply task prompts and memory context to the repair loop.
