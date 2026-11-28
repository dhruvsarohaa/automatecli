# ADR 0006: BYOK beta, pricing and platform cost controls

Date: 2026-11-16. Revision: 2. Status: owner-confirmed US$0 cap; paid/hosted commercial launch deferred and unapproved.

**Owner:** maintainer/user decides merchant country, budget, prices, taxes and launch; Codex implements metering, reservations and the qualified billing adapter.

**Default now:** implement and qualify standalone local operation on existing hardware/storage with a local model if available, with **US$0 new recurring platform commitments**. The owner has no money; this supersedes $100. No hosted beta, checkout, sandbox or paid API route is funded. Existing hardware, power, internet and disk are not free resources created here. Saved settings are unchanged; 2.5 must check model installation/capacity and qualify the actual local route.

**Deferred commercial comparison:** the former ten-user/India-first beta and $19/workspace hypothesis are unapproved future research, not current commitments or an INR quote. BYOK customers pay API fees directly, while a hosted platform still pays service/sandbox/storage costs; BYOK therefore does not solve this owner's zero platform budget. Any later price requires actual usage/support/merchant validation and billing qualification.

[The worksheet](cost-worksheet.md) retains **US$85.53/month BYOK** and **US$103.53 platform-paid** as explicitly unaffordable deferred comparisons, including allowances and excluding taxes/unquoted extras. Current selected new paid-service commitments are **US$0**, because none are provisioned. This is not a measured total cost of the user's local machine. Temporary credits/free hosted tiers are not a sustained production plan.

Stripe is the first billing candidate only after merchant eligibility is known. New Indian accounts are invite-only. An Indian business cannot assume self-serve availability; an eligible alternative such as Razorpay can be evaluated after legal entity/payment requirements are provided. No alternative is commercially qualified by naming it. [Stripe India availability](https://support.stripe.com/questions/stripe-accounts-are-invite-only-in-india?locale=en-GB).

**Cost controls now:** perform local implementation/pilot work only on the explicitly selected existing route, with bounded attempts/capacity and no automatic paid/cloud fallback. Do not interpret zero revenue, a one-time credit or missing usage as permission to spend.

**Deferred hosted controls:** reserve worst-case allowed usage, meter/reconcile actual costs and retries, release unused reserves, enforce a funded cap and qualify emergency stops/payment controls before enabling paid work. Percentage alerts are meaningful only after a positive budget exists. Keep billing idempotency independent of the processor.

Supabase's spend cap covers only specified usage items and excludes compute/PITR and several opted-in add-ons. AWS/provider budget alerts are not an application hard cap. Fixed invoices, tax, metering lag and unknown network/storage charges remain outside simple run reservations. Verify each provider's kill switch and billing export before enabling paid usage. [Supabase cost controls](https://supabase.com/docs/guides/platform/cost-control).

**Fallback:** retain local implementation/export and truthful blocked outcomes if hardware/model capacity fails. Hosted/cloud and paid routes remain deferred. A later funded plan requires a new explicit budget decision and qualification; do not silently invoice customers or consume paid API/sandbox resources.

**Qualification gates now:** 2.3–2.5 local recovery, capacity and real-model success/negative outcomes on existing hardware. **Later hosted gates:** a changed funded budget, confirmed customer count/merchant/launch, actual quotes/cost measurements, reservations/metering, sandbox/GitHub and processor qualification. No purchase, account/provisioning, merchant application or payment occurred.
