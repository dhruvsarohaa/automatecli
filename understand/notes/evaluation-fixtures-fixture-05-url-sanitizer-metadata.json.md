# Fixture Metadata (`evaluation/fixtures/fixture-05-url-sanitizer/metadata.json`)

## Purpose
Defines the benchmark specification for `fixture-05-url-sanitizer` (URL protocol sanitization), including task description and recalled project memory/convention.

## Contents
- `id`: `"fixture-05-url-sanitizer"`
- `title`: `"URL protocol sanitization"`
- `task`: `Fix sanitizeUrl in src/index.mjs to only allow http:, https:, mailto:, or relative paths; reject javascript:, data:, and vbscript: regardless of case, leading whitespace, or control characters.`
- `memory`: `Security convention: Sanitize URLs by stripping leading/trailing whitespace and control chars. Allow relative paths (starting with '/' or './'). For absolute URLs, parse and require protocol to be in ['http:', 'https:', 'mailto:']. Reject 'javascript:', 'data:', 'vbscript:' returning 'about:blank'.`

## Dependencies & Dependents
- Read by `evaluation/harness.mjs` to supply task prompts and memory context to the repair loop.
