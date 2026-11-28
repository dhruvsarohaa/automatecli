# ADR 0001: Product scope, workspace ownership and source privacy

Date: 2026-11-16. Revision: 2. Status: zero-spend local-first direction; real-model/support qualification and hosted acceptance pending.

**Owner:** maintainer/user owns the customer promise and privacy terms; Codex owns implementation and qualification.

**Default now:** preserve and complete standalone local execution with existing hardware/storage and a local model if available (Ollama if installed). The owner-confirmed cap is US$0. Package 2.5 must check actual installation/capacity and qualify the route; do not introduce paid API/cloud fallback or modify saved settings silently. Hardware, electricity, internet and disk costs remain existing user resources. This record does not establish a working installed model or model-backed success.

**Deferred support contract:** an authenticated dashboard/local runner and fully hosted execution remain future goals after funding and feasibility. The former ten-user/one-owner-workspace scenario is a comparison, not an approved invitation count. Keep tenant-aware domain contracts now so future runs, leases, projects, artifacts, secrets, approvals, usage and audit events cannot be shared across customers. Team invitations and enterprise SSO remain deferred.

| Capability | Starting support contract | Evidence needed |
| --- | --- | --- |
| Toolchain | Node/npm, JS/TS repositories first | Frozen repository matrix with setup, checks, review, dependency repair and failed cases |
| Local repositories | Customer-local Git and non-Git folders | Approved, conflict-aware apply; original source unchanged during repair |
| Cloud repositories | Authorized GitHub remote source | Grant validation, immutable base, bounded clone and isolation spike |
| Models | Available local model after installation/capacity checks; paid API deferred | Pin runtime/hardware/model/settings per series and run 2.5; no quality claim from simulated responses |
| Delivery | Explicitly approved apply or draft PR; follow-up support | Candidate-bound approval, publication reconciliation and external-fork spike |
| Other detected toolchains | Detected but unqualified | Clear preflight refusal until their matrix passes |

The deferred API comparison uses `gpt-5.4-mini-2026-03-17`, whose snapshot and API routes are documented. It is not the current zero-spend route and is not qualified. The local-model pilot must establish actual availability and repair quality first. [Model documentation](https://developers.openai.com/api/docs/models/gpt-5.4-mini.md).

**Privacy default now:** keep source, task text, diffs, logs and outcome history local for this implementation/pilot. Future hosted local runners may upload operational metadata only under an approved policy; source sharing needs separate consent. A future cloud run sends authorized source/excerpts to sandbox/model providers and must disclose that before assignment. No automatic switch from local to cloud. Local absolute paths remain in the runner registry; future cloud history is tenant-scoped. Training and graph recall stay off by default.

Evidence must say whether checks were platform-executed or customer-runner-reported. A signed local receipt authenticates the runner; it cannot establish that its machine owner did not alter tests. Cancellation, expired grants and revoked workspace membership prevent new leases or sensitive delivery.

**Why this default:** it retains the existing workflow and starts with a testable toolchain. Adding tenant ownership at the domain boundary prevents later adapters from treating the current local state file as a shared multi-customer database.

**Fallback:** refuse unsupported input/capacity before execution, reduce the workload or retain a clear blocked local outcome. Hosted/cloud and paid API routes are deferred; do not silently upload source, spend money or weaken checks when a local model fails.

**Qualification gates:** two-workspace isolation tests across every hosted route and artifact operation; local privacy fixtures inspecting transmitted fields; revoked-membership and runner-revocation tests; fixed real-model/toolchain evaluation; maintainer approval of the support promise and sharing/retention terms. Hosted support is unqualified until these pass.
