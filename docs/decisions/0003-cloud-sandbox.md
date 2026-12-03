# ADR 0003: Managed microVM execution and fail-closed fallback

Date: 2026-11-16. Revision: 2. Status: cloud execution deferred under US$0; E2B remains an unqualified future feasibility candidate.

**Owner:** Codex owns the spike and SandboxProvider; maintainer/user owns account, regional approval and spend.

**Default now:** use the existing customer-local execution boundary and a local model if available on existing hardware. Installation, capacity, permissions/resource controls and 2.5 qualification remain to be checked; this is not a managed hostile-workload sandbox. Do not provision a cloud sandbox or fall back to paid execution.

**Deferred candidate:** evaluate E2B behind SandboxProvider only when a funded budget and access permit the spike. The vendor describes one Firecracker microVM/kernel per sandbox, which is architectural evidence rather than proof of our configuration. NDA security reports were not inspected. [Security](https://e2b.dev/security).

Untrusted clone, setup, dependency scripts, checks and editing execute inside the sandbox. The trusted supervisor and publisher never execute repository scripts. No raw model BYOK key, GitHub token, cloud account credential or cross-tenant storage key enters it. Use narrowly scoped ingress, ephemeral artifact access and a trusted egress gateway carrying run-bound authorization.

E2B Internet access is enabled by default. Explicitly deny networking, then allow required registry/model operations through the chosen gateway. Broad cloud egress IP ranges do not uniquely identify the sandbox. Private inbound access, DNS/IP bypass resistance and cleanup must be qualified. [Network controls](https://docs.e2b.dev/network/internet-access), [egress and regions](https://docs.e2b.dev/faq/egress-ip-ranges).

**Deferred time-boxed spike:** two engineering days, after funded access/spend authorization; at most four disposable creations and three aggregate default-size hours (listed compute about US$0.50, excluding unquoted extras). This cannot be scheduled as zero-spend work using a temporary credit. Accounts/support tickets are not created. Pin SDK/image/region/resources/policy when the spike becomes feasible.

| Check | Pass condition |
| --- | --- |
| Isolation | Separate jobs cannot see another job's processes, files, identity or artifacts; privileged host/mount/device attempts are denied |
| Network | Default deny works; metadata endpoints, alternate IP/DNS, redirects and arbitrary outbound destinations are denied; gateway rejects another run's token |
| Credentials | Malicious install/test scripts and collected logs cannot retrieve raw tenant/provider credentials |
| Resource/deadline | CPU/RAM/disk/process/output limits are measured; 45-minute admission deadline and cancellation terminate work |
| Lifecycle | Crash/reconnect cannot transfer a lease; reset/delete makes previous files unavailable; no persisted paused state after terminal cleanup |
| Runtime | Pinned Node/npm fixture runs setup, tests, offline dependency checker and bounded artifact export within limits |
| Operations | Actual region/access entitlement, billable meters, deletion semantics, availability limits and support escalation documented |

These checks exercise our threat model; they do not establish absence of every microVM escape. Review the provider security material available under the actual contract before enabling hostile production workloads.

Hobby has no monthly base but charges usage, so it does not satisfy the US$0 operating cap. Its one-hour session limit/one-time credit do not establish sustained free operation. Pro adds US$150/month plus usage. Listed default compute is about US$0.1656/hour; paused state needs explicit deletion. These are deferred comparisons, not current costs or entitlements. [Pricing](https://e2b.dev/pricing), [billing limits](https://docs.e2b.dev/billing).

**Fallback now:** retain local execution or export, and report local capacity failures clearly. All managed cloud execution is deferred. A later funded provider must pass the same isolation/region/lifecycle gates; shared-kernel setup containers are not a substitute for a managed hostile-workload boundary.

**Qualification gates:** all spike evidence passes, provider contracts/region/spend accepted, actual CPU/RAM entitlement confirmed, real repository and load tests pass, and operational controls are implemented. No live sandbox was provisioned or tested during this documentation work.
