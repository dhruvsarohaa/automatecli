export type HostedModelErrorCode = "route_denied" | "admission_denied" | "address_denied" | "secret_unavailable" | "request_invalid" | "request_aborted" | "provider_unavailable" | "redirect_denied" | "response_invalid" | "response_too_large" | "metering_unavailable";
const messages: Record<HostedModelErrorCode, string> = {
  route_denied: "The hosted model route is unavailable or not approved.",
  admission_denied: "This job is not authorized for hosted model execution.",
  address_denied: "The hosted model route did not resolve exclusively to public addresses.",
  secret_unavailable: "The scoped model credential is unavailable or revoked.",
  request_invalid: "The hosted model request exceeds its approved contract.",
  request_aborted: "The bounded hosted model request was stopped.",
  provider_unavailable: "The hosted model provider could not complete the request.",
  redirect_denied: "Hosted model redirects are refused.",
  response_invalid: "The hosted model response was incomplete or invalid.",
  response_too_large: "The hosted model response exceeded its approved byte limit.",
  metering_unavailable: "The hosted model operation could not be authorized or accounted for.",
};
/** Intentionally excludes original URLs, credentials, provider bodies and causes. */
export class HostedModelError extends Error {
  constructor(readonly code: HostedModelErrorCode) { super(messages[code]); this.name = "HostedModelError"; }
}
