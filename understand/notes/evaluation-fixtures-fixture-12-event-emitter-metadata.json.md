# Fixture Metadata (`evaluation/fixtures/fixture-12-event-emitter/metadata.json`)

## Purpose
Defines the benchmark specification for `fixture-12-event-emitter` (Safe event emitter listener removal), including task description and recalled project memory/convention.

## Contents
- `id`: `"fixture-12-event-emitter"`
- `title`: `"Safe event emitter listener removal"`
- `task`: `Fix EventEmitter in src/index.mjs so that calling off() from inside a listener callback does not cause subsequent listeners in the same emit() cycle to be skipped.`
- `memory`: `Event emitter convention: In emit(event, ...args), copy/slice the listeners array before iterating (e.g. const list = [...(this.events[event] || [])]). This prevents index mutations during iteration.`

## Dependencies & Dependents
- Read by `evaluation/harness.mjs` to supply task prompts and memory context to the repair loop.
