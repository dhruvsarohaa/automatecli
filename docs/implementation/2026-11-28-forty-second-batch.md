# Hosted model latency telemetry

The hosted model client now reports one `model_request` event per call. It records the operator-configured route ID, the outcome (`ok` or the model error code), the total elapsed time, and the provider's share as `providerMs` once the provider was contacted. Failed calls are logged as warnings. The event excludes the workspace scope, prompt, credential, resolved provider address, response text and token counts. A failing telemetry sink cannot change the result of a call. Callers can pass their own observer; otherwise the event goes to the standard hosted log. [Model client](../../patchrecall/server/hosted/models/client.ts) [Operator runbook](../../patchrecall/server/hosted/README.md#respond-to-local-hosted-incidents)

The hosted API does not yet send model calls through this client. The events will appear in operation once that gateway is connected and a provider route is configured, which the ₹0 cap currently rules out.

## Verification

Checks ran in a Linux copy of the source on Node 22.23.5.

| Check | Result |
| --- | --- |
| Model egress suite, including the new telemetry case | 85/85 passed |
| Hosted unit tests | 144/144 passed |
| Compiled-service production test | 1/1 passed |
| Typecheck | Passed |

The new case used a synthetic transport with a 20 ms delay. It checked a successful call, a provider 503 and an invalid response. Each recorded the route and outcome, a whole-millisecond provider time of at least 15 ms, and a total time at least as long. The recorded events contained none of the credential, prompt, scope, provider host, resolved address or response text. A refused private DNS answer was recorded without a provider time. A throwing observer left a successful call unchanged.

The work cost ₹0. External alert delivery and a connected hosted model gateway remain open.

## Windows rerun

On 28 November 2026 the full hosted set ran on Windows with Node 26.13.0, using the committed source on branch `saas/hosted-foundation`. Typecheck passed; hosted unit tests 144/144; PostgreSQL integration suites 170/170 with none skipped, including the bundled-launcher checksum case and the native credential-vault cases; compiled-service test 1/1. [Test log](../../integration-audit/saas-2026-11-28-windows/hosted-tests.log)
