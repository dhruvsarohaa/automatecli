# Revised Integration Plan (`outputs/patchrecall-integration-plan.md`)

## Purpose
Authoritative blueprint (dated 16 October 2026) defining the integration of Aider, Greptile, and Graphiti into a unified multilingual development workflow.

## Key Architecture & Responsibilities
- **Aider**: Code editing, repo maps, Git integration, lint/test repair loop.
- **Greptile**: Repository-aware code review via CLI against committed comparison base.
- **Graphiti**: Persistent context graph in Neo4j with repository-scoped namespaces.
- **Repository Toolchain**: Discovered and configured build/test commands (Node, Python, Java, Go, Rust, C++).
- **Milestones**: 7-stage milestone roadmap from standalone setup to multilingual packaging.
