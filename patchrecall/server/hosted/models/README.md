# Fixed hosted model egress

`HostedModelRouteRegistry` starts empty and accepts only explicit operator routes. `HostedModelClient` requires a metering binding before native HTTPS dispatch. The binding is scoped to the exact route and lease. A lost response leaves a pending usage record. Provider-reported token counts are recorded even if the generated output cannot be used. The current hosted job policy remains local/Ollama/zero cost/no secrets/no input artifacts. A customer local alias or localhost endpoint cannot choose a hosted destination.

Routes fix the exact HTTPS host, port, path, model/version, secret reference and byte/token/deadline limits. URL credentials, query/fragment, unsafe paths, IP literals and local/internal hostnames are refused. All DNS answers must be globally public; private, loopback, link-local, metadata, multicast, mapped/tunnel and special-use ranges are conservatively rejected.

Native HTTPS connects to the already validated numeric address, with the original hostname for TLS SNI/certificate checks and Host. It does not perform a second DNS lookup, use global fetch/proxy environment settings, reuse a pooled connection, follow redirects or retry a request. Input/output JSON and headers are bounded; compressed, truncated, oversized or unsuccessful responses fail explicitly. An aborted request or missing usage never becomes a zero-cost result. Reported token usage remains provider-reported; unknown/invalid usage is represented as unknown for later metering.

Secret resolution occurs after DNS validation and immediately before transport through a fresh route-bound model-purpose resolver. Repository/check credentials and global environment values are unavailable. Error messages omit credential values, endpoints and provider bodies; literal credential echo in a successful response is rejected. No live provider call is performed by the tests.

The exported bridge binds the existing `SecretResolver` by a trusted caller. It is not independent run/tenant authentication or a spending reservation. The future admitted gateway must also enforce job authority, current secret grants, consent and metering. `forJob` performs structural route/mode/privacy checks; it does not authorize or admit a cloud job.

Synthetic tests cover address families, DNS rebinding, pinned native transport options, redirects, malformed/oversized replies, usage uncertainty, abort/deadline and canary errors. Live provider semantics, controlled deployment egress, pricing and production model quality remain future qualifications.
