# Fixture Implementation (`evaluation/fixtures/fixture-05-url-sanitizer/src/index.mjs`)

## Purpose
Initial buggy implementation for `fixture-05-url-sanitizer` (URL protocol sanitization). Targeted for autonomous repair by Aider/AutomateCLI.

## Implementation Details
```javascript
export function sanitizeUrl(url) {
  // BUG: naive lowercase check misses whitespace/control-char bypasses like "java\tscript:"
  if (!url) return "about:blank";
  if (url.startsWith("javascript:") || url.startsWith("data:")) return "about:blank";
  return url;
}
```

## Task Requirement
Fix sanitizeUrl in src/index.mjs to only allow http:, https:, mailto:, or relative paths; reject javascript:, data:, and vbscript: regardless of case, leading whitespace, or control characters.

## Intended Convention / Memory Guidance
Security convention: Sanitize URLs by stripping leading/trailing whitespace and control chars. Allow relative paths (starting with '/' or './'). For absolute URLs, parse and require protocol to be in ['http:', 'https:', 'mailto:']. Reject 'javascript:', 'data:', 'vbscript:' returning 'about:blank'.

## Invariants & Test Coverage
- Verified initially failing or incomplete by visible test `test/test.mjs`.
- Verified completely fixed when passing both `test/test.mjs` and `test/hidden.test.mjs`.
