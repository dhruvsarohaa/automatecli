# Official research source catalog

Accessed: **2026-11-16**. These are short paraphrases of official documentation/pricing, not contract guarantees. Availability, entitlement, quoted rates and adapter behavior need rechecking at qualification. No provider account, purchase, live sandbox, merchant application or live GitHub mutation was made.

Revision 2 records the owner's US$0 operating cap. Hosted vendors/rates are deferred comparisons, not current paid infrastructure. Local work uses existing hardware/storage and a local model if available; 2.5 must check installation/capacity and qualification. No working installed model or sustained free hosted production service is established here.

| Source ID | Official page | Evidence used and limit |
| --- | --- | --- |
| supabase-pricing | [Pricing](https://supabase.com/pricing) | Pro starts at $25; includes stated storage/egress quotas and daily backups; PITR starts at $100. Actual project/region/add-ons/tax quote pending. |
| supabase-micro-cost | [Database-only cost](https://supabase.com/kb/faqs/platform/database-only-cost) | One Pro Micro project uses the included compute credit in the $25 scenario. Extra projects change the total. |
| supabase-regions | [Project regions](https://supabase.com/docs/guides/platform/regions) | Mumbai and Singapore selectable; explicitly choose the exact region. |
| supabase-residency | [Data residency and transfers](https://supabase.com/legal/privacy-resources/data-residency-and-transfers-faq) | Project region does not confine every service/telemetry data category. No India-only promise inferred. |
| supabase-s3-compatibility | [S3 compatibility](https://supabase.com/docs/guides/storage/s3/compatibility) | Presigned/SigV4 access available; native versioning/Object Lock and several checksum/encryption operations unavailable. |
| supabase-s3-auth | [S3 authentication](https://supabase.com/docs/guides/storage/s3/authentication) | Generated server access keys bypass RLS; keep them server-side. Scoped user operations differ. |
| supabase-backups | [Database backups](https://supabase.com/docs/guides/platform/backups) | Pro daily backups retain seven days; file bytes are outside database recovery. Independent object backups needed. |
| supabase-connections | [PostgreSQL connections](https://supabase.com/docs/guides/database/connecting-to-postgres) | Direct/session/transaction modes have different networking/session behavior. Qualify pg-boss with the actual mode. |
| supabase-server-auth | [Server client](https://supabase.com/docs/guides/auth/server-side/creating-a-client) | Validate identity server-side; session data alone is not authorization. |
| supabase-session-revocation | [Advanced SSR guide](https://supabase.com/docs/guides/auth/server-side/advanced-guide) | Signature/expiry checks do not detect every revoked unexpired session. Sensitive actions require current checks. |
| supabase-cost-cap | [Cost control](https://supabase.com/docs/guides/platform/cost-control) | Spend cap covers enumerated usage only; compute/PITR and other add-ons are excluded. It is not the application's total budget cap. |
| pgboss-docs | [pg-boss](https://pgboss.io/) | PostgreSQL queue, retries and optional notifications; pin the qualified release rather than assuming latest behavior. |
| pgboss-adapters | [Database adapters](https://pgboss.io/api/adapters) | Enqueue methods accept an existing transaction adapter. Prove rollback/ledger consistency in integration. |
| pgboss-requirements | [Official repository](https://github.com/timgit/pg-boss) | Current requirements Node 22.12+ and PostgreSQL 13+; production/runtime versions remain to be pinned. |
| e2b-security | [Security](https://e2b.dev/security) | Vendor describes a Firecracker microVM/kernel per sandbox. Independent NDA reports were not inspected. |
| e2b-pricing | [Pricing](https://e2b.dev/pricing) | Hobby zero base plus usage; one-time credit excluded. Pro $150 base. Listed CPU/RAM compute rates used, unquoted extras excluded. |
| e2b-billing | [Billing](https://docs.e2b.dev/billing) | Hobby continuous runtime ceiling; pause/resume semantics and retained state require cleanup qualification. Check actual size entitlement. |
| e2b-network | [Internet controls](https://docs.e2b.dev/network/internet-access) | Internet enabled by default; deny/allow configuration exists. Gateway/bypass tests still required. |
| e2b-regions-egress | [Egress and regions](https://docs.e2b.dev/faq/egress-ip-ranges) | Default US West; APAC requires verification/support enablement. No dedicated/static egress identity inferred. |
| github-forks | [Create fork API](https://docs.github.com/en/rest/repos/forks) | Current permission listing includes Contents read and Repository creation write. Actual unrelated-upstream token flow untested. |
| github-pulls | [Pull requests API](https://docs.github.com/en/rest/pulls/pulls) | Head/source access, draft parameters and supported token types documented; live scope/readiness/recovery spike pending. |
| github-user-token | [App user tokens](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app) | User/App permission intersection applies. Customer authorization does not imply all scopes. |
| github-installation-token | [Installation authentication](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/authenticating-as-a-github-app-installation) | Installation grants constrain repository access. No universal external-fork access assumed. |
| github-app-permissions | [Choose App permissions](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/choosing-permissions-for-a-github-app) | Public-resource and Git Contents access differ; demonstrate minimum scopes in spike. |
| render-regions | [Regions](https://render.com/docs/regions) | Singapore available; private networking region-bound; migration needed for region changes. |
| render-instance-example | [Official runner instance example](https://render.com/articles/set-up-self-hosted-github-actions-runners-on-render) | Official `0.5c-512mb`/$7 example; current checkout quote and memory/load viability unqualified. |
| render-pricing | [Pricing](https://render.com/pricing) | Dynamic SKU table was not fully visible in fetched HTML; the official instance example supports the conditional estimate. |
| render-worker | [Background workers](https://render.com/docs/background-workers) | Persistent service can poll the durable queue. Actual health/fencing/load tests pending. |
| aws-kms-pricing | [KMS pricing](https://aws.amazon.com/kms/pricing/) | Initial key $1/month; symmetric request example $0.03/10k; free request tier ignored. Rotation/region/operation and logs may alter cost. |
| aws-s3-pricing | [S3 pricing](https://aws.amazon.com/s3/pricing/) | Multiple storage/request/network/restore meters; exact Mumbai rate was not verified. Worksheet uses a clearly labeled allowance. |
| openai-model-mini | [GPT-5.4 mini, machine-readable documentation](https://developers.openai.com/api/docs/models/gpt-5.4-mini.md) | Documented snapshot and standard token rates support the candidate/worksheet. Model quality/account access unqualified. |
| openai-pricing | [Machine-readable API pricing](https://developers.openai.com/api/docs/pricing.md) | Use Standard pricing, not Flex/Batch or Fast tables. No discount or hosted-tool charge assumed. |
| openai-reasoning-cost | [Reasoning usage](https://developers.openai.com/api/docs/guides/reasoning.md) | Reasoning counts as billable output; incomplete/failed responses can still incur token usage. |
| stripe-india | [India account eligibility](https://support.stripe.com/questions/stripe-accounts-are-invite-only-in-india?locale=en-GB) | New Indian accounts invite-only; merchant country/entity unknown, eligibility not established. |

The research specifies feasibility work rather than replacing it. Vendor claims do not establish tenant isolation, artifact recovery, secret handling, App scope sufficiency or commercial eligibility for this application.
