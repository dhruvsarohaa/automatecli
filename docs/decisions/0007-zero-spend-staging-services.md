# ADR 0007: Zero-spend staging services

Date: 2026-11-28. Revision: 1. Status: accepted by the owner; setup and qualification pending.

**Owner:** the maintainer creates and holds every external account, key and DNS record; Claude implements and qualifies against them. The ₹0 operating cap stays in force. The domain is an existing owner resource.

| Area | Decision | Owner setup | Qualification still needed |
| --- | --- | --- | --- |
| Public access | Named Cloudflare Tunnel from the owner's machine to `automatecli.dhruvsaroha.space`, using the owner's existing domain `dhruvsaroha.space`. | Put the domain's DNS on Cloudflare if it is not there already, create the tunnel, and route the subdomain to the API's loopback listener (`127.0.0.1:3001`); TLS ends at Cloudflare's edge. | External TLS, probes and runner enrollment over the public hostname; no other local ports exposed. |
| Sign-in | Auth0 Free tenant as the identity provider, replacing operator tokens for real users. | Create the tenant, an application and an API audience; share only the domain, client ID and audience. | Token verification adapter, session revocation, membership mapping and outage behaviour against the real tenant. |
| Live GitHub | A free GitHub App on the owner's account, installed on one throwaway test repository. | Create the App with contents and pull-request write permissions, generate its private key and keep it out of the repository and chat. | Live permission checks, draft PR creation and update, revocation webhooks and an external-fork case. |
| Cloud isolation | Defer P5. Launch support is limited to customer-local runners. | None. | Revisit when there is budget for isolated compute. |
| Alerts | Generic HTTPS webhook delivery for maintenance warnings (works with Discord, Slack or ntfy). | Provide a webhook URL when ready. | Delivery, retry and redaction checks. |

Consequences: hosted runs execute only on enrolled customer machines; the cloud-runner work in P5 and its release gates stay open. Free-tier terms can change, so each service is recorded with its current limits in the qualification report when it is set up. Auth0 Free covers up to 25,000 monthly active users with no card required to sign up ([Auth0 pricing](https://auth0.com/pricing)). Cloudflare Tunnel is available on all plans, including Free, but needs a domain whose DNS is on Cloudflare ([Cloudflare Tunnel guide](https://flaviocopes.com/cloudflare-tunnel.md)).

**Revision 2 (2026-11-30).** Auth0 Free provides neither token introspection nor OIDC back-channel logout, which Auth0 limits to Enterprise plans ([Auth0 back-channel logout](https://auth0.com/docs/authenticate/login/logout/back-channel-logout)). AutomateCLI therefore verifies Auth0 tokens locally, registers each verified session for an enrolled account in its own database, and revokes sessions there. Provider-side logout or blocking is bounded by a 10-minute maximum token lifetime rather than observed immediately. This revision proposes accepting that window for staging, pending the owner's confirmation; a paid plan with back-channel logout or introspection would remove the gap.
