# Audit Fixture Engine Helper (`docs/analysis/audit_fixture_engine.mjs`)

## Purpose
Standalone audit mock tool for simulating Aider and Greptile CLI responses during offline runtime reproduction scripts.

## Logic
- For `aider`: writes passing (`export const sum=(a,b)=>a+b;`) or failing candidate to `sum.mjs`.
- For `greptile`: outputs mock account info or JSON findings.
