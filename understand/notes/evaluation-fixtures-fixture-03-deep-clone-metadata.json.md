# Fixture Metadata (`evaluation/fixtures/fixture-03-deep-clone/metadata.json`)

## Purpose
Defines the benchmark specification for `fixture-03-deep-clone` (Deep cloning with Date, RegExp, and circular references), including task description and recalled project memory/convention.

## Contents
- `id`: `"fixture-03-deep-clone"`
- `title`: `"Deep cloning with Date, RegExp, and circular references"`
- `task`: `Fix deepClone in src/index.mjs to support cloning objects with nested arrays, Date instances, RegExp instances, and circular references.`
- `memory`: `Serialization convention: deepClone must handle cyclic references using a WeakMap. It must copy Dates as new Date(value.getTime()) and RegExps as new RegExp(value.source, value.flags). Arrays must remain Arrays.`

## Dependencies & Dependents
- Read by `evaluation/harness.mjs` to supply task prompts and memory context to the repair loop.
