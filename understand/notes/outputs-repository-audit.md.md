# Upstream Repository Source Audit (`outputs/repository-audit.md`)

## Purpose
Comprehensive source audit (dated 16 October 2026) inspecting upstream revisions of Aider (`5dc9490b`), Graphiti (`d50741d1`), and Greptile (`7ecf5715`, `5b92f021`, `646e2dfa`).

## Critical Findings
- Aider: Reuse CLI scripting (`--message-file`) rather than unstable Python internals; browser UI is experimental.
- Graphiti: HTTP `/messages` returns 202 (queued, not saved); MCP server has explicit provider factories; Python library direct integration is most stable.
- Greptile: CLI binary is proprietary/closed-source; reviews committed changes only; free plan has 50 monthly credits for 1 developer.
- Architecture: Build thin local bridge connecting them; attribute licenses (Apache-2.0, MIT).
