/** Wording for refused or unconfirmed writes. Each function takes the HTTP status and the service's error code, and says what
 * state the user is in: nothing changed, the change was refused, or the outcome is unknown and must be checked. */
import { isTimeout } from "./http";

export type WriteFailure = { message: string; refresh: boolean };

/** No response arrived, so the write may or may not have happened. The caller should reload what the write touches. */
export function unconfirmed(subject: string, cause?: unknown): WriteFailure {
  return { message: `${isTimeout(cause) ? "The service took too long to answer." : "The service could not be reached."} The ${subject} may have changed, so check the list before trying again.`, refresh: true };
}

export function revokeDeviceFailure(status: number, error?: string): WriteFailure {
  if (status === 403) return { message: "Only workspace owners can revoke devices.", refresh: false };
  if (status === 501 || error === "runner_enrollment_not_enabled") return { message: "Device enrollment is unavailable for this service.", refresh: false };
  if (status === 404 || status === 409) return { message: "This device changed or is no longer listed. The list has been refreshed.", refresh: true };
  return { message: "The device was not revoked. Try again.", refresh: false };
}

export type SecretAction = "create" | "rotate" | "revoke";

export function secretFailure(action: SecretAction, status: number, error?: string): WriteFailure {
  if (error === "secret_service_not_enabled" || status === 501) return { message: "Secrets are unavailable for this service.", refresh: false };
  // The service answers 403 for an already revoked secret as well as for a refused role, so the code decides first.
  if (error === "secret_revoked") return { message: "This secret is already revoked. The list has been refreshed.", refresh: true };
  if (status === 403 || error === "access_denied") return { message: "Your role cannot change secrets in this workspace.", refresh: false };
  if (error === "revision_conflict" || status === 409) return { message: "This secret changed since the list loaded. The list has been refreshed. Check it, then try again.", refresh: true };
  if (error === "not_found" || status === 404) return { message: "This secret or project is no longer available. The list has been refreshed.", refresh: true };
  if (error === "invalid_input" || status === 400) {
    return { message: action === "revoke" ? "The revocation was refused as invalid. Refresh and try again." : "Check the name and value. Neither can be empty, and the value is limited to 16 KiB.", refresh: false };
  }
  if (error === "secret_unavailable" || status === 503) return { message: "Secret storage is temporarily unavailable. Nothing was changed. Try again shortly.", refresh: false };
  return { message: action === "create" ? "The secret was not saved. Try again." : action === "rotate" ? "The secret was not rotated. Try again." : "The secret was not revoked. Try again.", refresh: false };
}

export function projectFailure(status: number): string {
  return status === 400 ? "Use a shorter name (160 characters) and description (2,000 characters)."
    : status === 403 ? "Only workspace owners and members can create projects."
    : status === 409 ? "A project with this identity already exists. The list has been refreshed."
    : "The service could not create the project.";
}
