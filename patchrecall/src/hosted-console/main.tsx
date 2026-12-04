import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { HostedConsole } from "../components/hosted-console";
import { browserEnvironment, completeSignIn, parseIdentity, signOut, startSignIn } from "./auth0";

async function boot() {
  const root = createRoot(document.getElementById("console")!);
  const env = browserEnvironment();
  let identity;
  try {
    const response = await fetch("/console/config.json", { cache: "no-store", headers: { accept: "application/json" } });
    identity = parseIdentity(await response.json());
  } catch {
    root.render(<p className="hc-notice" role="alert">The console configuration could not be loaded. Refresh to try again.</p>);
    return;
  }
  if (identity.mode === "token") { root.render(<StrictMode><HostedConsole /></StrictMode>); return; }
  const auth0 = identity;
  const result = await completeSignIn(auth0, env);
  root.render(<StrictMode><HostedConsole signIn={{
    initialToken: result && "token" in result ? result.token : undefined,
    initialExpiresAt: result && "token" in result ? result.expiresAt : undefined,
    message: result && "error" in result ? result.error : undefined,
    start: () => void startSignIn(auth0, env),
    end: token => void signOut(auth0, token, env),
  }} /></StrictMode>);
}
void boot();
