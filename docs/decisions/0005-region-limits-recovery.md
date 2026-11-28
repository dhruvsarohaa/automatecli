# ADR 0005: Regions, hosted quotas, retention and recovery

Date: 2026-11-16. Revision: 2. Status: local-first operating limits; hosted beta region/recovery proposals deferred; no SLA or residency certification.

**Owner:** maintainer/user approves region, retention and acceptable loss/downtime; Codex measures limits and proves restoration.

**Default now:** use existing local hardware/storage with no new recurring platform commitment (US$0 cap). Preserve local history, backup copies and source privacy; check actual disk/model capacity before work. No hosted region, retention SLA or guaranteed recovery interval is adopted. Local electricity, internet, hardware and storage costs still exist and are not estimated here.

**Deferred region comparison:** Supabase Mumbai (`ap-south-1`) and regional KMS/backup; Render Singapore; E2B APAC Singapore only after verified enablement. Render private networking is region-bound and moving needs migration; E2B defaults to US West. These placements are unprovisioned and need a funded budget/actual region acceptance. [Supabase regions](https://supabase.com/docs/guides/platform/regions), [Render regions](https://render.com/docs/regions), [E2B availability](https://docs.e2b.dev/faq/egress-ip-ranges).

This is an India-first latency planning choice, not an India-only residency promise. Service/sandbox/model paths may cross borders. Supabase telemetry/service metadata can be processed outside the chosen project region. Record each data category, subprocessors, region and consent before inviting users. Cloud jobs remain off if the user requires India-only processing that these vendors cannot meet. [Residency limitations](https://supabase.com/legal/privacy-resources/data-residency-and-transfers-faq).

**Deferred comparison workload/hosted limits:** ten users and India-first usage remain unconfirmed assumptions, not an approved beta. These limits do not alter standalone settings or authorize hosted admission.

| Item | Beta planning default |
| --- | --- |
| Invites | Ten workspaces/users, one owner each; three projects per workspace |
| Active work | One active job per workspace; two global cloud jobs |
| Cloud allowance | Ten cloud jobs per workspace/month; worksheet assumes 20 minutes each |
| Deadline | At most 45 minutes per cloud job, including bounded setup/check work; reject inadmissible work before assignment |
| Attempts | At most two assigned execution attempts per job inside the same deadline/reservation; ambiguous publication is reconciled before retry |
| Model reserve | Proposed per-job total 120k input and 20k billable output tokens across edit/review attempts; preserve existing stricter input limits |
| Artifact storage | 2 GB active objects per workspace, 20 GB aggregate; 50 GB monthly ordinary downloads across workspaces |
| Retention | Source-bearing artifacts 30 days; operational evidence/audit metadata 90 days; local history unchanged |

Quotas require atomic admission/reservations, tenant-aware counters, backpressure, clear rejection/retry outcomes, cancellation and bounded output. An estimate is not enforcement. Provider credits or dashboards cannot substitute for the internal budget ledger. Evaluate real repository sizes before changing existing bounded import/review limits.

**Recovery now:** preserve the existing local Store recovery/backup behavior and continue 2.3 phase/apply recovery within local resources. A backup copy is not a proved power-loss guarantee or SLA; use explicit verified recovery and do not overwrite intervening source edits. Model-backed operation still needs 2.5 qualification.

**Deferred hosted target:** invited-beta RPO 24h/RTO8h is an unapproved comparison, not the current service promise. Pro daily database backups retain seven days but omit object bytes; PITR starts at US$100/month and is unaffordable under US$0. A later funded plan must independently back up database/object bytes and prove restoration. Stronger production targets need their own budget/drill. [Backup behavior](https://supabase.com/docs/guides/platform/backups), [pricing](https://supabase.com/pricing).

For that future hosted target, alert on missed/old backups and stop admission when the target cannot be maintained. Restore in isolation, verify tenant boundaries/checksums/references/keys/schema, fence old leases and reconcile publication journals/remote state before publication. Local rollback also must not replay stale approvals or duplicate already completed external effects.

Seven daily hosted sets and deletion windows remain future proposals; no local history/retention setting changes here. A funded hosted design must explain recovery-copy deletion delays and include artifacts/secrets/revocation in export/delete before invitations.

**Fallback:** if required residency/availability fails, qualify a replacement region/provider before launch. If restore validation fails, keep hosted mutation/publication disabled and recover from the last verified independent set with explicit loss bounds. If users require materially lower RPO/RTO, increase the budget and prove the new plan before making the promise.

**Qualification gates:** documented actual processing regions, budget-approved provider quote, measured load and quotas, successful database-plus-byte restore in eight hours, backup freshness alerts, deletion/export exercise, and post-restore external-effect reconciliation. None was run against hosted infrastructure here.
