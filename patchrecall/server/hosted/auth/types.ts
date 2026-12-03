export type AuthPrincipal = Readonly<{
  issuer: string;
  subject: string;
  sessionId: string;
  expiresAt: string;
}>;

/** Implementations must check current provider session/token state on every call. */
export interface IdentityProvider { verify(token: string): Promise<AuthPrincipal>; }
