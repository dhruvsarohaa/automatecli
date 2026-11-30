# Set up Auth0 sign-in

Time: about 15 minutes. Cost: ₹0 on the Auth0 Free plan. You keep every secret; Claude needs only three values at the end.

1. **Create the tenant.** Sign up at auth0.com with the Free plan. Pick the region closest to you. Note the tenant domain shown in the dashboard, for example `automatecli-dev.us.auth0.com`.
2. **Create the API.** Applications → APIs → Create API.
   - Name: `AutomateCLI hosted API`
   - Identifier: `https://automatecli.dhruvsaroha.space/api` (this exact text; it is never called)
   - Signing algorithm: RS256
   - After saving, open Settings and set the access-token expiration to **600 seconds**.
3. **Create the application.** Applications → Create Application → Single Page Web Applications, named `AutomateCLI console`. Under Settings, add `https://automatecli.dhruvsaroha.space` to Allowed Callback URLs, Allowed Logout URLs and Allowed Web Origins. Save. A single-page app has no client secret to protect.
4. **Add the session claim.** Actions → Library → Create Action → Build from scratch, trigger **Login / Post Login**, named `AutomateCLI session claim`. Replace the code with the following, then Deploy:

   ```js
   exports.onExecutePostLogin = async (event, api) => {
     const sessionId = event.session?.id ?? event.refresh_token?.session_id;
     if (sessionId) api.accessToken.setCustomClaim("https://automatecli.dhruvsaroha.space/sid", sessionId);
   };
   ```

   Then Actions → Triggers → post-login, drag the Action into the flow and Apply.
5. **Send Claude three values:** the tenant domain, the console application's Client ID, and the API identifier. Never send a client secret or a password.

After that, Claude enrolls your account (issuer `https://<tenant domain>/`, subject from your first sign-in), configures `HOSTED_IDENTITY_MODE=auth0`, and qualifies sign-in, sign-out and an Auth0 outage against the real tenant.
