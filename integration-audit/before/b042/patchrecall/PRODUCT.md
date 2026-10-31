# Product
<!-- impeccable:product-schema 1 -->

## Platform
web

## Stack
Next.js, Tailwind, shadcn-style owned components, and Motion, following the user's specified default stack. A local Node service launches upstream tools; Graphiti's Python library supplies memory.

## Users
A team of three or four building an AI/ML project-fest submission. The application serves developers connecting GitHub URLs or local Git repositories.

## Product Purpose
Combine Aider editing, Greptile review, and Graphiti persistent context into one multilingual coding workflow with a unified interface.

## Operating Context
Runs locally. Pretrained models are accepted. The team has no paid API budget and intends to supply eligible free credentials. Greptile is an optional hosted review adapter; coding-model review is the default. Credentials and services are configured locally; the latest Gemini text request returned HTTP 503. Live account connectivity is tracked separately from deterministic workflow tests.

## Capabilities and Constraints
Reuse upstream engines and minimize new infrastructure. Support repository-specific validation commands rather than restricting code to Python. Prepare a clean worktree, diagnose configured checks before coding, recall memory using observed failures, then repair/implement, test, review, and retain/accept knowledge. Compare immutable baseline command outcomes with candidate results; passing baselines do not require an invented error. Extracted locations/messages are observations linked to captured output, not proven root causes. Display real state, failures, evidence, and missing prerequisites. A local isolated Git worktree contains generated changes. Candidate changes are never automatically merged or pushed. Actual integration is not model fine-tuning.

## Evidence on Hand
The repository audit in ../outputs/repository-audit.md records inspected upstream revisions. There are no measured performance claims or completed model-backed runs.

## Product Principles
- Make the source of recalled knowledge visible.
- Preserve the identity of every candidate reviewed.
- Use existing engines behind small adapters.
- Keep the language and toolchain choices with each repository.

## Brand Commitments
AutomateCLI is the submitted project name. Preserve existing internal paths and data identifiers. Senior-level UI, no generic gradients, no emoji icons, and no default marketing template.
