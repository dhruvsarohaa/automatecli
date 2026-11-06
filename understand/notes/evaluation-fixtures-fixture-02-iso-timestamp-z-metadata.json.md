# Fixture Metadata (`evaluation/fixtures/fixture-02-iso-timestamp-z/metadata.json`)

## Purpose
Defines the benchmark specification for `fixture-02-iso-timestamp-z` (ISO timestamp formatting), including task description and recalled project memory/convention.

## Contents
- `id`: `"fixture-02-iso-timestamp-z"`
- `title`: `"ISO timestamp formatting"`
- `task`: `Fix formatUtcIso in src/index.mjs so it formats UTC date into strict ISO-8601 YYYY-MM-DDTHH:mm:ss.sssZ with 2-digit zero padding and milliseconds.`
- `memory`: `Time formatting convention: Always produce strict UTC ISO-8601 with .sssZ suffix. Zero-pad all fields (year 4 digits, month/day/hours/minutes/seconds 2 digits, milliseconds 3 digits).`

## Dependencies & Dependents
- Read by `evaluation/harness.mjs` to supply task prompts and memory context to the repair loop.
