# Cost worksheet: US$0 local operating plan and deferred hosted comparison

As of 2026-11-16, revision 2. The owner-confirmed **operating cap is US$0**. Current new recurring platform commitments are **$0**: use the existing standalone workflow/hardware/storage and a local model if available. No new hosted service, sandbox, paid API usage, subscription or vendor account is provisioned/authorized. Saved settings are unchanged; 2.5 must check installation/capacity and qualify the actual model/hardware. Ollama/model availability is not established here.

The user's existing hardware, electricity, internet and disk still have costs/capacity limits; they are not estimated or eliminated here. If those resources cannot run the supported pilot, report that limit and investigate a smaller local workload. Do not assume paid hardware upgrades, a paid/cloud fallback or a free hosted production service.

## Deferred hosted comparison: unaffordable under US$0

The former $100/month assumption is superseded as an operating plan. The following ten-user/India-first comparison remains unconfirmed and uses ten cloud jobs each/month at 20 minutes/job. Merchant country and launch are unknown. All listed paid-service amounts are **deferred comparisons**, not current spend or a funded beta.

Rates are official where identified; quantities, allowances and feasibility are assumptions. Values exclude tax, foreign exchange, processor fees, domains, extra staging projects, support labor and unquoted vendor charges. One-time/promotional credits are excluded. Do not treat unused allowance as proof that all costs fit.

| Item | Quantity and rate | Monthly amount | Evidence/qualification |
| --- | --- | ---: | --- |
| Supabase Pro | One Micro project, $25 base including compute credit | $25.00 | [Published pricing](https://supabase.com/pricing); verify actual region, SKU and account quote |
| Render API + worker | Two `0.5c-512mb` instances at $7 each | $14.00 | [Official instance example](https://render.com/articles/set-up-self-hosted-github-actions-runners-on-render); current checkout and memory/load suitability pending |
| KMS key | One initial customer-managed key, $1/key-month | $1.00 | [KMS pricing](https://aws.amazon.com/kms/pricing/); rotations can increase fixed key cost |
| KMS symmetric operations | 2,000 requests × $0.03/10,000 | $0.006 | Conservative estimate excludes the free tier; selected operations/region must match rate |
| E2B compute | 100 × 20 min × 60 sec × (2 × $0.000014 + 4 × $0.0000045) | $5.52 | [Listed default CPU/RAM rates](https://e2b.dev/pricing); actual size/entitlement and additional meters pending |
| Main artifact storage | 20 GB active, inside assumed 100 GB Pro included quota | $0 incremental | [Supabase pricing](https://supabase.com/pricing); all other project usage shares the quota |
| Supabase ordinary egress | 80 GB/month including 50 GB downloads and 30 GB incremental backup/export traffic, inside 250 GB included quota | $0 incremental | Excess ordinary egress listed at $0.09/GB; qualify measured bytes |
| Independent backup | Up to 160 GB retained versioned database/object copies plus requests | $5.00 allowance | AWS S3 Mumbai candidate; **regional storage/request/restore quote unverified**; this is a reserve, not a rate |
| Other network charges | Service/provider traffic, sandbox extras and restores | $10.00 allowance | Actual routes, units and provider charges unverified |
| Monitoring/email | Bounded operational alerts and authentication delivery | $5.00 allowance | Provider/SMTP choice and quote pending |
| Contingency | Explicit planning reserve | $20.00 | Assumption; not a billing-enforced cap |
| **Deferred BYOK platform envelope** | Fixed $40 + measured-rate estimate $5.526 + allowances $40 | **$85.526 → $85.53** | Unaffordable under $0; excludes customer model bill and unquoted/tax costs |

The backup assumption uses content-addressed incremental object copies plus daily database exports. Recopying every 20 GB artifact set daily would create much higher egress; do not implement it as an unmetered full-byte copy. Measure changed bytes, retained versions and restoration traffic; revise the worksheet before provisioning if allowances fail. Supabase database backups alone are insufficient for artifact recovery.

## Deferred API token comparison and payment responsibility

Deferred API candidate: **`gpt-5.4-mini-2026-03-17`**, standard synchronous pricing. It is not the zero-spend pilot route. Qualify the snapshot/API/account and fund its cost before any later execution. No cache/Batch discount or hosted-tool fee is assumed. [Snapshot/rates](https://developers.openai.com/api/docs/models/gpt-5.4-mini.md), [full pricing](https://developers.openai.com/api/docs/pricing.md).

| Token meter | Quantity across all edit/review attempts | Rate per million | Monthly model bill |
| --- | ---: | ---: | ---: |
| Uncached input | 100 jobs × 120,000 = 12,000,000 | $0.75 | $9.00 |
| Billable output, including reasoning output | 100 jobs × 20,000 = 2,000,000 | $4.50 | $9.00 |
| **Total model scenario** | $0.18/job | | **$18.00** |

These are aggregate token quantities, not a guarantee that repairs succeed within them. Repeated context, review, retries and failed jobs all count. Reasoning tokens are billed as output and must be included in limits/receipts. [Reasoning usage](https://developers.openai.com/api/docs/guides/reasoning.md). Regional processing has a documented 10% uplift for this model; if selected, the same token scenario becomes $19.80. Reprice any different route/model/tier and measure actual usage.

- **Deferred BYOK:** $85.53 platform envelope plus $18.00 customer-paid API fees across the hypothetical users; neither resolves a $0 platform budget.
- **Deferred platform-paid:** $85.526 + $18.00 = **$103.526 → $103.53**, unaffordable under $0 before tax/unquoted extras.
- **Deferred E2B Pro:** at least $150/month extra: **$235.53 BYOK** before extra usage. Even Hobby charges usage; temporary credits are not a sustained $0 operating plan.
- **Deferred minute-level database recovery:** PITR adds at least $100/month: **$185.53 BYOK**. The historical beta RPO24h/RTO8h is also unapproved/unfunded; no hosted SLA is adopted now.

Historical subscription hypothesis: ten paying workspaces × $19 = $190/month gross; minus the deferred BYOK envelope leaves $104.47 before fees, tax, labor, refunds and unknown charges. This arithmetic does not establish viability, merchant eligibility or funding. No subscription/paid launch is adopted under the current cap.

## Current work and any later funded stage

Continue local 2.3–2.5 work within existing resources and the confirmed $0 cap. Only a later changed funded budget can reopen hosted/provider adoption: confirm customer/merchant/launch/regions, save actual quotes, qualify isolation/restore, measure costs and implement admission/reservations. Provider dashboards/free tiers/credits are insufficient. [Supabase cost-control exclusions](https://supabase.com/docs/guides/platform/cost-control).
