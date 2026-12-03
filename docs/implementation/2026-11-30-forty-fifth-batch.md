# Webhook alerts and public exposure check

**Alerts.** `WebhookAlertSink` sends warning and error events from the API and maintenance processes to one Discord, Slack, ntfy or generic JSON webhook, configured by `HOSTED_ALERT_WEBHOOK_URL`. It sends only the event, level and the already-redacted counters, repeats an event at most once per ten minutes, caps delivery at thirty alerts an hour, and counts suppressed and dropped alerts on the next delivery. Server errors are retried twice; client errors are not. A failed delivery logs `alert_delivery_failure` without the webhook address, and alerting can never change the logged outcome. [Alerts](../../patchrecall/server/hosted/alerts.ts)

**Exposure check.** `scripts/check-public-exposure.mjs` checks a public origin without credentials: probes over TLS, refusal of missing and invalid tokens, non-cacheable API responses, `nosniff`, no framework banner, no CORS grant to another site, runner endpoints requiring device credentials, and plain HTTP redirected or closed. [Script](../../patchrecall/scripts/check-public-exposure.mjs)

**Tunnel.** The API already refuses non-loopback listeners and requires an HTTPS public origin, which matches a Cloudflare Tunnel that connects outward to 127.0.0.1. The setup guide pins a single public hostname with a closing 404 rule. [Tunnel guide](../setup/cloudflare-tunnel.md)

## Verification

| Check | Result |
| --- | --- |
| Alert tests (formats, repeat window, hourly cap, retries, redaction, event routing, configuration) | 5/5 passed |
| Exposure-check tests against a correct and a deliberately leaky server | 2/2 passed |
| Compiled-service production test, now also running the exposure check against the real compiled API | 1/1 passed |
| Hosted unit tests | 167/167 passed before the exposure test was added |
| Typecheck | Passed |

Still open: alert delivery to a real destination and the exposure check against the live tunnel. The work cost ₹0.

## Windows run

On 30 November 2026 the full hosted set ran on Windows with Node 26.13.0 from the committed branch after batch 45: typecheck passed; hosted unit tests 169/169; PostgreSQL integration suites 177/177 with none skipped, including the runner suite; compiled-service test 1/1, with the exposure check against the compiled API. The log is kept locally in `integration-audit/saas-2026-11-30-windows/`.
