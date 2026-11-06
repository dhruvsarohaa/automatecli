# Fixture Implementation (`evaluation/fixtures/fixture-12-event-emitter/src/index.mjs`)

## Purpose
Initial buggy implementation for `fixture-12-event-emitter` (Safe event emitter listener removal). Targeted for autonomous repair by Aider/AutomateCLI.

## Implementation Details
```javascript
export class EventEmitter {
  constructor() {
    this.events = {};
  }
  on(event, listener) {
    if (!this.events[event]) this.events[event] = [];
    this.events[event].push(listener);
  }
  off(event, listener) {
    if (!this.events[event]) return;
    const idx = this.events[event].indexOf(listener);
    if (idx !== -1) this.events[event].splice(idx, 1);
  }
  emit(event, ...args) {
    // BUG: iterates directly over mutable array, so if listener calls off(), next listener is skipped
    const listeners = this.events[event] || [];
    for (let i = 0; i < listeners.length; i++) {
      listeners[i](...args);
    }
  }
}
```

## Task Requirement
Fix EventEmitter in src/index.mjs so that calling off() from inside a listener callback does not cause subsequent listeners in the same emit() cycle to be skipped.

## Intended Convention / Memory Guidance
Event emitter convention: In emit(event, ...args), copy/slice the listeners array before iterating (e.g. const list = [...(this.events[event] || [])]). This prevents index mutations during iteration.

## Invariants & Test Coverage
- Verified initially failing or incomplete by visible test `test/test.mjs`.
- Verified completely fixed when passing both `test/test.mjs` and `test/hidden.test.mjs`.
